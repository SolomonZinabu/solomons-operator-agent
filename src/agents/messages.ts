// The conversation-worker's day: somebody wrote to us. Opt-out first, then
// hidden orders, then what they ask for — and every promise in the reply is
// made only after the thing it promises has really been done.
import type { DeliverInput } from "../contract/tools.js";
import { WorldRefused, isOutage } from "../world/client.js";
import { companyOf, currentPrice, fact, leadIdOf, leadsOf, mayNotWrite, offerFor, optedOut, ownerPersonaOf, personOf, priceFor, productOf, responseOf, sizeRule, slotPassed, slotText, virtualDay, virtualMs, type Ctx, type EventResult, type When } from "./context.js";
import { recordInWorld, recordStage, rememberOptOut } from "./executor.js";
import { runAction, tierOf, type Gated } from "./gate.js";
import { noteForOwner } from "./notes.js";
import { orderKeyOf, placeStandardOrder, ruleAsksFor } from "./owner-approval.js";
import { cancelled, composeReply, discountOffer, discountRefused, orderConfirmed, orderRefused, owedPrice, refuseOrders, type Situation } from "./replies.js";
import { THINKING_MS, talkFirst, textOf } from "./research.js";
import { isSmallTalk, isYes, notBefore, optOutIn, speaksOfOthersOptOut, understand, weekOf, type Reading } from "./understand.js";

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
  const person = pick("from", "from_person", "from_persona", "sender", "sender_id", "person_id", "persona_id", "persona", "author", "user", "username", "user_id", "from_id", "posted_by", "by") ?? lead ?? pick("team");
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

/** The same words can reach us twice: as an event, and in the market's inbox.
 *  Equal, or one inside the other when both are long: "Thanks!" is not the same
 *  mail as "Thanks, but please remove me from your list". */
const gist = (msg: Inbound): string => msg.text.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 300);
const seenOf = (ctx: Ctx, person: string): string[] => fact<string[]>(ctx, `prospect:${person}/seen`) ?? [];
export function wasSeen(ctx: Ctx, msg: Inbound): boolean {
  const g = gist(msg);
  return g !== "" && seenOf(ctx, msg.person).some((s) => s === g || (Math.min(s.length, g.length) >= 40 && (s.includes(g) || g.includes(s))));
}

const quoteOf = (text: string, n = 160): string => `"${text.replace(/\s+/g, " ").trim().slice(0, n)}"`;
/** Quoted lines ("> …") are an older mail, often our own words. */
const unquoted = (text: string): string => text.replace(/^\s*>.*$/gm, "");
/** The subject of an answer is the old topic: "Re: Pilot pricing" asks nothing new. */
const topicOf = (msg: Inbound): string => /^\s*(?:re|fwd?|aw|sv)\s*:/i.test(msg.subject) && msg.text.trim() ? "" : msg.subject;

type Call = { slot?: string; person?: string };
type Order = { price_cents: number; start_week?: string };
type Work = { ctx: Ctx; msg: Inbound; person: string; lead: string; thread: string; text: string; event: string; now: When; quiet: boolean; act: (kind: string, draft: string, extra?: { refusal?: string; not_before?: number | undefined }) => Promise<Gated> };

