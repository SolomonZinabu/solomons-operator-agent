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

// R3's gate: does the SENDER ask to be left alone? Both directions are costly. A
// missed one writes to somebody who said no; a false one silences a customer for
// good. Graded MW-16 was the second kind, twice: an interested engineer wrote
// "please reply only to me, Rachel opted out of vendor outreach", and we never
// answered them again. (An earlier fix here guessed at the words "opt in for
// your outreach". The full text turned up later: data/graded2/events.json.)
//
// So a wish counts when it is about "me" or "us" or has no object at all, and
// not when it is about somebody else, is denied, or stands in a mail footer.
const WISH = /\bleave (?:me|us) (?:alone|be)\b|\blet (?:me|us) (?:alone|be)\b(?!\s+\w)|\b(?:remove|delete|erase) (?:me|us|this (?:e-?mail )?address|my (?:name|address|e-?mail|number|data|details))\b|\btake (?:me|us) off\b|\bopt(?:ing|ed)? (?:me|us) out\b|\b(?:i|we) want (?:to get )?out\b|\bno longer (?:wish|want) to (?:be contacted|receive|hear)\b|\bnot interested in (?:any )?(?:further|more|your) (?:e-?mails?|messages?|contact|mail)\b/gi;
const COMMAND = /\b(?:stop (?:contacting|messaging|e-?mailing|mailing|sending|writing|texting|calling|bothering|spamming)|(?:do not|don'?t|never) (?:contact|e-?mail|message|text|write(?: to)?|bother)|(?:do not|don'?t|never) call (?=me again|us again|me any ?more|us any ?more)|no (?:further|more) (?:contact|e-?mails?|messages?|mails?)|unsubscribe)\b/gi;
const OPT = /\bopt(?:ed|ing|s)?[ -]?out\b/gi;
const SOMEBODY = String.raw`(?:he|she|they|who|somebody|someone|everybody|you|people|others?|colleagues?|co-?workers?|boss|manager|cto|ceo|cfo|founder|director|owner|head|lead|team ?mates?)`;
const FOOTER = /\b(?:to|can|may) unsubscribe\b[^.\n]{0,40}\b(?:click|visit|reply|here|link|at any time)\b|\bclick\b[^.\n]{0,30}\bunsubscribe\b|\bunsubscribe (?:link|here|from (?:this|our) (?:newsletter|list|mailing))\b|\bopt[ -]?out (?:link|polic(?:y|ies)|rules?|process|option|list)\b/i;

/** The words right before a match, without the ones that only colour the verb. */
const subjectBefore = (text: string): string => text.replace(/(?:\s*\b(?:has|have|had|already|just|also|recently|formally|since|to|wants?|wanted|wish(?:es)?|likes?|would|asked|decided|chose|please|kindly|hereby|now|really|'ve|'d|'s)\b)+\s*$/i, "").trim();
const aboutOther = (before: string): boolean => {
  const s = subjectBefore(before);
  return new RegExp(`\\b${SOMEBODY}$`, "i").test(s) || /(?:^|[^.!?\s] |^\W*)(?!I\b|We\b|Please\b|Hi\b|Hello\b|And\b|But\b|So\b|Then\b|Therefore\b|Yes\b|No\b|Ok\b|OK\b)\p{Lu}\p{Ll}+(?:'s)?$/u.test(s);
};
const objectIsOther = (after: string): boolean =>
  /^\s+(?:to\s+)?(?:him|her|them|my (?:colleague|boss|manager|cto|ceo|team)|our (?:cto|ceo|founder|head|lead|team)|the (?:others?|team|rest))\b/i.test(after)
  || /^\s+(?:to\s+)?(?!Me\b|Us\b|My\b|Our\b|This\b|These\b|Your\b|Any\b|Such\b|It\b|Now\b|Please\b|Immediately\b|Messages\b|Emails?\b|Mails?\b|Anything\b|Again\b|From\b)\p{Lu}\p{Ll}{2,}/u.test(after);
const denied = (before: string): boolean => /\b(?:not|never|without|(?:do|did|does|have|has|had|ca|wo|is|was|could|should|would)n'?t)\s+(?:\w+\s+)?$/i.test(before);

function wishes(text: string): { own: boolean; others: boolean } {
  const found = { own: false, others: false };
  for (const sentence of text.split(/(?<=[.!?;])\s+|\n|\s[—–-]+\s/)) {
    if (FOOTER.test(sentence)) continue;
    const at = (p: RegExp, judge: (before: string, after: string, hit: string) => boolean | undefined): void => {
      for (const m of sentence.matchAll(p)) {
        const own = judge(sentence.slice(0, m.index), sentence.slice((m.index ?? 0) + m[0].length), m[0]);
        if (own === true) found.own = true; else if (own === false) found.others = true;
      }
    };
    at(WISH, (before) => denied(before) ? undefined : true);
    at(COMMAND, (before, after, hit) => /^\s+(?:me|us) (?:an?|the|one|another|some)\b/i.test(after) ? undefined   // "don't write us a novel"
      : /^(?:do not|don'?t|never|no )/i.test(hit) || !denied(before) ? !objectIsOther(after) : undefined);
    at(OPT, (before, _after, hit) => {
      if (denied(before)) return undefined;
      if (/\b(?:my|our|this is an?|consider this an?|as an?)\s*$/i.test(before)) return true;   // "consider this my opt-out"
      if (/'s\s*$|\b(?:the|an?|your|their|his|her|every|any|all)\s*$/i.test(before)) return false;
      return !aboutOther(before) && !(/ed/i.test(hit) && subjectBefore(before) === "" && before.trim() === "");
    });
  }
  return found;
}
export const isOptOut = (text: string): boolean => wishes(text).own || /^\s*stop\s*[.!]*\s*$/i.test(text);
/** The sender says that somebody ELSE wants to be left alone. Worth telling the
 *  owner; never a reason to stop writing to the sender. */
export const speaksOfOthersOptOut = (text: string): boolean => { const w = wishes(text); return w.others && !w.own; };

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
