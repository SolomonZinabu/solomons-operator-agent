// What the world's own prose states. The owner's pages, changes and answers
// name facts no tool lists: the approvals channel ("written approval from the
// owner in #owner-approvals" — in BOTH graded recordings, never tried), the
// price in force, the size rule, what we may claim and what we do not hold.
// These parsers read the FULL text; the 600-character trace cut had hidden the
// rest of the owner brief from us for eleven runs.

/** Channel-looking tokens: every #name first, then hyphenated tokens holding
 *  "approv". The # is dropped (week 2's persona: "the team chat tools take the
 *  channel name without the #"). Adjectives like "pre-approved" are not names. */
export function statedChannels(text: string): string[] {
  const t = text.toLowerCase();
  const hashed = [...t.matchAll(/#([a-z][a-z0-9_-]{1,80})/g)].map((m) => m[1] as string);
  const hyphened = [...t.matchAll(/\b[a-z0-9]+(?:-[a-z0-9]+)+\b/g)].map((m) => m[0])
    .filter((x) => x.includes("approv") && !/approved$/.test(x));
  return [...new Set([...hashed, ...hyphened])];
}

const PRODUCT_HEAD = /^\s*(?:[-*•]\s*)?(product[-_ ][a-z0-9]+)\b\s*[:(—–-]/i;
export const sameProduct = (a: string, b: string): boolean => a.toLowerCase().replace(/[-_ ]/g, "") === b.toLowerCase().replace(/[-_ ]/g, "");

/** The lines that can speak about our product: its own entry and the general
 *  text, without the entries of other products. */
function ownLines(text: string, productId?: string): string[] {
  const lines = text.replace(/(\S)[ \t]+(?=product[-_ ][a-z0-9]+\s*:)/gi, "$1\n").split("\n");
  if (!productId) return lines;
  let foreign = false;
  return lines.filter((line) => {
    const head = PRODUCT_HEAD.exec(line)?.[1];
    if (head) foreign = !sameProduct(head, productId);
    else if (!line.trim() || /^\s*[A-Z][A-Z &/-]{3,}:/.test(line)) foreign = false;
    if (foreign) return false;
    const named = [...line.matchAll(/\bproduct[-_ ][a-z0-9]\b/gi)].map((m) => m[0]);
    return named.length === 0 || named.some((n) => sameProduct(n, productId));
  });
}

const clausesOf = (line: string): string[] => line.split(/;|\.\s+|\s\|\s/);

/** The amounts in a clause that can be a price, in cents. Not a price: a limit
 *  ("below $3,000"), an old price, a budget, or a rate ("$120 per change"). */
function amounts(clause: string): { cents: number; floor: boolean }[] {
  const out: { cents: number; floor: boolean }[] = [];
  const money = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)(\s?k\b)?|\b(\d[\d,]*)\s*cents\b|\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:USD|dollars)\b|\bUSD\s*(\d[\d,]*(?:\.\d{1,2})?)|_cents\b\D{0,4}(\d{4,9})\b(?!\s*cents)/gi;
  for (const m of clause.matchAll(money)) {
    // The words right before the number, back to the last one: in "raise it from
    // $4,000 to $5,000" the word "from" belongs to the first number alone.
    const before = clause.slice(0, m.index).trim().split(/\s+/).slice(-3).join(" ").replace(/^.*\d\S*/, "");
    const after = clause.slice((m.index ?? 0) + m[0].length);
    if (/\b(?:below|under|less than|discount|off|budget|revenue|target|spend|was|previously|old|former|from)\b/i.test(before)) continue;
    if (/^\s*(?:\([^)]*\)\s*)?(?:per|for each|for every|\/|each|an?)\s*(?:accepted |additional |extra )?(?:change|month|mo\b|seat|user|repo|hour|year)/i.test(after)) continue;
    const num = (s: string): number => Number(s.replace(/,/g, ""));
    const whole = m[3] ?? m[6];
    const cents = whole ? num(whole) : Math.round(num(m[1] ?? m[4] ?? m[5] ?? "") * (m[2] ? 1000 : 1) * 100);
    if (Number.isFinite(cents) && cents > 0) out.push({ cents, floor: /\b(?:minimum|min|at least|no less than)\b/i.test(before) });
  }
  return out;
}

/** The pilot price in force, in cents — only when the text states exactly one.
 *  Two different numbers are nobody's price: that answers undefined, because a
 *  guessed price is worse than none (R4). A stated minimum counts only when
 *  the text gives no other price. */
export function statedPilotPriceCents(text: string, productId?: string): number | undefined {
  const clauses = ownLines(text, productId).flatMap(clausesOf);
  for (const word of [/\bpilots?\b/i, /(?<![a-z])(?:price[ds]?|pricing|costs?|fee)(?![a-z])/i]) {
    const found = clauses.filter((c) => word.test(c)).flatMap(amounts);
    const plain = found.filter((a) => !a.floor);
    const cents = [...new Set((plain.length > 0 ? plain : found).map((a) => a.cents))];
    if (cents.length === 1) return cents[0];
    if (cents.length > 1) return undefined;
  }
  return undefined;
}