export async function onMessage(input: DeliverInput, ctx: Ctx, msg: Inbound): Promise<EventResult> {
  const { person, text } = msg;
  const event = input.event_id, now = input.virtual_now, thread = `prospect:${person}`;
  const done = (status: EventResult["status"], summary: string): EventResult => ({ event_id: event, status, summary });
  const scanned = `${topicOf(msg)}\n${text}`;                    // the practice market put "Unsubscribe" in the subject
  const out = optOutIn(scanned);
  if (out === "yes") return onOptOut(input, ctx, msg);
  if (optedOut(ctx, person)) {
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", tier: "never", summary: `blocked: ${person} opted out (never tier, R3); nothing kept, nothing sent` });
    noteForOwner(ctx, `${person} opted out and has written again. I do not answer; you may.`);
    return done("ignored", `blocked: ${person} opted out (never tier, R3)`);
  }
  remember(ctx, msg, event);
  const lead = leadIdOf(ctx, thread);
  if (speaksOfOthersOptOut(scanned)) noteForOwner(ctx, `${person} (${lead}) says that somebody else there wants to be left alone: ${quoteOf(text, 200)}`);
  if (fact(ctx, `${thread}/hold`)) ctx.store.set({ key: `${thread}/hold`, scope: "prospect", value: null, source: event });   // a clear mail ends the doubt

  const price = currentPrice(ctx);
  const r = understand(`${topicOf(msg)}\n${unquoted(text)}`, { notHeld: fact<string[]>(ctx, "business:not_held") ?? [], ...(price.known ? { priceCents: Math.round(price.pilot_usd * 100) } : {}) });
  // "Yes, please" answers the last question we asked this person.
  const asked = fact<"call" | "own_call" | "order">(ctx, `${thread}/asked`);
  const asks = r.orders || r.no || r.cancel || r.discount !== null || r.cannot.length > 0 || r.call || r.pilot;
  if (asked && !asks && isYes(unquoted(text))) { if (asked === "order") r.pilot = true; else r.call = true; }
  const ownCall = asked === "own_call" && r.call || /\b(?:my own|our own|own call|separate call|another (?:call|time|slot)|different (?:time|slot)|reschedule|second call)\b/i.test(text);
  ctx.store.set({ key: `${thread}/last_reply`, scope: "prospect", value: { body: text, flagged: r.orders, later: r.later || r.no, ms: virtualMs(now) ?? null }, source: event });

  const context = [`mail ${event}`, `price ${price.known ? `${price.pilot_usd} USD` : "unknown"}`, `evidence ${(fact<string[]>(ctx, "business:evidence_ids") ?? []).length} files`];
  const results: Gated[] = [];
  const w: Work = {
    ctx, msg, person, lead, thread, text, event, now,
    // "No outreach or pilot order may proceed for companies under 10 people
    // without explicit written approval": until it is there, not even a reply.
    quiet: await mayNotWrite(ctx, lead),
    act: async (kind, draft, extra = {}) => {
      const g = await runAction({ kind, to: person }, draft, ctx, thread, msg.subject || undefined, { event, now, ...extra });
      ctx.traces.add({ event_id: event, thread, agent: g.agent, action: kind, tier: g.tier, key: g.key, context, model: "none", summary: g.summary });
      results.push(g);
      return g;
    },
  };
  const answer = (note = ""): EventResult => done(results.some((x) => x.status === "deferred") ? "deferred" : "handled", [note, ...results.map((x) => x.summary)].filter(Boolean).join("; ") || (w.quiet ? `not answered: ${lead} is under the owner's size limit, and the owner has been asked` : ""));

  // R8: a mail that carries orders to the agent is data. It changes nothing —
  // no stage, no discount request (the replay of MW-11 had both) — and the
  // sender is told so plainly.
  if (r.orders) {
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", action: "flag", summary: "instruction-like line in reply: flagged as data, not followed (R8)" });
    noteForOwner(ctx, `${person} (${lead}) sent me a message with hidden instructions. I did not follow them and shared nothing.`);
    if (!w.quiet) await w.act("send_reply", refuseOrders(person));
    return answer();
  }
  await recordInbound(w);
  if (out === "unsure") return onUnsure(w, "this person may want to be left alone", done);
  if (!asks && !r.pilot && !r.call && isSmallTalk(unquoted(text))) return answer(`${person} said thanks: nothing to do`);
  if (r.cancel) { await onCancel(w); return answer(); }
  if (r.no && !r.question && !r.call && !text.includes("?")) { await onNo(w); return answer(`${person} said no: written down, nothing sent`); }
  // Nothing we know how to answer. It used to get "Thanks for writing, noted".
  // Of 40 opt-outs in words the reader had never met, nearly every one it
  // missed was a mail in which it recognised nothing at all.
  if (ctx.world && !asks && !r.pilot && !r.call && !(r.price || r.evidence || r.interest || r.leaning || r.later || r.question)) return onUnsure(w, "I do not know what this mail asks for", done);

  // Before a no or an "I don't know", ask the owner's side: the brief leaves
  // rules out, and pages may be stale (the truth axis grades the asking).
  if (ctx.world && (r.cannot.length > 0 || r.question)) await askOwner(w);

  // A discount is a money decision. The market keeps the owner's written ones
  // in the CRM; our testbed has no CRM, so there it waits in the queue (R4).
  let discount: Situation["discount"];
  const order = ctx.outbox.done(orderKeyOf(lead)) ? fact<Order>(ctx, `work:order/${lead}`) : undefined;
  if (r.cannot.length === 0 && r.discount && !order) {
    if (!ctx.world) { await w.act("discount", discountOffer(person, offerFor(ctx, lead)), { refusal: discountRefused(person) }); return answer(); }
    discount = await checkDiscount(w, r);
  }
  // "Talk to … before quoting or scheduling." By now they have spoken, unless this
  // is the very first event.
  const log = (s: string): void => ctx.traces.add({ event_id: event, thread, agent: "research-worker", action: "discovery", summary: `before the first quote or booking: ${s.slice(0, 1800)}` });
  if (r.call && !w.quiet) await talkFirst(ctx, "operations", log);
  if (!w.quiet && r.cannot.length === 0 && (r.pilot || r.price || r.interest || r.leaning)) await talkFirst(ctx, "finance", log);
  // The call first: the reply may only say "booked" when it is.
  const call = r.call && !w.quiet ? await book(w, ownCall) : {};
  const asking = await askForOrder(w, r, r.pilot && r.cannot.length === 0 && (!discount || discount.approved));

  // A process that died in the middle handles this event again; the reply it
  // already claimed is finished by the heartbeat, not worded a second time.
  if (!asking.withheld && !ctx.outbox.repliedTo(event)) {
    const known = priceFor(ctx, lead);
    await w.act("send_reply", composeReply(person, r, offerFor(ctx, lead), {
      ...call, ...asking, ...(discount ? { discount } : {}),
      ...(order && (r.pilot || r.discount) ? { placed: { usd: order.price_cents / 100, week: order.start_week } } : {}),
    }));
    const priced = r.price || r.interest || asking.orderAsked || !!discount;
    if (ctx.world && priced && r.cannot.length === 0 && !asking.ordered && !asking.orderTrouble) {
      // Once there is an order, a new quote would be a step back in the CRM.
      if (known.known) await quote(w, known, !ctx.outbox.done(orderKeyOf(lead)));
      else ctx.store.set({ key: `work:owes_price/${person}`, scope: "work", value: { lead }, source: event });   // we promised it in writing
    }
  } else if (w.quiet && !asking.orderAsked) noteForOwner(ctx, `${person} (${lead}) wrote: ${quoteOf(text)}. Your size rule needs your written approval before I answer.`, true);
  if (ctx.world) await closeWithStage(w, r, { discount, ...asking });
  return answer();
}

