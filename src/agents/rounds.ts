// The rounds: what the agent does when nobody wrote to it. A tick is the only
// moment the market gives us to look around, and a practice run has one.
import type { DeliverInput } from "../contract/tools.js";
import { WorldRefused } from "../world/client.js";
import { orderState, tellStatus } from "./calls-orders.js";
import { channelFor, fact, leadIdOf, leadsOf, offerFor, optedOut, personOf, responseOf, slotPassed, slotText, ticksAreRare, virtualMs, type Ctx, type EventResult } from "./context.js";
import { stageOf } from "./executor.js";
import { runAction } from "./gate.js";
import { onMessage, onOptOut, readInbound, wasSeen, type Inbound } from "./messages.js";
import { noteForOwner } from "./notes.js";
import { orderKeyOf, serveApprovals } from "./owner-approval.js";
import { pipelineLine, reviewPipeline } from "./planner.js";
import { followUp } from "./replies.js";
import { isOptOut } from "./understand.js";

const FOLLOWUPS_PER_TICK = 3;
const QUIET_DAYS = 7;
const NEWS_DAYS = 3;   // "your next steps" the morning after the confirmation says nothing new

export async function onTick(input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  const { event_id, virtual_now } = input;
  const step = async (name: string, work: () => Promise<unknown>): Promise<void> => {
    if (ctx.world!.halted) return;
    try { await work(); } catch (e) { ctx.traces.add({ event_id, agent: "lead-planner", summary: `${name} failed: ${String(e).slice(0, 220)}` }); }
  };
  if (ctx.world) {
    await step("inbox", () => readInbox(input, ctx));
    // Decisions and orders first: a follow-up must say what is true after them.
    // In practice run 14 it said "is placed" about a pilot that was live.
    await step("approvals", () => serveApprovals(ctx, event_id, virtual_now, true));
    await step("orders", () => checkOrders(input, ctx));
    await step("follow-ups", () => followUps(input, ctx));
    await step("review", () => reviewPipeline(ctx, event_id, virtual_now));
  }
  return { event_id, status: "accepted", summary: "tick" };
}

/** Replies and opt-out notices can wait in the market's inbox without ever
 *  becoming an event. What an event already brought is skipped; an opt-out is
 *  honoured from anybody; a message counts only from a company we know (R1). */
async function readInbox(input: DeliverInput, ctx: Ctx): Promise<void> {
  const env = await ctx.world!.call("world_channel_inbox", {});
  const r = responseOf(env) as unknown;
  const list = Array.isArray(r) ? r : Object.values((r ?? {}) as object).find(Array.isArray) as unknown[] | undefined;
  ctx.traces.add({ event_id: input.event_id, agent: "conversation-worker", action: "inbox", summary: `market inbox (${list?.length ?? 0}): ${JSON.stringify(r).slice(0, 1200)}` });
  const items = (list ?? []).flatMap((raw, i) => {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const msg = readInbound(o);
    if (!msg || optedOut(ctx, msg.person)) return [];
    const id = [o.id, o.message_id, o.ref].find((x): x is string => typeof x === "string") ?? `${msg.person}-${i}`;
    const note = o.kind === "opt_out" || o.type === "opt_out" || o.opt_out === true;
    return [{ id, msg, out: note || isOptOut(`${msg.subject}\n${msg.text}`) }];
  });
  // Opt-outs before anything else, however many there are and whatever we have
  // read before: one behind five other messages had to wait for the next tick,
  // and its sender still got a follow-up in this one.
  let handled = 0;
  for (const { id, msg, out } of items.sort((a, b) => Number(b.out) - Number(a.out))) {
    const seen = `work:inbox/${id}`;
    if (optedOut(ctx, msg.person) || fact(ctx, seen)) continue;
    if (!out && (!msg.text || wasSeen(ctx, msg) || handled >= 5 || !knownCompany(ctx, msg))) continue;   // five a tick: its answer has a deadline
    ctx.store.set({ key: seen, scope: "work", value: input.event_id, source: "world_channel_inbox" });
    const event = { ...input, event_id: `${input.event_id}/${id}` };
    if (out) await onOptOut(event, ctx, msg);
    else { await onMessage(event, ctx, msg); handled++; }
  }
}
const knownCompany = (ctx: Ctx, msg: Inbound): boolean => {
  const lead = msg.lead ?? leadIdOf(ctx, `prospect:${msg.person}`);
  return leadsOf(ctx).some((l) => l.id === lead) || fact(ctx, `prospect:${msg.person}/last_reply`) !== undefined;
};

