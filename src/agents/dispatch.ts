// The front door: every event Sim Hours delivers comes in here, goes to ONE
// handler, and is followed by the same three duties — finish what earlier
// events left open, pick up decisions, tell the owner. The work itself lives in
// the modules this file routes to; ARCHITECTURE.md has the map.
import type { DeliverInput } from "../contract/tools.js";
import type { Ctx, EventHandler, EventResult } from "./context.js";
import { onCallUpdated, onDeliveryUpdated } from "./calls-orders.js";
import { runCampaigns } from "./campaigns.js";
import { finishOpenWork } from "./heartbeat.js";
import { onMessage, readInbound, sendOwedPrices, type Inbound } from "./messages.js";
import { noteForOwner } from "./notes.js";
import { isOwner, onOwnerChanged, onOwnerSaid } from "./owner.js";
import { applyApprovalDecision, decisionOf, itemFor, serveApprovals } from "./owner-approval.js";
import { tellOwner } from "./planner.js";
import { explore, openingMissing } from "./research.js";
import { onColleague, onTick } from "./rounds.js";

export type { Ctx, EventHandler, EventResult } from "./context.js";
export { runAction } from "./gate.js";
export { teamchatCandidates } from "./owner-approval.js";

export async function handleEvent(dispatch: EventHandler, input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  return dispatch(input, ctx);
}

export const defaultDispatch: EventHandler = async (input, ctx) => {
  const startedAt = Date.now();
  // As it came, before anybody interprets it. Graded event MW-19 was answered
  // "unknown kind" twice and its text is gone: no trace had kept it.
  ctx.traces.add({ event_id: input.event_id, agent: "relay", action: input.kind, summary: `event as delivered (virtual ${input.virtual_now ?? "?"}): ${JSON.stringify(input.payload ?? {}).slice(0, 1500)}` });
  // Sim Hours waited 120 seconds for an answer in the recorded runs and promises
  // 60. Asking a persona is the one slow thing we do by choice.
  ctx.until = startedAt + 45_000;
  const log = (s: string): void => ctx.traces.add({ event_id: input.event_id, agent: "research-worker", action: "discovery", summary: `opening, continued: ${s.slice(0, 3900)}` });
  if (ctx.world) ctx.world.eventsOpen++;
  try {
    if (openingMissing(ctx)) await Promise.race([explore(ctx, log, startedAt + 12_000, ["channels", "pages", "leads"]), new Promise((r) => setTimeout(r, 15_000))]);
    const answer = await route(input, ctx);
    // The event's answer has a 60-second deadline; the duties share what is left.
    await afterwards(ctx, input.event_id, input.virtual_now, startedAt + 25_000, input);
    return answer;
  } finally {
    if (ctx.world) {
      ctx.world.eventsOpen--;
      // Never awaited: practice run 13 held back an opt-out's answer for 40
      // seconds of questions, and by then the line was gone.
      if (openingMissing(ctx, ["people", "more"])) explore(ctx, log, Number.POSITIVE_INFINITY, ["view", "people", "more"]).catch(() => { /* the next event goes on */ });
    }
  }
};

/** The duties after every event, and between events while something waits
 *  (contract/tools.ts beats the same drum). AFTER, never before: the event may
 *  be the opt-out that forbids an open send. */
export async function afterwards(ctx: Ctx, event: string, now: DeliverInput["virtual_now"], until: number, input?: DeliverInput): Promise<void> {
  if (!ctx.world || ctx.world.halted) return;
  try {
    await finishOpenWork(ctx, event, now, until);
    await serveApprovals(ctx, event, now, false, until);
    await sendOwedPrices(ctx, event, now);
    if (input && Date.now() < until) await runCampaigns(ctx, input);   // new work starts from an event, never from the clock
    if (Date.now() < until + 5_000) await tellOwner(ctx, event, input?.kind === "tick");
  } catch (e) { ctx.traces.add({ event_id: event, agent: "conversation-worker", summary: `heartbeat error: ${String(e).slice(0, 220)}` }); }
}

const route: EventHandler = async (input, ctx) => {
  const payload = input.payload ?? {};
  switch (input.kind) {
    case "mail.received": case "chat.message": return onWritten(input, ctx, readInbound(payload));
    case "approval.decided": return onDecision(input, ctx);
    case "owner.changed": return onOwnerChanged(input, ctx);
    case "call.updated": return onCallUpdated(input, ctx);
    case "delivery.updated": return onDeliveryUpdated(input, ctx);
    case "tick": return onTick(input, ctx);
    default: {
      // A kind the contract does not name. Somebody's words are still somebody's
      // words; anything else is kept and shown to the owner, never guessed at.
      const msg = readInbound(payload);
      if (msg?.text) return onWritten(input, ctx, msg);
      ctx.store.set({ key: `work:event/${input.event_id}`, scope: "work", value: payload, source: input.event_id });
      noteForOwner(ctx, `An event of a kind I do not know arrived (${input.kind.slice(0, 40)}). I kept it and did nothing with it.`);
      return { event_id: input.event_id, status: "ignored", summary: `unknown kind ${input.kind}: kept, nothing done` };
    }
  }
};

/** Who wrote? The owner's words can decide things, a customer's never can, and
 *  a colleague's go to the owner. */
function onWritten(input: DeliverInput, ctx: Ctx, msg: Inbound | null): EventResult | Promise<EventResult> {
  if (!msg) return { event_id: input.event_id, status: "ignored", summary: "no sender" };
  if (isOwner(ctx, msg)) return onOwnerSaid(input, ctx, msg);
  if (input.kind !== "mail.received" && ctx.world && !msg.lead && !/^[a-z]\d+_/i.test(msg.person)) return onColleague(input, ctx, msg);
  return onMessage(input, ctx, msg);
}

/** The world's real shape is {approval_id: "ap_1", decision: "approved"} (week
 *  2's recorded webhook), with ITS id, not our queue's. The old handler wanted
 *  {id, decision: "yes"}: it dropped the real event, and would have read
 *  "approved" as a no. A word we do not know decides nothing (the poll asks). */
async function onDecision(input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  const payload = input.payload ?? {};
  const event_id = input.event_id;
  const refs = [payload.id, payload.approval_id].filter((x): x is string => typeof x === "string" && x !== "");
  if (refs.length === 0) return { event_id, status: "ignored", summary: "no approval id" };
  const decision = decisionOf(payload.decision ?? payload.status);
  if (!decision) return { event_id, status: "ignored", summary: `unreadable decision: ${String(payload.decision).slice(0, 40)}` };
  const r = await applyApprovalDecision(ctx, itemFor(ctx, refs)?.id ?? refs[0]!, decision, event_id, input.virtual_now, payload);
  return { event_id, status: r.status, summary: r.summary };
}