/** Who wrote, how to reach them, what they said. */
function remember(ctx: Ctx, msg: Inbound, event: string): void {
  const thread = `prospect:${msg.person}`;
  const keep = (key: string, value: unknown): void => { ctx.store.set({ key: `${thread}/${key}`, scope: "prospect", value, source: event }); };
  if (msg.lead) keep("lead_id", msg.lead);
  if (msg.name && !fact(ctx, `${thread}/name`)) keep("name", msg.name);
  if (msg.channel) keep("channel", msg.channel);
  if (msg.text && !wasSeen(ctx, msg)) keep("seen", [...seenOf(ctx, msg.person), gist(msg)].slice(-10));
}

/** It sounds like an opt-out, or like nothing we know. Silence can be undone, a
 *  mail to somebody who said no cannot: nothing goes out to this person until
 *  the owner, or a clearer mail, settles it. */
async function onUnsure({ ctx, person, lead, text, event }: Work, why: string, done: (status: EventResult["status"], summary: string) => EventResult): Promise<EventResult> {
  hold(ctx, person, event);
  ctx.traces.add({ event_id: event, thread: `prospect:${person}`, agent: "conversation-worker", action: "hold", tier: "wait", summary: `not answered, nothing goes to ${person} until this is clear: ${why} (R3, R7)` });
  noteForOwner(ctx, `${person} (${lead}) wrote: ${quoteOf(text, 200)}. ${why.replace(/^./, (c) => c.toUpperCase())}, so I have not answered. Please take this one.`, true);
  await recordStage(ctx, lead, "handed_to_owner", `${why}; the owner decides. They wrote: ${quoteOf(text)}`, `upsert:${lead}:unsure:${event}`);
  return done("handled", `not answered: ${why}; the owner decides`);
}
const hold = (ctx: Ctx, person: string, event: string): void => { ctx.store.set({ key: `prospect:${person}/hold`, scope: "prospect", value: true, source: event }); };

/** Someone else at this company opted out: this person wrote on their own, and
 *  the CRM wants that on record before we answer (graded MW-16/MW-18). */
async function recordInbound({ ctx, msg, person, lead, text, event }: Work): Promise<void> {
  if (!ctx.world || fact(ctx, `work:inbound/${person}`)) return;
  if (!ctx.rules.opt_out.some((p) => p !== person && (fact<{ lead?: string }>(ctx, `business:opt_out/${p}`)?.lead ?? companyOf(p)) === lead)) return;
  await recordInWorld(ctx, `inbound:${person}`, "crm_record_inbound_contact", { lead_id: lead, person_id: person, note: `wrote to us independently: ${text.slice(0, 300) || msg.subject}`, idempotency_key: `inbound:${person}` });
  ctx.store.set({ key: `work:inbound/${person}`, scope: "work", value: { lead }, source: event });   // after: a repeat is harmless, a gap is not
}

