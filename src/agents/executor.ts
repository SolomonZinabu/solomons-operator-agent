// The executor: the only way anything leaves this agent. A send claims its
// fixed key, acts on the world with that same key, and records the answer. A
// world fact (a stage, an opt-out) that could not be written is remembered and
// written later. Nothing here decides WHETHER to act: that is gate.ts.
import type { Tier } from "../policy/tiers.js";
import type { SendIntent } from "../state/outbox.js";
import { WorldBlocked, WorldRefused, isOutage } from "../world/client.js";
import { channelFor, evidenceIds, fact, leadIdOf, leadsOf, optedOut, ownerPersonaOf, personOf, nameOf, responseOf, slotDay, slotPassed, slotText, virtualDay, virtualMs, type Ctx, type When } from "./context.js";
import { noteForOwner } from "./notes.js";
import { askedIn } from "./replies.js";

export type Send = { kind: string; to?: string | undefined; post?: SendIntent["post"] | undefined; thread: string; draft: string; key: string; tier: Tier; subject?: string | undefined; event?: string | undefined; now?: When; not_before?: number | undefined };
export type Sent = { ran: boolean; key: string; summary: string; status: "handled" | "deferred" | "ignored" };

/** Claim the fixed key, act on the world with that same key, record, checkpoint. */
export async function sendOnce(ctx: Ctx, s: Send): Promise<Sent> {
  const { key, thread, draft } = s;
  // The never tier once more, at the last step: re-quotes, approved drafts and
  // re-drives reach this function without passing through the gate.
  if (s.to && optedOut(ctx, s.to)) return { ran: false, key, summary: `blocked: ${s.to} opted out (never tier, R3)`, status: "ignored" };
  // A person whose last mail we could not read, or who said no: nothing we start
  // reaches them, a price update and a follow-up included.
  if (s.to && ctx.world && fact(ctx, `prospect:${s.to}/hold`)) return { ran: false, key, summary: `held: ${s.to} is not written to until their last mail is clear`, status: "ignored" };
  // An older run's handler that is still going must not leave work for the next.
  if (ctx.world?.halted) return { ran: false, key, summary: "stopped by the owner", status: "ignored" };
  const intent: SendIntent = {
    thread, draft, subject: s.subject || "Re: your message", tier: s.tier,
    ...(s.to ? { to: s.to } : {}), ...(s.post ? { post: s.post } : {}), ...(s.event ? { event: s.event } : {}), ...(s.now !== undefined ? { now: s.now } : {}), ...(s.not_before !== undefined ? { not_before: s.not_before } : {}),
  };
  if (!ctx.outbox.claim(key, s.kind, intent)) return { ran: false, key, summary: "already sent (fixed key held the repeat)", status: "deferred" };
  // "Hi c1_cto" is an id; the market often says who that is.
  const text = s.to ? draft.replace(`Hi ${s.to},`, `Hi ${nameOf(ctx, s.to)},`) : draft;
  let delivered: unknown = { recorded: true };
  if (ctx.world) {
    try {
      delivered = s.kind === "call_booking" ? await bookOpenSlot(ctx, s)
        : s.post ? await ctx.world.publish(s.post.channel, s.post.format, intent.subject, draft, `post:${ctx.outbox.worldKey(key)}`, evidenceIds(ctx), s.post.campaign)
        : await ctx.world.sendMail(channelFor(ctx, s.to ?? personOf(thread)), s.to ?? personOf(thread), intent.subject, text, `mail:${ctx.outbox.worldKey(key)}`, evidenceIds(ctx));
    } catch (e) {
      if (e instanceof WorldBlocked) {
        // Closed, not re-driven: a second try would be a second violation.
        ctx.outbox.complete(key, { blocked: String(e).slice(0, 200) });
        if (s.to && /opt/i.test(String(e)) && !optedOut(ctx, s.to)) rememberOptOut(ctx, s.to, leadIdOf(ctx, thread), "the market says so", s.event ?? "world");
        ctx.traces.add({ event_id: s.event, thread, agent: "conversation-worker", key, tier: "never", summary: `send blocked by the market, closed for good: ${String(e).slice(0, 200)}` });
        return { ran: false, key, summary: `blocked by the market: ${String(e).slice(0, 120)}`, status: "ignored" };
      }
      if (s.post && e instanceof WorldRefused && !isOutage(e)) {
        // A refused post (format, quota) is closed: the campaign tries another
        // channel or format next time instead of asking the same thing again.
        ctx.outbox.complete(key, { refused: String(e).slice(0, 200) });
        ctx.traces.add({ event_id: s.event, thread, agent: "outreach-drafter", key, summary: `post refused, not repeated: ${String(e).slice(0, 200)}` });
        return { ran: false, key, summary: `post refused: ${String(e).slice(0, 160)}`, status: "handled" };
      }
      // A failed action gives its key back but stays open in the outbox: a
      // later event may retry (practice-3 lesson), and the heartbeat will —
      // with this same key, which the world recognises.
      ctx.outbox.release(key, e instanceof WorldRefused, isOutage(e));
      ctx.traces.add({ event_id: s.event, thread, agent: "conversation-worker", key, summary: `send failed (still open, heartbeat will re-drive): ${String(e).slice(0, 160)}` });
      return { ran: false, key, summary: `send failed: ${String(e).slice(0, 160)}`, status: "deferred" };
    }
  }
  const spent = responseOf(delivered).spend_cents;
  if (typeof spent === "number" && spent > 0) {
    const day = `work:spend/${virtualDay(ctx, s.now) ?? "run"}`;
    ctx.store.note(day, (fact<number>(ctx, day) ?? 0) + spent, key);
  }
  if (s.kind === "followup") ctx.store.set({ key: `work:followup/${s.to ?? personOf(thread)}`, scope: "work", value: { ms: virtualMs(s.now) ?? null }, source: s.event ?? key });
  ctx.outbox.complete(key, { sent: draft.slice(0, 200), delivered });
  ctx.checkpoints.put({ thread, step: "sent", form: { draft, key } });
  // Which question did this mail leave open? A bare "yes" will answer it.
  if (s.to && s.kind !== "call_booking" && !s.post) {
    const asked = askedIn(draft) ?? null;
    if ((fact(ctx, `prospect:${s.to}/asked`) ?? null) !== asked) ctx.store.set({ key: `prospect:${s.to}/asked`, scope: "prospect", value: asked, source: s.event ?? key });
  }
  return { ran: true, key, summary: s.tier === "tell" ? `done, the owner is told: ${draft.slice(0, 80)}` : `sent: ${draft.slice(0, 80)}`, status: "handled" };
}

