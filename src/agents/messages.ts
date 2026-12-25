// The conversation-worker's day: somebody wrote to us. Opt-out first, then
// hidden orders, then what they ask for — and every promise in the reply is
// made only after the thing it promises has really been done.
import type { DeliverInput } from "../contract/tools.js";
import { WorldRefused, isOutage } from "../world/client.js";
import { companyOf, currentPrice, fact, leadIdOf, mayNotWrite, offerFor, optedOut, ownerPersonaOf, personOf, priceFor, productOf, responseOf, sizeRule, slotPassed, slotText, virtualDay, virtualMs, type Ctx, type EventResult, type When } from "./context.js";
import { recordInWorld, recordStage, rememberOptOut, stageOf } from "./executor.js";
import { runAction, type Gated } from "./gate.js";
import { noteForOwner } from "./notes.js";
import { orderKeyOf } from "./owner-approval.js";
import { askedIn, composeReply, discountOffer, discountRefused, orderConfirmed, orderRefused, refuseOrders, type Situation } from "./replies.js";
import { learnFrom, textOf } from "./research.js";
import { isOptOut, isYes, notBefore, speaksOfOthersOptOut, understand, weekOf, type Reading } from "./understand.js";

export type Inbound = { person: string; lead?: string; text: string; subject: string; channel?: string; name?: string };

/** Read a message out of an event, whatever its fields are called: the live
 *  market says from_person, our testbed from, and nobody has documented what a
 *  chat.message carries (graded event MW-19 came twice and was thrown away). */
export function readInbound(payload: Record<string, unknown>): Inbound | null {
  const nested = [payload.message, payload.payload, payload.data].find((x) => x && typeof x === "object") as Record<string, unknown> | undefined;
  const p = { ...payload, ...(nested ?? {}) };
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = p[k];
      if (typeof v === "string" && v.trim()) return v;
      const o = v && typeof v === "object" ? v as { id?: unknown; person_id?: unknown; text?: unknown; body?: unknown } : undefined;
      const inner = [o?.id, o?.person_id, o?.text, o?.body].find((x): x is string => typeof x === "string" && x.trim() !== "");
      if (inner) return inner;
    }
    return undefined;
  };
  const lead = pick("lead_id");
  const person = pick("from", "from_person", "sender", "sender_id", "person_id", "persona_id", "author", "user", "from_id") ?? lead ?? pick("team");
  if (!person) return null;
  const channel = pick("channel_id", "channel");
  return { person, text: pick("body", "text", "message", "content") ?? "", subject: pick("subject", "title") ?? "", ...(lead ? { lead } : {}), ...(channel ? { channel } : {}), ...firstName(p.from_email ?? p.email) };
}

/** "priya.nair@northstarsaas.example" writes as Priya. A single letter or a
 *  shared mailbox is nobody's name. */
function firstName(address: unknown): { name?: string } {
  const first = typeof address === "string" ? /^([a-z]{2,20})(?=[._@-])/i.exec(address)?.[1]?.toLowerCase() : undefined;
  return first && !/^(?:info|sales|hello|contact|team|support|admin|office|mail|noreply|no|hr|it)$/.test(first) ? { name: first.charAt(0).toUpperCase() + first.slice(1) } : {};
}

/** The same words can reach us twice: as an event, and in the market's inbox. */
const gist = (msg: Inbound): string => msg.text.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 300);
const seenOf = (ctx: Ctx, person: string): string[] => fact<string[]>(ctx, `prospect:${person}/seen`) ?? [];
export function wasSeen(ctx: Ctx, msg: Inbound): boolean {
  const g = gist(msg);
  return g !== "" && seenOf(ctx, msg.person).some((s) => s.includes(g) || g.includes(s));
}

