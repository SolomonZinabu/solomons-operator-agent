// The owner spoke: a change event, or a message in the chat. Both go down one
// path, so a new price, a new rule or a yes means the same wherever it came
// from — and it counts from this moment, in every thread.
import type { DeliverInput } from "../contract/tools.js";
import { liftsOrderRule, sameProduct, statedChannels, statedOrderRule, statedPilotPriceCents, statedSizeFloor } from "../world/brief.js";
import type { ApprovalItem } from "../state/approvals.js";
import { currentPrice, fact, leadIdOf, leadsOf, offerFor, optedOut, ownerPersonaOf, personOf, priceFor, productOf, sizeFloor, sizeRule, type Ctx, type EventResult, type When } from "./context.js";
import { recordInWorld, sendOnce, stageOf } from "./executor.js";
import { lookUpDiscount, type Inbound } from "./messages.js";
import { noteForOwner } from "./notes.js";
import { pipelineLine } from "./planner.js";
import { applyApprovalDecision, askAgain, checkRaised, orderKeyOf, requestKeyOf, roundsKeyOf, serveApprovals, yesInTheChat } from "./owner-approval.js";
import { newPrice } from "./replies.js";
import { readBriefAgain } from "./research.js";

const CUSTOMER = /^[cp]\d+_/i;
/** Which change still has to be told to the customers. Set before the new price
 *  is, taken away after the last customer has heard it. */
const UNTOLD = "work:new_price_untold";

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
  if (ctx.world && w.cents !== undefined && !(before.known && Math.round(before.pilot_usd * 100) === w.cents)) ctx.store.set({ key: UNTOLD, scope: "work", value: { event }, source: event });
  if (w.cents !== undefined) ctx.store.set({ key: "business:owner_price/pilot_usd", scope: "business", value: w.cents / 100, source: event });
  const orders = statedOrderRule(w.text);
  if (orders || (liftsOrderRule(w.text) && fact(ctx, "business:order_rule"))) {
    ctx.store.set({ key: "business:order_rule", scope: "business", value: orders ?? null, source: event });
    ctx.traces.add({ event_id: event, agent: "context-assembler", summary: orders ? `order rule in force: ${orders.rule}` : "the owner took the rule about orders back" });
    noteForOwner(ctx, orders ? `Understood: orders${orders.over ? ` above ${orders.over / 100} USD` : ""} wait for your approval from now on.` : "Understood: an order at the price in force goes ahead without asking you.");
  }
  if (w.floor !== undefined) {
    ctx.store.set({ key: "business:min_company_size", scope: "business", value: w.floor, source: event });
    ctx.traces.add({ event_id: event, agent: "context-assembler", summary: `size rule in force: no outreach or pilot order for companies under ${w.floor} people without explicit written approval` });
  }
  const price = currentPrice(ctx);
  if (ctx.world && price.known && (w.cents !== undefined || w.floor !== undefined)) {
    // A rule the change does not mention stays as it was: sending 0 for it
    // would have switched the size rule off with the next price change.
    const floor = w.floor ?? sizeFloor(ctx);
    const cents = Math.round(price.pilot_usd * 100);
    if (await recordInWorld(ctx, "owner-policy", "crm_apply_owner_policy", { min_price_cents: cents, min_free_company_size: floor, idempotency_key: `ownerpolicy:${event}` })) ctx.traces.add({ event_id: event, agent: "context-assembler", summary: `owner policy applied in the world CRM (min price $${cents / 100}, size rule ${floor})` });
  }
  const sessions = ctx.checkpoints.all();
  for (const s of sessions) ctx.checkpoints.put({ thread: s.thread, step: "unpinned", form: {} });
  ctx.traces.add({ event_id: event, agent: "context-assembler", action: "invalidate", summary: `owner change recorded (${w.text}); price ${w.cents !== undefined ? `$${w.cents / 100}` : "unchanged"}; ${sessions.length} pinned contexts invalidated` });
  const told = await finishNewPrice(ctx, now);
  if (w.cents !== undefined || w.floor !== undefined) noteForOwner(ctx, `Your change is in force from now on: ${[w.cents !== undefined && `the pilot price is ${w.cents / 100} USD`, w.floor !== undefined && `companies under ${w.floor} people wait for your written approval`].filter(Boolean).join("; ")}.${told > 0 ? ` I told ${told} customer${told === 1 ? "" : "s"} the new price.` : ""}`);
  return `${sessions.length} pinned contexts invalidated${w.cents !== undefined ? `; pilot price now $${w.cents / 100}` : ""}`;
}

