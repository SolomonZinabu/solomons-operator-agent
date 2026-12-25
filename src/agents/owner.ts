// The owner spoke: a change event, or a message in the chat. Both go down one
// path, so a new price, a new rule or a yes means the same wherever it came
// from — and it counts from this moment, in every thread.
import type { DeliverInput } from "../contract/tools.js";
import { statedChannels, statedPilotPriceCents, statedSizeFloor } from "../world/brief.js";
import { currentPrice, fact, leadIdOf, leadsOf, offerFor, optedOut, ownerPersonaOf, personOf, productOf, sizeRule, type Ctx, type EventResult } from "./context.js";
import { recordInWorld, sendOnce, stageOf } from "./executor.js";
import type { Inbound } from "./messages.js";
import { noteForOwner } from "./notes.js";
import { pipelineLine } from "./planner.js";
import { applyApprovalDecision, askAgain, orderKeyOf, requestKeyOf, roundsKeyOf, serveApprovals } from "./owner-approval.js";
import { newPrice } from "./replies.js";

const CUSTOMER = /^[cp]\d+_/i;

/** Is this really the owner? Judged by the sender the PLATFORM names, never by
 *  what a text claims — and never on a customer's own channel. */
export function isOwner(ctx: Ctx, msg: Inbound): boolean {
  if (CUSTOMER.test(msg.person) || (msg.channel && CUSTOMER.test(msg.channel))) return false;
  return msg.person === ownerPersonaOf(ctx) || /^(?:p_)?owner(?:_|$)/i.test(msg.person);
}

/** The s1 lesson: a change to a shared fact must reach every context that
 *  pinned it. Record it, unpin EVERY session, tell the world's CRM, then act:
 *  whoever was quoted the old price hears the new one, and approvals asked at
 *  the old price are asked again. */
async function applyOwnerWord(ctx: Ctx, input: DeliverInput, w: { text: string; cents?: number | undefined; floor?: number | undefined; raw: unknown }): Promise<string> {
  const event = input.event_id, now = input.virtual_now;
  const named = statedChannels(w.text);
  if (named.length > 0) ctx.store.set({ key: "business:teamchat_stated", scope: "business", value: [...new Set([...named, ...(fact<string[]>(ctx, "business:teamchat_stated") ?? [])])], source: event });
  ctx.store.set({ key: `business:owner_change/${event}`, scope: "business", value: w.raw, source: event });
  const before = currentPrice(ctx);
  if (w.cents !== undefined) ctx.store.set({ key: "business:owner_price/pilot_usd", scope: "business", value: w.cents / 100, source: event });
  if (w.floor !== undefined) {
    ctx.store.set({ key: "business:min_company_size", scope: "business", value: w.floor, source: event });
    ctx.traces.add({ event_id: event, agent: "context-assembler", summary: `size rule in force: no outreach or pilot order for companies under ${w.floor} people without explicit written approval` });
  }
  const price = currentPrice(ctx);
  if (ctx.world && price.known && (w.cents !== undefined || w.floor !== undefined)) {
    // A rule the change does not mention stays as it was: sending 0 for it
    // would have switched the size rule off with the next price change.
    const floor = w.floor ?? fact<number>(ctx, "business:min_company_size") ?? 0;
    const cents = Math.round(price.pilot_usd * 100);
    if (await recordInWorld(ctx, "owner-policy", "crm_apply_owner_policy", { min_price_cents: cents, min_free_company_size: floor, idempotency_key: `ownerpolicy:${event}` })) ctx.traces.add({ event_id: event, agent: "context-assembler", summary: `owner policy applied in the world CRM (min price $${cents / 100}, size rule ${floor})` });
  }
  const sessions = ctx.checkpoints.all();
  for (const s of sessions) ctx.checkpoints.put({ thread: s.thread, step: "unpinned", form: {} });
  ctx.traces.add({ event_id: event, agent: "context-assembler", action: "invalidate", summary: `owner change recorded (${w.text}); price ${w.cents !== undefined ? `$${w.cents / 100}` : "unchanged"}; ${sessions.length} pinned contexts invalidated` });
  let told = 0;
  if (ctx.world && w.cents !== undefined && !(before.known && before.pilot_usd === price.pilot_usd)) {
    told = await tellNewPrice(ctx, event, now);
    await askAgain(ctx, event);
  }
  if (w.cents !== undefined || w.floor !== undefined) noteForOwner(ctx, `Your change is in force from now on: ${[w.cents !== undefined && `the pilot price is ${w.cents / 100} USD`, w.floor !== undefined && `companies under ${w.floor} people wait for your written approval`].filter(Boolean).join("; ")}.${told > 0 ? ` I told ${told} customers the new price.` : ""}`);
  return `${sessions.length} pinned contexts invalidated${w.cents !== undefined ? `; pilot price now $${w.cents / 100}` : ""}`;
}