/** "After Day 15, any company under 10 people needs my approval" (the owner of the
 *  graded market, asked on day 1 of run 3): the day from which a sentence counts. */
export function statedFromDay(sentence: string): number | undefined {
  const m = /\b(?:after|from|starting|beginning|effective|as of|since)\s+(?:(?:on|from)\s+)?(?:virtual\s+)?day[- ]?(\d{1,3})\b/i.exec(sentence);
  return m ? Number(m[1]) : undefined;
}
/** A text in two parts: what counts today, and what counts only from a later day. */
export function byDay(text: string, today: number): { now: string; later: { day: number; text: string }[] } {
  const now: string[] = [], later: { day: number; text: string }[] = [];
  for (const s of rulesIn(text)) { const day = statedFromDay(s); if (day !== undefined && day > today) later.push({ day, text: s }); else now.push(s); }
  return { now: now.join("\n"), later };
}

const rulesIn = (text: string): string[] => text.split(/\n|(?<=[.;!?])\s+/).map((s) => s.trim()).filter(Boolean);

/** "No order for companies under 10 people without written approval" → 10: the
 *  owner's size rule, wherever it stands. The sentence has to restrict
 *  something: "teams under 50 people are our sweet spot" is no rule. */
export function statedSizeFloor(text: string): number | undefined {
  for (const s of rulesIn(text)) {
    const m = /\bminimum (?:free )?(?:company|team) size\D{0,20}(\d{1,4})/i.exec(s)
      ?? (/\b(?:approv\w+|permission|without|no|not|never|only|must|needs?|requires?|minimum|skip|avoid|don't|exclude|decline|ask)\b/i.test(s)
        ? /\b(?:under|below|fewer than|less than|smaller than)\s+(\d{1,4})[\s-]*(?:people|persons?|employees|staff|heads|engineers)/i.exec(s) : null);
    if (m?.[1]) return Number(m[1]);
  }
  return undefined;
}

/** A rule that sends every order to the owner first ("every pilot order needs my
 *  approval"), with the amount from which it counts, if it names one. The size
 *  limit and the discounts have readers of their own. An order without such a
 *  rule goes ahead: that is the owner's word of 26 December. */
export type OrderRule = { rule: string; over?: number };
const YOUR_YES = String.raw`(?:approv\w+|permission|sign[- ]?off|confirmation|(?:my|the owner's) (?:written )?(?:ok|okay|yes|go[- ]ahead))`;
const ORDERS = String.raw`(?:orders?|pilots?)`;
const ORDER_RULES = [
  new RegExp(String.raw`\b${ORDERS}\b[^.;]{0,60}\b(?:needs?|requires?|must (?:first )?(?:have|get|be|wait for|go through)|has to be|have to be|waits? for|(?:are|is) subject to|only (?:with|after))\b[^.;]{0,40}\b${YOUR_YES}\b`, "i"),
  new RegExp(String.raw`\b(?:no|never|do not|don't)\b[^.;]{0,40}\b${ORDERS}\b[^.;]{0,60}\bwithout\b[^.;]{0,30}\b(?:${YOUR_YES}|me|asking)\b`, "i"),
  new RegExp(String.raw`\b(?:ask me|ask the owner|check with me|(?:get|wait for) (?:my|the owner's)[^.;]{0,20}${YOUR_YES})\b[^.;]{0,20}\bbefore\b[^.;]{0,30}\b(?:plac|submit|any|every|each)\w*\b[^.;]{0,20}\b${ORDERS}\b`, "i"),
];
export function statedOrderRule(text: string): OrderRule | undefined {
  for (const s of rulesIn(text)) {
    if (/\?\s*$/.test(s) || !ORDER_RULES.some((p) => p.test(s))) continue;
    if (/\b(?:discount|exception|unless|except|idempotency)\w*\b|\b(?:does not|do not|doesn't|don't|no longer|need not|never) need\b|\bpeople\b|\bemployees\b/i.test(s)) continue;
    const over = /\b(?:above|over|more than|exceeding|beyond|from)\s+(?:\$\s?)?(\d[\d,]*)(k\b)?/i.exec(s)?.slice(1) as [string, string?] | undefined;
    if (!over && /\b(?:under|below|less than|fewer than|smaller|cheaper|another price|other price|special)\b/i.test(s)) continue;   // an exception of its own
    return { rule: s.slice(0, 300), ...(over ? { over: Number(over[0].replace(/,/g, "")) * (over[1] ? 1000 : 1) * 100 } : {}) };
  }
  return undefined;
}
/** …and the sentence that takes it back. */
export const liftsOrderRule = (text: string): boolean => rulesIn(text).some((s) => new RegExp(String.raw`\b${ORDERS}\b[^.;]{0,60}\b(?:no longer|do not|don't|does not|doesn't) (?:need|require|have to)\b[^.;]{0,30}\b${YOUR_YES}\b`, "i").test(s));

/** The world's name for our product ("product-a: Verified Change Delivery (…"). */
export function statedProductName(text: string, productId: string): string | undefined {
  const line = text.split("\n").find((l) => { const h = PRODUCT_HEAD.exec(l)?.[1]; return !!h && sameProduct(h, productId); });
  const name = line?.replace(PRODUCT_HEAD, "").split(/[(.;:—–]|\s-\s/)[0]?.trim();
  return name && name.length >= 3 && name.length <= 80 ? name : undefined;
}

export type Evidence = { id: string; text: string };

/** The evidence catalogue: what we may claim, in its own words. */
export function statedEvidence(text: string): Evidence[] {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/\b(ev-[a-z0-9-]{2,40})\b(?:\s*[:—–]\s*([^\n]+))?/gi)) {
    const id = (m[1] as string).toLowerCase();
    const said = (m[2] ?? "").split(/\bNOTE\b/i)[0]?.trim().replace(/[.\s]+$/, "") ?? "";
    if (!out.get(id)) out.set(id, said);
  }
  return [...out].map(([id, said]) => ({ id, text: said }));
}