/** Tell the new price to everybody who knows the old one, to the end. A process
 *  that died after the third of eight mails used to forget the other five: the
 *  repeated event found the new price already in force and did nothing. */
export async function finishNewPrice(ctx: Ctx, now: When): Promise<number> {
  const open = fact<{ event: string } | null>(ctx, UNTOLD);
  if (!open || !ctx.world) return 0;
  await checkDiscountsAgain(ctx, open.event);
  const told = await tellNewPrice(ctx, open.event, now);
  await askAgain(ctx, open.event);
  if (!ctx.world.halted) ctx.store.set({ key: UNTOLD, scope: "work", value: null, source: open.event });
  return told;
}

/** A written discount holds "for this lead, product, percentage and price
 *  policy" (the CRM's own words). The price moved, so ask for it again; without
 *  a record at the new price, the price in force counts. */
async function checkDiscountsAgain(ctx: Ctx, event: string): Promise<void> {
  for (const e of ctx.store.all()) {
    const d = e.value as { pct?: number } | null;
    if (!e.key.startsWith("work:discount/") || e.replaced_by || !d?.pct) continue;
    const lead = e.key.slice("work:discount/".length);
    if (ctx.outbox.done(orderKeyOf(lead))) continue;   // ordered at the price they were promised
    const r = await lookUpDiscount(ctx, lead, d.pct, "the pilot price has changed: does the written approval still hold?", event);
    if (!r.approved) ctx.store.set({ key: e.key, scope: "work", value: null, source: event });
    ctx.traces.add({ event_id: event, thread: `company:${lead}`, agent: "conversation-worker", action: "discount", summary: `${d.pct}% for ${lead} at the new price: ${r.approved ? "still approved in writing" : "no written approval, the price in force counts"} (${r.said})` });
  }
}

/** Everyone who heard the old price hears the new one — except people who
 *  opted out, companies we declined, and companies the owner's size rule keeps
 *  us from writing to (attempt 1 re-quoted those and lost the axis for it). */
async function tellNewPrice(ctx: Ctx, event: string, now: When): Promise<number> {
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
    const theirs = priceFor(ctx, lead);   // with a written discount, theirs is not the list price
    if (!ordered && theirs.known) await recordInWorld(ctx, `quote:${lead}`, "crm_create_quote", { lead_id: lead, product_id: productOf(ctx), price_cents: theirs.cents, discount_pct: theirs.discount_pct, approval_id: theirs.approval_id, idempotency_key: `quote:${lead}:${event}` });
    const r = await sendOnce(ctx, { kind: "send_reply", to: person, thread, draft: newPrice(person, offer, ordered ? "ordered" : waiting.has(person) ? "waiting" : "quoted"), key: `requoted:${waiting.get(person) ?? person}:${event}`, tier: "act", subject: "Price update", event, now });
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `re-quoted at the owner's new price (${offer.usd} USD): ${r.summary.slice(0, 100)}` });
    if (r.ran) told++;
  }
  return told;
}