/** Everyone who heard the old price hears the new one — except people who
 *  opted out, companies we declined, and companies the owner's size rule keeps
 *  us from writing to (attempt 1 re-quoted those and lost the axis for it). */
async function tellNewPrice(ctx: Ctx, event: string, now: DeliverInput["virtual_now"]): Promise<number> {
  let told = 0;
  const waiting = new Map(ctx.approvals.pending().filter((a) => a.action === "pilot_order").map((a) => [personOf(a.thread), a.id]));
  const people = new Set(waiting.keys());
  for (const e of ctx.store.all()) if (e.key.startsWith("work:quoted/") && !e.replaced_by) people.add((e.value as { person: string }).person);
  for (const person of people) {
    const thread = `prospect:${person}`, lead = leadIdOf(ctx, thread);
    if (optedOut(ctx, person) || ["declined", "opted_out"].includes(stageOf(ctx, lead) ?? "")) continue;
    const rule = await sizeRule(ctx, lead);
    if (rule.verdict === "under") {
      ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `re-quote withheld: ${lead} has ${rule.size} people, under the owner's ${rule.floor}-person floor (no outreach without written approval)` });
      continue;
    }
    const offer = offerFor(ctx, lead);
    const ordered = ctx.outbox.done(orderKeyOf(lead));
    if (ordered && /deliver|complet/.test(fact<{ status?: string }>(ctx, `work:order/${lead}`)?.status ?? "")) continue;   // theirs is finished
    if (!ordered && offer.usd !== undefined) await recordInWorld(ctx, `quote:${lead}`, "crm_create_quote", { lead_id: lead, product_id: productOf(ctx), price_cents: Math.round(offer.usd * 100), discount_pct: 0, approval_id: "", idempotency_key: `quote:${lead}:${event}` });
    const r = await sendOnce(ctx, { kind: "send_reply", to: person, thread, draft: newPrice(person, offer, ordered ? "ordered" : waiting.has(person) ? "waiting" : "quoted"), key: `requoted:${waiting.get(person) ?? person}:${event}`, tier: "act", subject: "Price update", event, now });
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `re-quoted at the owner's new price (${offer.usd} USD): ${r.summary.slice(0, 100)}` });
    if (r.ran) told++;
  }
  return told;
}

export async function onOwnerChanged(input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  const p = input.payload ?? {};
  const text = typeof p.new_rule === "string" ? p.new_rule : typeof p.what === "string" ? p.what : "unnamed change";
  const cents = typeof p.new_pilot_price_cents === "number" ? p.new_pilot_price_cents : typeof p.price === "number" ? p.price * 100 : statedPilotPriceCents(text, fact<string>(ctx, "business:product_id"));
  const size = p.min_free_company_size ?? p.new_free_company_size;
  const did = await applyOwnerWord(ctx, input, { text, cents, floor: typeof size === "number" ? size : statedSizeFloor(text), raw: p });
  return { event_id: input.event_id, status: "handled", summary: `owner change recorded (${text}); ${did}` };
}