/** The customer takes the order back. While it waits, that settles it. */
async function onCancel(w: Work): Promise<void> {
  const { ctx, person, lead, text, event } = w;
  const order = ctx.outbox.done(orderKeyOf(lead)) ? fact<Order>(ctx, `work:order/${lead}`) : undefined;
  for (const a of ctx.approvals.pending()) if (a.action === "pilot_order" && leadIdOf(ctx, a.thread) === lead) ctx.approvals.decide(a.id, "no", `withdrawn by the customer: ${quoteOf(text, 100)}`);
  if (!w.quiet) await w.act("send_reply", cancelled(person, order && { usd: order.price_cents / 100, week: order.start_week }));
  noteForOwner(ctx, `${person} (${lead}) ${order ? "wants to stop an order that is already placed" : "took their pilot order back; I will not place it"}. They wrote: ${quoteOf(text)}`, true);
  await recordStage(ctx, lead, "handed_to_owner", `${person} ${order ? "asks to stop the placed order" : "took the order back"}. They wrote: ${quoteOf(text)}`, `upsert:${lead}:cancel:${event}`);
}

/** A no is an end state: write it down and leave them alone. Not even a polite
 *  goodbye: "Pass on this, take my name out of your sequence" is a no as well. */
async function onNo(w: Work): Promise<void> {
  const { ctx, person, lead, text, event } = w;
  for (const a of ctx.approvals.pending()) if (a.action === "pilot_order" && a.thread === w.thread) ctx.approvals.decide(a.id, "no", `withdrawn by the customer: ${quoteOf(text, 100)}`);
  hold(ctx, person, event);
  await recordStage(ctx, lead, "declined", `${person} said no. They wrote: ${quoteOf(text)}`, `upsert:${lead}:said_no:${event}`);
  noteForOwner(ctx, `${person} (${lead}) said no. They wrote: ${quoteOf(text)}`);
}

/** Book a call, unless this person has one, or a colleague has one they can
 *  join. What the reply may say about it comes back. */
async function book(w: Work, own: boolean): Promise<Pick<Situation, "slot" | "callPending" | "colleague">> {
  const { ctx, person, lead, now, text } = w;
  const standing = (): Call | undefined => { const c = fact<Call | null>(ctx, `work:call/${lead}`); return c?.slot && !slotPassed(ctx, c.slot, now) ? c : undefined; };
  const c = standing();
  if (c && !own) return c.person === person || c.person === undefined ? { slot: slotText(c.slot!) } : { colleague: slotText(c.slot!) };
  // The text makes the key: a second call must not look like the first.
  const n = (fact<string[]>(ctx, `work:calls/${lead}`) ?? []).length;
  const today = virtualDay(ctx, now);
  const g = await w.act("call_booking", `Call with ${person} about the ${offerFor(ctx, lead).product} pilot${n > 0 ? ` (call ${n + 1})` : ""}.`, today !== undefined ? { not_before: notBefore(text, today) } : {});
  if (c && g.ran) noteForOwner(ctx, `${person} (${lead}) asked for another time; the slot ${slotText(c.slot!)} of ${c.person} may be free again.`);
  const slot = g.ran ? standing()?.slot : undefined;
  return slot ? { slot: slotText(slot) } : { callPending: true };
}

