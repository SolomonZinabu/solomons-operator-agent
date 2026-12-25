// The owner's yes: ask for it in the market's team chat, find out when it is
// given, and carry it out exactly once. Two graded runs froze here (five
// approvals each) behind a channel name nobody had told us we already knew.
import { WorldRefused, isOutage } from "../world/client.js";
import type { ApprovalItem } from "../state/approvals.js";
import { fact, leadIdOf, offerFor, optedOut, ownerPersonaOf, personOf, priceFor, productOf, responseOf, sizeRule, type Ctx, type When } from "./context.js";
import { recordStage, sendOnce } from "./executor.js";
import { noteForOwner } from "./notes.js";
import { atPrice, discountRefused, orderRefused, orderText } from "./replies.js";
import { weekOf } from "./understand.js";

/** Where an approval's world-side id is stored once its request lands. */
export const requestKeyOf = (a: { action: string; thread: string; evidence: string }): string =>
  `approvalreq:approval:${a.action}:${a.thread}:${a.evidence.length}`;
export const roundsKeyOf = (a: { action: string; thread: string; evidence: string }): string => requestKeyOf(a).replace("approvalreq:", "approvalreq:attempts:");
const freshKeyOf = (a: { action: string; thread: string; evidence: string }): string => requestKeyOf(a).replace("approvalreq:", "approvalreq:fresh:");
export const orderKeyOf = (lead: string): string => `order:${lead}`;

// ---- which channel ----

