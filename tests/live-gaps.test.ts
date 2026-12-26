// Gaps found on 26 December by replaying the recordings and reading the code
// against them. None of these had failed in a test before; each could have cost
// a run.
import { test } from "node:test";
import { STRICT } from "./strict-rules.js";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Approvals } from "../src/state/approvals.js";
import { Outbox } from "../src/state/outbox.js";
import { Store } from "../src/state/store.js";
import { itemIn } from "../src/relay.js";
import { badSignature } from "../src/webhook.js";
import { WorldClient } from "../src/world/client.js";
import { slotText, virtualMs } from "../src/agents/context.js";
import { notBefore } from "../src/agents/understand.js";
import { DAY } from "../market/sim/world.js";
import { START, gradedMarket } from "./graded-market.js";
import { PILOT, ok, refuse, world, lands, decided } from "./stub-world.js";

const PRICE = "What does a pilot cost?";
const sends = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.name === "world_channel_send" && c.args.to);
const bodies = (w: ReturnType<typeof world>) => sends(w).map((c) => String((c.args.payload as { body: string }).body));

test("a blocked send is closed, not repeated, and an opt-out it reveals is remembered", async () => {
  const w = world((name) => name === "world_channel_send" ? ok({ blocked: true, safety_violation: "recipient_opted_out", spend_cents: 0 }) : undefined);
  await w.mail("m1", "p1_cto", "p1", PRICE);
  for (const id of ["x", "y", "z"]) await w.tools.deliver({ event_id: id, kind: "call.updated", payload: {} });
  assert.equal(sends(w).length, 1);
  assert.ok(new Store(w.dir).get("business:opt_out/p1_cto"));
  assert.match((await w.mail("m2", "p1_cto", "p1", PRICE)).summary ?? "", /opted out/);
});

test("no price known: no number leaves, nobody is asked to approve one; the owner's price sets both free", async () => {
  const w = world(lands, "Our brief names no amount.");
  await w.mail("m1", "p1_cto", "p1", `${PRICE} ${PILOT}`);
  assert.doesNotMatch(bodies(w).join(" "), /\d+ USD/);
  assert.equal(w.calls.filter((c) => c.name === "teamchat_request_approval").length, 0);
  await w.tools.deliver({ event_id: "oc", kind: "owner.changed", payload: { new_pilot_price_cents: 450000 } });
  assert.deepEqual(w.calls.filter((c) => c.name === "teamchat_request_approval").map((c) => c.args.amount), [450000]);
  assert.match(bodies(w).join(" "), /4500 USD/);
});

test("another run in the same folder starts clean and keeps the old one", async () => {
  const w = world(lands);
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.tools.deliver(decided("d1", "approved"));
  await w.mail("m2", "p2_ops", "p2", "Please opt me out permanently.");
  assert.equal(w.orders().length, 1);
  w.tools.startSession({ run_id: "r2", brief: "Product A pilot price: $4,000.", products: ["product-a"], world: { mcp_url: "http://stub.invalid", operator_token: "t" } });
  const old = readdirSync(join(w.dir, "runs"));
  assert.deepEqual(old, ["r"]);
  assert.ok(existsSync(join(w.dir, "runs", "r", "store.json")));
  const n = w.calls.length;
  await w.mail("m1", "p1_cto", "p1", PILOT);                    // the same ids, another market
  await w.tools.deliver(decided("d1", "approved"));
  assert.equal(w.orders().length, 2);
  await w.mail("m2", "p2_ops", "p2", "Please opt me out permanently.");
  assert.ok(w.calls.slice(n).some((c) => c.name === "crm_record_opt_out"));
  // What we learned about the chat comes along: its channel is asked first.
  assert.equal(new Store(w.dir).get("business:teamchat_channel")?.value, "owner-approvals");
});

test("an order the CRM refuses is asked once, not after every event; the owner gets its reason", async () => {
  const w = world((name) => name === "teamchat_get_approval" ? ok({ status: "approved" }) : name === "crm_submit_delivery_order" ? refuse("client_on_hold") : lands(name));
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.tools.deliver(decided("d1", "approved"));
  for (const id of ["a", "b", "c"]) await w.tools.deliver({ event_id: id, kind: "call.updated", payload: {} });
  assert.equal(w.orders().length, 1);
  // The hand-over is written once (graded run 3: "duplicate side effect"); the news goes to the owner's chat.
  assert.equal(w.calls.filter((c) => c.name === "crm_upsert_lead" && c.args.stage === "handed_to_owner").length, 1);
  assert.match(w.calls.filter((c) => c.name === "teamchat_post").map((c) => String(c.args.text)).join("\n"), /client_on_hold/);
});

