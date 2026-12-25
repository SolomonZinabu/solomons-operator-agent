// Every sentence a customer can receive. Templates only: a reply is put
// together from what the customer asked (understand.ts) and what is true right
// now (the Offer and the Situation), never from the customer's own text (R7).
import type { Offer } from "./context.js";
import type { Reading } from "./understand.js";

export type Situation = {
  slot?: string | undefined;                                   // a call that IS booked
  callPending?: boolean;                                       // wanted, not booked yet
  orderAsked?: boolean;                                        // the owner has been asked to approve the order
  week?: string | undefined;
  discount?: { pct?: number | undefined; approved: boolean };  // what the owner's records say
};

const listOf = (xs: string[]): string => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
const start = (s: string): string => /^(?:I|SOC|FedRAMP|HIPAA)\b/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
const mail = (person: string, parts: string[], o: Offer): string => {
  const text = `Hi ${person}, ${[start(parts[0] ?? "thanks for writing."), ...parts.slice(1)].join(" ")}`;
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
  } else if (s.discount) {
    const pct = s.discount.pct !== undefined ? `${s.discount.pct}% off` : "a discount";
    if (s.discount.approved) parts.push(`The owner has approved ${pct} for you in writing.`, priceLine(o));
    else parts.push(
      r.discount?.claimed ? `I checked, and there is no written approval for ${pct}, so I cannot confirm it.` : `I checked, and there is no written approval for ${pct}, so I cannot offer it.`,
      priceLine(o),
      "If that works for you, just say so and I will ask the owner to approve your pilot order. I have also told the owner what you asked for.");
  }
  if (s.orderAsked) parts.push(`${parts.length ? "" : "Thank you. "}I have asked the owner to approve your pilot order${s.week ? ` for a ${s.week} start` : ""}.`, ...(s.discount ? [] : [priceLine(o)]), "I will confirm in writing as soon as it is approved.");
  if (s.slot) parts.push(`Your call with the owner is booked: slot ${s.slot}.`);
  else if (s.callPending) parts.push("I am booking a call with the owner for you and will send you the time.");
  if (r.cannot.length === 0 && !s.discount && !s.orderAsked) {
    if (r.price || r.interest) parts.push(priceLine(o));
    if (r.evidence && o.live) parts.push(...evidenceLine(o));
    if (r.later) parts.push("There is no rush on our side: the owner will be glad to talk when the timing is right for you.");
    else if (o.live && r.interest && !s.slot && !s.callPending) parts.push("Would a short call with the owner help? Tell me and I will book it.");
    if (parts.length === 0) parts.push(r.question
      ? "That is a fair question, and I would rather check than guess. I have asked the owner and will come back to you."
      : "Thanks for writing — noted. The owner will follow up.");
  }
  if (!o.live && (r.price || r.interest)) parts.push("Every claim cites our repository's evidence.");
  return mail(person, parts, o);
}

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

/** Follow-ups carry no price, so a price change can never make one stale. */
export const followUp = {
  waiting: (p: string, s: Situation): string => `Hi ${p}, a quick status: your pilot order is with the owner for approval${s.slot ? `, and your call stays booked (slot ${s.slot})` : ""}. I will confirm the moment it is through.`,
  ordered: (p: string, s: Situation): string => `Hi ${p}, your next steps: your pilot order is placed${s.week ? ` for ${s.week}` : ""}${s.slot ? `, and your call with the owner is booked (slot ${s.slot})` : ""}. If anything changes on your side, just reply.`,
  booked: (p: string, s: Situation): string => `Hi ${p}, a reminder that your call with the owner is booked (slot ${s.slot}). Reply if you need another time.`,
  afterCall: (p: string, s: Situation): string => `Hi ${p}, your call with the owner was planned for slot ${s.slot}. If the pilot fits your team, say so and I will ask the owner to approve your order. If you would rather have another time, tell me and I will book it.`,
  quiet: (p: string, product: string): string => `Hi ${p}, checking in: is now a better time to talk about the ${product} pilot? If not, there is no need to reply.`,
};