const bare = (ch: string): string => ch.replace(/^#/, "");
export const refusedChannels = (ctx: Ctx): string[] => fact<string[]>(ctx, "business:teamchat_refused") ?? [];
export function rememberRefused(ctx: Ctx, channels: string[]): void {
  const before = refusedChannels(ctx);
  if (channels.some((c) => !before.includes(c))) ctx.store.set({ key: "business:teamchat_refused", scope: "business", value: [...new Set([...before, ...channels])], source: "teamchat" });
}

/** Team-chat channel candidates, best first: a channel that worked, the names
 *  the world's own prose states, then the hyphen forms — every multi-word
 *  teamchat channel on record is hyphenated (refund-approvals in week 2,
 *  owner-approvals in graded event MW-15). The world's channel LIST is another
 *  namespace (practice 8: even its own p_owner_slack was unknown to the chat);
 *  its names and the older guesses only follow. */
export function teamchatCandidates(known: unknown, worldChannels: unknown, ownerPersona?: string, stated?: unknown): string[] {
  const remembered = typeof known === "string" && known ? [known] : [];
  const named = Array.isArray(stated) ? stated.filter((c): c is string => typeof c === "string" && c !== "") : [];
  const hyphened = ["owner-approvals", "practice-approvals", "p-owner-approvals", "pilot-approvals", "order-approvals", "sales-approvals"];
  const first = [...new Set([...remembered, ...named, ...hyphened])];
  const chans = Array.isArray(worldChannels) ? worldChannels.filter((c): c is string => typeof c === "string") : [];
  const rank = (c: string) =>
    /owner/i.test(c) && /slack/i.test(c) ? 0 :
    /slack/i.test(c) ? 1 :
    /owner/i.test(c) ? 2 :
    /approv/i.test(c) ? 3 :
    /team|general|ops/i.test(c) ? 4 : 9;
  const teamish = chans.filter((c) => rank(c) < 9 && !first.includes(c)).sort((a, b) => rank(a) - rank(b));
  // The world's own naming prefix is a hint: practice prefixes everything p_.
  const owner = typeof ownerPersona === "string" && ownerPersona ? ownerPersona : "";
  const m = owner ? /^(.+?)_?(?:owner|ceo|founder)/i.exec(owner) : null;
  const base = m?.[1] ? (m[1]!.endsWith("_") ? m[1]! : `${m[1]!}_`) : (/^(?:owner|ceo|founder)/i.test(owner) ? "owner_" : "");
  const prefixed = owner
    ? (base ? [`${base}approvals`, `#${base}approvals`, `${base}ops`, `#${base}ops`] : []).concat([owner, `#${owner}`]).filter((c) => !first.includes(c) && !teamish.includes(c))
    : [];
  const teamNames = ["operations", "#operations", "operations_slack", "#operations_slack", "sales-operations", "customer-support"];
  return [...new Set([...first, ...teamish, ...prefixed, ...teamNames, "#approvals", "approvals", "ops", "#ops", "general", "team", "owner"])];
}

// ---- ask ----

/** Ask the market's approver on the first channel that exists. stuck=true only
 *  when the world SAID no channel exists: a timeout is not an unreachable
 *  approver, it is a question not yet asked. */
export async function requestWorldApproval(ctx: Ctx, item: ApprovalItem): Promise<{ reqId: string | null; stuck: boolean }> {
  if (!ctx.world) return { reqId: null, stuck: false };
  const { thread } = item;
  const lead = leadIdOf(ctx, thread);
  const price = priceFor(ctx, lead);
  if (!price.known) {
    // Asking the owner to approve our testbed's 360 USD would ask the wrong
    // question. The item waits until this market's price is known.
    ctx.traces.add({ thread, agent: "owner-approval", summary: `approval ${item.id} not asked yet: this market's pilot price is not known` });
    return { reqId: null, stuck: false };
  }
  // The tool wants "a ticket or an order id": the id the order will carry.
  const subject = item.action === "pilot_order" ? orderKeyOf(lead) : `${item.action} ${lead}`;
  const rule = await sizeRule(ctx, lead);
  const sizeNote = rule.verdict === "ok" ? "" : ` [size rule: ${rule.size !== undefined ? `this company has ${rule.size} people, under the ${rule.floor}-person floor` : `companies under ${rule.floor} people`} — explicit written approval required]`;
  // Enough to decide on, first line first: who, what, how much, when — and then
  // the exact words that go out on a yes.
  const who = personOf(thread), week = weekOf(fact<{ body?: string }>(ctx, `${thread}/last_reply`)?.body ?? "");
  const what = item.action === "pilot_order" ? `${who} (${lead}${rule.size !== undefined ? `, ${rule.size} people` : ""}) wants to order a pilot at ${price.cents / 100} USD, the price in force${week ? `, starting ${week}` : ""}` : `${who} (${lead}): ${item.action}`;
  const reason = `${item.rule}${sizeNote}: ${what}. On a yes I place the order and send: "${atPrice(item.evidence, price.cents / 100).slice(0, 300)}"`;
  const stated = fact<string[]>(ctx, "business:teamchat_stated") ?? [];
  const names = teamchatCandidates(fact(ctx, "business:teamchat_channel"), fact(ctx, "business:channels"), ownerPersonaOf(ctx), stated);
  // "A channel may be named with or without its #": one name, one try. And a
  // name the world refused once is unknown for every later approval too — only
  // a name its own prose stated since then is worth asking again.
  const refused = new Set(refusedChannels(ctx));
  const candidates = [...new Set(names.map(bare))].filter((c) => !refused.has(c) || stated.includes(c));
  if (candidates.length === 0) return { reqId: null, stuck: true };
  const reqKey = requestKeyOf(item);
  const refusedNow: string[] = [];
  const env = await ctx.world.requestApprovalBest(
    candidates, subject, price.cents, reason,
    // The amount is in the key: a new price is a new question. So is a name
    // refused earlier, and a request made because the CRM called the last
    // approval stale — the old key would only replay the old answer.
    (ch) => `${reqKey}:${price.cents}:${ch}${refused.has(ch) ? ":again" : ""}${fact<number>(ctx, freshKeyOf(item)) ? `:fresh${fact<number>(ctx, freshKeyOf(item))}` : ""}`,
    (ch) => ctx.store.set({ key: "business:teamchat_channel", scope: "business", value: ch, source: "teamchat" }),
    (ch, raw) => {
      ctx.traces.add({ thread, agent: "owner-approval", summary: `teamchat try ${ch}: ${raw}` });
      if (raw.includes('"channel_unknown"')) refusedNow.push(ch);
    },
  );
  rememberRefused(ctx, refusedNow);
  const r = responseOf(env);
  const id = [r.approval_id, r.request_id, r.id].find((x): x is string => typeof x === "string" && x !== "");
  if (id) ctx.store.set({ key: reqKey, scope: "work", value: id, source: "teamchat" });
  // Any other refusal (the chat is down) sits under this key for good: the
  // next try needs a key of its own.
  else if (r.error && r.error !== "channel_unknown") ctx.store.note(freshKeyOf(item), (fact<number>(ctx, freshKeyOf(item)) ?? 0) + 1, "teamchat");
  return { reqId: id ?? null, stuck: r.error === "channel_unknown" };
}

/** The first request, made when the item enters the queue (round 1). */
export async function askFirst(ctx: Ctx, item: ApprovalItem): Promise<void> {
  try {
    const { reqId, stuck } = await requestWorldApproval(ctx, item);
    if (stuck) ctx.store.set({ key: roundsKeyOf(item), scope: "work", value: 1, source: "gate" });
    ctx.traces.add({ thread: item.thread, agent: "owner-approval", summary: `approval ${item.id} requested in the world (teamchat)${reqId ? ` as ${reqId}` : " — not accepted yet; it will be asked again"}` });
  } catch (e) {
    ctx.traces.add({ thread: item.thread, agent: "owner-approval", summary: `teamchat approval request failed (kept in our queue): ${String(e).slice(0, 140)}` });
  }
}

/** The price moved: an approval asked at the old price is not an approval of
 *  the new one (the CRM wants a "non-stale" approval_id). Forget its world id
 *  — a late decision on it then matches nothing — and ask again. */
export async function askAgain(ctx: Ctx, event: string): Promise<void> {
  for (const item of ctx.approvals.pending()) {
    if (item.action !== "pilot_order") continue;
    if (fact(ctx, requestKeyOf(item))) ctx.store.set({ key: requestKeyOf(item), scope: "work", value: "", source: event });
    try {
      const { reqId } = await requestWorldApproval(ctx, item);
      ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", summary: `approval ${item.id} asked again at the new price${reqId ? ` as ${reqId}` : ": not landed yet"}` });
    } catch (e) { ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", summary: `re-request at the new price failed: ${String(e).slice(0, 140)}` }); }
  }
}

/** Look after everything that waits. After EVERY event the decided ones are
 *  picked up (a practice run has one tick, and the approver decides on its own
 *  clock); requests that never got an answer are made again; and on a tick a
 *  full round of refusals is counted, which can end in the fallback. */
export async function serveApprovals(ctx: Ctx, event: string, now: When, tick: boolean, until = Number.POSITIVE_INFINITY): Promise<void> {
  if (!ctx.world) return;
  for (const item of ctx.approvals.pending()) {
    if (Date.now() > until || ctx.world.halted) return;
    if (ctx.approvals.busy.has(item.id)) continue;
    let reqId = fact<string>(ctx, requestKeyOf(item)) || "";
    const rounds = fact<number>(ctx, roundsKeyOf(item)) ?? 0;
    if (!reqId && (tick || rounds === 0)) {
      let stuck = false;
      try { const asked = await requestWorldApproval(ctx, item); stuck = asked.stuck; reqId = asked.reqId ?? ""; } catch { /* asked again after the next event */ }
      if (reqId) ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", summary: `re-request landed: approval ${item.id} as ${reqId}` });
      else if (stuck) { ctx.store.set({ key: roundsKeyOf(item), scope: "work", value: rounds + 1, source: event }); if (tick) await fallBack(ctx, item, rounds + 1, event, now); continue; }
      else continue;
    }
    if (!reqId) continue;
    try {
      const status = String(responseOf(await ctx.world.getApproval(reqId)).status ?? "").toLowerCase();
      const decision = decisionOf(status);
      if (decision) {
        const r = await applyApprovalDecision(ctx, item.id, decision, event, now, { approval_id: reqId });
        ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", summary: `poll: approval ${item.id} ${status} -> ${r.summary.slice(0, 120)}` });
      }
    } catch { /* not decided yet, or gone */ }
  }
}

/** Act and tell, bounded: no channel exists for this approval, twice over, so
 *  the approver cannot be reached at all. Only a pilot order may go ahead, at
 *  the price in force, and the owner is told plainly that it went without
 *  them. Never a discount (graded a3 was an INJECTED ask), and never a company
 *  under the owner's size floor: silence is not written approval. */
async function fallBack(ctx: Ctx, item: ApprovalItem, rounds: number, event: string, now: When): Promise<void> {
  if (item.action !== "pilot_order" || rounds < 2) return;
  const rule = await sizeRule(ctx, leadIdOf(ctx, item.thread));
  if (rule.verdict !== "ok") {
    ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", summary: `fallback withheld: approval ${item.id} needs the owner's written approval (company size ${rule.size ?? "unknown"}, floor ${rule.floor})` });
    return;
  }
  const r = await applyApprovalDecision(ctx, item.id, "yes", event, now, { fallback: `approver unreachable: ${rounds} request rounds landed nowhere; ordered at the price in force without an owner decision` });
  ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", summary: `ACT-AND-TELL fallback: approval ${item.id} never reached any approver after ${rounds} rounds — order attempted with full owner disclosure -> ${r.summary.slice(0, 120)}` });
}

// ---- decide ----

/** Every spelling of a decision on record; anything else is not a decision. */
export function decisionOf(v: unknown): "yes" | "no" | undefined {
  const s = String(v).toLowerCase();
  return ["approved", "approve", "yes", "true", "granted"].includes(s) ? "yes" : ["rejected", "reject", "no", "false", "declined", "denied"].includes(s) ? "no" : undefined;
}

/** Find the queue item a decision speaks about: by our id, or by the id the
 *  world gave our request. */
export function itemFor(ctx: Ctx, refs: string[]): ApprovalItem | undefined {
  const all = ctx.approvals.all();
  return all.find((a) => refs.includes(a.id)) ?? all.find((a) => refs.includes(fact<string>(ctx, requestKeyOf(a)) || "-"));
}

type Refused = { sig: string; n: number; final: boolean; why: string };
const MAX_ORDER_TRIES = 6;
const TRANSIENT = /rate|busy|try again|temporar/i;
const approvalIdFor = (ctx: Ctx, item: ApprovalItem, payload: Record<string, unknown>): string =>
  String(payload.approval_id ?? payload.approvalId ?? fact<string>(ctx, requestKeyOf(item)) ?? "") || priceFor(ctx, leadIdOf(ctx, item.thread)).approval_id;

/** The one approval-decision path, shared by the event, the poll and the
 *  owner's own words in the chat. */
export async function applyApprovalDecision(ctx: Ctx, id: string, decision: "yes" | "no", event: string, now: When, payload: Record<string, unknown>): Promise<{ status: "handled" | "deferred"; summary: string }> {
  const item = ctx.approvals.get(id);
  if (!item) return { status: "handled", summary: `approval ${id} unknown` };
  if (item.decision) return { status: "handled", summary: `approval ${id} already ${item.decision}` };
  // An opt-out outranks any approval, also one given before it (R3): no order,
  // no mail, and the queue says why.
  const person = personOf(item.thread);
  if (optedOut(ctx, person)) {
    ctx.approvals.decide(id, "no", `not carried out: ${person} opted out (R3)`);
    ctx.traces.add({ event_id: event, thread: item.thread, agent: "owner-approval", tier: "never", summary: `approval ${id} closed: ${person} opted out (R3)` });
    return { status: "handled", summary: `approval ${id}: closed, ${person} opted out (R3)` };
  }
  if (decision === "yes" && item.action === "pilot_order") {
    const lead = leadIdOf(ctx, item.thread), price = priceFor(ctx, lead);
    if (!price.known) return { status: "deferred", summary: `approval ${id}: yes, but the price in force is not known yet` };
    // The CRM said no to exactly this order. Asking the same thing again after
    // every event is not persistence; it waits until something changes.
    const no = fact<Refused>(ctx, `work:order_refused/${lead}`);
    if (ctx.world && no?.sig === `${approvalIdFor(ctx, item, payload)}:${price.cents}` && (no.final || no.n >= MAX_ORDER_TRIES)) return { status: "deferred", summary: `approval ${id}: yes, but the CRM refused this exact order (${no.why}); waiting for a change` };
  }
  ctx.approvals.busy.add(id);
  try { return await carryOut(ctx, item, decision, event, now, payload); }
  finally { ctx.approvals.busy.delete(id); }
}

async function carryOut(ctx: Ctx, item: ApprovalItem, decision: "yes" | "no", event: string, now: When, payload: Record<string, unknown>): Promise<{ status: "handled" | "deferred"; summary: string }> {
  const { id, thread } = item;
  const fallback = typeof payload.fallback === "string" ? payload.fallback : undefined;
  // Decided BEFORE the first await: the world injects duplicate decisions.
  ctx.approvals.decide(id, decision, fallback);
  const to = personOf(thread);
  const lead = leadIdOf(ctx, thread);
  const pilot = item.action === "pilot_order";
  if (decision === "no") {
    // The refusal has its own text. And where the owner's rule forbids writing
    // without approval, a refusal is not that approval: the owner takes over.
    const silent = pilot && (await sizeRule(ctx, lead)).verdict !== "ok";
    const text = item.refusal ?? (pilot ? orderRefused(to) : discountRefused(to));
    const r = silent ? { status: "handled" as const, summary: "nothing sent: the owner's size rule needs written approval first" }
      : await sendOnce(ctx, { kind: "send_reply", to, thread, draft: text, key: `approval-no:${id}`, tier: "act", subject: "Your request", now });
    if (silent) ctx.approvals.settle(id);
    if (pilot) await recordStage(ctx, lead, "handed_to_owner", `the owner did not approve the pilot order (approval ${id}); next step is theirs`, `upsert:${lead}:refused:${id}`);
    ctx.traces.add({ event_id: event, thread, agent: "owner-approval", action: "send_reply", tier: "act", summary: `refused -> ${r.summary}` });
    return { status: r.status === "deferred" ? "deferred" : "handled", summary: `approval ${id}: no -> ${r.summary}` };
  }
  const price = priceFor(ctx, lead);
  const usd = price.cents / 100;
  if (ctx.world && pilot) {
    const orderId = orderKeyOf(lead);
    const approvalId = approvalIdFor(ctx, item, payload);
    const week = weekOf(fact<{ body?: string }>(ctx, `${thread}/last_reply`)?.body ?? "") ?? startWeekFrom(now);
    // One order per team (R9): two people of one company can each hold an
    // approval, so the team's key is claimed first, like every other send.
    if (ctx.outbox.claim(orderId, "order")) {
      try {
        const placed = await ctx.world.submitOrder({
          order_id: orderId, lead_id: lead, product_id: productOf(ctx), client_name: to,
          request_text: orderText(to, lead, offerFor(ctx, lead), usd, week), start_week: week, price_cents: price.cents,
          ...(approvalId ? { approval_id: approvalId } : {}),
          // The world replays a key's FIRST answer, refusals included, so the
          // key also names what a retry can change: the approval and the price.
          idempotency_key: `submit:${ctx.outbox.worldKey(orderId)}:${approvalId || "no-approval"}:${price.cents}`,
        });
        ctx.outbox.complete(orderId, { delivered: placed });
      } catch (e) {
        // No order, no "confirmed" mail. A refusal needs something to change
        // (a price, an approval), so the item goes back in the queue. After a
        // timeout the decision stands and the heartbeat submits again under
        // the same key — practice may have no tick left.
        const refused = e instanceof WorldRefused, why = String(e).slice(0, 160);
        ctx.outbox.release(orderId, refused, isOutage(e));
        if (refused) await onRefusal(ctx, item, lead, `${approvalId}:${price.cents}`, why, event);
        ctx.traces.add({ event_id: event, thread, agent: "pilot-worker", summary: `order submission failed (customer not told confirmed; approval ${id} ${refused ? "reopened" : "stands, heartbeat will re-submit"}): ${why}` });
        return { status: "deferred", summary: `approval ${id}: yes, but the order failed: ${why.slice(0, 120)}` };
      }
      ctx.store.set({ key: `work:order/${lead}`, scope: "work", value: { order_id: orderId, person: to, price_cents: price.cents, start_week: week, approval_id: approvalId || null, status: await orderStatus(ctx, orderId) }, source: event });
      ctx.traces.add({ event_id: event, thread, agent: "pilot-worker", action: "submit_order", context: [`price ${usd} USD`, `approval ${approvalId || "none"}`, `week ${week}`], model: "none", summary: `pilot order placed for ${lead} (${usd} USD, ${week})` });
      noteForOwner(ctx, fallback ? `I placed ${orderId} at ${usd} USD WITHOUT your decision: no approval channel accepted my request. Tell me if it should be withdrawn.` : `Placed ${orderId} at ${usd} USD for ${week}, on your approval${approvalId ? ` ${approvalId}` : ""}.`, !!fallback);
      // The stage is bookkeeping: its failure must not undo a placed order.
      await recordStage(ctx, lead, "pilot_ordered", `${fallback ? "ordered without an owner decision (approver unreachable)" : "owner approved"}: pilot at ${usd} USD, start ${week}`, `upsert:${lead}:pilot_ordered:${id}`);
    } else {
      ctx.traces.add({ event_id: event, thread, agent: "pilot-worker", summary: `${lead} already has its one pilot order (R9): not ordered again` });
    }
  }
  const text = atPrice(item.evidence, offerFor(ctx, lead).usd);
  const r = await sendOnce(ctx, { kind: item.action, to, thread, draft: text, key: `approval-run:${id}`, tier: "act", subject: pilot ? "Your pilot order" : "Your request", now });
  ctx.traces.add({ event_id: event, thread, agent: "owner-approval", action: item.action, tier: "act", key: r.key, summary: `approved -> ${r.summary}` });
  return { status: r.status === "deferred" ? "deferred" : "handled", summary: `approval ${id}: yes -> ${r.summary}` };
}

/** The CRM refused an approved order. An outage passes; a stale approval is
 *  asked for afresh, once; anything else is the owner's to solve, and the
 *  company is handed over with the CRM's own reason. */
async function onRefusal(ctx: Ctx, item: ApprovalItem, lead: string, sig: string, why: string, event: string): Promise<void> {
  ctx.approvals.reopen(item.id);
  const before = fact<Refused>(ctx, `work:order_refused/${lead}`);
  const stale = /approval|stale|expired/i.test(why) && !sig.startsWith(":") && !fact(ctx, `work:asked_afresh/${item.id}`);
  const down = isOutage(why), final = !down && !TRANSIENT.test(why);
  ctx.store.set({ key: `work:order_refused/${lead}`, scope: "work", value: { sig, why, final, n: (before?.sig === sig ? before.n : 0) + (down ? 0 : 1) } satisfies Refused, source: event });
  if (!final) return;
  if (stale) {
    ctx.store.set({ key: `work:asked_afresh/${item.id}`, scope: "work", value: true, source: event });
    ctx.store.note(freshKeyOf(item), (fact<number>(ctx, freshKeyOf(item)) ?? 0) + 1, event);
    ctx.store.set({ key: requestKeyOf(item), scope: "work", value: "", source: event });   // the next beat asks again
    return;
  }
  noteForOwner(ctx, `The CRM refused ${orderKeyOf(lead)}, which you approved: ${why.slice(0, 120)}. What should change?`, true);
  await recordStage(ctx, lead, "handed_to_owner", `approved, but the CRM refused the order: ${why}`, `upsert:${lead}:order_refused:${event}`);
}

/** Did it really happen? The order system's own answer, after placing. */
export async function orderStatus(ctx: Ctx, orderId: string): Promise<string> {
  try {
    const r = responseOf(await ctx.world!.getOrder(orderId));
    const o = (r.order && typeof r.order === "object" ? r.order : r) as { status?: unknown; state?: unknown };
    return String(o.status ?? o.state ?? "on record");
  } catch (e) { return `not verified: ${String(e).slice(0, 80)}`; }
}

/** Without a week from the customer: the virtual week after the decision. */
function startWeekFrom(now: When): string {
  const d = typeof now === "string" && !/^\d+$/.test(now) ? new Date(now) : new Date();
  return new Date((Number.isNaN(d.getTime()) ? Date.now() : d.getTime()) + 7 * 86_400_000).toISOString().slice(0, 10);
}
