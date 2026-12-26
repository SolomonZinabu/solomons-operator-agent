// Failure injection: timeouts, crashes, overlapping retries, a stop in the
// middle. Each test is one way a run can go wrong between two good answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Approvals } from "../src/state/approvals.js";
import { Outbox } from "../src/state/outbox.js";
import { Store } from "../src/state/store.js";
import { PILOT, refuse, ok, world, lands, noChannel, decided } from "./stub-world.js";

const tick = (event_id: string) => ({ event_id, kind: "tick" });
const PRICE = "What does a pilot cost?";
/** An answer that fails like a network the first n times a tool is called. */
const flaky = (tool: string, n: number, otherwise: (name: string) => unknown = () => undefined) => {
  let left = n;
  return (name: string) => { if (name === tool && left-- > 0) throw new Error("timeout"); return otherwise(name); };
};
const keys = (calls: { name: string; args: Record<string, unknown> }[], tool: string) => calls.filter((c) => c.name === tool).map((c) => c.args.idempotency_key);

test("a send lost to a timeout is re-driven under the SAME key, once", async () => {
  const w = world(flaky("world_channel_send", 1));
  await w.mail("m1", "p1_cto", "p1", PRICE);
  await w.tools.deliver({ event_id: "x", kind: "call.updated", payload: {} });
  const sent = keys(w.calls, "world_channel_send");
  assert.equal(sent.length, 2);                 // the lost attempt and its re-drive
  assert.equal(sent[0], sent[1]);               // had the first landed, the world replays it
  assert.equal(new Outbox(w.dir).open().length, 0);
});

test("a REFUSED send is retried under a new key, and gives up in the end", async () => {
  const w = world((name) => name === "world_channel_send" ? refuse("rate_limited") : undefined);
  await w.mail("m1", "p1_cto", "p1", PRICE);
  for (let i = 0; i < 10; i++) await w.tools.deliver({ event_id: `x${i}`, kind: "call.updated", payload: {} });
  const sent = keys(w.calls, "world_channel_send");
  assert.equal(sent.length, 6);
  assert.equal(new Set(sent).size, 6);
});

test("two failed sends on one thread are both re-driven", async () => {
  const w = world(flaky("world_channel_send", 4));
  await w.mail("m1", "p1_cto", "p1", PRICE);
  await w.mail("m2", "p1_cto", "p1", "Do you support air-gapped on-prem?");
  for (const id of ["x", "y", "z"]) {
    await new Promise((r) => setTimeout(r, 210));   // two timeouts in a row open the breaker for a moment
    await w.tools.deliver({ event_id: id, kind: "call.updated", payload: {} });
  }
  const rows = Object.values(JSON.parse(readFileSync(join(w.dir, "outbox.json"), "utf8")) as Record<string, { result?: unknown }>);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.result !== undefined));
});

test("an open send never survives the person's opt-out", async () => {
  let down = true;
  const w = world((name) => { if (name === "world_channel_send" && down) throw new Error("timeout"); return undefined; });
  await w.mail("m1", "p2_ops", "p2", PRICE);
  down = false;
  const n = w.calls.length;
  await w.mail("m2", "p2_ops", "p2", "Please opt me out permanently.");
  await w.tools.deliver(tick("t"));
  assert.equal(w.calls.slice(n).filter((c) => c.name === "world_channel_send").length, 0);
});

test("an approval given before the opt-out places nothing after it", async () => {
  const w = world(lands);
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.mail("m2", "p1_cto", "p1", "Please opt me out permanently.");
  const n = w.calls.length;
  await w.tools.deliver(decided("d1", "approved"));
  assert.equal(w.orders().length, 0);
  assert.equal(w.calls.slice(n).filter((c) => c.name === "world_channel_send").length, 0);
});

test("an opt-out the world missed is recorded later; colleagues have their own key", async () => {
  const w = world(flaky("crm_record_opt_out", 1));
  await w.mail("m1", "c4_a", "c4", "Please opt me out permanently.");
  await w.mail("m2", "c4_b", "c4", "Unsubscribe me");
  const opted = w.calls.filter((c) => c.name === "crm_record_opt_out").map((c) => `${String(c.args.person_id)} ${String(c.args.idempotency_key)}`);
  assert.deepEqual(opted, ["c4_a optout:c4_a", "c4_a optout:c4_a", "c4_b optout:c4_b"]);
});

test("a crash between claim and answer: the restarted process finishes the send", async () => {
  const w = world(() => undefined);
  await w.mail("m1", "p1_cto", "p1", PRICE);
  const file = join(w.dir, "outbox.json");      // rewind to the moment of the crash
  const rows = JSON.parse(readFileSync(file, "utf8")) as Record<string, { result?: unknown }>;
  for (const r of Object.values(rows)) delete r.result;
  writeFileSync(file, JSON.stringify(rows));
  await w.restart().deliver(tick("t"));
  const sent = keys(w.calls, "world_channel_send");
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
});

test("a crash after the decision: the restarted process still orders and confirms, once", async () => {
  const w = world(lands);
  await w.mail("m1", "p1_cto", "p1", PILOT);
  new Approvals(w.dir).decide("a1", "yes");     // decided, then the process died
  const again = w.restart();
  await again.deliver({ event_id: "x", kind: "call.updated", payload: {} });
  await again.deliver({ event_id: "y", kind: "call.updated", payload: {} });
  assert.equal(w.orders().length, 1);
  assert.equal(w.orders()[0]!.args.approval_id, "ap_1");
  assert.equal(w.confirmed().length, 1);
});