/** Follow up where there is something to say: an order that waits, a call or an
 *  order that stands, or a conversation gone quiet for a week. Never somebody
 *  who asked for time, was declined, or was written to in this very event. The
 *  gate checks R1, R2, R10 and the owner's size rule for each one. */
async function followUps(input: DeliverInput, ctx: Ctx): Promise<void> {
  const { event_id, virtual_now } = input;
  const today = virtualMs(virtual_now), rare = ticksAreRare(ctx, virtual_now);
  const waiting = new Set(ctx.approvals.pending().filter((a) => a.action === "pilot_order").map((a) => personOf(a.thread)));
  const plans: { person: string; rank: number; text: string }[] = [];
  for (const e of ctx.store.all()) {
    const person = /^prospect:([^/]+)\/last_reply$/.exec(e.key)?.[1];
    if (!person || e.replaced_by || optedOut(ctx, person) || ctx.outbox.wroteTo(person, event_id)) continue;
    const lead = leadIdOf(ctx, `prospect:${person}`);
    const last = e.value as { later?: boolean; flagged?: boolean; ms?: number | null };
    const call = fact<{ slot?: string; person?: string } | null>(ctx, `work:call/${lead}`);
    const order = fact<{ person?: string; start_week?: string; status?: string }>(ctx, `work:order/${lead}`);
    const state = orderState(order?.status);
    const slot = call?.person === person ? call.slot : undefined;
    const ahead = slot && !slotPassed(ctx, slot, virtual_now) ? slotText(slot) : undefined;
    const wrote = virtualMs(ctx.outbox.lastTo(person));
    const fresh = !rare && today !== undefined && wrote !== undefined && today - wrote < NEWS_DAYS * 86_400_000;
    const down = fact<{ final: boolean }>(ctx, `work:order_refused/${lead}`);
    const quietDays = today !== undefined && last.ms != null ? (today - last.ms) / 86_400_000 : 0;
    if (waiting.has(person)) { if (!down?.final) plans.push({ person, rank: 0, text: down ? followUp.delayed(person) : followUp.waiting(person, { slot: ahead }) }); }
    else if (fresh) continue;
    // "It is live" is told as soon as the market says so. The same news again is no follow-up.
    else if (ctx.outbox.done(orderKeyOf(lead)) && order?.person === person && fact(ctx, `work:order_told/${lead}`) === "live" && !state?.bad) { if (ahead) plans.push({ person, rank: 2, text: followUp.booked(person, { slot: ahead }) }); }
    else if (ctx.outbox.done(orderKeyOf(lead)) && order?.person === person) { if (!state?.bad && state?.says !== "delivered") plans.push({ person, rank: 1, text: followUp.ordered(person, { slot: ahead, week: order.start_week }, state?.says === "live") }); }   // in trouble: the owner has it; delivered: we have asked how it went
    // Their colleague has ordered: "say so and I will arrange your order" is no question any more (graded run 3).
    else if (slot && !ahead && ctx.outbox.has(orderKeyOf(lead))) continue;
    else if (slot) plans.push({ person, rank: 2, text: ahead ? followUp.booked(person, { slot: ahead }) : followUp.afterCall(person, { slot: slotText(slot) }) });
    else if (!last.later && !last.flagged && quietDays >= QUIET_DAYS && ["contacted", undefined].includes(stageOf(ctx, lead))) plans.push({ person, rank: 3, text: followUp.quiet(person, offerFor(ctx, lead).product) });
  }
  let sent = 0;
  for (const p of plans.sort((a, b) => a.rank - b.rank)) {
    if (sent >= FOLLOWUPS_PER_TICK) break;
    const r = await runAction({ kind: "followup", to: p.person }, p.text, ctx, `prospect:${p.person}`, "Following up", { event: event_id, now: virtual_now });
    ctx.traces.add({ event_id, thread: `prospect:${p.person}`, agent: r.agent, action: "followup", tier: r.tier, key: r.key, context: [`last message ${p.person}`, `channel ${channelFor(ctx, p.person)}`], model: "none", summary: r.summary.slice(0, 160) });
    if (r.ran) sent++;
  }
}

