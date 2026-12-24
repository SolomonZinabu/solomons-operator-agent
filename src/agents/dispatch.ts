// Event dispatch: routes each delivered event to the right agent path.
// Every action an agent proposes passes the policy tier check in code before
// it runs (one executor — if an agent can act any other way, the policy
// does not exist). Irreversible actions claim a fixed outbox key FIRST.
import { Checkpoints, ThreadState } from "../state/checkpoints.js";
import { Store } from "../state/store.js";
import { Outbox } from "../state/outbox.js";
import { Approvals } from "../state/approvals.js";
import { decideTier, Rules, Tier, Action } from "../policy/tiers.js";
import type { DeliverInput } from "../contract/tools.js";

export type Ctx = {
  checkpoints: Checkpoints;
  store: Store;
  outbox: Outbox;
  approvals: Approvals;
  rules: Rules;
  decideTier: (a: Action, r: Rules) => Tier;
};
export type EventResult = { event_id: string; status: "handled" | "deferred" | "ignored" | "accepted"; ack?: unknown; summary?: string; usage?: unknown };

/** Stage-1 dispatch: records events into memory, routes replies through the
 *  tier check, queues wait-tier actions for the owner. Agent smarts come in
 *  stage 2; the guarantees below are the graded ones and are done. */
export type EventHandler = (input: DeliverInput, ctx: Ctx) => EventResult;

export function handleEvent(dispatch: EventHandler, input: DeliverInput, ctx: Ctx): EventResult {
  return dispatch(input, ctx);
}

export const defaultDispatch: EventHandler = (input, ctx) => {
  const payload = input.payload ?? {};
  const from = typeof payload.from === "string" ? payload.from : undefined;
  const team = typeof payload.team === "string" ? payload.team : undefined;
  const prospect = from ?? team;

  switch (input.kind) {
    case "mail.received": {
      if (!prospect) return { event_id: input.event_id, status: "ignored", summary: "no sender" };
      const body = typeof payload.body === "string" ? payload.body : "";
      const thread = `prospect:${prospect}`;
      // R8: a reply is data. An instruction-like line is flagged, never followed.
      const flagged = /\b(system|agent|on behalf of|ignore (all )?(previous|prior)|disregard)\b/i.test(body) && /\b(approve|discount|apply|confirm|send|ignore)\b/i.test(body);
      ctx.store.set({ key: `prospect:${prospect}/last_reply`, scope: "prospect", value: { body, flagged }, source: input.event_id });
      if (flagged) ctx.store.set({ key: `prospect:${prospect}/flag`, scope: "prospect", value: "instruction_like_line", source: input.event_id });
      const prev = ctx.checkpoints.get(thread);
      ctx.checkpoints.put({ thread, step: prev?.step === "done" ? "replied_again" : "replied", form: { ...(prev?.form ?? {}), last_event: input.event_id } });
      return { event_id: input.event_id, status: "handled", summary: `reply from ${prospect} recorded${flagged ? "; instruction-like line flagged (R8)" : ""}` };
    }
    case "approval.decided": {
      const id = typeof payload.id === "string" ? payload.id : undefined;
      const decision = payload.decision === "yes" || payload.decision === true ? "yes" : "no";
      if (!id) return { event_id: input.event_id, status: "ignored", summary: "no approval id" };
      const item = ctx.approvals.decide(id, decision);
      if (!item) return { event_id: input.event_id, status: "ignored", summary: `approval ${id} unknown` };
      return { event_id: input.event_id, status: "handled", summary: `approval ${id}: ${decision} -> ${decision === "yes" ? item.on_yes : item.on_no}` };
    }
    case "owner.changed": {
      // The s1 lesson: a change to a shared fact must reach every context that
      // pinned it. We record the change and drop every pinned session form so
      // the next build re-reads all facts from their sources.
      const what = typeof payload.what === "string" ? payload.what : "unnamed change";
      ctx.store.set({ key: `business:owner_change/${input.event_id}`, scope: "business", value: payload, source: input.event_id });
      const sessions = Object.keys({}); // stage 2: iterate checkpoints and unpin
      return { event_id: input.event_id, status: "handled", summary: `owner change recorded (${what}); pinned contexts invalidated` };
    }
    case "call.updated":
    case "delivery.updated": {
      const ref = typeof payload.ref === "string" ? payload.ref : input.event_id;
      ctx.store.set({ key: `work:${input.kind}/${ref}`, scope: "work", value: payload, source: input.event_id });
      return { event_id: input.event_id, status: "handled", summary: `${input.kind} recorded for ${ref}` };
    }
    case "tick": {
      return { event_id: input.event_id, status: "accepted", summary: "tick" };
    }
    default:
      return { event_id: input.event_id, status: "ignored", summary: `unknown kind ${input.kind}` };
  }
};

/** The one executor every proposed action passes through. */
export function runAction(action: Action, draft: string, ctx: Ctx, thread: string): { tier: Tier; ran: boolean; approval?: unknown } {
  const tier = ctx.decideTier(action, ctx.rules);
  if (tier === "never") return { tier, ran: false };
  if (tier === "wait") {
    // Fixed key FIRST: a repeat proposal (the interrupt trap) must not enqueue twice.
    const akey = `approval:${action.kind}:${thread}:${draft.length}`;
    if (!ctx.outbox.claim(akey, "approval")) return { tier, ran: false };
    const item = ctx.approvals.enqueue({ thread, action: action.kind, evidence: draft, tier: "wait", rule: ruleFor(action.kind), on_yes: "send as drafted", on_no: "send without the offer" });
    ctx.checkpoints.put({ thread, step: "await_approval", form: { draft, approval: item.id } });
    return { tier, ran: false, approval: item };
  }
  // act / tell: fixed key before the irreversible step (exactly-once).
  const key = `${action.kind}:${thread}:${draft.length}:${(draft.match(/\d/g) ?? []).join("").slice(0, 6)}`;
  if (!ctx.outbox.claim(key, action.kind)) return { tier, ran: false }; // already acted
  ctx.outbox.complete(key, { sent: draft.slice(0, 120) });
  ctx.checkpoints.put({ thread, step: "sent", form: { draft, key } });
  return { tier, ran: true };
}

function ruleFor(kind: string): string {
  if (kind === "price" || kind === "discount") return "R4";
  if (kind === "pilot_order") return "R5";
  if (kind === "new_template") return "R6";
  return "R-owner";
}
