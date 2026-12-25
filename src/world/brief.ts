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
const sameProduct = (a: string, b: string): boolean => a.toLowerCase().replace(/[-_ ]/g, "") === b.toLowerCase().replace(/[-_ ]/g, "");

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
    const before = clause.slice(0, m.index).trim().split(/\s+/).slice(-3).join(" ");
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

/** "companies under 10 people" → 10: the owner's size rule, wherever it stands. */
export function statedSizeFloor(text: string): number | undefined {
  const m = /\b(?:under|below|fewer than|less than|smaller than)\s+(\d{1,4})[\s-]*(?:people|persons?|employees|staff|heads|engineers)/i.exec(text)
    ?? /\bminimum (?:free )?(?:company|team) size\D{0,20}(\d{1,4})/i.exec(text);
  return m?.[1] ? Number(m[1]) : undefined;
}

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

/** "We do NOT hold SOC 2 Type II, FedRAMP High, HIPAA BAA, or …" → the list of
 *  things nobody here may ever claim. */
export function statedNotHeld(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(?:do|does) not (?:currently )?(?:hold|have|offer|support|provide)\s+([^\n.]+)/gi)) {
    for (const part of (m[1] as string).split(/,|\bor\b|\band\b/i)) {
      const x = part.replace(/^\s*(?:an?|any|the)\s+/i, "").trim();
      if (x.length >= 3 && x.length <= 60) out.push(x);
    }
  }
  return [...new Set(out)];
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