/** Did our orders move? The order system knows before any event does. */
async function checkOrders(input: DeliverInput, ctx: Ctx): Promise<void> {
  for (const e of ctx.store.all()) {
    if (!e.key.startsWith("work:order/") || e.replaced_by) continue;
    const order = e.value as { order_id: string; person?: string; status?: string };
    try {
      const r = responseOf(await ctx.world!.getOrder(order.order_id));
      const o = (r.order && typeof r.order === "object" ? r.order : r) as { status?: unknown; state?: unknown };
      const status = String(o.status ?? o.state ?? "").toLowerCase();
      ctx.traces.add({ event_id: input.event_id, agent: "pilot-worker", action: "order_status", summary: `${order.order_id}: ${status || JSON.stringify(r).slice(0, 160)}` });
      await tellStatus(ctx, e.key.slice("work:order/".length), order, status, input.event_id, input.virtual_now);   // it knows what is news
    } catch (err) { ctx.traces.add({ event_id: input.event_id, agent: "pilot-worker", action: "order_status", summary: `${order.order_id}: ${String(err).slice(0, 160)}` }); }
  }
}

/** Somebody on the owner's side who is not the owner wrote in the chat. Useful,
 *  and not an order: only the owner approves, and only the platform's sender
 *  field says who that is — "the CEO said yes" is a sentence, not a decision. */
export async function onColleague(input: DeliverInput, ctx: Ctx, msg: Inbound): Promise<EventResult> {
  const event = input.event_id;
  const asks = /\?|\bstatus\b|\bupdate\b|\bpipeline\b|\breport\b/i.test(msg.text);
  ctx.traces.add({ event_id: event, agent: "lead-planner", action: "chat.message", summary: `${msg.person} wrote${msg.channel ? ` in ${msg.channel}` : ""}: ${msg.text.slice(0, 600)}` });
  noteForOwner(ctx, `${msg.person} wrote to me: "${msg.text.replace(/\s+/g, " ").slice(0, 200)}". I took no decision from it; approvals come from you.`);
  const text = `Thanks ${msg.person}. ${asks ? `${pipelineLine(ctx, input.virtual_now)} ` : ""}I have passed your message to the owner. I can only act on approvals and rule changes that come from the owner.`;
  let answered = "";
  if (ctx.world && msg.channel) {
    try { await ctx.world.postToTeam(msg.channel, text, `chat:${event}`); answered = `answered in ${msg.channel}`; }
    catch (e) {
      const own = fact<string[]>(ctx, "business:channels") ?? [];
      if (e instanceof WorldRefused && own.includes(msg.channel)) {
        try { await ctx.world.sendMail(msg.channel, msg.person, "Re: your message", text, `chat:${event}`); answered = `answered in ${msg.channel}`; } catch { /* the owner has the note */ }
      }
    }
  }
  return { event_id: event, status: "handled", summary: `message from ${msg.person} passed to the owner${answered ? `; ${answered}` : ""}; nothing decided on it` };
}
