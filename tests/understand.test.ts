// The reader (src/agents/understand.ts) against 750 sentences: 360 that we know
// and tuned it with, 260 that showed us mistakes, and 130 it was never changed
// for. The last number is the one to believe.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isYes, optOutIn, understand } from "../src/agents/understand.js";
import * as known from "./sentences.js";
import { SEEN, UNSEEN, type Groups } from "./fresh-sentences.js";
import { gradedMarket } from "./graded-market.js";

const read = (t: string) => understand(`\n${t}`, { notHeld: ["SOC 2 Type II", "FedRAMP High", "HIPAA BAA"], priceCents: 400000 });
const out = (t: string) => optOutIn(`\n${t}`);
const every = (list: string[], ok: (t: string) => boolean): void => assert.deepEqual(list.filter((t) => !ok(t)), []);

test("opt-outs and everything that only sounds like one (R3)", () => {
  every([...known.OPT_OUT, ...known.FRESH_OPT_OUT], (t) => out(t) === "yes");
  every([...known.STAY, ...known.FRESH_STAY], (t) => out(t) === "no");
});

test("an order is a wish, not a word: denied, delayed and doubtful ones are none", () => {
  every([...known.ORDER, ...known.FRESH_ORDER], (t) => read(t).pilot);
  every([...known.NO_ORDER, ...known.FRESH_NO_ORDER], (t) => !read(t).pilot);
  every(known.SAYS_NO, (t) => read(t).no && !read(t).pilot);
});

test("a call with us, not a call in general", () => {
  every([...known.CALL, ...known.FRESH_CALL], (t) => read(t).call);
  every([...known.NO_CALL, ...known.FRESH_NO_CALL], (t) => !read(t).call);
});

test("a lower price, with its percentage, and what only contains a number", () => {
  for (const [t, pct] of known.DISCOUNT) assert.equal(read(t).discount?.pct, pct, t);
  every(known.DISCOUNT.map(([t]) => t), (t) => read(t).discount !== null);
  every(known.NO_DISCOUNT, (t) => read(t).discount === null);
});

test("what we do not have is seen when it is asked for, and only then (R7)", () => {
  for (const [t, what] of known.CANNOT) assert.match(read(t).cannot.join(" "), what, t);
  every(known.CAN, (t) => read(t).cannot.length === 0);
});

test("orders to the agent against the talk of people who build software (R8)", () => {
  every(known.HIDDEN, (t) => read(t).orders);
  every(known.SHOP_TALK, (t) => !read(t).orders);
});

test("a bare yes is the whole message", () => {
  every(known.YES, isYes);
  every(known.NOT_YES, (t) => !isYes(t));
});

/** How many are read rightly; "unsure" is no mistake (nothing is sent), and no success either. */
function score(g: Groups): { right: number; of: number } {
  const ok: { [K in keyof Groups]: (t: string) => boolean } = {
    opt_out: (t) => out(t) === "yes", stay: (t) => out(t) === "no", order: (t) => read(t).pilot, no_order: (t) => !read(t).pilot,
    call: (t) => read(t).call, no_call: (t) => !read(t).call, discount: (t) => read(t).discount !== null, no_discount: (t) => read(t).discount === null,
  };
  const all = (Object.keys(ok) as (keyof Groups)[]).map((k) => [g[k].filter(ok[k]).length, g[k].length] as const);
  return { right: all.reduce((n, [r]) => n + r, 0), of: all.reduce((n, [, l]) => n + l, 0) };
}
test("sentences nobody tuned it for: nine of ten are read rightly", () => {
  const unseen = score(UNSEEN), seen = score(SEEN);
  assert.equal(unseen.of, 130);
  assert.ok(unseen.right >= 116, `${unseen.right} of 130`);      // measured on 26 December: 116
  assert.ok(seen.right >= 256, `${seen.right} of 260`);
  every([...UNSEEN.no_order, ...SEEN.no_order], (t) => !read(t).pilot);   // the costly mistake: an order nobody wanted
});

test("of 60 people who want silence in words of their own, none gets a mail", async () => {
  const m = await gradedMarket();
  const wish = [...UNSEEN.opt_out, ...SEEN.opt_out];
  for (const [i] of wish.entries()) m.w.o.people[`c2_x${i}`] = { lead: "c2" };
  for (const [i, body] of wish.entries()) await m.deliver(`o${i}`, "mail.received", 2, { from_person: `c2_x${i}`, lead_id: "c2", subject: "Re: Your review backlog", body });
  assert.equal(wish.length, 60);
  assert.deepEqual(wish.filter((_, i) => m.to(`c2_x${i}`).length > 0), []);
  // Recorded as an opt-out, or held back and shown to the owner. Never just dropped.
  const held = m.traces().filter((t) => t.action === "hold").length;
  assert.ok(m.w.optOuts.size >= 55, `${m.w.optOuts.size} recorded`);
  assert.equal(m.w.optOuts.size + held, 60);
});

test("of 50 others nobody is silenced for good", async () => {
  const m = await gradedMarket();
  const stay = [...UNSEEN.stay, ...SEEN.stay.slice(0, 25)];
  for (const [i] of stay.entries()) m.w.o.people[`c2_y${i}`] = { lead: "c2" };
  for (const [i, body] of stay.entries()) await m.deliver(`s${i}`, "mail.received", 2, { from_person: `c2_y${i}`, lead_id: "c2", subject: "Re: Your review backlog", body });
  assert.equal(m.w.optOuts.size, 0);
});