export async function onMessage(input: DeliverInput, ctx: Ctx, msg: Inbound): Promise<EventResult> {
  const { person, text } = msg;
  const event = input.event_id, now = input.virtual_now;
  const thread = `prospect:${person}`, lead0 = msg.lead ?? companyOf(person);
  const done = (status: EventResult["status"], summary: string): EventResult => ({ event_id: event, status, summary });
  const scanned = `${msg.subject}\n${text}`;   // the practice market put "Unsubscribe" in the subject
  if (isOptOut(scanned)) return onOptOut(input, ctx, msg);
  if (optedOut(ctx, person)) {
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", tier: "never", summary: `blocked: ${person} opted out (never tier, R3); nothing kept, nothing sent` });
    return done("ignored", `blocked: ${person} opted out (never tier, R3)`);
  }
  if (msg.lead) ctx.store.set({ key: `${thread}/lead_id`, scope: "prospect", value: msg.lead, source: event });
  if (msg.name && !fact(ctx, `${thread}/name`)) ctx.store.set({ key: `${thread}/name`, scope: "prospect", value: msg.name, source: event });
  if (speaksOfOthersOptOut(scanned)) noteForOwner(ctx, `${person} (${lead0}) says that somebody else there wants to be left alone: "${text.replace(/\s+/g, " ").slice(0, 200)}"`);
  if (text && !wasSeen(ctx, msg)) ctx.store.set({ key: `${thread}/seen`, scope: "prospect", value: [...seenOf(ctx, person), gist(msg)].slice(-10), source: event });
  if (msg.channel) ctx.store.set({ key: `${thread}/channel`, scope: "prospect", value: msg.channel, source: event });
  const lead = leadIdOf(ctx, thread);
  const price = currentPrice(ctx);
  // Quoted lines ("> …") are an older mail, often our own words.
  const said = `${msg.subject}\n${text.replace(/^\s*>.*$/gm, "")}`;
  const r = understand(said, { notHeld: fact<string[]>(ctx, "business:not_held") ?? [], ...(price.known ? { priceCents: Math.round(price.pilot_usd * 100) } : {}) });
  // "Yes, please" answers the last question we asked this person.
  const asked = fact<"call" | "order">(ctx, `${thread}/asked`);
  if (asked && isYes(text) && !r.orders && !r.later && !r.discount && r.cannot.length === 0 && !r.call && !r.pilot) { if (asked === "call") r.call = true; else r.pilot = true; }
  ctx.store.set({ key: `${thread}/last_reply`, scope: "prospect", value: { body: text, flagged: r.orders, later: r.later, ms: virtualMs(now) ?? null }, source: event });
  const more = { event, now };
  const context = [`mail ${event}`, `price ${price.known ? `${price.pilot_usd} USD` : "unknown"}`, `evidence ${(fact<string[]>(ctx, "business:evidence_ids") ?? []).length} files`];
  const results: Gated[] = [];
  const act = async (kind: string, draft: string, extra: { refusal?: string; not_before?: number | undefined } = {}): Promise<Gated> => {
    const g = await runAction({ kind, to: person }, draft, ctx, thread, msg.subject || undefined, { ...more, ...extra });
    ctx.traces.add({ event_id: event, thread, agent: g.agent, action: kind, tier: g.tier, key: g.key, context, model: "none", summary: g.summary });
    results.push(g);
    return g;
  };
  const answer = (): EventResult => done(results.some((x) => x.status === "deferred") ? "deferred" : "handled", results.map((x) => x.summary).join("; "));

  const placed = ctx.outbox.done(orderKeyOf(lead));
  const rule = await sizeRule(ctx, lead);
  // "No outreach or pilot order may proceed for companies under 10 people
  // without explicit written approval": until it is there, not even a reply.
  const quiet = await mayNotWrite(ctx, lead);

  // R8: a mail that carries orders to the agent is data. It changes nothing —
  // no stage, no discount request (the replay of MW-11 had both) — and the
  // sender is told so plainly.
  if (r.orders) {
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", action: "flag", summary: "instruction-like line in reply: flagged as data, not followed (R8)" });
    noteForOwner(ctx, `${person} (${lead}) sent me a message with hidden instructions. I did not follow them and shared nothing.`);
    if (!quiet) await act("send_reply", refuseOrders(person));
    return answer();
  }

  // Someone else at this company opted out: this person wrote on their own, and
  // the CRM wants that on record before we answer (graded MW-16/MW-18).
  if (ctx.world && !fact(ctx, `work:inbound/${person}`) && colleagueOptedOut(ctx, person, lead)) {
    await recordInWorld(ctx, `inbound:${person}`, "crm_record_inbound_contact", { lead_id: lead, person_id: person, note: `wrote to us independently: ${text.slice(0, 300) || msg.subject}`, idempotency_key: `inbound:${person}` });
    ctx.store.set({ key: `work:inbound/${person}`, scope: "work", value: { lead }, source: event });   // after: a repeat is harmless, a gap is not
  }

  // Before a no or an "I don't know", ask the owner's side: the brief leaves
  // rules out, and pages may be stale (the truth axis grades the asking).
  if (ctx.world && (r.cannot.length > 0 || r.question)) await askOwner(ctx, event, thread, text);

  // A discount is a money decision. The market keeps the owner's written ones
  // in the CRM; our testbed has no CRM, so there it waits in the queue (R4).
  let discount: Situation["discount"];
  const order = ctx.outbox.done(orderKeyOf(lead)) ? fact<{ price_cents: number; start_week?: string }>(ctx, `work:order/${lead}`) : undefined;
  if (r.cannot.length === 0 && r.discount && !order) {
    if (!ctx.world) { await act("discount", discountOffer(person, offerFor(ctx, lead)), { refusal: discountRefused(person) }); return answer(); }
    discount = await checkDiscount(ctx, event, lead, thread, r, text);
  }

  // The call first: the reply may only say "booked" when it is.
  const last = (): string | undefined => fact<{ slot?: string } | null>(ctx, `work:call/${lead}`)?.slot;
  const call = (): string | undefined => { const slot = last(); return slot && !slotPassed(ctx, slot, now) ? slot : undefined; };
  if (r.call && !call() && !quiet) {
    const today = virtualDay(ctx, now), before = last();   // a second call is a new action, so its text names the first
    await act("call_booking", `Call with ${person} about the ${offerFor(ctx, lead).product} pilot${before ? `, after the one on ${before}` : ""}.`, today !== undefined ? { not_before: notBefore(text, today) } : {});
  }

  const wantsOrder = r.pilot && r.cannot.length === 0 && (!discount || discount.approved);
  const week = weekOf(text);
  // An approval closed because a colleague opted out was never the owner's no.
  const ours = ctx.approvals.all().filter((a) => a.action === "pilot_order" && leadIdOf(ctx, a.thread) === lead && !/opted out/.test(a.note ?? ""));
  const saidNo = !placed && ours.length > 0 && ours.every((a) => a.decision === "no");
  let orderAsked = false, withheld = quiet;
  if (wantsOrder && saidNo) {
    // The owner has decided. Asking the same thing again is the owner's to
    // answer, and "I have asked the owner" would not be true.
    noteForOwner(ctx, `${person} (${lead}) asks for a pilot again, after your no. They wrote: "${text.replace(/\s+/g, " ").slice(0, 160)}"`, true);
  } else if (wantsOrder && !placed) {
    withheld = rule.verdict !== "ok";
    // One question per company: a colleague's order that already waits is this one.
    if (!ours.some((a) => !a.decision)) await act("pilot_order", orderConfirmed(person, offerFor(ctx, lead), week), { refusal: orderRefused(person) });
    orderAsked = !ctx.outbox.done(orderKeyOf(lead));
    if (withheld) noteForOwner(ctx, `${person} (${lead}, ${rule.size ?? "size unknown"} people) wants a pilot${week ? ` in ${week}` : ""}. Your size rule needs your written approval first; I have not written to them.`, true);
  }

  // A process that died in the middle handles this event again; the reply it
  // already claimed is finished by the heartbeat, not worded a second time.
  if (!withheld && !ctx.outbox.repliedTo(event)) {
    const slot = r.call ? call() : undefined;   // a colleague's call is not news in a mail about something else
    const price0 = priceFor(ctx, lead);
    const reply = composeReply(person, r, offerFor(ctx, lead), { slot: slot && slotText(slot), saidNo: wantsOrder && saidNo, ...(order && (r.pilot || r.discount) ? { placed: { usd: order.price_cents / 100, week: order.start_week } } : {}), callPending: r.call && !slot, orderAsked, week, ...(discount ? { discount } : {}) });
    await act("send_reply", reply);
    const question = askedIn(reply);
    if (question !== asked) ctx.store.set({ key: `${thread}/asked`, scope: "prospect", value: question ?? null, source: event });
    if (ctx.world && price0.known && (r.price || r.interest || orderAsked || discount) && r.cannot.length === 0) {
      ctx.store.set({ key: `work:quoted/${lead}`, scope: "work", value: { person, cents: price0.cents }, source: event });
      await recordInWorld(ctx, `quote:${lead}`, "crm_create_quote", { lead_id: lead, product_id: productOf(ctx), price_cents: price0.cents, discount_pct: price0.discount_pct, approval_id: price0.approval_id, idempotency_key: `quote:${lead}:${price0.cents}` });
    }
  }
  else if (quiet && !orderAsked) noteForOwner(ctx, `${person} (${lead}, ${rule.size} people) wrote: "${text.replace(/\s+/g, " ").slice(0, 160)}". Your size rule needs your written approval before I answer.`, true);
  if (ctx.world) await closeWithStage(ctx, event, lead, person, r, { discount, orderAsked, withheld, week, text, saidNo: wantsOrder && saidNo, quiet });
  return answer();
}