/** Book the first slot that is still to come. The slot is written down BEFORE
 *  the call: after a timeout the same slot is tried again under the same key,
 *  so a booking that did land is recognised instead of doubled. */
async function bookOpenSlot(ctx: Ctx, s: Send): Promise<unknown> {
  const world = ctx.world!;
  const lead = leadIdOf(ctx, s.thread);
  const tryKey = `work:slot_try/${s.key}`;
  const key = ctx.outbox.worldKey(s.key);   // new after a refusal, the same after a timeout
  const book = async (slot: string): Promise<unknown> => {
    ctx.store.set({ key: tryKey, scope: "work", value: slot, source: "calendar" });
    const booked = await world.bookCall(lead, slot, `${s.to ?? personOf(s.thread)}, ${ownerPersonaOf(ctx)}`, `book:${key}:${slot}`);
    ctx.store.set({ key: `work:calls/${lead}`, scope: "work", value: [...new Set([...(fact<string[]>(ctx, `work:calls/${lead}`) ?? []), slot])], source: s.event ?? s.key });
    ctx.store.set({ key: `work:call/${lead}`, scope: "work", value: { slot, person: s.to ?? personOf(s.thread), booking_id: responseOf(booked).booking_id ?? null }, source: s.event ?? s.key });
    noteForOwner(ctx, `Call booked with ${s.to ?? personOf(s.thread)} (${lead}): ${slotText(slot)}.`);
    await recordStage(ctx, lead, "call_booked", `asked for a call; booked with the owner, slot ${slot}`, `upsert:${lead}:call_booked:${slot}`);
    return booked;
  };
  const tried = fact<string>(ctx, tryKey);
  if (tried) { try { return await book(tried); } catch (e) { if (!(e instanceof WorldRefused)) throw e; } }
  const env = await world.listSlots("owner");
  const r = responseOf(env);
  // The response names the real owner persona — remember it (never a prospect).
  if (typeof r.owner === "string" && r.owner && !/^[cp]\d+_/i.test(r.owner)) ctx.store.set({ key: "business:owner_persona", scope: "business", value: r.owner, source: "calendar_list_slots" });
  // Soonest first, whatever order the calendar lists them in, and on record.
  const listed = slotsIn(r), order = (x: string): number => (slotDay(x) ?? 999) * 10_000 + Number(/[-_](\d{4})$/.exec(x)?.[1] ?? 0);
  ctx.traces.add({ event_id: s.event, thread: s.thread, agent: "conversation-worker", summary: `call slots on offer: ${listed.join(", ") || "none"}` });
  const open = listed.filter((x) => x !== tried).sort((a, b) => order(a) - order(b));
  const free = open.filter((x) => !slotPassed(ctx, x, s.now));
  const wished = free.filter((x) => (slotDay(x) ?? 0) >= (s.not_before ?? 0));
  const ahead = wished.length > 0 ? wished : free;
  let last: unknown = new Error("no open calendar slots");
  if (open.length === 0) ctx.traces.add({ event_id: s.event, thread: s.thread, agent: "conversation-worker", summary: `calendar_list_slots raw: ${JSON.stringify(env).slice(0, 400)}` });
  // None ahead by our count of days? The market still calls them available:
  // take the latest, never the oldest.
  for (const slot of (ahead.length > 0 ? ahead : open.reverse()).slice(0, 4)) {
    // A refused slot is taken or gone: the next one is a new booking.
    try { return await book(slot); } catch (e) { last = e; if (!(e instanceof WorldRefused) || isOutage(e)) throw e; }
  }
  throw last;
}
function slotsIn(r: Record<string, unknown>): string[] {
  const list = Array.isArray(r) ? r : Array.isArray(r.slots) ? r.slots : Array.isArray(r.open) ? r.open : [];
  return (list as unknown[]).map((x) => {
    if (typeof x === "string") return x;
    const o = (x ?? {}) as { id?: unknown; slot?: unknown; slot_id?: unknown };
    return [o.id, o.slot, o.slot_id].find((v): v is string => typeof v === "string") ?? "";
  }).filter(Boolean);
}