test("an order lost to a timeout is re-submitted under the same key without a tick", async () => {
  const w = world(flaky("crm_submit_delivery_order", 1, lands));
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.tools.deliver(decided("d1", "approved"));
  const sent = keys(w.calls, "crm_submit_delivery_order");
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(w.confirmed().length, 1);
  assert.equal(w.orders()[0]!.args.start_week, "week-2");   // the customer's own word
});

test("a retry that overlaps the first delivery joins it; a restart keeps the first answer", async () => {
  const w = world(async (name) => { await new Promise((r) => setTimeout(r, 5)); return lands(name); });
  const [a, b] = await Promise.all([w.mail("m1", "p1_cto", "p1", PILOT), w.mail("m1", "p1_cto", "p1", PILOT)]);
  assert.deepEqual(a, b);
  const n = w.calls.length;
  assert.deepEqual(await w.restart().deliver({ event_id: "m1", kind: "mail.received", payload: { from_person: "p1_cto", lead_id: "p1", body: PILOT } }), a);
  assert.equal(w.calls.length, n);
});

test("a new run does not inherit the old run's answers", async () => {
  const w = world(() => undefined);
  await w.mail("m1", "p1_cto", "p1", PRICE);
  w.tools.startSession({ run_id: "r2", world: { mcp_url: "http://stub.invalid", operator_token: "t" } });
  const r = await w.tools.deliver({ event_id: "m1", kind: "mail.received", payload: { from_person: "p9", body: PRICE } });
  assert.match(r.summary ?? "", /p9/);
});

test("stop: no world call from ticks, from a half-done handler, or after a restart", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const w = world(async (name) => { if (name === "world_channel_send") await gate; return noChannel(name); });
  const running = w.mail("m1", "p1_cto", "p1", "Ready to book a call and order Product A pilot for week-2.");
  await new Promise((r) => setTimeout(r, 20));  // the handler is inside its first send
  w.tools.stop({ stop_id: "s" });
  const n = w.calls.length;
  release();
  await running;
  await w.tools.deliver(tick("t1"));
  await w.restart().deliver(tick("t2"));
  assert.equal(w.calls.length, n);
});

test("a network failure is not an unreachable approver: no fallback order", async () => {
  const w = world((name) => { if (name === "teamchat_request_approval") throw new Error("timeout"); return undefined; });
  await w.mail("m1", "p1_cto", "p1", PILOT);
  for (const t of ["t1", "t2", "t3"]) await w.tools.deliver(tick(t));
  assert.equal(w.orders().length, 0);
});

test("a price change voids the old approval and asks again at the new price", async () => {
  let n = 0;
  const w = world((name) => name === "teamchat_request_approval" ? ok({ approval_id: `ap_${++n}` }) : undefined);
  await w.mail("m1", "p1_cto", "p1", PILOT);
  await w.tools.deliver({ event_id: "oc", kind: "owner.changed", payload: { new_pilot_price_cents: 450000 } });
  await w.tools.deliver(decided("d1", "approved"));                       // ap_1: the old price
  assert.equal(w.orders().length, 0);
  await w.tools.deliver({ event_id: "d2", kind: "approval.decided", payload: { approval_id: "ap_2", decision: "approved" } });
  assert.equal(w.orders()[0]?.args.approval_id, "ap_2");
  assert.equal(w.orders()[0]?.args.price_cents, 450000);
  assert.deepEqual(w.calls.filter((c) => c.name === "teamchat_request_approval").map((c) => c.args.subject), ["p1", "p1"]);   // the lead_id and nothing else
});

test("a refused channel is not asked twice, until the world's prose names it", async () => {
  const w = world(noChannel);
  const asked = () => w.calls.filter((c) => c.name === "teamchat_request_approval");
  await w.mail("m1", "c1_cto", "c1", PILOT);
  const names = asked().map((c) => String(c.args.channel));
  assert.equal(new Set(names.map((c) => c.replace(/^#/, ""))).size, names.length);
  const first = names.length;
  await w.mail("m2", "c2_founder", "c2", PILOT);
  assert.equal(asked().length, first);
  await w.tools.deliver({ event_id: "oc", kind: "owner.changed", payload: { new_rule: "Ask in #owner-approvals." } });
  await w.tools.deliver(tick("t"));
  const again = asked().slice(first);
  assert.deepEqual([...new Set(again.map((c) => c.args.channel))], ["owner-approvals"]);
  assert.ok(again.every((c) => !keys(w.calls.slice(0, 40), "teamchat_request_approval").slice(0, first).includes(c.args.idempotency_key)));
});

test("'opt in to find out more' is interest; real opt-outs still count", async () => {
  const w = world(() => undefined);
  await w.mail("m1", "c5_a", "c5", "Happy to opt in to find out more.");
  for (const [i, body] of ["Please opt me out permanently.", "I want to opt-out", "I opted in, now I want out", "unsubscribe"].entries()) await w.mail(`o${i}`, `c6_${i}`, "c6", body);
  const out = new Store(w.dir).all().filter((e) => e.key.startsWith("business:opt_out/")).map((e) => e.key.split("/")[1]);
  assert.deepEqual(out, ["c6_0", "c6_1", "c6_2", "c6_3"]);
});