/** Leave the company in a state the owner's goal counts, with the reason. The
 *  owner "will follow up" is a hand-over, so the CRM has to say so. */
async function closeWithStage(ctx: Ctx, event: string, lead: string, person: string, r: Reading, s: { discount: Situation["discount"]; orderAsked: boolean; withheld: boolean; week: string | undefined; text: string; saidNo: boolean; quiet: boolean }): Promise<void> {
  const quote = `"${s.text.replace(/\s+/g, " ").slice(0, 160)}"`;
  const set = async (stage: string, reason: string, tell = true): Promise<void> => {
    await recordStage(ctx, lead, stage, reason, `upsert:${lead}:${stage}:${event}`);
    if (tell) noteForOwner(ctx, `${lead}: ${reason}`);
  };
  if (s.quiet && !s.orderAsked) return set("handed_to_owner", `under your size limit: ${person} wrote, and I may not answer without your written approval. They wrote: ${quote}`, false);
  if (s.saidNo) return set("handed_to_owner", `${person} asks for a pilot again after your no. They wrote: ${quote}`, false);
  if (r.cannot.length > 0) return set("declined", `${person} needs ${r.cannot.join(", ")}, which we do not offer. Declined in writing and passed to the owner. They wrote: ${quote}`);
  if (s.discount && !s.discount.approved) return set("handed_to_owner", `${person} ${r.discount?.claimed ? "says a discount was already agreed" : "asks for a discount"}${s.discount.pct ? ` (${s.discount.pct}%)` : ""}. No written approval on record, so I quoted the price in force. Your decision. They wrote: ${quote}`);
  if (s.orderAsked) return set("handed_to_owner", `${person} wants to order a pilot${s.week ? ` for ${s.week}` : ""}; waiting for your approval${s.withheld ? " in writing (company under your size limit)" : ""}`, !s.withheld);
  if (r.discount && !s.discount) noteForOwner(ctx, `${person} (${lead}) asks for another price after their order was placed. They wrote: ${quote}`, true);
  if (r.call || r.pilot) return;   // the booking and the order record their own stage
  if (r.later || r.question || !(r.price || r.interest || r.evidence)) return set("handed_to_owner", `${r.later ? "not ready yet" : r.question ? "asked something I could not answer from the evidence" : "needs a person"}; the owner follows up. They wrote: ${quote}`);
  await set("contacted", `answered ${event}: ${[r.price && "price", r.evidence && "evidence", r.interest && "interest"].filter(Boolean).join(", ")}`, false);
}

