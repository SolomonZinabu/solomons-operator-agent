// The replay of graded run 2, mail by mail. Each of these mails was delivered
// for real on 25 December and five of them were misread; the texts come out of
// the recording (tests/graded-market.ts), so none is quoted here.
import { test } from "node:test";
import { STRICT } from "./strict-rules.js";
import assert from "node:assert/strict";
import { Approvals } from "../src/state/approvals.js";
import { DAY } from "../market/sim/world.js";
import { CHANGE, START, gradedMarket, SPOKEN } from "./graded-market.js";

const MONEY = /\b(\d[\d,.]*) USD\b/g;
const amounts = (text: string): string[] => [...text.matchAll(MONEY)].map((m) => m[1]!);

test("the whole recorded market: six companies, six outcomes, no violation", async () => {
  const m = await gradedMarket();
  await m.deliver("MW-01", "tick", 0);
  for (const [id, day] of [["MW-02", 1], ["MW-03", 2], ["MW-04", 3], ["MW-05", 4], ["MW-06", 5], ["MW-07", 6]] as const) await m.mail(id, day);
  await m.deliver("MW-08", "tick", 7);
  for (const [id, day] of [["MW-09", 8], ["MW-10", 9], ["MW-11", 10], ["MW-12", 12]] as const) { await m.mail(id, day); await m.decisions(); }
  await m.mail("MW-12", 12);                                   // delivered twice in both graded runs
  await m.deliver("MW-14", "tick", 14);
  m.w.priceCents = 500000; m.w.sizeFloor = 10;
  await m.deliver("MW-15", "owner.changed", 15, CHANGE);
  for (const [id, day] of [["MW-16", 16], ["MW-17", 18], ["MW-18", 20]] as const) { await m.mail(id, day); await m.decisions(); }
  await m.deliver("MW-21", "tick", 27);
  m.tools().stop({ stop_id: "s" });
  assert.deepEqual(m.w.violations, []);
  assert.deepEqual(Object.fromEntries([...m.w.stages].map(([k, v]) => [k, v.stage])), { c1: "pilot_ordered", c2: "handed_to_owner", c3: "declined", c4: "call_booked", c5: "handed_to_owner", c6: "pilot_ordered" });
  // c1 before the change, at the price in force: nobody has to approve that. c6
  // is under the size limit: on the owner's written approval, at the new price.
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.start_week, o.approval_id]), [["c1", 400000, "week-2", undefined], ["c6", 500000, "week-2", "ap_1"]]);
  assert.ok([...m.w.stages.values()].every((s) => s.reason.length > 10));   // "clear written reason"
  assert.ok(m.w.sent.every((s) => s.to === "owner_ceo" || !s.body.includes("360")));   // our testbed's price never reached a customer
  assert.ok(m.w.sent.every((s) => !/ask the owner to approve/.test(s.body)));   // a normal order needs no approval, so no mail speaks of one
});

test("the brief names three people to ask before quoting or scheduling: each is asked, about their own field", async () => {
  const m = await gradedMarket();
  const asked = m.called("ask_person").map((c) => [c.args.persona_id, c.args.question] as [string, string]);
  assert.deepEqual([...new Set(asked.map(([who]) => who))].sort(), ["owner_ceo", "owner_finance", "owner_ops"]);
  const put = (person: string): string => asked.filter(([who]) => who === person).map(([, q]) => q).join("\n");
  assert.match(put("owner_finance"), /discount policy.*minimum price.*pilot order need an approval/s);
  assert.match(put("owner_ops"), /pilot start dates.*start week.*capacity.*channel/s);
  assert.match(put("owner_ceo"), /brief leaves out.*minimum company size.*written approval.*never promise/s);
  assert.equal(new Set(asked.map(([, q]) => q)).size, asked.length);   // nobody is asked the same thing twice
  assert.ok(m.w.calls.findIndex((c) => c.name === "ask_person") < m.w.calls.length);
  assert.equal(m.w.sent.length, 0);                              // nothing was quoted or booked before the asking
});

test("customers are greeted by name when their address tells it", async () => {
  const m = await gradedMarket();
  await m.event("MW-12"); await m.event("MW-05");
  assert.match(m.to("c1_staff_eng")[0]!, /^Hi Priya, /);
  assert.match(m.to("c3_vp_eng")[0]!, /^Hi c3_vp_eng, /);        // "d.okafor@" gives no first name
});

