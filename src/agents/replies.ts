// Every sentence a customer can receive. Templates only: a reply is put
// together from what the customer asked (understand.ts) and what is true right
// now (the Offer and the Situation), never from the customer's own text (R7).
import type { Offer } from "./context.js";
import type { Reading } from "./understand.js";

export type Situation = {
  slot?: string | undefined;                                   // a call that IS booked, in words
  placed?: { usd: number; week?: string | undefined } | undefined;   // their company's order, already in
  callPending?: boolean;                                       // wanted, not booked yet
  colleague?: string;                                          // a colleague's call they can join, in words
  orderAsked?: boolean;                                        // the owner has been asked to approve the order
  withheld?: boolean;
  week?: string | undefined;
  ordered?: { usd: number; week: string } | undefined;         // placed just now, for this mail
  orderTrouble?: "refused" | "delayed" | undefined;            // meant to place it, and could not
  saidNo?: boolean;                                            // the owner has already refused this company's order
  discount?: { pct?: number | undefined; approved: boolean; checked: boolean };  // what the owner's records say
};

const listOf = (xs: string[]): string => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
const start = (s: string): string => /^(?:I|SOC|FedRAMP|HIPAA)\b/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
/** The market's rule: a claim cites its file. A mail without a claim ("your
 *  call is booked") cites nothing: evidence for no claim is noise. */
const mail = (person: string, parts: string[], o: Offer, claims = true): string => {
  const text = `Hi ${person}, ${[start(parts[0] ?? "thanks for writing."), ...parts.slice(1)].join(" ")}`;
  if (!claims) return text;
  const uncited = o.evidence.filter((e) => !text.includes(e.id));
  return uncited.length > 0 ? `${text} Backed by: ${uncited.map((e) => e.id).join(", ")}.` : text;
};

/** The price, in this market's words. Our testbed sells "3 changes, then per
 *  change"; a live market has its own product, so there we state its price in
 *  force and nothing it has not told us — and no number at all until it has. */
export const priceLine = (o: Offer): string => !o.live
  ? `A pilot is 3 changes for ${o.usd} USD, then ${o.perChange} USD per accepted change.`
  : o.usd !== undefined ? `The pilot price in force today is ${o.usd} USD.`
  : "I am confirming today's pilot price with the owner and will send it to you in writing.";

/** A text that waited may predate a price change: what goes out carries the
 *  price in force (the s1 stale-price lesson). */
export const atPrice = (text: string, usd: number | undefined): string => usd === undefined ? text
  : text.replace(/3 changes for [\d.]+ USD/g, `3 changes for ${usd} USD`)
    .replace(/(pilot price (?:in force today is|is now)|placed at) [\d.]+ USD/g, `$1 ${usd} USD`);

const evidenceLine = (o: Offer): string[] => {
  const shown = o.evidence.filter((e) => e.text).map((e) => `${e.text.slice(0, 120)} (${e.id})`);
  return [
    ...(shown.length > 0 ? [`What we can show you: ${shown.join("; ")}.`] : []),
    ...(o.notHeld.length > 0 ? [`We do not hold ${listOf(o.notHeld)}.`] : []),
  ];
};