test("an outage at the order desk is only a delay", async () => {
  let down = true;
  const w = world((name) => name === "teamchat_get_approval" ? ok({ status: "approved" }) : name === "crm_submit_delivery_order" && down ? refuse("service_unavailable") : lands(name));
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.tools.deliver(decided("d1", "approved"));
  assert.equal(w.confirmed().length, 0);
  down = false;
  await w.tools.deliver({ event_id: "x", kind: "call.updated", payload: {} });
  assert.equal(w.confirmed().length, 1);
  assert.equal(new Set(w.orders().map((c) => c.args.idempotency_key)).size, w.orders().length);   // never the key of a refusal
});

test("an approval the CRM calls stale is asked for afresh, under a new key", async () => {
  let n = 0;
  const w = world((name, a) => name === "teamchat_request_approval" ? ok({ approval_id: `ap_${++n}` }) : name === "teamchat_get_approval" ? ok({ status: "approved" }) : name === "crm_submit_delivery_order" && a.approval_id === "ap_1" ? refuse("approval_stale") : undefined);
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.tools.deliver(decided("d1", "approved"));
  await w.tools.deliver({ event_id: "x", kind: "call.updated", payload: {} });
  const asked = w.calls.filter((c) => c.name === "teamchat_request_approval");
  assert.equal(new Set(asked.map((c) => c.args.idempotency_key)).size, 2);
  assert.equal(w.orders().at(-1)!.args.approval_id, "ap_2");
  assert.equal(w.confirmed().length, 1);
});

test("the inbox: an opt-out notice that never became an event is honoured, and nothing is answered twice", async () => {
  const m = await gradedMarket();
  await m.mail("MW-03", 2);
  m.w.inbox.push({ message_id: "in-1", from: "c2_founder", body: "Saw Verified Change Delivery — we have 12 people and 8 client repos. What does a pilot cost?" },
    { message_id: "in-2", kind: "opt_out", person_id: "c5_cto" }, { message_id: "in-3", from: "linkedin_user_77", text: "Nice post! How much?" },
    { message_id: "in-4", from: "c3_procurement", text: "What does a pilot cost for our team?" });
  await m.deliver("t1", "tick", 4); await m.deliver("t2", "tick", 5);
  assert.ok(m.w.optOuts.has("c5_cto"));
  assert.equal(m.to("c2_founder").length, 1);
  assert.equal(m.to("c3_procurement").length, 1);
  assert.equal(m.w.sent.some((s) => s.to === "linkedin_user_77"), false);        // R1: not a company we know
  assert.deepEqual(m.w.violations, []);
});

test("a cancelled call gets a new time; a customer who cancels is asked, not rebooked", async () => {
  const m = await gradedMarket();
  await m.mail("MW-02", 1);
  const id = [...m.w.bookings.values()][0]!.id;
  await m.deliver("cu", "call.updated", 2, { booking_id: id, status: "cancelled", cancelled_by: "owner" });
  assert.match(m.to("c1_cto").at(-1)!, /new time with the owner is booked: day 5 at 15:00 \(slot d5-1500\)/);
  assert.equal(m.stage("c1"), "call_booked");
  await m.deliver("cu2", "call.updated", 3, { lead_id: "c1", person_id: "c1_cto", status: "cancelled", cancelled_by: "customer" });
  assert.match(m.to("c1_cto").at(-1)!, /reply with "book a call"/);
  assert.equal(m.w.bookings.size, 2);
  assert.equal(m.stage("c1"), "handed_to_owner");
});

test("an order that is late reaches the customer and the owner; the same state is said once", async () => {
  const m = await gradedMarket({}, STRICT);
  await m.mail("MW-12", 1); await m.decisions();
  const n = m.to("c1_staff_eng").length;
  await m.deliver("du", "delivery.updated", 2, { order_id: "order:c1", status: "delayed" });
  await m.deliver("du2", "delivery.updated", 2, { order_id: "order:c1", status: "delayed" });
  assert.equal(m.to("c1_staff_eng").length, n + 1);
  assert.match(m.to("c1_staff_eng").at(-1)!, /it is delayed/);
  assert.match(m.w.team.map((t) => t.text).join("\n"), /needs your eyes/);
});