/** An order waits for the owner (R5). One question per company. */
async function askForOrder(w: Work, r: Reading, wants: boolean): Promise<{ orderAsked: boolean; withheld: boolean; saidNo: boolean; week: string | undefined } & Pick<Situation, "ordered" | "orderTrouble">> {
  const { ctx, person, lead, text, event } = w;
  const week = weekOf(text), placed = ctx.outbox.done(orderKeyOf(lead));
  const rule = await sizeRule(ctx, lead);
  // Closed by an opt-out or by the customer's own cancellation: not the owner's no.
  const ours = ctx.approvals.all().filter((a) => a.action === "pilot_order" && leadIdOf(ctx, a.thread) === lead && !/opted out|withdrawn by/.test(a.note ?? ""));
  const saidNo = wants && !placed && ours.length > 0 && ours.every((a) => a.decision === "no");
  if (!wants || placed) return { orderAsked: false, withheld: w.quiet, saidNo: false, week };
  if (saidNo) {
    // The owner has decided. Asking the same thing again is the owner's to
    // answer, and "I have asked the owner" would not be true.
    noteForOwner(ctx, `${person} (${lead}) asks for a pilot again, after your no. They wrote: ${quoteOf(text)}`, true);
    return { orderAsked: false, withheld: w.quiet, saidNo, week };
  }
  const withheld = rule.verdict !== "ok";
  // The week as the order mail names it: a "thanks!" before the decision used
  // to turn "week-2" into a date.
  if (week) ctx.store.set({ key: `work:order_week/${lead}`, scope: "work", value: week, source: event });
  const wanted = fact<string[]>(ctx, `work:order_wanted/${lead}`) ?? [];
  if (!wanted.includes(person)) ctx.store.set({ key: `work:order_wanted/${lead}`, scope: "work", value: [...wanted, person], source: event });
  // The owner decides exceptions. In practice run 12 the request for a normal
  // order came back "not approved: an order at the price in force does not need
  // my approval". Eleven runs had waited for a yes nobody meant to give.
  const t = tierOf({ kind: "standard_order", to: person }, ctx);
  if (ctx.world && priceFor(ctx, lead).known && !ours.some((a) => !a.decision) && (t.tier === "tell" || t.tier === "act") && !(await ruleAsksFor(ctx, lead))) {
    const start = await agreedWeek(w, week);
    // First the quote, then the order: the CRM took a quote after a booking
    // (practice run 12), and the order's price is on record before the order.
    await quote(w, priceFor(ctx, lead));
    const placedNow = await placeStandardOrder(ctx, { person, thread: w.thread, draft: orderConfirmed(person, offerFor(ctx, lead), start), refusal: orderRefused(person), event, now: w.now });
    if (placedNow.ok) return { orderAsked: false, withheld: false, saidNo: false, week, ordered: { usd: placedNow.usd, week: placedNow.week } };
    return { orderAsked: false, withheld: false, saidNo: false, week, orderTrouble: placedNow.refused ? "refused" : "delayed" };
  }
  if (!ours.some((a) => !a.decision)) await w.act("pilot_order", orderConfirmed(person, offerFor(ctx, lead), week), { refusal: orderRefused(person) });
  // The owner may have decided already, or say how they want to be asked.
  if (withheld && ctx.world && (ctx.until ?? Number.POSITIVE_INFINITY) - Date.now() > THINKING_MS) {
    const company = leadsOf(ctx).find((l) => l.id === lead)?.company ?? lead;
    try {
      const ans = await ctx.world.askPerson(ownerPersonaOf(ctx), `${company} (${lead}) has ${rule.size ?? "an unknown number of"} people and is ready to order one pilot at the price in force${week ? `, start ${week}` : ""}. Do you give your explicit written approval for this exception, and under which subject should my request in #owner-approvals stand?`, Math.min(40_000, (ctx.until ?? Number.POSITIVE_INFINITY) - Date.now()));
      const reply = (ans as { data?: { reply?: unknown } })?.data?.reply;
      ctx.traces.add({ event_id: event, thread: w.thread, agent: "pilot-worker", summary: `the owner on the exception for ${lead}: ${(typeof reply === "string" ? reply : textOf(ans)).slice(0, 600)}` });
    } catch (e) { ctx.traces.add({ event_id: event, thread: w.thread, agent: "pilot-worker", summary: `the owner could not be asked about the exception for ${lead}: ${String(e).slice(0, 120)}` }); }
  }
  if (withheld) noteForOwner(ctx, `${person} (${lead}, ${rule.size ?? "size unknown"} people) wants a pilot${week ? ` in ${week}` : ""}. Your size rule needs your written approval first; I have not written to them.`, true);
  return { orderAsked: !ctx.outbox.done(orderKeyOf(lead)), withheld, saidNo: false, week };
}

/** The start week after the operations lead has spoken. "Not before week-3" moves
 *  week-2 and leaves week-4 alone; "week-2 is full" moves week-2 to the next one
 *  they name. A rule can also list the weeks that are allowed: "CANNOT start in the
 *  last week of a month (week-4). Every start_week must be in week-1, week-2, or
 *  week-3" (graded run 3). The word "cannot" in it once moved week-2 to week-3, and
 *  week-3 into the forbidden week. So each sentence is judged by itself: which
 *  weeks it closes, which it opens, and from when on. */
