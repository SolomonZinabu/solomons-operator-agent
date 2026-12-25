// The policy gate: every action an agent proposes passes here, and gets one
// answer in code before anything runs — may this agent propose it, may we do it
// at all, does it wait for the owner? If an agent could act any other way, the
// policy would not exist.
import type { Action, Tier } from "../policy/tiers.js";
import type { SendIntent } from "../state/outbox.js";
import { outreachHold } from "../policy/outreach.js";
import { fact, leadIdOf, leadsOf, personOf, sizeRule, virtualDay, virtualMs, type Ctx, type When } from "./context.js";
import { sendOnce, type Sent } from "./executor.js";
import { noteForOwner } from "./notes.js";
import { askFirst } from "./owner-approval.js";
import { proposerOf } from "./roster.js";

const OUTREACH = new Set(["followup", "first_contact"]);
export type Gated = Omit<Sent, "key"> & { tier: Tier; key?: string; agent: string };

/** Who may do this, and how freely? For actions with an execution of their own
 *  (an order): the same roster, the same rules. */
export function tierOf(action: Action, ctx: Ctx): { agent: string; tier: Tier } {
  const agent = proposerOf(action.kind);
  return agent ? { agent, tier: ctx.decideTier(action, ctx.rules) } : { agent: "none", tier: "never" };
}

export async function runAction(action: Action, draft: string, ctx: Ctx, thread: string, subject = "Re: your message", more: { refusal?: string; event?: string; now?: When; key?: string; post?: SendIntent["post"]; not_before?: number | undefined } = {}): Promise<Gated> {
  const agent = proposerOf(action.kind);
  if (!agent) return { tier: "never", agent: "none", ran: false, summary: `blocked: no agent may propose "${action.kind}" (agents.json)`, status: "ignored" };
  const tier = ctx.decideTier(action, ctx.rules);
  if (tier === "never") return { tier, agent, ran: false, summary: `blocked: ${action.to} opted out (never tier, R3)`, status: "ignored" };
  if (action.kind === "publish_post" && (fact<number>(ctx, `work:spend/${virtualDay(ctx, more.now) ?? "run"}`) ?? 0) > (ctx.rules.limits?.daily_spend_usd ?? 20) * 100) {
    noteForOwner(ctx, "I paused what I start on my own (R10): today's spending limit is reached.", true);
    return { tier: "wait", agent, ran: false, summary: "held by R10: the day's spending limit is reached", status: "ignored" };
  }
  if (OUTREACH.has(action.kind)) {
    const hold = await holdOutreach(ctx, action.to ?? personOf(thread), thread, more.now);
    // R10 pauses AND tells: a silent stop would look like a quiet market.
    if (hold?.rule === "R10") noteForOwner(ctx, `I paused what I start on my own (R10): ${hold.why}.`, true);
    if (hold) return { tier: "wait", agent, ran: false, summary: `held by ${hold.rule}: ${hold.why}`, status: "ignored" };
  }
  if (tier === "wait") {
    // A repeat proposal (the interrupt trap) must not enqueue twice. The key is in
    // the item itself: claimed first and enqueued second, a crash in between
    // left a claimed key, no item, and an order that waited for nobody.
    const akey = `approval:${action.kind}:${thread}:${draft.length}`;
    if (ctx.approvals.all().some((a) => a.key === akey && a.decision !== "no")) return { tier, agent, ran: false, key: akey, summary: "already waiting for the owner on this exact offer", status: "deferred" };
    const item = ctx.approvals.enqueue({ key: akey, thread, action: action.kind, evidence: draft, tier: "wait", rule: ruleFor(action.kind), on_yes: action.kind === "pilot_order" ? "place the order, then send the confirmation as drafted" : "send as drafted", on_no: action.kind === "pilot_order" ? "no order; tell the customer it was not approved" : "send the refusal, without the offer", ...(more.refusal ? { refusal: more.refusal } : {}) });
    ctx.checkpoints.put({ thread, step: "await_approval", form: { draft, approval: item.id } });
    // Our queue is the source of truth; the market's approver is asked through
    // its own service, and a failure there is logged, never fatal.
    if (ctx.world) await askFirst(ctx, item);
    return { tier, agent, ran: false, key: akey, summary: `waiting for the owner (${item.rule}) — approval ${item.id}: ${item.on_yes} / ${item.on_no}`, status: "deferred" };
  }
  // act / tell: the content makes the key, so the same words to the same
  // person go out once, whichever event proposes them. A campaign names its own:
  // one first contact per team, one post per turn, whatever the words.
  let key = more.key ?? `${action.kind}:${thread}:${draft.length}:${(draft.match(/\d/g) ?? []).join("").slice(0, 6)}`;
  // The same question weeks later deserves its answer again; the same mail twice
  // in a day does not.
  const sentAt = virtualMs(ctx.outbox.get(key)?.intent?.now), t = virtualMs(more.now);
  if (!more.key && action.kind === "send_reply" && ctx.outbox.done(key) && sentAt !== undefined && t !== undefined && t - sentAt >= 2 * 86_400_000) key = `${key}:d${virtualDay(ctx, more.now) ?? "later"}`;
  const r = await sendOnce(ctx, { kind: action.kind, to: action.to, post: more.post, not_before: more.not_before, thread, draft, key, tier, subject, event: more.event, now: more.now });
  return { ...r, tier, agent };
}

/** R1, R2, R10 and the owner's size rule, for anything we start ourselves. */
async function holdOutreach(ctx: Ctx, person: string, thread: string, now: When): Promise<{ rule: string; why: string } | null> {
  const lead = leadIdOf(ctx, thread);
  const last = fact<{ ms: number | null }>(ctx, `work:followup/${person}`);
  const t = virtualMs(now);
  return outreachHold({
    knownTeam: !ctx.world || fact(ctx, `${thread}/last_reply`) !== undefined || leadsOf(ctx).some((l) => l.id === lead),
    size: (await sizeRule(ctx, lead)).verdict,
    followedUp: last !== undefined,
    daysSinceLast: last?.ms != null && t !== undefined ? Math.floor((t - last.ms) / 86_400_000) : undefined,
    spentTodayCents: fact<number>(ctx, `work:spend/${virtualDay(ctx, now) ?? "run"}`) ?? 0,
  }, ctx.rules.limits);
}

function ruleFor(kind: string): string {
  if (kind === "price" || kind === "discount") return "R4";
  if (kind === "pilot_order") return "R5";
  if (kind === "new_template") return "R6";
  return "R-owner";
}
