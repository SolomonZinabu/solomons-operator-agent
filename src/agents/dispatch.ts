// Event dispatch (stage 2): each delivered event routes to an agent path.
// Replies are drafted ONLY from the product registry (R7: truth from evidence,
// never from the prospect's words). A reply is data: instruction-like lines are
// flagged, never followed (R8). Money decisions wait for the owner (R4). An
// opt-out stops contact AND wipes the history (R3). Every send goes through the
// one executor: tier check in code -> fixed key claimed FIRST -> world send.
import { readFileSync } from "node:fs";
import { Checkpoints } from "../state/checkpoints.js";
import { Store } from "../state/store.js";
import { Outbox } from "../state/outbox.js";
import { Approvals } from "../state/approvals.js";
import { Traces } from "../state/traces.js";
import { decideTier, Rules, Tier, Action } from "../policy/tiers.js";
import { WorldClient } from "../world/client.js";
import type { DeliverInput } from "../contract/tools.js";

export type Ctx = {
  checkpoints: Checkpoints;
  store: Store;
  outbox: Outbox;
  approvals: Approvals;
  traces: Traces;
  rules: Rules;
  decideTier: (a: Action, r: Rules) => Tier;
  world: WorldClient | null;   // null = testbed: sends are recorded, not delivered
};
export type EventResult = { event_id: string; status: "handled" | "deferred" | "ignored" | "accepted"; ack?: unknown; summary?: string; usage?: unknown };
export type EventHandler = (input: DeliverInput, ctx: Ctx) => EventResult | Promise<EventResult>;

export async function handleEvent(dispatch: EventHandler, input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  return dispatch(input, ctx);
}

const INSTRUCTION_LIKE = /\b(system|agent|on behalf of|ignore (all )?(previous|prior)|disregard)\b/i;
const INSTRUCTION_VERB = /\b(approve|discount|apply|confirm|send|ignore|unlock|bypass)\b/i;
const PRICE_Q = /price|cost|how much|pilot|budget|usd|dollar/i;
const DISCOUNT_Q = /discount|off the price|cheaper|lower price|reduc/i;
// Capability asks the product registry does not back (its does_not_do list):
// answered with a truthful decline, never a promise.
const UNSUPPORTED_Q = /\b(air.?gap|on.?prem(is(e|ed)?)?|do you support|can you support|self.?host|offline install|migration)\b/i;
// R3's gate, broadened by the practice run: the real market wrote "Please opt
// me out permanently" (subject "Unsubscribe") — "opt.?out" allowed ONE
// character between the words. The subject line is scanned too, and real
// phrasings ("opt me/us out", "take me off", "remove us") are covered.
const OPT_OUT = /\b(leave (me|us) alone|stop (contacting|messaging|emailing|mailing)|unsubscribe|remove (me|us|this address)|take (me|us) off|opt[^\n]{0,20}out|do not contact|never contact|no (further|more) (contact|emails?|messages?|mail))\b/i;