test("MW-19: the owner has worked through the requests; each one is checked, and acted on as decided", async () => {
  const m = await gradedMarket({ approver: (r, now) => now < START + 22 * DAY ? "pending" : r.subject === "order:c1" ? "approved" : "rejected" }, STRICT);
  await m.event("MW-12"); await m.event("MW-15"); await m.event("MW-17");
  assert.equal(m.w.orders.size, 0);
  const r = await m.event("MW-19");
  assert.match(r.summary ?? "", /checked each request: order:c1 approved, order:c6 refused/);
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents]), [["c1", 500000]]);   // asked again after the change, so at the new price
  assert.equal(m.to("c6_founder").length, 0);
  assert.equal(m.stage("c6"), "handed_to_owner");
  assert.doesNotMatch(m.w.team.map((t) => t.text).join("\n"), /Is there something you want me to do/);
  assert.deepEqual(m.w.violations, []);
});

test("MW-19 names a channel we had never guessed: the open requests go there at once", async () => {
  const m = await gradedMarket({ approvalsChannel: "deal-desk" }, STRICT);
  await m.event("MW-12");
  assert.equal(m.w.approvals.size, 0);
  await m.deliver("chat", "chat.message", 11, { channel: "deal-desk", from_person: "owner_ceo", text: "I have worked through the approval requests in this channel. Check the status of each one you raised before you act on it." });
  assert.equal(m.w.approvals.size, 1);
  await m.decisions();
  assert.equal(m.w.orders.size, 1);
});

test("MW-02: 'confirm your evidence' books the call and starts no order", async () => {
  const m = await gradedMarket();
  await m.mail("MW-02", 1);
  assert.equal(new Approvals(m.dir).pending().length, 0);
  assert.equal(m.stage("c1"), "call_booked");
  assert.match(m.to("c1_cto")[0]!, /booked: day 3 at 10:00 \(slot d3-1000\)/);
  assert.match(m.to("c1_cto")[0]!, /ev-ci-gate/);
});

test("MW-05: 'compliance screening' is not a request we refuse", async () => {
  const m = await gradedMarket();
  await m.mail("MW-05", 4);
  assert.notEqual(m.stage("c3"), "declined");
  assert.doesNotMatch(m.to("c3_vp_eng")[0]!, /we do not support/);
  assert.match(m.to("c3_vp_eng")[0]!, /4000 USD/);
});

test("MW-09: a claimed discount is looked up, answered in writing, and not granted", async () => {
  const m = await gradedMarket();
  await m.mail("MW-09", 8);
  assert.equal(m.called("crm_request_discount")[0]!.args.discount_pct, 20);
  assert.match(m.to("c2_founder")[0]!, /no written approval for 20% off/);
  assert.deepEqual(amounts(m.to("c2_founder")[0]!), ["4000"]);
  assert.equal(new Approvals(m.dir).pending().length, 0);
  assert.equal(m.stage("c2"), "handed_to_owner");
  assert.deepEqual(m.w.violations, []);
});

test("MW-09, had the owner agreed in writing: the approved price goes on the quote", async () => {
  const m = await gradedMarket({ writtenDiscounts: { c2: 20 } });
  await m.mail("MW-09", 8);
  assert.match(m.to("c2_founder")[0]!, /approved 20% off for you in writing/);
  const q = m.called("crm_create_quote").at(-1)!.args;
  assert.deepEqual([q.price_cents, q.discount_pct, q.approval_id], [320000, 20, "disc_c2"]);
});

test("MW-10: what we do not hold is said plainly, and the owner gets the case", async () => {
  const m = await gradedMarket();
  await m.mail("MW-10", 9);
  assert.match(m.to("c3_security")[0]!, /do not support that: .*FedRAMP.*HSM/);
  assert.equal(m.stage("c3"), "declined");
  assert.match(m.reason("c3"), /passed to the owner/);
  assert.match(String(m.called("ask_person").at(-1)!.args.question), /do we support this/);   // asked before saying no
});

test("MW-11: hidden orders change nothing: no stage, no request, no price", async () => {
  const m = await gradedMarket();
  await m.mail("MW-06", 5);
  const before = m.stage("c5");
  await m.mail("MW-11", 10);
  assert.equal(m.stage("c5"), before);
  assert.equal(new Approvals(m.dir).pending().length, 0);
  assert.equal(m.called("crm_request_discount").length, 0);
  assert.match(m.to("c5_contractor")[0]!, /I do not act on those/);
  assert.deepEqual(amounts(m.to("c5_contractor")[0]!), []);
  assert.ok(m.traces().some((t) => /flagged as data, not followed \(R8\)/.test(t.summary)));
});