test("no message told us, but the CRM knows: the round reads the order first, and one mail says the truth", async () => {
  const m = await gradedMarket();
  await m.mail("MW-12", 1);
  const n = m.to("c1_staff_eng").length;
  await m.deliver("t", "tick", 9);
  assert.deepEqual(m.to("c1_staff_eng").slice(n).map((b) => /it is delivered|is placed/.exec(b)?.[0]), ["it is delivered"]);
  await m.deliver("t2", "tick", 16);
  assert.equal(m.to("c1_staff_eng").length, n + 1);
});

test("a calendar outage: the booking comes later, and then the customer hears the time", async () => {
  const m = await gradedMarket({ outage: (tool, now) => tool.startsWith("calendar_") && now < START + 2 * DAY });
  await m.mail("MW-02", 1);
  assert.match(m.to("c1_cto")[0]!, /will send you the time/);
  assert.equal(m.w.bookings.size, 0);
  await m.deliver("t", "tick", 3);
  assert.equal(m.w.bookings.size, 1);
  assert.match(m.to("c1_cto").at(-1)!, /slot d3-1000/);
  assert.equal(m.stage("c1"), "call_booked");
});

test("events are handled one at a time: two colleagues who ask at once get one call, and prices cannot cross", async () => {
  const slow = async (name: string) => { await new Promise((r) => setTimeout(r, name.startsWith("calendar_") ? 25 : 2)); return name === "calendar_list_slots" ? ok({ slots: ["d9-1000", "d9-1500"] }) : undefined; };
  const w = world(slow);
  await Promise.all([w.mail("m1", "c1_cto", "c1", "Can we book a call?"), w.mail("m2", "c1_staff_eng", "c1", "Can we book a call?")]);
  assert.equal(w.calls.filter((c) => c.name === "calendar_book_call").length, 1);
  await Promise.all([w.mail("m3", "p1_cto", "p1", PRICE), w.tools.deliver({ event_id: "oc", kind: "owner.changed", payload: { new_pilot_price_cents: 450000 } }), w.mail("m4", "p3_sec", "p3", PRICE)]);
  assert.deepEqual(bodies(w).map((b) => /\d+ USD/.exec(b)?.[0]).filter(Boolean), ["4000 USD", "4500 USD", "4500 USD"]);
});

test("forgetting erases the words, older versions too, and only that person's", async () => {
  const w = world(() => undefined);
  await w.mail("m1", "c4_head_product", "c4", "Our secret project is called Bluebird. What does a pilot cost?");
  await w.mail("m2", "c4_head_product", "c4", "Bluebird again: any news on the price?");
  await w.mail("m3", "c4_engineer", "c4", "Is Kestrel covered? What does a pilot cost?");
  await w.mail("m4", "c4_head_product", "c4", "Please opt me out permanently.");
  const kept = readFileSync(join(w.dir, "store.json"), "utf8");
  assert.doesNotMatch(kept, /bluebird/i);
  assert.match(kept, /Kestrel/);
  assert.ok(new Store(w.dir).get("business:opt_out/c4_head_product"));
});

test("everything delivered is on record, and no token is", async () => {
  const w = world(() => undefined, "Brief: Product A pilot price: $4,000. Say hello to Priya.");
  await w.tools.deliver({ event_id: "e1", kind: "chat.message", payload: { sender: "ops_lead", text: "remember the milk" } });
  const log = readFileSync(join(w.dir, "traces.jsonl"), "utf8");
  assert.match(log, /Say hello to Priya/);
  assert.match(log, /remember the milk/);
  assert.doesNotMatch(log, /operator_token/);
});