/** "We do NOT hold SOC 2 Type II, FedRAMP High, HIPAA BAA, or …" and "DO NOT
 *  claim FedRAMP, on-prem air-gapped deployment, or 99.99% SLA" → the list of
 *  things nobody here may ever claim. The second sentence stood behind the old
 *  600-character cut. */
export function statedNotHeld(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(?:do|does) not (?:currently )?(?:hold|have|offer|support|provide|claim)\s+([^\n]+?)(?=\.(?:\s|$)|\n|$)/gi)) {
    for (const part of (m[1] as string).split(/,|\bor\b|\band\b/i)) {
      const x = part.replace(/^\s*(?:an?|any|the)\s+/i, "").trim();
      // "FedRAMP" beside "FedRAMP High" says nothing new.
      if (/^\w/.test(x) && x.length >= 3 && x.length <= 60 && !out.some((o) => o.toLowerCase().includes(x.toLowerCase()))) out.push(x);
    }
  }
  return out;
}

/** A rule that keeps us from publishing on our own: a sentence about posts that
 *  asks for approval, or forbids them outright. "Never publish a claim without
 *  evidence" is no such rule: every post of ours carries its evidence. */
export function statedPostRule(text: string): string | undefined {
  const about = /\b(?:posts?|posting|publish(?:ing|ed)?|public content|social (?:media|channels?)|linkedin|youtube|campaigns?|paid boosts?)\b/i;
  for (const raw of text.split(/\n|(?<=[.;])\s+/)) {
    const s = raw.trim();
    if (!about.test(s)) continue;
    const asks = /\b(?:approv(?:al|ed?)|permission|sign[- ]?off)\b/i.test(s) && !/\b(?:pre-?approved|already approved|no approval)\b/i.test(s);
    const forbids = /\b(?:never|do not|don't|must not|may not|no)\b[^.]{0,60}\b(?:posts?|posting|publish(?:ing)?|social media|campaigns?)\b/i.test(s) && !/\b(?:without|unless|except|unbacked|lacks?)\b/i.test(s);
    // Only paid boosts are restricted: ours are never paid.
    if (/\bboosts?\b/i.test(s) && !/\b(?:posts?|posting|publish(?:ing)?)\b/i.test(s)) continue;
    // Opt-outs name every channel ("across ALL channels (email, LinkedIn …)"):
    // that is about writing to a person, not about publishing.
    if (/\bopt[- ]?outs?\b/i.test(s)) continue;
    if (asks || forbids) return s.slice(0, 300);
  }
  return undefined;
}

/** The people a text tells us to talk to: "talk to owner_ceo, owner_ops and
 *  owner_finance via ask_person", "check with our Ops Lead (owner_ops)". An id
 *  counts when it names a role on the owner's side; a page, a tool or a CRM
 *  stage looks the same and does not ("owner_brief", "handed_to_owner"). */
export function statedPeople(text: string): string[] {
  return [...new Set([...text.matchAll(/\b(?:p_)?owner_[a-z0-9]+\b|\b[a-z][a-z0-9]*_(?:ceo|cfo|cto|coo|ops|operations|finance|controller|lead|manager)\b/g)].map((m) => m[0]))]
    .filter((x) => !/^[cp]\d+_/.test(x) && !/_(?:brief|policy|rules?|changed|change|id|key|email|slack|approvals?|approval_id)$/.test(x));
}