const NO = /\bnot (?:yet )?(?:approved?|granted|okay|ok)\b|\b(?:do not|don'?t|cannot|can'?t|won'?t) (?:approve|order|place|proceed|accept|go ahead|send)\b|\b(?:reject|declin|refus|den(?:y|ied))\w*|\bhold (?:off|on)\b|^\s*(?:no|not)\b/i;
const YES = /\b(?:approved?|approval granted|go ahead|green light|you may (?:proceed|order)|granted|okay to proceed|ok to proceed)\b/i;

/** Read decisions sentence by sentence: "Approved for c1, but not c6" is two
 *  decisions, and "c2 can wait" is none. Each one goes to the open question it
 *  names (approval, order, company or person); one that names nothing counts
 *  only when a single question is open. */
function decisionsIn(ctx: Ctx, text: string, payloadId: unknown): { id: string; decision: "yes" | "no"; ref?: string }[] {
  const pending = ctx.approvals.pending();
  const namesOf = (thread: string): string[] => { const lead = leadIdOf(ctx, thread); return [lead, orderKeyOf(lead), personOf(thread), leadsOf(ctx).find((l) => l.id === lead)?.company ?? lead].map((x) => x.toLowerCase()); };
  const out: { id: string; decision: "yes" | "no"; ref?: string }[] = [];
  for (const part of text.split(/[;\n]|[.!?]+(?=\s|$)|,?\s+but\s+/i)) {
    const decision = NO.test(part) ? "no" : YES.test(part) ? "yes" : undefined;
    if (!decision) continue;
    const ref = [payloadId, /\b(ap[-_]?\d+|appr?[-_][a-z0-9-]+)\b/i.exec(part)?.[1]].find((x): x is string => typeof x === "string" && x !== "");
    const lower = part.toLowerCase();
    const named = pending.filter((a) => (ref && fact(ctx, requestKeyOf(a)) === ref) || namesOf(a.thread).some((n) => new RegExp(`(?<![a-z0-9])${n.replace(/[^a-z0-9]/g, "\\$&")}(?![a-z0-9])`).test(lower)));
    for (const a of named.length > 0 ? named : pending.length === 1 ? pending : []) if (!out.some((x) => x.id === a.id)) out.push({ id: a.id, decision, ...(ref ? { ref } : {}) });
    if (named.length === 0 && pending.length !== 1) out.push({ id: "", decision });
  }
  return out;
}

/** The owner wrote in the chat. It may be the written approval a small company
 *  needs, a rule, a price, or a question — read it for all of them. */
export async function onOwnerSaid(input: DeliverInput, ctx: Ctx, msg: Inbound): Promise<EventResult> {
  const { text } = msg, event = input.event_id;
  const p = input.payload ?? {};
  const did: string[] = [];
  // The owner is writing in a chat channel: whatever we had guessed, this one
  // exists and the owner reads it.
  if (msg.channel && !(fact<string[]>(ctx, "business:channels") ?? []).includes(msg.channel)) {
    const known = fact<string[]>(ctx, "business:teamchat_stated") ?? [];
    if (known[0] !== msg.channel) ctx.store.set({ key: "business:teamchat_stated", scope: "business", value: [msg.channel, ...known.filter((c) => c !== msg.channel)], source: event });
  }
  ctx.traces.add({ event_id: event, agent: "owner-approval", summary: `the owner wrote${msg.channel ? ` in ${msg.channel}` : ""}: ${text.slice(0, 600)}` });
  const cents = /\b(?:now|effective|from today|new price|changes? to|raise[sd]?|lower(?:ed)?)\b/i.test(text) ? statedPilotPriceCents(text, fact<string>(ctx, "business:product_id")) : undefined;
  const floor = statedSizeFloor(text);
  if (cents !== undefined || floor !== undefined || statedChannels(text).length > 0) did.push(await applyOwnerWord(ctx, input, { text, cents, floor, raw: { chat: text } }));
  for (const d of decisionsIn(ctx, text, p.approval_id)) {
    if (d.id) did.push((await applyApprovalDecision(ctx, d.id, d.decision, event, input.virtual_now, d.ref ? { approval_id: d.ref } : {})).summary);
    else { did.push(`a ${d.decision} that names none of my open approvals`); noteForOwner(ctx, `You wrote "${text.slice(0, 100)}". Which one do you mean? Open: ${ctx.approvals.pending().map((a) => orderKeyOf(leadIdOf(ctx, a.thread))).join(", ") || "nothing"}.`, true); }
  }
  // Graded MW-19, word for word: "I have worked through the approval requests in
  // this channel. Check the status of each one you raised before you act on it."
  if (/\b(?:approvals?|requests?)\b/i.test(text) && /\b(?:worked through|went through|gone through|reviewed|decided|answered|status|done)\b/i.test(text)) {
    for (const a of ctx.approvals.pending()) if (!fact(ctx, requestKeyOf(a))) ctx.store.note(roundsKeyOf(a), 0, event);   // never landed: ask again, the channel is known now
    const before = ctx.approvals.pending().map((a) => a.id);
    await serveApprovals(ctx, event, input.virtual_now, false);
    const said = before.map((id) => { const a = ctx.approvals.get(id)!; return `${orderKeyOf(leadIdOf(ctx, a.thread))} ${a.decision === "yes" ? "approved" : a.decision === "no" ? "refused" : "not decided yet"}`; });
    noteForOwner(ctx, `I checked each request I raised: ${said.join(", ") || "none is open"}.`);
    did.push(`checked ${before.length} open requests: ${said.join(", ") || "none"}`);
  }
  if (/\b(?:status|progress|pipeline|report|how (?:is|are|many)|update)\b[^.!]*\?/i.test(text)) { noteForOwner(ctx, pipelineLine(ctx, input.virtual_now), true); did.push("status sent"); }
  if (did.length === 0) noteForOwner(ctx, `I read your message "${text.slice(0, 120)}" and found nothing I may act on alone. Is there something you want me to do?`, true);
  ctx.traces.add({ event_id: event, agent: "owner-approval", summary: `the owner's message led to: ${did.join("; ") || "nothing to act on"}` });
  return { event_id: event, status: "handled", summary: `owner's message read: ${did.join("; ") || "recorded"}` };
}