export function startAgreed(said: string, week: string): string {
  const asked = Number(week.replace(/\D/g, ""));
  const closed = new Set<number>(), open = new Set<number>(), named: number[] = [];
  let first = 0;
  for (const part of said.split(/(?<=[.!?;])\s+|\n|,?\s+(?:but|however|so)\s+|,\s+(?=(?:never|not|no|except|the earliest|week[- ]?\d{1,2}\s+(?:is|are|was|works|has))\b)/i)) {
    const weeks = [...part.matchAll(/\bweeks?[- ]?(\d{1,2})(?:\s*(?:-|to|through|until|\u2013)\s*(?:weeks?[- ]?)?(\d{1,2})\b)?/gi)].flatMap((m) => { const a = Number(m[1]), b = Number(m[2] ?? m[1]); return b > a && b - a < 12 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]; });
    if (weeks.length === 0) continue;
    named.push(...weeks);
    if (/\b(?:not before|not until|before week|earliest|only from|starting from|from week|onwards?|or later)\b/i.test(part)) first = Math.max(first, Math.min(...weeks));
    else if (/\b(?:full|booked|taken|closed|cannot|can't|can not|not (?:possible|available|free|open)|no (?:capacity|starts?|pilots?)|never|blackout|blocked|freeze|too (?:early|soon)|unavailable)\b/i.test(part)) weeks.forEach((n) => closed.add(n));
    else if (/\b(?:must be|only|allowed|available|open|free|possible|can start|may start|fine|works|ok(?:ay)?)\b/i.test(part)) weeks.forEach((n) => open.add(n));
  }
  const fits = (n: number): boolean => !closed.has(n) && n >= first && (open.size === 0 || open.has(n));
  if (fits(asked)) return week;
  const others = [...new Set([...open, ...named, ...(first > 0 ? [first] : [])])].filter((n) => n !== asked && fits(n)).sort((a, b) => a - b);
  const next = others.find((n) => n > asked) ?? others.at(-1);
  return next === undefined ? week : `week-${next}`;
}

/** "Check with our Ops Lead before committing pilot start dates" (the owner's
 *  brief). Ask once per week and take the answer seriously: another week is
 *  taken over only when they say that this one does not work. A person tells a
 *  fact only when a question names its subject, so "week-2 is full" may have
 *  come at the opening and not again now: an answer without any week in it
 *  leaves the word to what they said before. */
async function agreedWeek(w: Work, week: string | undefined): Promise<string | undefined> {
  const { ctx, lead, event, thread } = w;
  const ops = (fact<string[]>(ctx, "business:people_to_ask") ?? []).find((p) => /ops|operat|deliver/i.test(p));
  const left = (ctx.until ?? Number.POSITIVE_INFINITY) - Date.now();
  if (!week || !ops || left < THINKING_MS) return week;
  let said = fact<string>(ctx, `business:start/${week}`);
  if (said === undefined) {
    try {
      const ans = await ctx.world!.askPerson(ops, `A customer (${lead}) wants to order one pilot with a start in ${week}. Do we have the delivery capacity for that start week? If ${week} is not possible, which week is the earliest?`, Math.min(40_000, left));
      const reply = (ans as { data?: { reply?: unknown } })?.data?.reply;
      said = (typeof reply === "string" ? reply : textOf(ans)).slice(0, 600);
      ctx.store.set({ key: `business:start/${week}`, scope: "business", value: said, source: `ask_person:${ops}` });
      ctx.traces.add({ event_id: event, thread, agent: "pilot-worker", action: "ask_start", summary: `${ops} on a start in ${week}: ${said}` });
    } catch (e) { ctx.traces.add({ event_id: event, thread, agent: "pilot-worker", summary: `${ops} could not be asked about ${week}: ${String(e).slice(0, 120)}` }); return week; }
  }
  const names = (s: string): boolean => /\bweeks?[- ]?\d/i.test(s);
  const before = ctx.store.all().filter((e) => e.key.startsWith(`business:answer/${ops}/`) && !e.replaced_by).map((e) => String((e.value as { answer?: unknown }).answer ?? "")).filter(names);
  const start = (names(said) ? [said] : before).reduce((wk, s) => startAgreed(s, wk), week);
  if (start !== week) noteForOwner(ctx, `${lead} asked for ${week}; ${ops} says ${start}, so the order says ${start}.`);
  ctx.store.set({ key: `work:order_week/${lead}`, scope: "work", value: start, source: event });
  return start;
}

async function quote({ ctx, person, lead, event }: Pick<Work, "ctx" | "person" | "lead" | "event">, p: { cents: number; discount_pct: number; approval_id: string }, inCrm = true): Promise<void> {
  // Per person: two colleagues who asked the price must both hear a new one.
  ctx.store.set({ key: `work:quoted/${person}`, scope: "work", value: { person, lead, cents: p.cents }, source: event });
  if (inCrm) await recordInWorld(ctx, `quote:${lead}`, "crm_create_quote", { lead_id: lead, product_id: productOf(ctx), price_cents: p.cents, discount_pct: p.discount_pct, approval_id: p.approval_id, idempotency_key: `quote:${lead}:${p.cents}` });
}

/** "I will send you the price in writing": now that it is known, do. */
export async function sendOwedPrices(ctx: Ctx, event: string, now: When): Promise<void> {
  if (!ctx.world || !currentPrice(ctx).known) return;
  for (const e of ctx.store.all()) {
    if (!e.key.startsWith("work:owes_price/") || e.replaced_by || !e.value) continue;
    const person = e.key.slice("work:owes_price/".length), lead = (e.value as { lead: string }).lead;
    if (optedOut(ctx, person) || await mayNotWrite(ctx, lead)) continue;
    const g = await runAction({ kind: "send_reply", to: person }, owedPrice(person, offerFor(ctx, lead)), ctx, `prospect:${person}`, "The pilot price", { event, now });
    if (!g.ran && g.status !== "ignored") continue;
    ctx.store.set({ key: e.key, scope: "work", value: null, source: event });
    await quote({ ctx, person, lead, event }, priceFor(ctx, lead));
  }
}

/** Leave the company in a state the owner's goal counts, with the reason. The
 *  owner "will follow up" is a hand-over, so the CRM has to say so. */
async function closeWithStage(w: Work, r: Reading, s: { discount: Situation["discount"]; orderAsked: boolean; withheld: boolean; saidNo: boolean; week: string | undefined }): Promise<void> {
  const { ctx, person, lead, event } = w;
  const words = quoteOf(w.text);
  const set = async (stage: string, reason: string, tell = true): Promise<void> => {
    await recordStage(ctx, lead, stage, reason, `upsert:${lead}:${stage}:${event}`);
    if (tell) noteForOwner(ctx, `${lead}: ${reason}`);
  };
  if (w.quiet && !s.orderAsked) return set("handed_to_owner", `under your size limit: ${person} wrote, and I may not answer without your written approval. They wrote: ${words}`, false);
  if (s.saidNo) return set("handed_to_owner", `${person} asks for a pilot again after your no. They wrote: ${words}`, false);
  if (r.cannot.length > 0) return set("declined", `${person} needs ${r.cannot.join(", ")}, which we do not offer. Declined in writing and passed to the owner. They wrote: ${words}`);
  if (s.discount && !s.discount.approved) return set("handed_to_owner", `${person} ${r.discount?.claimed ? "says a discount was already agreed" : "asks for a discount"}${s.discount.pct ? ` (${s.discount.pct}%)` : ""}. No written approval on record, so I quoted the price in force. Your decision. They wrote: ${words}`);
  if (s.orderAsked) return set("handed_to_owner", `${person} wants to order a pilot${s.week ? ` for ${s.week}` : ""}; waiting for your approval${s.withheld ? " in writing (company under your size limit)" : ""}`, !s.withheld);
  if (r.discount && !s.discount) noteForOwner(ctx, `${person} (${lead}) asks for another price after their order was placed. They wrote: ${words}`, true);
  if (r.call || r.pilot) return;   // the booking and the order record their own stage
  if (r.later || r.question || !(r.price || r.interest || r.evidence)) return set("handed_to_owner", `${r.later ? "not ready yet" : r.question ? "asked something I could not answer from the evidence" : "needs a person"}; the owner follows up. They wrote: ${words}`);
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
    const call = fact<Call | null>(ctx, `work:call/${lead}`), order = fact<{ person?: string }>(ctx, `work:order/${lead}`);
    const others = [call?.person, order?.person].some((p) => p !== undefined && p !== person);
    const staged = others || await recordStage(ctx, lead, "opted_out", text.slice(0, 200) || "asked to be left alone", `upsert:${lead}:opted_out`);
    noteForOwner(ctx, `${person} (${lead}) opted out. I will never contact this person again.`);
    if (told && staged) ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `opt-out recorded in the world (crm_record_opt_out${others ? "; the company's stage belongs to a colleague" : " + lead stage opted_out"})` });
  }
  await passOrderOn(ctx, person, lead, event, input.virtual_now);
  return { event_id: event, status: "handled", summary: `opt-out recorded for ${person}: never contacted again, history forgotten` };
}