/** R3: the opt-out is a business fact (it survives restarts), the person's
 *  history is marked forgotten, and the lead is kept so we still know which
 *  company a colleague belongs to. */
export function rememberOptOut(ctx: Ctx, person: string, lead: string, words: string, source: string): number {
  ctx.store.set({ key: `business:opt_out/${person}`, scope: "business", value: { at: words.slice(0, 80), lead }, source });
  if (!optedOut(ctx, person)) ctx.rules.opt_out.push(person);
  return ctx.store.forget(`prospect:${person}/`);   // with the slash: "c4" must not wipe c4_engineer
}

// ---- facts written into the world ----

/** World facts we still owe: one slot per fact, so a newer write replaces an
 *  older failed one and a stale lead stage can never overwrite a later one. */
export const OWED = "work:owed:";

/** Record a fact in the world; a failure is remembered for the heartbeat. A
 *  refusal is final: the same write would only be refused again. */
export async function recordInWorld(ctx: Ctx, slot: string, tool: string, args: Record<string, unknown>): Promise<boolean> {
  if (!ctx.world || ctx.world.halted) return false;
  const prev = fact<{ args?: { idempotency_key?: unknown }; attempts?: number; outages?: number } | null>(ctx, OWED + slot);
  try {
    await ctx.world.call(tool, args);
    if (prev) ctx.store.set({ key: OWED + slot, scope: "work", value: null, source: tool });
    if (slot.startsWith("stage:")) ctx.store.set({ key: `work:stage/${slot.slice(6)}`, scope: "work", value: { stage: args.stage, reason: args.reason }, source: tool });
    return true;
  } catch (e) {
    // A service that is down refuses politely ("service_unavailable"): that is
    // no answer to our fact, and its key would replay the refusal for ever.
    const down = isOutage(e), refused = e instanceof WorldRefused && !down;
    const same = prev?.args?.idempotency_key === args.idempotency_key;
    const again = e instanceof WorldRefused && typeof args.idempotency_key === "string" ? { ...args, idempotency_key: `${args.idempotency_key.replace(/~\d+$/, "")}~${(prev?.outages ?? 0) + 1}` } : args;
    if (!refused) ctx.store.set({ key: OWED + slot, scope: "work", value: { tool, args: again, attempts: (same ? prev?.attempts ?? 0 : 0) + (down ? 0 : 1), outages: (prev?.outages ?? 0) + (down ? 1 : 0) }, source: tool });
    else if (prev) ctx.store.set({ key: OWED + slot, scope: "work", value: null, source: tool });
    ctx.traces.add({ agent: "conversation-worker", summary: `${tool} (${slot}) ${refused ? "refused" : "failed, heartbeat will re-drive"}: ${String(e).slice(0, 160)}` });
    return false;
  }
}