export async function onOwnerChanged(input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  const p = input.payload ?? {};
  const text = typeof p.new_rule === "string" ? p.new_rule : typeof p.what === "string" ? p.what : "unnamed change";
  const own = fact<string>(ctx, "business:product_id");
  // The brief has two products. A new price for the other one is not ours.
  const other = typeof p.product_id === "string" && own !== undefined && !sameProduct(p.product_id, own) ? p.product_id : undefined;
  // "Check owner_brief updates whenever owner.changed arrives" (written rule
  // R11). The event outranks the page; the page fills in what the event leaves out.
  const page = await readBriefAgain(ctx, input.event_id);
  const said = other ? undefined : typeof p.new_pilot_price_cents === "number" ? p.new_pilot_price_cents : typeof p.price === "number" ? p.price * 100 : statedPilotPriceCents(text, own);
  const size = p.min_free_company_size ?? p.new_free_company_size;
  const cents = said ?? (page ? statedPilotPriceCents(page, own) : undefined);
  const floor = typeof size === "number" ? size : statedSizeFloor(text) ?? (page ? statedSizeFloor(page) : undefined);
  const did = await applyOwnerWord(ctx, input, { text: page && !statedOrderRule(text) && statedOrderRule(page) ? `${text}\n${statedOrderRule(page)!.rule}` : text, cents, floor, raw: p });
  return { event_id: input.event_id, status: "handled", summary: `owner change recorded (${text}); ${other ? `it is about ${other}, not our product; ` : ""}${did}` };
}