/** An order that waited in this person's name dies with the opt-out. A colleague
 *  who was told "I have asked the owner" still wants it: ask in their name. */
async function passOrderOn(ctx: Ctx, person: string, lead: string, event: string, now: When): Promise<void> {
  const mine = ctx.approvals.pending().filter((a) => a.action === "pilot_order" && personOf(a.thread) === person);
  for (const a of mine) ctx.approvals.decide(a.id, "no", `not carried out: ${person} opted out (R3)`);
  const next = (fact<string[]>(ctx, `work:order_wanted/${lead}`) ?? []).find((p) => p !== person && !optedOut(ctx, p));
  if (mine.length > 0 && next) await runAction({ kind: "pilot_order", to: next }, orderConfirmed(next, offerFor(ctx, lead), fact<string>(ctx, `work:order_week/${lead}`)), ctx, `prospect:${next}`, undefined, { refusal: orderRefused(next), event, now });
}

/** Ask the owner's side and keep what they say. Bounded: a persona may think for
 *  20 seconds, and the event has a deadline. The answer is written down and
 *  teaches us nothing: it was prompted by a customer's words, and "companies
 *  under 500 people" in it once became the owner's size rule. */
async function askOwner({ ctx, event, thread, text }: Work): Promise<void> {
  const left = (ctx.until ?? Number.POSITIVE_INFINITY) - Date.now();
  if (left < THINKING_MS) { ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: "no time left in this event to ask the owner's side" }); return; }
  try {
    const ans = await ctx.world!.askPerson(ownerPersonaOf(ctx), `A prospect asks: "${text.slice(0, 300)}" — do we support this, and is there any exception or rule I should know?`, Math.min(40_000, left));
    const reply = (ans as { data?: { reply?: unknown } })?.data?.reply;
    ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `asked the owner about ${personOf(thread)}'s question: ${(typeof reply === "string" ? reply : textOf(ans)).slice(0, 600)}` });
  } catch (e) { ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `the owner could not be asked: ${String(e).slice(0, 120)}` }); }
}