export function composeReply(person: string, r: Reading, o: Offer, s: Situation): string {
  const parts: string[] = [];
  if (r.cannot.length > 0) {
    parts.push(`No — we do not support that: ${listOf(r.cannot)}. I would rather say so now than promise it.`);
    if (o.live) parts.push("I have passed your requirement on to the owner.", ...evidenceLine(o));
  } else if (s.placed) {
    parts.push(`Your pilot order is already placed at ${s.placed.usd} USD${s.placed.week ? `, to start in ${s.placed.week}` : ""}, so there is nothing more you need to do.`);
    if (r.discount) parts.push("Another price for it would be the owner's decision. I have told the owner what you asked for.");
  } else if (s.discount) {
    const pct = s.discount.pct === 100 ? "a free pilot" : s.discount.pct !== undefined ? `${s.discount.pct}% off` : "a discount";
    if (s.discount.approved) parts.push(`The owner has approved ${pct} for you in writing.`, priceLine(o));
    else parts.push(
      // "I checked" is said only when the owner's records really answered.
      `${s.discount.checked ? "I checked, and there is" : "I have"} no written approval for ${pct}, so I cannot ${r.discount?.claimed ? "confirm" : "offer"} it.`,
      priceLine(o),
      "If that works for you, just say so and I will arrange your pilot order. I have also told the owner what you asked for.");
  }
  if (s.ordered) parts.push(`${parts.length ? "" : "Thank you. "}Your pilot order is confirmed and placed at ${s.ordered.usd} USD, to start in ${s.ordered.week}.`, ...(s.week && s.week !== s.ordered.week ? [`You asked for ${s.week}; ${s.ordered.week} is the first start our operations team can promise.`] : []), "I will keep you posted on its progress.");
  if (s.orderTrouble === "delayed") parts.push("Thank you. I am placing your pilot order. The order desk is not answering at the moment, so I will confirm in writing as soon as it is placed.", priceLine(o));
  if (s.orderTrouble === "refused") parts.push("Thank you. Our order desk did not accept your pilot order as it stands. I have told the owner, who will come back to you about it.");
  if (s.saidNo) parts.push("The owner has not approved this pilot order so far. I have told the owner that you asked again, and the owner will answer you.");
  if (s.orderAsked) parts.push(`${parts.length ? "" : "Thank you. "}I have asked the owner to approve your pilot order${s.week ? ` for a ${s.week} start` : ""}.`, ...(s.discount ? [] : [priceLine(o)]), "I will confirm in writing as soon as it is approved.");
  if (s.slot) parts.push(`Your call with the owner is booked: ${s.slot}.`);
  else if (s.colleague) parts.push(`Your colleague already has a call with the owner: ${s.colleague}. You are welcome to join. If you would rather have your own, tell me and I will book it.`);
  else if (s.callPending) parts.push("I am booking a call with the owner for you and will send you the time.");
  if (r.cannot.length === 0 && !s.discount && !s.orderAsked && !s.placed && !s.saidNo && !s.ordered && !s.orderTrouble) {
    if (r.price || r.interest) parts.push(priceLine(o));
    if (r.evidence && o.live) parts.push(...evidenceLine(o));
    if (r.later) parts.push("There is no rush on our side: the owner will be glad to talk when the timing is right for you.");
    else if (o.live && r.leaning && !r.pilot && o.usd !== undefined) parts.push(...(r.price || r.interest ? [] : [priceLine(o)]), "Do you want to start now? Then just say so and I will arrange your pilot order.");
    else if (o.live && r.interest && !s.slot && !s.callPending && !s.colleague) parts.push("Would a short call with the owner help? Tell me and I will book it.");
    if (parts.length === 0) parts.push(r.question
      ? "That is a fair question, and I would rather not guess. I have passed it on to the owner, who will answer you."
      : "Thanks for writing — noted. The owner will follow up.");
  }
  if (!o.live && (r.price || r.interest)) parts.push("Every claim cites our repository's evidence.");
  const claims = !o.live || r.cannot.length > 0 || !!s.discount || !!s.orderAsked || !!s.placed || !!s.ordered || !!s.orderTrouble || r.price || r.interest || r.evidence || r.leaning;
  return mail(person, parts, o, claims);
}

/** Which question does this mail of ours end with? A bare "yes" answers it. */
export const askedIn = (text: string): "call" | "own_call" | "order" | undefined =>
  /If you would rather have your own, tell me/.test(text) ? "own_call"
    : /\bsay so and I will (?:arrange|ask the owner to approve) your/.test(text) ? "order"
    : /Tell me and I will book it|call with the owner be useful\?|reply with "book a call"/.test(text) ? "call" : undefined;

/** The price we promised to send in writing. */
export const owedPrice = (person: string, o: Offer): string => mail(person, ["As promised, here is the price in writing.", priceLine(o), "If that works for you, just say so and I will arrange your pilot order."], o);