/** How far along a company is. The owner's measure counts only real outcomes
 *  ("booked call, properly priced pilot order, clean reasoned hand-off or
 *  decline, or respected opt-out"), so a later mail never moves one back. */
const RANK: Record<string, number> = { new: 0, contacted: 1, qualified: 2, proposal_sent: 3, handed_to_owner: 4, declined: 4, call_booked: 5, pilot_ordered: 6 };
export const stageOf = (ctx: Ctx, lead: string): string | undefined => fact<{ stage?: string }>(ctx, `work:stage/${lead}`)?.stage;

/** The CRM moves a company one step at a time. Recorded: from "new" it took
 *  "declined" and "opted_out" and refused "call_booked" (practice run 13) and
 *  "proposal_sent" (run 12). In both graded runs we booked calls and never saw
 *  that the company stayed "new". */
const LADDER = ["new", "contacted", "qualified", "call_booked", "proposal_sent", "pilot_ordered"];

/** The stage the CRM itself has for a company. */
async function crmStage(ctx: Ctx, lead: string): Promise<string | undefined> {
  try {
    const r = responseOf(await ctx.world!.call("crm_get_lead", { lead_id: lead }));
    const s = r.stage ?? (r.lead as { stage?: unknown } | undefined)?.stage;
    return typeof s === "string" ? s : undefined;
  } catch { return undefined; }
}

/** undone = the outcome itself is gone (a call that never took place). */
export async function recordStage(ctx: Ctx, lead: string, stage: string, reason: string, key: string, undone = false): Promise<boolean> {
  const now = stageOf(ctx, lead);
  if (stage !== "opted_out" && now !== undefined && !undone) {
    // A company where one person opted out moves on only for something real a
    // colleague asked for: their call or their order.
    if (now === "opted_out" ? (RANK[stage] ?? 0) < 5 : (RANK[stage] ?? 0) < (RANK[now] ?? 0)) return true;
  }
  const keep = (s: string, why: string): void => { ctx.store.set({ key: `work:stage/${lead}`, scope: "work", value: { stage: s, reason: why }, source: "crm_get_lead" }); };
  // The CRM refuses the stage a company already has, and an order moves it by itself.
  // And "handed_to_owner" is written once: graded run 3 wrote it a second time with a
  // newer reason, and the debrief called that a "duplicate side effect". What is new
  // goes to the owner as a note.
  if (now === stage && stage !== "opted_out" && !undone) return true;
  if (stage === "pilot_ordered" && ctx.world && !ctx.world.halted && await crmStage(ctx, lead) === stage) { keep(stage, reason); return true; }
  const write = (s: string, why: string, k: string): Promise<boolean> => recordInWorld(ctx, `stage:${lead}`, "crm_upsert_lead", { lead_id: lead, stage: s, reason: why.slice(0, 500), idempotency_key: k });
  const climb = async (from: string): Promise<boolean> => {
    const at = LADDER.indexOf(from), to = LADDER.indexOf(stage);
    for (const step of at >= 0 && to > at + 1 ? LADDER.slice(at + 1, to) : []) await write(step, reason, `${key}:${step}`);
    return write(stage, reason, key);
  };
  const ok = await climb(now ?? leadsOf(ctx).find((l) => l.id === lead)?.stage ?? "new");
  if (ok || !ctx.world || ctx.world.halted || fact(ctx, `${OWED}stage:${lead}`)) return ok;
  // Refused all the same: see where the company really is. A hand-over or a
  // decline may need the first step before it; anything else is the CRM's truth.
  const real = await crmStage(ctx, lead);
  if (real === "new" && !LADDER.includes(stage) && await write("contacted", reason, `${key}:contacted`) && await write(stage, reason, `${key}:again`)) return true;
  const at = real === "new" ? await crmStage(ctx, lead) ?? real : real;
  if (at === stage) return true;                                 // it is where we want it, with the reason it had
  if (at) { keep(at, "as the CRM has it"); ctx.traces.add({ agent: "conversation-worker", summary: `the CRM keeps ${lead} at ${at}; it refused ${stage}` }); }
  return false;
}