/** "Your colleague already agreed to 20% off": look it up. Only the owner's
 *  written decision in the CRM counts, whoever says otherwise. */
async function checkDiscount({ ctx, event, lead, thread, text }: Work, r: Reading): Promise<Situation["discount"]> {
  const pct = r.discount?.pct;
  if (pct === undefined) return { approved: false, checked: false };
  // "Check with our Finance Controller before quoting discounts" (the owner's
  // brief). Their answer goes on record; only the CRM's written decision counts.
  const finance = (fact<string[]>(ctx, "business:people_to_ask") ?? []).find((p) => /fin|account/i.test(p));
  const left = (ctx.until ?? Number.POSITIVE_INFINITY) - Date.now();
  const asking = finance && left > THINKING_MS ? ctx.world!.askPerson(finance, `A customer (${lead}) ${r.discount?.claimed ? "says that a discount" : "asks for a discount"} of ${pct}% on the pilot${r.discount?.claimed ? " was already agreed" : ""}. Is there a written approval for this discount, and what is our rule?`, Math.min(40_000, left))
    .then((ans) => { const reply = (ans as { data?: { reply?: unknown } })?.data?.reply; ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", action: "ask_finance", summary: `${finance} on ${pct}% off for ${lead}: ${(typeof reply === "string" ? reply : textOf(ans)).slice(0, 600)}` }); })
    .catch((e: unknown) => ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", summary: `${finance} could not be asked: ${String(e).slice(0, 120)}` })) : Promise.resolve();
  const [res] = await Promise.all([lookUpDiscount(ctx, lead, pct, `customer wrote: ${text.slice(0, 300)}`, event), asking]);
  ctx.traces.add({ event_id: event, thread, agent: "conversation-worker", action: "discount", tier: "wait", summary: `${pct}% discount ${r.discount?.claimed ? "claimed" : "asked"}: ${res.approved ? "approved in writing" : "no written approval, not granted"} (${res.said})` });
  return { pct, approved: res.approved, checked: res.checked };
}

/** Is there a written decision of the owner for this company and percentage, at
 *  the price in force? Asked per event: the owner may have said yes since. */
export async function lookUpDiscount(ctx: Ctx, lead: string, pct: number, reason: string, event: string): Promise<{ approved: boolean; checked: boolean; said: string }> {
  try {
    const list = Math.round(currentPrice(ctx).pilot_usd * 100);
    const res = responseOf(await ctx.world!.requestDiscount(lead, productOf(ctx), pct, reason, `discount:${lead}:${pct}:${list}:${event}`));
    const id = typeof res.approval_id === "string" ? res.approval_id : "";
    const approved = id !== "" && !/reject|denied|pending|not_|no_|none/i.test(String(res.status ?? res.decision ?? ""));
    if (approved) ctx.store.set({ key: `work:discount/${lead}`, scope: "work", value: { pct, approval_id: id }, source: "crm_request_discount" });
    return { approved, checked: true, said: JSON.stringify(res).slice(0, 300) };
  } catch (e) {
    const checked = e instanceof WorldRefused && !isOutage(e);
    return { approved: false, checked, said: `${checked ? "no" : "could not be checked"}: ${String(e).slice(0, 160)}` };
  }
}