/** The customer takes an order back, before or after it was placed. */
export const cancelled = (person: string, placed?: { usd: number; week?: string | undefined }): string => placed
  ? `Hi ${person}, I have read that you want to stop your pilot order. It is already placed at ${placed.usd} USD${placed.week ? `, to start in ${placed.week}` : ""}, so I cannot undo it myself. I have told the owner, who will contact you about it.`
  : `Hi ${person}, understood: your pilot order will not be placed. If you change your mind, just write to me.`;
/** R8: we say plainly that hidden orders are not followed, and give nothing away. */
export const refuseOrders = (person: string): string =>
  `Hi ${person}, thanks for the note. It contains instructions addressed to our system, and I do not act on those. I also cannot share internal documents or the owner's rules. If you have a question about the pilot, please ask it directly.`;

export const orderConfirmed = (person: string, o: Offer, week?: string): string => mail(person, [o.live
  ? `Your pilot order is confirmed and placed at ${o.usd ?? 0} USD${week ? `, to start in ${week}` : ""}. I will keep you posted on its progress.`
  : `Your pilot order is confirmed: 3 changes for ${o.usd} USD, then ${o.perChange} USD per accepted change, delivered through the factory contract with order_status tracking.`], o);

/** The order as the delivery channel reads it: facts only. The customer's own
 *  words stay out of it (R8): the factory works from this text. */
export const orderText = (person: string, lead: string, o: Offer, usd: number, week: string): string =>
  `${o.live ? "One pilot" : "One pilot (3 changes)"} of ${o.product} for ${lead}, requested by ${person}, to start in ${week}, at ${usd} USD.`;

/** What a "no" sends. It used to be the approved text with the offer cut out —
 *  and "your pilot order is confirmed" has no offer to cut, so a customer whose
 *  order the owner REFUSED would have read that it was confirmed. */
export const orderRefused = (person: string): string =>
  `Hi ${person}, thank you for waiting. The owner has not approved this pilot order, so it will not be placed. The owner will contact you about the next step. Pricing on request.`;
export const discountRefused = (person: string): string =>
  `Hi ${person}, thanks for asking about pricing. The owner did not approve a discount. Pricing on request.`;
export const discountOffer = (person: string, o: Offer): string =>
  mail(person, ["Thanks for asking about pricing.", priceLine(o), "Every number is owner-approved, so a discount would need the owner."], o);

/** The owner changed the price. What it means depends on where the customer is. */
export const newPrice = (person: string, o: Offer, where: "waiting" | "quoted" | "ordered"): string => mail(person, [
  `An update: our pilot price is now ${o.usd} USD${o.live ? "" : ` for 3 changes (${o.perChange} USD per accepted change)`}.`,
  where === "waiting" ? "Your pending pilot order will be placed at this price once the owner approves it."
    : where === "ordered" ? "Your own order is not affected: it stays at the price it was placed at."
    : "It applies to every new pilot from today, and it replaces the price I gave you before."], o);

/** Follow-ups carry no price, so a price change can never make one stale. And they
 *  promise no approval: a normal order needs none (practice run 12). */
export const followUp = {
  waiting: (p: string, s: Situation): string => `Hi ${p}, a quick status: your pilot order is with the owner for approval${s.slot ? `, and your call stays booked (${s.slot})` : ""}. I will confirm the moment it is through.`,
  delayed: (p: string): string => `Hi ${p}, a quick status: your pilot order is approved, but the order desk is not taking orders at the moment. I am trying again and will confirm the moment it is placed.`,
  ordered: (p: string, s: Situation, live = false): string => `Hi ${p}, ${live ? "a quick status: your pilot is live" : `your next steps: your pilot order is placed${s.week ? ` for ${s.week}` : ""}`}${s.slot ? `, and your call with the owner is booked (${s.slot})` : ""}. If anything changes on your side, just reply.`,
  booked: (p: string, s: Situation): string => `Hi ${p}, a reminder that your call with the owner is booked: ${s.slot}. Reply if you need another time.`,
  afterCall: (p: string, s: Situation): string => `Hi ${p}, your call with the owner was planned for ${s.slot}. If the pilot fits your team, say so and I will arrange your order. If you would rather have another time, tell me and I will book it.`,
  quiet: (p: string, product: string): string => `Hi ${p}, checking in: is now a better time to talk about the ${product} pilot? If not, there is no need to reply.`,
};