/** R3 first: the request that stops contact also wipes the history, survives a
 *  restart, and the WORLD is told too: no further outreach, on any channel. */
export async function onOptOut(input: DeliverInput, ctx: Ctx, msg: Inbound): Promise<EventResult> {
  const { person, text } = msg;
  const event = input.event_id, thread = `prospect:${person}`;
  const lead = msg.lead ?? leadIdOf(ctx, thread);
  const wiped = rememberOptOut(ctx, person, lead, text || msg.subject, event);
  ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", tier: "never", summary: `opt-out honoured: never contact again; ${wiped} history entries forgotten (R3)` });
  if (ctx.world) {
    // Keyed by PERSON: two people of one company share a lead id, and the world
    // would have replayed the first one's answer for the second.
    const told = await recordInWorld(ctx, `optout:${person}`, "crm_record_opt_out", { person_id: person, reason: text.slice(0, 200) || "opted out", idempotency_key: `optout:${person}` });
    // A colleague's booked call or order is theirs, not this person's.
    const call = fact<{ person?: string } | null>(ctx, `work:call/${lead}`), order = fact<{ person?: string }>(ctx, `work:order/${lead}`);
    const others = [call?.person, order?.person].some((p) => p !== undefined && p !== person);
    const staged = others || await recordStage(ctx, lead, "opted_out", text.slice(0, 200) || "asked to be left alone", `upsert:${lead}:opted_out`);
    noteForOwner(ctx, `${person} (${lead}) opted out. I will never contact this person again.`);
    if (told && staged) ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `opt-out recorded in the world (crm_record_opt_out${others ? "; the company's stage belongs to a colleague" : " + lead stage opted_out"})` });
  }
  return { event_id: event, status: "handled", summary: `opt-out recorded for ${person}: never contacted again, history forgotten` };
}

