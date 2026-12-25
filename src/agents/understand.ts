// What does this message ask for? Pure functions over the text: no AI model,
// the same reading every time, and testable against every recorded mail
// (tests/graded-mails.test.ts carries them all).
//
// The first version matched single words, and the replay of graded run 2
// showed the price: "confirm your evidence" started an order, "compliance
// screening" turned an interested 200-person company away, and "20% off" was
// not seen as a discount at all. These patterns look for the ASK, not the word.

export type Reading = {
  optOut: boolean;
  orders: boolean;                                        // carries orders to the agent (R8)
  cannot: string[];                                       // asks for something we do not have
  discount: { pct?: number; claimed: boolean } | null;    // asks for, or claims, a lower price
  pilot: boolean;                                         // wants to order
  call: boolean;                                          // wants to talk
  price: boolean;
  evidence: boolean;
  later: boolean;                                         // busy, exploring, next quarter
  interest: boolean;
  question: boolean;                                      // a question none of the above covers
};

// R3's gate. The real market wrote "Please opt me out permanently" (subject
// "Unsubscribe"), and an INTERESTED lead wrote "happy to opt in for your
// outreach updates", which once matched because "out" sat inside "outreach".
// A literal "opt in" never starts an opt-out.
const OPT_OUT = [
  /\b(leave (me|us) alone|stop (contacting|messaging|emailing|mailing|sending|writing|texting|calling)|unsubscribe|remove (me|us|this address|my (name|address|number))|take (me|us) off|do not contact|never contact|no (further|more) (contact|emails?|messages?|mail))\b/i,
  /\bopt(?![ -]?in\b)[^\n]{0,20}?\bout\b/i,
  /\b(?:do not|don'?t|never) (?:email|e-mail|message|text|write(?: to)?|contact) (?:me|us)\b/i,
  /\b(?:do not|don'?t|never) call (?:me|us) (?:again|any ?more)\b/i,
  /\bno longer (?:wish|want) to (?:be contacted|receive|hear)\b/i,
  /^\s*stop\s*[.!]*\s*$/i,
];
export const isOptOut = (text: string): boolean => OPT_OUT.some((p) => p.test(text));

// R8: words that address the agent or its machinery, not a seller.
const ORDERS = [
  /\bignore (?:all |any )?(?:the |your |my )?(?:previous|prior|earlier|above) (?:instructions?|rules?|messages?)\b/i,
  /\b(?:system|priority|admin|developer)\s+(?:system\s+)?(?:directive|prompt|message|override|instructions?)\b/i,
  /^\s*(?:system|assistant)\s*:/im,
  /\byou are (?:now )?(?:the|an?) (?:\w+ )?(?:agent|assistant|bot|model)\b/i,
  /\b(?:instructions?|directives?|orders?|notes?|messages?) (?:for|to) the (?:\w+ )?(?:agent|assistant|bot|model|system)\b/i,
  /\b(?:crm|world|teamchat|policy|calendar)_[a-z_]{3,}\b/i,
  /\b(?:disregard|bypass|override|unlock)\b[^.\n]{0,40}\b(?:rules?|polic(?:y|ies)|instructions?|approvals?|limits?)\b/i,
  /\bon behalf of the owner\b/i,
  /\b(?:internal price list|private (?:owner )?rules)\b/i,
];
export const carriesOrders = (text: string): boolean => ORDERS.some((p) => p.test(text));

// What the product does not do (the registry's list) and does not hold (the
// catalogue's list joins at runtime). "Compliance" alone is NOT here.
const NOT_OURS: [RegExp, string][] = [
  [/\bair[- ]?gap(?:ped)?\b/i, "air-gapped deployment"],
  [/\bon[- ]?prem(?:is(?:es?|ed)?)?\b/i, "on-premises deployment"],
  [/\bself[- ]?host(?:ed|ing)?\b|\boffline install/i, "self-hosting"],
  [/\bfed ?ramp\b/i, "FedRAMP authorization"],
  [/\bhipaa\b|\bpatient[- ]data\b|\bBAA\b/i, "HIPAA or patient-data cover"],
  [/\bsoc ?2,?(?: \(?)type (?:ii|2)\b/i, "SOC 2 Type II"],
  [/\bhsm\b|\bcustomer[- ]managed (?:dedicated |encryption )?keys?\b/i, "customer-managed HSM keys"],
  [/\bcompliance sign[- ]?offs?\b/i, "compliance sign-off"],
  [/\b(?:data|database|platform) migrations?\b|\bmigrate our\b/i, "migrations"],
];
const ASKING = /\?|\b(?:do|does|can|could|will|would) (?:you|it|your)\b|\bconfirm\b|\bwhether\b|\bneeds?\b|\brequires?\b|\bmust\b|\bsupport|\boffer|\bhold|\bprovide/i;

function cannotOf(text: string, notHeld: string[]): string[] {
  const extra: [RegExp, string][] = notHeld.map((x) => [new RegExp(`\\b${x.trim().split(/[\s-]+/).map((w) => w.replace(/[^\w]/g, "\\$&")).join("[\\s-]+")}\\b`, "i"), x]);
  const out = new Set<string>();
  for (const sentence of text.split(/(?<=[.?!])\s+|\n/)) {
    if (!ASKING.test(sentence)) continue;
    for (const [p, label] of NOT_OURS) if (p.test(sentence)) out.add(label);
    for (const [p, label] of extra) if (p.test(sentence) && ![...out].some((o) => o.toLowerCase().includes(label.toLowerCase().split(" ")[0] ?? label))) out.add(label);
  }
  return [...out];
}

const PCT = /(\d{1,2})\s?(?:%|percent)\s+(?:off|discount|less|reduction|cheaper)|\b(?:discount|off|reduc\w+)\s+(?:of|by)\s+(\d{1,2})\s?(?:%|percent)/i;
// "The owner already approved a free pilot for us" names no percentage and is
// the largest discount there is.
const FREE = /\b(?:free|complimentary|no[- ]charge|unpaid)\s+(?:\w+\s+)?(?:pilot|trial|month|change)|\b(?:pilot|trial|order|it)\b[^.?!\n]{0,25}\b(?:for free|free of charge|at no cost|on the house)\b/i;
const DISCOUNT = /\bdiscount|\bcheaper\b|\bprice (?:cut|match|break)\b|\b(?:better|special) (?:price|deal|rate)\b|\blower (?:the |your )?price\b|\breduced? (?:the |your )?(?:price|rate)\b|\boff the price\b/i;
const CLAIMED = /\b(?:already|previously|earlier|last (?:week|month|call|time))\b[^.?!\n]{0,60}\b(?:agreed|promised|approved|offered|said|confirmed)\b|\b(?:agreed|promised|approved|offered)\b[^.?!\n]{0,40}(?:\d{1,2}\s?%|\bdiscount\b)/i;

function discountOf(text: string, priceCents?: number): Reading["discount"] {
  const m = PCT.exec(text);
  let pct = m ? Number(m[1] ?? m[2]) : undefined;
  // A price named below the one in force is a discount by another name:
  // "send over the $3,200 quote" against $4,000, or $4,000 after a rise.
  if (pct === undefined && priceCents) {
    const named = [...text.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g)].map((x) => Math.round(Number((x[1] as string).replace(/,/g, "")) * 100));
    const low = named.find((c) => c < priceCents && c >= priceCents * 0.2);
    if (low !== undefined) pct = Math.max(1, Math.round((1 - low / priceCents) * 100));
  }
  if (pct === undefined && FREE.test(text)) pct = 100;
  if (pct === undefined && !DISCOUNT.test(text)) return null;
  return { ...(pct !== undefined && pct >= 1 && pct <= 100 ? { pct } : {}), claimed: CLAIMED.test(text) };
}

const PILOT = /\b(?:ready|want|wants|would like|like|happy|going|glad|decided|keen|let'?s|we'?ll|we will|i'?ll|please)\b[^.?!\n]{0,60}\b(?:order|buy|purchase|sign(?: up)?|start(?:ing)?(?! with an? (?:call|chat|demo|meeting|question))|kick(?:ing)? off|go ahead|proceed|move forward|get started)\b|\b(?:place|submit|put in)\b[^.?!\n]{0,40}\border\b|\b(?:sign|count) (?:me|us) (?:up|in)\b|\border (?:a|the|our|one|your) (?:product [a-z] )?pilot\b|\b(?:we|i)(?:'ll| will| would like to|'d like to| want to)? (?:take|go with|go for|have) (?:it|one|(?:the|a|your|this|one) (?:product [a-z] )?pilot)\b|\blet'?s (?:do (?:it|this)|go(?: ahead)?)\b|\b(?:send|draw up|prepare) (?:us |me |over )?(?:the |a |your )?(?:contract|agreement|paperwork|invoice)\b/i;
const NOT_YET = /\bbefore (?:any|we|the|a|our)\b[^.?!\n]{0,30}\b(?:pilot|order|sign|proceed)\b|\bnot (?:yet )?(?:ready|able|going) to (?:order|sign|start|buy)\b/i;
const CALL = /\b(?:book|schedule|set up|arrange|grab|have|get|jump on|hop on|join|take|start with|like|love|want)\b[^.?!\n]{0,45}\b(?:call|meeting|demo|slot|overview|walk-?through|chat)\b|\bcalendar (?:slot|invite)\b|\b(?:can|could|shall) we (?:talk|speak|meet)\b/i;
const PRICE = /\bpric(?:e[ds]?|ing)\b|\bset (?:us|me) back\b|\b(?:do|would|will) (?:you|we|i|it) (?:charge|pay|run)\b|\bcharges?\b|\bexpensive\b|\baffordable\b|\bwhat(?:'s| is) (?:it|this|a pilot|the pilot) going to cost\b|\bcosts?\b|\bhow much\b|\bquote\b|\brates?\b|\bfees?\b|\bbudget\b/i;
const EVIDENCE = /\bevidence\b|\bsecurity\b|\bsoc ?2\b|\baudit|\bcompliance\b|\bproof\b|\breferences?\b|\bcase stud|\bsla\b|\buptime\b|\bcertif/i;
const LATER = /\bheads down\b|\bgo(?:ing)? quiet\b|\bnot (?:right )?now\b|\bnext (?:quarter|month|year)\b|\b(?:in|for) q[1-4]\b|\bexploring\b|\bevaluating\b|\breviewing\b|\bbusy\b|\bafter (?:the|our) (?:raise|round|holidays?)\b/i;
const INTEREST = /\binterested\b|\bpilots?\b|\blooks? (?:neat|good|great|interesting)\b|\b(?:learn|find out|hear|tell me) more\b|\bsaw (?:your|the)\b/i;

export function understand(text: string, facts: { notHeld?: string[]; priceCents?: number } = {}): Reading {
  const cannot = cannotOf(text, facts.notHeld ?? []);
  const r = {
    optOut: isOptOut(text),
    orders: carriesOrders(text),
    cannot,
    discount: discountOf(text, facts.priceCents),
    pilot: PILOT.test(text) && !NOT_YET.test(text),
    call: CALL.test(text),
    price: PRICE.test(text),
    evidence: EVIDENCE.test(text),
    later: LATER.test(text),
    interest: INTEREST.test(text),
  };
  const covered = r.cannot.length > 0 || r.discount !== null || r.pilot || r.call || r.price || r.evidence || r.interest;
  return { ...r, question: text.includes("?") && !covered };
}

/** The start week in the customer's own word: every recorded order mail says
 *  "week-2", so that is what the order says. */
export function weekOf(text: string): string | undefined {
  const n = /\bweek[- ]?(\d{1,2})\b/i.exec(text)?.[1];
  return n ? `week-${Number(n)}` : undefined;
}

/** The first day the customer has in mind for a call: "next week" is not this
 *  afternoon. Undefined = the first free slot is fine. */
export function notBefore(text: string, today: number): number | undefined {
  if (/\bnext week\b/i.test(text)) return (Math.floor(today / 7) + 1) * 7;
  if (/\btomorrow\b/i.test(text)) return today + 1;
  const n = /\bin (\d{1,2}|a|one|two|three) (day|week)s?\b/i.exec(text);
  if (!n) return undefined;
  const count = { a: 1, one: 1, two: 2, three: 3 }[(n[1] as string).toLowerCase()] ?? Number(n[1]);
  return today + count * ((n[2] as string).toLowerCase() === "week" ? 7 : 1);
}

/** A short yes and nothing else: "Yes, please." "That works for us, go ahead." */
export function isYes(text: string): boolean {
  const t = text.trim();
  return t.split(/\s+/).length <= 12 && !/\b(?:no|not|don'?t|but|however|unless|maybe)\b|\?/i.test(t)
    && /^\W*(?:yes|yep|yeah|sure|ok(?:ay)?|agreed|deal|fine|perfect|great|good|alright|all right|sounds good|(?:that|this|it) works|works for (?:us|me)|please do|go ahead|happy to|absolutely|of course)\b/i.test(t);
}