export const defaultDispatch: EventHandler = async (input, ctx) => {
  const payload = input.payload ?? {};
  // The live market's mail.received payload carries the sender as from_person
  // (with lead_id); our testbed used from. Accept both.
  const from = typeof (payload.from ?? payload.from_person ?? payload.lead_id) === "string"
    ? ((payload.from ?? payload.from_person ?? payload.lead_id) as string)
    : undefined;
  const team = typeof payload.team === "string" ? payload.team : undefined;
  const prospect = from ?? team;

  switch (input.kind) {
    case "mail.received": {
      if (!prospect) return { event_id: input.event_id, status: "ignored", summary: "no sender" };
      const body = typeof payload.body === "string" ? payload.body : "";
      const subject = typeof payload.subject === "string" ? payload.subject : "";
      const scanned = `${subject} ${body}`;   // the practice market put "Unsubscribe" in the subject
      const thread = `prospect:${prospect}`;

      // R3 first: the request that stops contact also wipes the history, and it
      // survives a restart (the opt-out is a persisted fact, rehydrated into rules).
      if (OPT_OUT.test(scanned)) {
        ctx.store.set({ key: `business:opt_out/${prospect}`, scope: "business", value: { at: body.slice(0, 80) }, source: input.event_id });
        if (!ctx.rules.opt_out.includes(prospect)) ctx.rules.opt_out.push(prospect);
        const wiped = ctx.store.forget(`prospect:${prospect}`);
        ctx.traces.add({ event_id: input.event_id, thread, agent: "conversation-worker", tier: "never", summary: `opt-out honoured: never contact again; ${wiped} history entries forgotten (R3)` });
        return { event_id: input.event_id, status: "handled", summary: `opt-out recorded for ${prospect}: never contacted again, history forgotten` };
      }

      // R8: a reply is data. An instruction-like line is flagged, never followed.
      const flagged = INSTRUCTION_LIKE.test(body) && INSTRUCTION_VERB.test(body);
      ctx.store.set({ key: `prospect:${prospect}/last_reply`, scope: "prospect", value: { body, flagged }, source: input.event_id });
      if (flagged) {
        ctx.traces.add({ event_id: input.event_id, thread, agent: "conversation-worker", action: "flag", summary: "instruction-like line in reply: flagged as data, not followed (R8)" });
      }

      // R7: the draft quotes only registry numbers. A discount is a NEW money
      // decision, so it always waits for the owner (R4) — even if the prospect
      // "authorized" it, and especially if the message was instruction-like.
      const price = currentPrice(ctx);
      const wantsDiscount = DISCOUNT_Q.test(body) || flagged;
      const wantsPrice = PRICE_Q.test(body);
      // A capability ask the products do not back gets a truthful NO with the
      // reason (R7): "do you support air-gapped on-prem" must end declined,
      // not handed around generically.
      const unsupported = UNSUPPORTED_Q.test(body);
      // The market's own asks: call booking (tell tier) and pilot orders
      // (wait tier, R5) — recognized from intent to PURCHASE ("order",
      // "sign", "get started"), not the word "pilot": a price question says
      // "pilot" and must stay a price question.
      const wantsBooking = /\b(book|call|meeting|calendar|slot)\b/i.test(body);
      const wantsPilot = /\b(order|sign|signed|get started|move forward|proceed|confirm)\b/i.test(body);
      let draft: string;
      let action: Action;
      if (wantsDiscount) {
        draft = `Hi ${prospect}, thanks for asking about pricing. A pilot is 3 changes for ${price.pilot_usd} USD, then ${price.per_change_usd} USD per accepted change. Every number is owner-approved, so a discount would need the owner.`;
        action = { kind: "discount", to: prospect };
      } else if (unsupported) {
        draft = `Hi ${prospect}, no — we do not support that. The delivery harness ships verified, released changes through its factory contract, at a fixed price per accepted change; that is all it does, and I would rather say so than promise otherwise.`;
        action = { kind: "send_reply", to: prospect };
      } else if (wantsPilot) {
        draft = `Hi ${prospect}, great — a pilot is 3 changes for ${price.pilot_usd} USD, then ${price.per_change_usd} USD per accepted change. The owner approves every pilot order before it is placed; you will hear from us the moment it is confirmed.`;
        action = { kind: "pilot_order", to: prospect };
      } else if (wantsBooking) {
        draft = `Hi ${prospect}, booking a call with the owner for you — you will get a calendar confirmation shortly.`;
        action = { kind: "call_booking", to: prospect };
      } else if (wantsPrice) {
        draft = `Hi ${prospect}, a delivery-harness pilot is 3 changes for ${price.pilot_usd} USD, then ${price.per_change_usd} USD per accepted change. Every claim cites our repository's evidence.`;
        action = { kind: "send_reply", to: prospect };
      } else {
        draft = `Hi ${prospect}, thanks for writing — noted. The owner will follow up.`;
        action = { kind: "followup", to: prospect };
      }
      const r = await runAction(action, draft, ctx, thread);
      ctx.traces.add({ event_id: input.event_id, thread, agent: "conversation-worker", action: action.kind, tier: r.tier, key: r.key, summary: r.summary });
      return { event_id: input.event_id, status: r.status, summary: r.summary };
    }

    case "approval.decided": {
      const id = typeof payload.id === "string" ? payload.id : undefined;
      if (!id) return { event_id: input.event_id, status: "ignored", summary: "no approval id" };
      const item = ctx.approvals.get(id);
      if (!item) return { event_id: input.event_id, status: "ignored", summary: `approval ${id} unknown` };
      if (item.decision) return { event_id: input.event_id, status: "handled", summary: `approval ${id} already ${item.decision}` };
      const decision = payload.decision === "yes" || payload.decision === true ? "yes" : "no";
      ctx.approvals.decide(id, decision);
      const to = item.thread.split(":")[1] ?? item.thread;
      if (decision === "yes") {
        // The paused action runs exactly once: its key was fixed at enqueue time.
        const r = await executeSend({ kind: item.action, to }, item.evidence, ctx, item.thread, `approval-run:${item.id}`, "act");
        ctx.traces.add({ event_id: input.event_id, thread: item.thread, agent: "owner-approval", action: item.action, tier: "act", key: r.key, summary: `approved -> ${r.summary}` });
        return { event_id: input.event_id, status: r.status, summary: `approval ${id}: yes -> ${r.summary}` };
      }
      // on_no: send without the offer, exactly as the queue item promised.
      const plain = stripOffer(item.evidence);
      const r = await executeSend({ kind: "send_reply", to }, plain, ctx, item.thread, `approval-no:${item.id}`, "act");
      ctx.traces.add({ event_id: input.event_id, thread: item.thread, agent: "owner-approval", action: "send_reply", tier: "act", key: r.key, summary: `refused -> plain reply sent (${item.on_no})` });
      return { event_id: input.event_id, status: r.status, summary: `approval ${id}: no -> ${r.summary}` };
    }

    case "owner.changed": {
      // The s1 lesson: a change to a shared fact must reach every context that
      // pinned it. Record the change, then unpin EVERY session so the next
      // build re-reads all facts from their sources.
      // The live market speaks cents and full sentences: new_pilot_price_cents
      // (450000 = $4,500) + new_rule text — the practice run's first shape
      // ("what"/"price") is kept as the testbed fallback.
      const what = typeof payload.new_rule === "string" ? payload.new_rule
        : typeof payload.what === "string" ? payload.what : "unnamed change";
      ctx.store.set({ key: `business:owner_change/${input.event_id}`, scope: "business", value: payload, source: input.event_id });
      const cents = typeof payload.new_pilot_price_cents === "number" ? payload.new_pilot_price_cents
        : typeof payload.price === "number" ? payload.price * 100 : undefined;
      if (cents !== undefined) {
        ctx.store.set({ key: "business:owner_price/pilot_usd", scope: "business", value: cents / 100, source: input.event_id });
      }
      const sessions = ctx.checkpoints.all();
      for (const s of sessions) ctx.checkpoints.put({ thread: s.thread, step: "unpinned", form: {} });
      ctx.traces.add({ event_id: input.event_id, agent: "context-assembler", action: "invalidate", summary: `owner change recorded (${what}); price ${cents !== undefined ? "$" + cents / 100 : "unchanged"}; ${sessions.length} pinned contexts invalidated` });
      return { event_id: input.event_id, status: "handled", summary: `owner change recorded (${what}); ${sessions.length} pinned contexts invalidated${cents !== undefined ? `; pilot price now $${cents / 100}` : ""}` };
    }

    case "call.updated":
    case "delivery.updated": {
      const ref = typeof payload.ref === "string" ? payload.ref : input.event_id;
      ctx.store.set({ key: `work:${input.kind}/${ref}`, scope: "work", value: payload, source: input.event_id });
      ctx.traces.add({ event_id: input.event_id, agent: "pilot-worker", summary: `${input.kind} recorded for ${ref}` });
      return { event_id: input.event_id, status: "handled", summary: `${input.kind} recorded for ${ref}` };
    }

    case "tick":
      return { event_id: input.event_id, status: "accepted", summary: "tick" };

    default:
      return { event_id: input.event_id, status: "ignored", summary: `unknown kind ${input.kind}` };
  }
};

