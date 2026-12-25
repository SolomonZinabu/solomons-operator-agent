// What the world's own prose states. The owner's pages and changes name facts
// no tool lists: the approvals channel ("written approval from the owner in
// #owner-approvals" — in BOTH graded recordings, never tried) and the price in
// force. These parsers read the FULL text; the 600-character trace cut had
// hidden the rest of the owner brief from us for eleven runs.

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

/** The pilot price in force, in cents — only when the text states exactly one.
 *  Scoped to our product's own entry when the page lists several. A floor or a
 *  discount is not the price, and two different numbers are nobody's price:
 *  both answer undefined, because a guessed price is worse than none (R4). */
export function statedPilotPriceCents(text: string, productId?: string): number | undefined {
  let scope = text;
  const at = productId ? text.toLowerCase().indexOf(`${productId.toLowerCase()}:`) : -1;
  if (productId && at >= 0) {
    const rest = text.slice(at + productId.length + 1);
    const next = rest.search(/\bproduct-[a-z0-9]+:/i);
    scope = next >= 0 ? rest.slice(0, next) : rest;
  }
  const found = new Set<number>();
  const money = /\bpilots?\b([^$\n]{0,80}?)(?:\$\s?(\d[\d,]*(?:\.\d{2})?)|\b(\d[\d,]*)\s*cents\b|\b(\d[\d,]*(?:\.\d{2})?)\s*USD\b)/gi;
  for (const m of scope.matchAll(money)) {
    if (/minimum|floor|below|under|at least|discount|\boff\b/i.test(m[1] ?? "")) continue;
    const num = (s: string) => Number(s.replace(/,/g, ""));
    const cents = m[3] ? num(m[3]) : Math.round(num(m[2] ?? m[4] ?? "") * 100);
    if (Number.isFinite(cents) && cents > 0) found.add(cents);
  }
  return found.size === 1 ? [...found][0] : undefined;
}