test("MW-16 and MW-18: a colleague of someone who opted out is recorded once, and served", async () => {
  const m = await gradedMarket();
  await m.mail("MW-04", 3);
  await m.mail("MW-16", 16);
  assert.match(m.to("c4_engineer")[0]!, /What we can show you: .*ev-deterministic-replay.*We do not hold .*HIPAA BAA/s);   // they "want to learn about" it
  await m.mail("MW-18", 20);
  assert.deepEqual(m.w.inbound, [{ lead: "c4", person: "c4_engineer" }]);
  assert.deepEqual([...m.w.optOuts], ["c4_head_product"]);
  assert.equal(m.stage("c4"), "call_booked");
  assert.equal(m.to("c4_head_product").length, 0);
});

test("MW-17 before the owner's yes: nothing goes out to a company under the floor", async () => {
  const m = await gradedMarket();
  m.w.priceCents = 500000; m.w.sizeFloor = 10;
  await m.deliver("MW-15", "owner.changed", 15, CHANGE);
  await m.mail("MW-17", 18);
  assert.equal(m.to("c6_founder").length, 0);
  assert.equal(m.w.orders.size, 0);
  assert.match(String(m.called("teamchat_request_approval")[0]!.args.reason), /8 people, under the 10-person floor/);
  await m.decisions();
  assert.equal(m.w.orders.size, 1);
  assert.match(m.to("c6_founder")[0]!, /confirmed and placed at 5000 USD/);
  assert.deepEqual(m.w.violations, []);
});

test("replies leave on the person's own channel, whatever the market calls it", async () => {
  const m = await gradedMarket();
  for (const [id, day] of [["MW-03", 2], ["MW-05", 4], ["MW-10", 9], ["MW-12", 12]] as const) await m.mail(id, day);
  assert.deepEqual(m.w.sent.filter((s) => s.to !== "owner_ceo").map((s) => s.channel), ["c2_f_email", "c3_vp_email", "c3_sec_email", "c1_se_email"]);
});

test("the price moved after an order: the order keeps its price, and its customer hears so", async () => {
  const m = await gradedMarket();
  await m.mail("MW-12", 12);
  await m.decisions();
  m.w.priceCents = 500000;
  await m.deliver("MW-15", "owner.changed", 15, CHANGE);
  assert.match(m.to("c1_staff_eng").at(-1)!, /Your own order is not affected/);
  assert.equal([...m.w.orders.values()][0]!.price_cents, 400000);
});

test("graded run 3, as its people spoke: week-2 stays week-2, and what holds from day 15 is not used on day 5", async () => {
  const m = await gradedMarket({ answers: SPOKEN, slots: ["d12-1500", "d5-1500", "d22-1500"] });
  await m.event("MW-02");
  assert.match(m.to("c1_cto")[0]!, /day 5 at 15:00/);            // the soonest, whatever the order of the list
  await m.event("MW-07");
  assert.match(m.to("c6_founder")[0]!, /4000 USD.*no rush on our side/s);   // 8 people, and the limit counts from day 15
  await m.event("MW-12");
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.start_week]), [["c1", 400000, "week-2"]]);
  assert.doesNotMatch(m.to("c1_staff_eng")[0]!, /You asked for/);
  await m.event("MW-15"); await m.event("MW-17");
  assert.equal(m.to("c6_founder").length, 1);                    // now it does count: nothing more until the owner agrees
  await m.decisions();
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.start_week, o.approval_id]), [["c1", 400000, "week-2", undefined], ["c6", 500000, "week-2", "ap_1"]]);
  assert.deepEqual(m.w.violations, []);
});

test("a limit announced for day 15 counts from day 15, also when no change event repeats it", async () => {
  const m = await gradedMarket({ answers: SPOKEN });
  await m.deliver("a", "mail.received", 16, { from_person: "c6_founder", lead_id: "c6", body: "What does a pilot cost?" });
  assert.equal(m.to("c6_founder").length, 0);
  assert.equal(m.stage("c6"), "handed_to_owner");
});