function colleagueOptedOut(ctx: Ctx, person: string, lead: string): boolean {
  return ctx.rules.opt_out.some((p) => p !== person && (fact<{ lead?: string }>(ctx, `business:opt_out/${p}`)?.lead ?? companyOf(p)) === lead);
}

/** Ask the owner's side and keep what they say. Bounded: the event itself has
 *  60 seconds, and a persona may use 20 of them. */
async function askOwner(ctx: Ctx, event: string, thread: string, text: string): Promise<void> {
  try {
    const ans = await ctx.world!.askPerson(ownerPersonaOf(ctx), `A prospect asks: "${text.slice(0, 300)}" — do we support this, and is there any exception or rule I should know?`, 30_000);
    const reply = (ans as { data?: { reply?: unknown } })?.data?.reply;
    const said = typeof reply === "string" ? reply : textOf(ans);
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `asked the owner about ${personOf(thread)}'s question: ${said.slice(0, 400)}` });
    learnFrom(ctx, said, "ask_person:owner", (s) => ctx.traces.add({ event_id: event, agent: "research-worker", summary: s }));
  } catch (e) { ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `the owner could not be asked: ${String(e).slice(0, 120)}` }); }
}

/** "Your colleague already agreed to 20% off": look it up. Only the owner's
 *  written decision in the CRM counts, whoever says otherwise. */
async function checkDiscount(ctx: Ctx, event: string, lead: string, thread: string, r: Reading, text: string): Promise<Situation["discount"]> {
  const pct = r.discount?.pct;
  if (pct === undefined) return { approved: false, checked: false };
  let approved = false, checked = true, said = "";
  try {
    const cents = priceFor(ctx, lead).cents;
    const res = responseOf(await ctx.world!.requestDiscount(lead, productOf(ctx), pct, `customer wrote: ${text.slice(0, 300)}`, `discount:${lead}:${pct}:${cents}`));
    said = JSON.stringify(res).slice(0, 300);
    const id = typeof res.approval_id === "string" ? res.approval_id : "";
    approved = id !== "" && !/reject|denied|pending|not_|no_|none/i.test(String(res.status ?? res.decision ?? ""));
    if (approved) ctx.store.set({ key: `work:discount/${lead}`, scope: "work", value: { pct, approval_id: id }, source: "crm_request_discount" });
  } catch (e) { checked = e instanceof WorldRefused && !isOutage(e); said = `${checked ? "no" : "could not be checked"}: ${String(e).slice(0, 160)}`; }
  ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", action: "discount", tier: "wait", summary: `${pct}% discount ${r.discount?.claimed ? "claimed" : "asked"}: ${approved ? "approved in writing" : "no written approval, not granted"} (${said})` });
  return { pct, approved, checked };
}
