// The heartbeat (the tutor's rule: done only when an outcome is saved). Sim
// Hours never redelivers an event we answered, so whatever a world blip or a
// crash left without an outcome is finished here: open sends, unrecorded world
// facts, and decisions that were taken but never carried out. It runs after
// every event — never before: the event may be the opt-out that forbids an
// open send — and between events while something is waiting (contract/tools.ts).
import type { Tier } from "../policy/tiers.js";
import { fact, leadIdOf, mayNotWrite, offerFor, optedOut, personOf, slotText, type Ctx, type When } from "./context.js";
import { OWED, recordInWorld, recordStage, sendOnce } from "./executor.js";
import { noteForOwner } from "./notes.js";
import { finishNewPrice } from "./owner.js";
import { applyApprovalDecision, orderKeyOf } from "./owner-approval.js";
import { atPrice } from "./replies.js";

const MAX_ATTEMPTS = 6, MAX_OUTAGES = 200;   // an outage ends; asking for ever would not

/** Decided, but the order or the mail that follows from it is not out yet. */
const unfinished = (ctx: Ctx) => ctx.approvals.all().filter((item) => {
  if (!item.decision || ctx.approvals.busy.has(item.id) || optedOut(ctx, personOf(item.thread))) return false;
  const yes = item.decision === "yes";
  const orderDone = !yes || item.action !== "pilot_order" || ctx.outbox.done(orderKeyOf(leadIdOf(ctx, item.thread)));
  return !(orderDone && ctx.outbox.has(`approval-${yes ? "run" : "no"}:${item.id}`)) && (yes || !item.settled);
});
/** An order that may be placed and is not: the CRM was down (graded run 3). One the
 *  CRM has refused for good waits for the owner, not for the next beat. */
export const orderWaits = (ctx: Ctx): boolean => unfinished(ctx).some((item) => !fact<{ final?: boolean }>(ctx, `work:order_refused/${leadIdOf(ctx, item.thread)}`)?.final);

export async function finishOpenWork(ctx: Ctx, event: string, now: When, until: number): Promise<void> {
  const over = (): boolean => Date.now() > until || !ctx.world || ctx.world.halted;
  if (!over()) await finishNewPrice(ctx, now);   // a process that died while telling customers the new price
  for (const row of ctx.outbox.open()) {
    if (over()) return;
    const i = row.intent!;
    if (i.to && optedOut(ctx, i.to)) continue;
    if ((row.attempts ?? 0) - (row.outages ?? 0) >= MAX_ATTEMPTS || (row.outages ?? 0) >= MAX_OUTAGES) { ctx.outbox.complete(row.key, { gave_up: true }); noteForOwner(ctx, `Gave up after ${MAX_ATTEMPTS} tries: ${row.kind.replace("_", " ")} for ${i.to ?? i.thread}.`, true); continue; }
    if (i.to && await mayNotWrite(ctx, leadIdOf(ctx, i.thread))) {
      // Written before the owner's size rule, not yet sent when it came.
      ctx.outbox.complete(row.key, { withheld: "the owner's size rule" });
      noteForOwner(ctx, `A message to ${i.to} was still waiting to go out when your size rule came. I did not send it; it needs your written approval.`, true);
      continue;
    }
    // The row's OWN key, not a rebuilt one: if the lost attempt did land, the
    // world replays it instead of sending a second mail. The price may have
    // moved since the draft (s1), so the text is brought up to date.
    const lead = leadIdOf(ctx, i.thread);
    const r = await sendOnce(ctx, { ...i, kind: row.kind, key: row.key, tier: i.tier as Tier, draft: atPrice(i.draft, offerFor(ctx, lead).usd), now: now ?? i.now });
    ctx.traces.add({ event_id: event, thread: i.thread, agent: "conversation-worker", action: "redrive", key: row.key, summary: `heartbeat re-drive (attempt ${(row.attempts ?? 1) + 1}): ${r.summary.slice(0, 130)}` });
    // The reply had promised the time of the call: now there is one.
    const slot = fact<{ slot?: string } | null>(ctx, `work:call/${lead}`)?.slot;
    if (r.ran && row.kind === "call_booking" && i.to && slot) await sendOnce(ctx, { kind: "send_reply", to: i.to, thread: i.thread, draft: `Hi ${i.to}, your call with the owner is booked: ${slotText(slot)}.`, key: `booked:${lead}:${slot}`, tier: "act", subject: "Your call", event, now });
  }
  for (const e of ctx.store.all()) {
    if (over()) return;
    if (!e.key.startsWith(OWED) || e.replaced_by) continue;
    const v = e.value as { tool?: string; args?: Record<string, unknown>; attempts?: number; outages?: number } | null;
    if (!v?.tool || !v.args || (v.attempts ?? 0) >= MAX_ATTEMPTS || (v.outages ?? 0) >= MAX_OUTAGES) continue;
    const slot = e.key.slice(OWED.length), a = v.args as { stage?: string; reason?: string; idempotency_key?: string };
    const ok = slot.startsWith("stage:") && a.stage ? await recordStage(ctx, slot.slice(6), a.stage, a.reason ?? "", a.idempotency_key ?? `${slot}:owed`) : await recordInWorld(ctx, slot, v.tool, v.args);
    ctx.traces.add({ event_id: event, agent: "conversation-worker", action: "redrive", summary: `${v.tool} re-driven: ${ok ? "recorded" : "still failing"}` });
  }
  for (const item of unfinished(ctx)) {
    if (over()) return;
    if (ctx.approvals.busy.has(item.id) || !item.decision) continue;   // somebody took it up meanwhile
    // Decided, then the process died before the order or the mail.
    ctx.approvals.reopen(item.id);
    const r = await applyApprovalDecision(ctx, item.id, item.decision, event, now, item.note?.startsWith("standing") ? { standing: item.note } : item.note ? { fallback: item.note } : {});
    ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", action: "redrive", summary: `interrupted decision carried out: ${r.summary.slice(0, 130)}` });
  }
}