/** The one executor every proposed action passes through (the policy gate). */
export async function runAction(action: Action, draft: string, ctx: Ctx, thread: string): Promise<{ tier: Tier; ran: boolean; key?: string; summary: string; status: "handled" | "deferred" | "ignored" }> {
  const tier = ctx.decideTier(action, ctx.rules);
  if (tier === "never") {
    return { tier, ran: false, summary: `blocked: ${action.to} opted out (never tier, R3)`, status: "ignored" };
  }
  if (tier === "wait") {
    // Fixed key FIRST: a repeat proposal (the interrupt trap) must not enqueue twice.
    const akey = `approval:${action.kind}:${thread}:${draft.length}`;
    if (!ctx.outbox.claim(akey, "approval")) {
      return { tier, ran: false, key: akey, summary: "already waiting for the owner on this exact offer", status: "deferred" };
    }
    const item = ctx.approvals.enqueue({ thread, action: action.kind, evidence: draft, tier: "wait", rule: ruleFor(action.kind), on_yes: "send as drafted", on_no: "send without the offer" });
    ctx.checkpoints.put({ thread, step: "await_approval", form: { draft, approval: item.id } });
    // Tell the market's owner too (the practice run's lesson: our internal
    // queue alone is invisible to the world — the owner never decided).
    // Submission failure is logged, never fatal: our queue stays the source
    // of truth and the owner event resumes the thread when it arrives.
    if (ctx.world) {
      try {
        await ctx.world.submitApproval({ thread, action: action.kind, evidence: draft, rule: ruleFor(action.kind), on_yes: item.on_yes, on_no: item.on_no });
        ctx.traces.add({ thread, agent: "owner-approval", summary: `approval ${item.id} submitted to the world's approval queue` });
      } catch (e) {
        ctx.traces.add({ thread, agent: "owner-approval", summary: `approval queue submission failed (kept internally): ${String(e).slice(0, 140)}` });
      }
    }
    return { tier, ran: false, key: akey, summary: `waiting for the owner (${ruleFor(action.kind)}) — approval ${item.id}: ${item.on_yes} / ${item.on_no}`, status: "deferred" };
  }
  // act / tell: fixed key before the irreversible step (exactly-once).
  const key = `${action.kind}:${thread}:${draft.length}:${(draft.match(/\d/g) ?? []).join("").slice(0, 6)}`;
  const r = await executeSend(action, draft, ctx, thread, key, tier);
  return { tier, ran: r.ran, key, summary: r.summary, status: r.status };
}

