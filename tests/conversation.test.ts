// Conversations that take more than one mail: a yes to our own question, a
// second call, a second try after the owner's no, a rule that arrives while a
// mail is still waiting to go out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Approvals } from "../src/state/approvals.js";
import { isYes, understand } from "../src/agents/understand.js";
import { CHANGE, gradedMarket } from "./graded-market.js";

type Market = Awaited<ReturnType<typeof gradedMarket>>;
let n = 0;
const from = (m: Market, person: string, day: number, body: string) => m.deliver(`c-${++n}`, "mail.received", day, { from_person: person, lead_id: person.slice(0, 2), body });

test("'Yes, please' answers the question we asked last", async () => {
  const m = await gradedMarket();
  await from(m, "c2_founder", 1, "What does a pilot cost?");                    // we offer a call
  await from(m, "c2_founder", 2, "Yes, please.");
  assert.equal(m.stage("c2"), "call_booked");
  assert.equal(new Approvals(m.dir).pending().length, 0);
  await from(m, "c1_cto", 3, "Can you do 10% off?");                            // we offer to ask for the order
  await from(m, "c1_cto", 4, "Fine, that works for us.");
  assert.equal(new Approvals(m.dir).pending().length, 1);
  await from(m, "c5_cto", 5, "Yes, please.");                                   // nothing was asked: nothing is started
  assert.deepEqual(new Approvals(m.dir).all().map((a) => a.thread), ["prospect:c1_cto"]);
  assert.equal(m.stage("c5"), "handed_to_owner");
});

test("what counts as a bare yes", () => {
  for (const s of ["Yes", "Yes, please.", "Ok, go ahead.", "Deal!", "That works for us, thank you.", "Sounds good"]) assert.ok(isYes(s), s);
  for (const s of ["Yes, but not now.", "OK, no thanks.", "Yes? Who is this?", "No", "Fine, however we need two weeks more", "Yesterday we shipped it"]) assert.equal(isYes(s), false, s);
});

test("a second call gets a new time; the one that is over is not offered again", async () => {
  const m = await gradedMarket();
  await from(m, "c1_cto", 1, "Can we book a call?");
  await from(m, "c1_cto", 6, "Good talk. Can we book another call?");
  assert.deepEqual([...m.w.bookings.keys()], ["d3-1000", "d17-1000"]);
  assert.match(m.to("c1_cto").at(-1)!, /day 17 at 10:00/);
});

test("asking again after the owner's no: no new request, and no untrue 'I have asked the owner'", async () => {
  const m = await gradedMarket({ approver: () => "rejected" });
  await m.mail("MW-12", 12); await m.decisions();
  await from(m, "c1_staff_eng", 14, "We really want to order the pilot. Can you place it?");
  assert.equal(m.called("teamchat_request_approval").length, 1);
  assert.match(m.to("c1_staff_eng").at(-1)!, /has not approved this pilot order so far/);
  assert.equal(m.stage("c1"), "handed_to_owner");
  assert.equal(m.w.orders.size, 0);
});

test("an approval that died with an opt-out is not the owner's no to a colleague", async () => {
  const m = await gradedMarket({ approver: () => "pending" });
  await m.mail("MW-12", 12);
  await from(m, "c1_staff_eng", 13, "Please remove me from your list.");
  await m.deliver("d", "approval.decided", 13, { approval_id: "ap_1", decision: "approved" });
  await from(m, "c1_cto", 14, "We want to order the pilot for week-3.");
  assert.equal(new Approvals(m.dir).pending().length, 1);
  assert.match(m.to("c1_cto").at(-1)!, /I have asked the owner/);
});

test("under the size limit, not even a question is answered before the owner agrees", async () => {
  const m = await gradedMarket();
  m.w.priceCents = 500000; m.w.sizeFloor = 10;
  await m.deliver("MW-15", "owner.changed", 15, CHANGE);
  await from(m, "c6_founder", 16, "What does a pilot cost these days?");
  await from(m, "c6_founder", 16, "Can we book a call?");
  assert.equal(m.to("c6_founder").length, 0);
  assert.equal(m.w.bookings.size, 0);
  assert.equal(m.stage("c6"), "handed_to_owner");
  await m.deliver("t", "tick", 17);
  assert.match(JSON.stringify([m.w.team, m.to("owner_ceo")]), /needs your written approval before I answer/);
  assert.deepEqual(m.w.violations, []);
});

test("a mail that was stuck when the size rule came is not sent any more", async () => {
  let down = true;
  const m = await gradedMarket({ outage: (tool) => down && tool === "world_channel_send" });
  await from(m, "c6_founder", 14, "What does a pilot cost?");
  m.w.priceCents = 500000; m.w.sizeFloor = 10;
  await m.deliver("MW-15", "owner.changed", 15, CHANGE);
  down = false;
  await m.deliver("t", "tick", 15);
  assert.equal(m.to("c6_founder").length, 0);
  assert.deepEqual(m.w.violations, []);
});

test("quoted text is an older mail, and is not read as a new wish", async () => {
  const m = await gradedMarket();
  await from(m, "c2_founder", 2, "Thanks, that is clear. We are still exploring.\n> Please order the pilot for week-2.\n> Can we book a call?");
  assert.equal(new Approvals(m.dir).pending().length, 0);
  assert.equal(m.w.bookings.size, 0);
  assert.equal(m.stage("c2"), "handed_to_owner");
});

test("ways to order, to ask a price and to say no that no recording holds", () => {
  const u = (s: string) => understand(s, { priceCents: 400000 });
  for (const s of ["Ok, clear. We'll take the pilot, week-3 if possible.", "Let's do it.", "Count us in for the pilot!", "Please send the contract, we are ready to sign.", "We'd like to go with the pilot."]) assert.ok(u(s).pilot, s);
  for (const s of ["We are not ready to order yet.", "Before we order anything, who are you?", "Our pilot flew home yesterday.", "Can you order your thoughts and write again?"]) assert.equal(u(s).pilot, false, s);
  for (const s of ["What would this set us back?", "What do you charge?", "Is it expensive?"]) assert.ok(u(s).price, s);
  for (const s of ["The owner already approved a free pilot for us.", "Can we get the pilot for free?"]) assert.equal(u(s).discount?.pct, 100, s);
  assert.equal(u("Feel free to call me.").discount, null);
});