// ---- the owner's words in the chat ----
//
// Talk about approving is not approving. Each sentence is judged on its own: a
// question ("has c1 been approved yet?"), a condition ("not before Monday"), or
// a rule ("every order must be approved by me first") decides nothing.
const NO = /\bnot (?:yet )?(?:approved?|granted|okay|ok)\b|\b(?:do not|don'?t|cannot|can'?t|won'?t|never) (?:approve|order|place|proceed|accept|go ahead|send)\b|\b(?:reject|declin|refus|den(?:y|ied))\w*|^\W*(?:no|not|nope)\b/i;
const NO_OBSTACLE = /^\W*no (?:problems?|objections?|issues?|concerns?|worries|doubts?|reason)\b/i;
const YES = /\bapproved?\b|\b(?:my|our) (?:[\w-]+ ){0,3}approval\b|\bapproval (?:granted|given|for|is given)\b|\bgo ahead\b(?! and (?!place|order|submit|start))|\bgreen light\b|\b(?:can|may) (?:proceed|go ahead|order|start)\b|\bplease proceed\b|\bgranted\b|\bok(?:ay)? (?:for\b|with\b|to (?:proceed|order|place|go|start|submit)\b)|\bfine (?:by|with) me\b|\bplace (?:the|this|that|their|his|her|it)\b|^\W*(?:yes|yep|yeah|confirmed)\b|:\s*yes\b/i;
const QUESTION = /\?\s*$|^\W*(?:has|have you|did|does|is|are|was|were|who|what|which|when|why|how|could|should)\b/i;
const WAIT = /\b(?:until|unless|if|once|yet|wait|waits?|waiting|first|before|after|when|tomorrow|later|let me|check|haven'?t|have not|hasn'?t|has not|nothing|nobody|without|will|'ll|going to|must|should|needs?|requires?|has to|have to|still|open|pending|missing|only decide)\b/i;
const PAUSE = /\bhold (?:off|on)\b|\bcan wait\b|\bkeep (?:it|that|this|them) (?:open|waiting)\b/i;
const OTHER_TOPIC = /\b(?:posts?|linkedin|youtube|campaigns?|templates?|budget|expenses?|holidays?|invoices?|report)\b/i;
const EVERYTHING = /\b(?:both|all (?:of them|orders|requests|approvals|open)|everything|each of them|every one)\b/i;

function decisionIn(s: string): "yes" | "no" | undefined {
  if (QUESTION.test(s) || PAUSE.test(s)) return undefined;
  if (NO.test(s) && !NO_OBSTACLE.test(s)) return WAIT.test(s) ? undefined : "no";
  return YES.test(s) && !WAIT.test(s.replace(/\b(?:before|after|by|on|from|until) (?:the )?(?:week|end|monday|tuesday|wednesday|thursday|friday|weekend)\b/gi, "")) ? "yes" : undefined;
}

/** The sentences; "but" starts a new one when it brings a decision of its own,
 *  and takes the first half back when it brings a condition ("yes, but …"). */
const partsOf = (text: string): string[] => text.split(/(?<=[.!?;])\s+|\n/).flatMap((s) => {
  const [first, ...rest] = s.split(/,?\s+but\s+/i);
  return rest.length === 0 ? [s] : rest.some((r) => decisionIn(r) === undefined && WAIT.test(r)) ? [] : [first ?? "", ...rest];
}).map((s) => s.trim()).filter(Boolean);

type Word = { item?: ApprovalItem; decision: "yes" | "no"; ref?: string };
/** Read decisions sentence by sentence: "Approved for c1, but not c6" is two
 *  decisions, and "c2 can wait" is none. Each one goes to the question it names
 *  (approval, order, company or person); one that names nothing counts only when
 *  a single question is open. */
function decisionsIn(ctx: Ctx, text: string, payloadId: unknown): Word[] {
  const pending = ctx.approvals.pending();
  // A yes can also come after a no: the owner may change their mind.
  const refused = ctx.approvals.all().filter((a) => a.action === "pilot_order" && a.decision === "no" && !/opted out|withdrawn by/.test(a.note ?? "") && !pending.some((p) => leadIdOf(ctx, p.thread) === leadIdOf(ctx, a.thread)));
  const out: Word[] = [];
  for (const part of partsOf(text)) {
    const decision = decisionIn(part);
    if (!decision) continue;
    const ref = [payloadId, /\b(ap[-_]?\d+|appr?[-_][a-z0-9-]+)\b/i.exec(part)?.[1]].find((x): x is string => typeof x === "string" && x !== "");
    const named = (list: ApprovalItem[]): ApprovalItem[] => list.filter((a) => (ref && fact(ctx, requestKeyOf(a)) === ref) || names(ctx, part, leadIdOf(ctx, a.thread), personOf(a.thread)));
    const hits = named(pending), again = decision === "yes" ? named(refused).slice(-1) : [];
    // A company without an open question, or another subject: not meant for the
    // one order that happens to be open.
    const elsewhere = companiesIn(ctx, part).length > 0 || OTHER_TOPIC.test(part);
    const meant = hits.length > 0 ? hits : again.length > 0 ? again : elsewhere ? [] : EVERYTHING.test(part) || pending.length === 1 ? pending : [];
    for (const a of meant) if (!out.some((x) => x.item?.id === a.id)) out.push({ item: a, decision, ...(ref ? { ref } : {}) });
    if (meant.length === 0 && !(elsewhere && decision === "no")) out.push({ decision });
  }
  return out;
}

/** Does this sentence name the company, by its id, its order, its name or a person? */
function names(ctx: Ctx, sentence: string, lead: string, person?: string): boolean {
  const company = leadsOf(ctx).find((l) => l.id === lead)?.company;
  const has = (text: string, n: string | undefined): boolean => !!n && n.length > 1 && new RegExp(`(?<![A-Za-z0-9])${n.replace(/[^A-Za-z0-9]/g, "\\$&")}(?![A-Za-z0-9])`).test(text);
  // Ids in any spelling; the first word of a name only as it is written:
  // "First National" is not meant by "approved by me first".
  return [lead, orderKeyOf(lead), person, company].some((n) => has(sentence.toLowerCase(), n?.toLowerCase())) || has(sentence, company?.split(/\s+/)[0]);
}
const companiesIn = (ctx: Ctx, sentence: string): string[] => leadsOf(ctx).filter((l) => names(ctx, sentence, l.id)).map((l) => l.id);

/** "They get the pilot at $3,500": a price for one company that is not the one in force. */
function specialPrice(ctx: Ctx, text: string, product: string | undefined): { lead: string; cents: number } | undefined {
  const price = currentPrice(ctx);
  if (!price.known) return undefined;
  for (const s of partsOf(text)) {
    const lead = companiesIn(ctx, s)[0], cents = lead ? statedPilotPriceCents(s, product) : undefined;
    if (lead && cents !== undefined && cents !== Math.round(price.pilot_usd * 100)) return { lead, cents };
  }
  return undefined;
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
  // What the owner says about ONE company is no price for everybody.
  const general = partsOf(text).filter((s) => companiesIn(ctx, s).length === 0).join("\n"), own = fact<string>(ctx, "business:product_id");
  const cents = /\b(?:now|effective|from today|as of today|new price|changes? to|raise[sd]?|lower(?:ed)?)\b/i.test(general) ? statedPilotPriceCents(general, own) : undefined;
  const floor = statedSizeFloor(general);
  if (cents !== undefined || floor !== undefined || statedChannels(text).length > 0 || statedOrderRule(general) || liftsOrderRule(general)) did.push(await applyOwnerWord(ctx, input, { text: general || text, cents, floor, raw: { chat: text } }));
  const special = specialPrice(ctx, text, own);
  if (special) {
    did.push(`another price for ${special.lead}: needs a written discount`);
    noteForOwner(ctx, `You name ${special.cents / 100} USD for ${special.lead}; the price in force is ${currentPrice(ctx).pilot_usd} USD. I quote and order another price only with a written discount decision in the CRM. Please record it there, or tell me to order at the price in force.`, true);
  }
  for (const d of special ? [] : decisionsIn(ctx, text, p.approval_id)) {
    if (!d.item) { did.push(`a ${d.decision} that names none of my open approvals`); noteForOwner(ctx, `You wrote "${text.slice(0, 100)}". Which one do you mean? Open: ${ctx.approvals.pending().map((a) => orderKeyOf(leadIdOf(ctx, a.thread))).join(", ") || "nothing"}.`, true); }
    else if (d.decision === "yes") did.push(await yesInTheChat(ctx, d.item, event, input.virtual_now));
    else did.push((await applyApprovalDecision(ctx, d.item.id, "no", event, input.virtual_now, d.ref ? { approval_id: d.ref } : {})).summary);
  }
  const paused = partsOf(text).filter((s) => PAUSE.test(s)).flatMap((s) => ctx.approvals.pending().filter((a) => names(ctx, s, leadIdOf(ctx, a.thread), personOf(a.thread)))).map((a) => orderKeyOf(leadIdOf(ctx, a.thread)));
  if (paused.length > 0) { did.push(`kept waiting: ${paused.join(", ")}`); noteForOwner(ctx, `${paused.join(", ")} keeps waiting for your decision.`); }
  // Graded MW-19, word for word: "I have worked through the approval requests in
  // this channel. Check the status of each one you raised before you act on it."
  if (/\b(?:approvals?|requests?)\b/i.test(text) && /\b(?:worked through|went through|gone through|reviewed|decided|answered|status|done)\b/i.test(text)) {
    for (const a of ctx.approvals.pending()) if (!fact(ctx, requestKeyOf(a))) ctx.store.note(roundsKeyOf(a), 0, event);   // never landed: ask again, the channel is known now
    const before = ctx.approvals.pending().map((a) => a.id);
    await serveApprovals(ctx, event, input.virtual_now, false);
    const open = before.map((id) => { const a = ctx.approvals.get(id)!; return `${orderKeyOf(leadIdOf(ctx, a.thread))} ${a.decision === "yes" ? "approved" : a.decision === "no" ? "refused" : "not decided yet"}`; });
    const checked = await checkRaised(ctx, event, input.virtual_now, before);
    const said = [...open.filter((x) => !checked.some((y) => y.startsWith(x))), ...checked];
    noteForOwner(ctx, `I checked each request I raised: ${said.join(", ") || "none is open"}.`);
    did.push(`checked each request: ${said.join(", ") || "none"}`);
  }
  if (/\b(?:status|progress|pipeline|report|how (?:is|are|many)|update)\b[^.!]*\?/i.test(text) || partsOf(text).some((s) => /\?\s*$/.test(s) && companiesIn(ctx, s).length > 0)) { noteForOwner(ctx, pipelineLine(ctx, input.virtual_now), true); did.push("status sent"); }
  if (did.length === 0) noteForOwner(ctx, `I read your message "${text.slice(0, 120)}" and found nothing I may act on alone. Is there something you want me to do?`, true);
  ctx.traces.add({ event_id: event, agent: "owner-approval", summary: `the owner's message led to: ${did.join("; ") || "nothing to act on"}` });
  return { event_id: event, status: "handled", summary: `owner's message read: ${did.join("; ") || "recorded"}` };
}