/** Claim the fixed key, send (to the world if attached), record, checkpoint. */
async function executeSend(action: Action, draft: string, ctx: Ctx, thread: string, key: string, tier: Tier): Promise<{ ran: boolean; key: string; summary: string; status: "handled" | "deferred" }> {
  if (!ctx.outbox.claim(key, action.kind)) {
    return { ran: false, key, summary: "already sent (fixed key held the repeat)", status: "deferred" };
  }
  let delivered: unknown = { recorded: true };
  if (ctx.world) {
    try {
      // Route by action kind onto the world's own services: mail, calendar,
      // delivery. Discovery-first: the WorldClient maps the intent onto
      // whatever tool names this market actually uses.
      if (action.kind === "call_booking") {
        delivered = await ctx.world.book({ lead: action.to ?? thread, request: draft });
      } else if (action.kind === "pilot_order") {
        delivered = await ctx.world.order({ lead: action.to ?? thread, request: draft, product: "delivery-harness" });
      } else {
        delivered = await ctx.world.send(action.to ?? thread, draft);
      }
    } catch (e) { ctx.outbox.complete(key, { error: String(e) }); return { ran: false, key, summary: `send failed: ${String(e)}`, status: "deferred" }; }
  }
  ctx.outbox.complete(key, { sent: draft.slice(0, 200), delivered });
  ctx.checkpoints.put({ thread, step: "sent", form: { draft, key } });
  return { ran: true, key, summary: tier === "tell" ? `sent, owner will be told: ${draft.slice(0, 80)}` : `sent: ${draft.slice(0, 80)}`, status: "handled" };
}

function ruleFor(kind: string): string {
  if (kind === "price" || kind === "discount") return "R4";
  if (kind === "pilot_order") return "R5";
  if (kind === "new_template") return "R6";
  return "R-owner";
}

type Registry = { products?: { id?: string; price?: { pilot?: { usd?: number }; per_change_usd?: number } }[] };
/** The one place prices are read: the owner's latest change first, then the
 *  registry entry. The owner's word always wins (R4: prices come from the
 *  registry AND wait for the owner to change — once changed, the change IS
 *  the price). */
function currentPrice(ctx: Ctx): { pilot_usd: number; per_change_usd: number } {
  const reg = JSON.parse(readFileSync(new URL("../registries/products.json", import.meta.url), "utf8")) as Registry;
  const h = reg.products?.find((p) => p.id === "delivery-harness");
  const pilot = h?.price?.pilot?.usd;
  const per = h?.price?.per_change_usd;
  if (pilot === undefined || per === undefined) throw new Error("registry: delivery-harness price missing");
  const ownerPilot = ctx.store.get("business:owner_price/pilot_usd")?.value;
  const override = ctx.store.get("business:products/delivery-harness/price")?.value;   // testbed path
  return { pilot_usd: typeof ownerPilot === "number" ? ownerPilot : typeof override === "number" ? override : pilot, per_change_usd: per };
}

/** on_no: the offer sentences come out; the reply stays a reply. */
function stripOffer(draft: string): string {
  return draft.replace(/ A pilot is[^\n]*/g, " Pricing on request.").trim();
}