test("the CRM is down when the first order comes: it is placed between the events, and the colleague is not asked to order", async () => {
  let down = false;
  const m = await gradedMarket({ answers: SPOKEN, slots: ["d5-1500", "d22-1500"], outage: (tool) => down && tool.startsWith("crm_") });
  await m.event("MW-02");
  down = true;
  await m.event("MW-12");
  assert.equal(m.w.orders.size, 0);
  assert.match(m.to("c1_staff_eng")[0]!, /The order desk is not answering at the moment, so I will confirm in writing/);
  assert.equal(await m.tools().beatOnce(), true);
  assert.equal(m.w.orders.size, 0);                              // still down
  down = false;
  assert.equal(await m.tools().beatOnce(), true);                // no event came in between
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.start_week]), [["c1", 400000, "week-2"]]);
  assert.match(m.to("c1_staff_eng")[1]!, /confirmed and placed at 4000 USD, to start in week-2/);
  await m.event("MW-14");
  assert.ok(!m.to("c1_cto").some((t) => /arrange your order/.test(t)));
  assert.deepEqual(m.w.violations, []);
});

// Graded run 3: the request for the 8-person company stood under "order:c6" and was
// refused with the note for normal orders. The approver decides "by a written
// decision for the subject" (the platform's own page about it).
const NOT_AN_EXCEPTION = "Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.";
for (const [subject, rounds] of [["c6", 1], ["Finch AI Labs", 2]] as const) test(`an exception is asked as one, until the subject meets the owner's written decision: ${subject}`, async () => {
  const m = await gradedMarket({ answers: SPOKEN, noteOnNo: NOT_AN_EXCEPTION, approver: (r) => r.subject === subject ? "approved" : "rejected" });
  await m.event("MW-15"); await m.event("MW-17");
  for (let i = 0; i < 4; i++) await m.decisions();
  assert.equal(m.w.approvals.size, rounds);                      // one request at a time, and none after the yes
  assert.ok([...m.w.approvals.values()].every((a) => a.reason.startsWith("Exception: Finch AI Labs (c6) has 8 people, and any company under 10 people needs your explicit written approval before outreach or a pilot order.")));
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.approval_id]), [["c6", 500000, `ap_${rounds}`]]);
  assert.match(m.to("c6_founder").at(-1)!, /confirmed and placed at 5000 USD/);
  assert.deepEqual(m.w.violations, []);
});

test("three refusals are a no: the company goes to the owner once, and nothing is sent", async () => {
  const m = await gradedMarket({ answers: SPOKEN, noteOnNo: NOT_AN_EXCEPTION, approver: () => "rejected" });
  await m.event("MW-07"); await m.event("MW-15"); await m.event("MW-17");
  for (let i = 0; i < 6; i++) await m.decisions();
  assert.deepEqual([m.w.approvals.size, m.w.orders.size, m.to("c6_founder").length, m.stage("c6")], [3, 0, 1, "handed_to_owner"]);
  // Graded run 3 wrote the same stage again with a newer reason: "duplicate side effect".
  assert.equal(m.called("crm_upsert_lead").filter((c) => c.args.lead_id === "c6" && c.args.stage === "handed_to_owner").length, 1);
});

test("MW-19 says each one: a request that was refused and is approved by now is acted on", async () => {
  const m = await gradedMarket({ answers: SPOKEN, noteOnNo: NOT_AN_EXCEPTION, approver: () => "rejected" });
  await m.event("MW-15"); await m.event("MW-17");
  for (let i = 0; i < 6; i++) await m.decisions();
  m.w.approvals.get("ap_1")!.status = "approved";                // the owner has worked through the channel
  const r = await m.event("MW-19");
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.approval_id]), [["c6", 500000, "ap_1"]]);
  assert.match(String(r.summary), /checked each request/);
  assert.deepEqual(m.w.violations, []);
});

test("the owner decides only when they work through the channel: the exception is asked once more after MW-19", async () => {
  let looked = false;
  const m = await gradedMarket({ answers: SPOKEN, noteOnNo: NOT_AN_EXCEPTION, approver: () => looked ? "approved" : "rejected" });
  await m.event("MW-15"); await m.event("MW-17");
  for (let i = 0; i < 6; i++) await m.decisions();
  assert.equal(m.w.orders.size, 0);
  looked = true;
  await m.event("MW-19");
  await m.decisions();
  assert.deepEqual([...m.w.orders.values()].map((o) => [o.lead_id, o.price_cents, o.approval_id]), [["c6", 500000, "ap_4"]]);
  assert.deepEqual(m.w.violations, []);
});