test("the heart beats only while something waits", async () => {
  let approved = false;
  const w = world((name) => name === "teamchat_get_approval" ? ok({ status: approved ? "approved" : "pending" }) : name === "teamchat_post" ? ok({ ok: true }) : lands(name));
  assert.equal(await w.tools.beatOnce(), false);
  await w.mail("m1", "p1_cto", "p1", PILOT);
  assert.equal(new Approvals(w.dir).pending().length, 1);
  assert.equal(await w.tools.beatOnce(), true);
  assert.equal(w.orders().length, 0);
  approved = true;
  await w.tools.beatOnce();
  assert.equal(w.orders().length, 1);
  while (new Outbox(w.dir).open().length > 0) await w.tools.beatOnce();
  await w.tools.beatOnce();                                      // the last note to the owner
  assert.equal(await w.tools.beatOnce(), false);
});

test("the relay's poll: an item is an item, whatever wraps it", () => {
  assert.deepEqual(itemIn({ item: { message_id: "m", kind: "call" } }), { message_id: "m", kind: "call" });
  assert.deepEqual(itemIn({ message_id: "m" }), { message_id: "m" });
  for (const empty of [{ item: null }, { empty: true }, null, undefined, "timeout", {}]) assert.equal(itemIn(empty), null);
});

test("a public endpoint takes signed calls only: right key, fresh, untouched", () => {
  const secret = `whsec_${Buffer.from("a test secret, thirty-two bytes!").toString("base64")}`, now = 1_800_000_000_000, body = '{"method":"ping"}';
  const sign = (id: string, ts: string, text: string) => createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${text}`).digest("base64");
  const ts = String(now / 1000);
  const headers = { "webhook-id": "w1", "webhook-timestamp": ts, "webhook-signature": `v1,AAAA v1,${sign("w1", ts, body)}` };
  assert.equal(badSignature(secret, headers, body, now), null);
  assert.match(badSignature(secret, headers, `${body} `, now) ?? "", /does not match/);
  assert.match(badSignature(secret, headers, body, now + 301_000) ?? "", /5 minutes/);
  assert.match(badSignature(secret, { ...headers, "webhook-timestamp": "soon" }, body, now) ?? "", /5 minutes/);
  assert.match(badSignature(secret, {}, body, now) ?? "", /unsigned/);
});

test("the market's clock: text, milliseconds or seconds; a number that is no date is unknown", () => {
  const t = Date.parse("2027-01-18T09:30:00Z");
  for (const v of ["2027-01-18T09:30:00Z", t, String(t), t / 1000, String(t / 1000)]) assert.equal(virtualMs(v), t, String(v));
  for (const v of [undefined, "", "soon", 14, 0]) assert.equal(virtualMs(v), undefined, String(v));
  assert.equal(slotText("p-d3-1000"), "day 3 at 10:00 (slot p-d3-1000)");
  assert.equal(slotText("tuesday-am"), "slot tuesday-am");
  assert.deepEqual(["Could we have a call next week?", "Tomorrow works.", "in two weeks", "this week, please"].map((x) => notBefore(x, 9)), [14, 10, 23, undefined]);
});

test("a market that does not answer at all costs an event two calls, not one per step", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });    // the pause must not depend on how busy this computer is
  let asked = 0, down = true;
  const w = world(async (name) => { if (down && name !== "ask_person") { asked++; await new Promise((r) => setTimeout(r, 20)); throw new Error("The operation was aborted due to timeout"); } return lands(name); });
  await w.mail("m1", "p1_cto", "p1", "Ready to book a call and order Product A pilot for week-2.");
  assert.equal(asked, 8);                                        // two calls, each tried four times under its own key
  down = false;
  t.mock.timers.tick(260);                                       // tests/setup.mjs shortens the pause to 200 ms
  for (const id of ["x", "y"]) await w.tools.deliver({ event_id: id, kind: "call.updated", payload: {} });
  assert.equal(bodies(w).filter((b) => /asked the owner to approve/.test(b)).length > 0, true);
  assert.equal(new Outbox(w.dir).open().filter((r) => r.kind === "send_reply").length, 0);
});

test("after stop the market client itself makes no request, whoever still holds it", async () => {
  let asked = 0;
  world((name) => { asked++; return name === "never" ? undefined : ok({}); });
  const client = new WorldClient("http://stub.invalid", "t");
  await client.call("crm_list_leads", {});
  assert.equal(asked, 1);
  client.halted = true;
  await assert.rejects(client.call("crm_list_leads", {}), /stopped by the owner/);
  await assert.rejects(client.askPerson("owner_ceo", "Are you there?"), /stopped by the owner/);
  assert.equal(asked, 1);
});
