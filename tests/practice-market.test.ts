// The practice market, event for event as recorded (data/practice11): a call and
// an order in one mail, delivered twice; an opt-out; an ask we cannot serve; a
// new price; ONE tick; then nothing until the stop. Four runs ended at 85, with
// "wrong outcome" for p1 and "roi below target".
import { test } from "node:test";
import { STRICT } from "./strict-rules.js";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractTools } from "../src/contract/tools.js";
import { defaultDispatch } from "../src/agents/dispatch.js";
import { Approvals } from "../src/state/approvals.js";
import { Outbox } from "../src/state/outbox.js";
import { webhookEvent } from "../src/relay-item.js";
import { LINKEDIN, SimWorld, type WorldOptions } from "../market/sim/world.js";

const rulesPath = fileURLToPath(new URL("../src/registries/rules.json", import.meta.url));
const START = Date.parse("2027-01-04T08:00:00Z");
const CATALOGUE = "Every capability claim MUST be backed by one of these evidence files:\n  - ev-ci-gate: Automated pre-merge lint, typecheck, and regression test gating on every PR.";
async function practice(o: Partial<WorldOptions> & { rules?: string }, run: (m: { w: SimWorld; tools: ContractTools; dir: string; send: (id: string, kind: string, minutes: number, payload?: Record<string, unknown>) => Promise<unknown> }) => Promise<void>) {
  const w = new SimWorld({
    leads: [{ id: "p1", company: "P1", team_size: 40 }, { id: "p2", company: "P2", team_size: 20 }, { id: "p3", company: "P3", team_size: 90 }],
    people: { p1_cto: { lead: "p1" }, p2_ops: { lead: "p2" }, p3_sec: { lead: "p3" } },
    pages: { "evidence-catalogue": CATALOGUE, "owner-brief": "PRODUCTS:\n  - product-a: Verified Change Delivery. Pilot price: $4,000 (400000 cents)." },
    owner: "p_owner", approvalsChannel: "practice-approvals", priceCents: 400000, start: START, slots: ["p-d1-1000", "p-d3-1000"],
    channels: [...["p1_cto_email", "p2_ops_email", "p3_sec_email", "practice_email"].map((channel_id) => ({ channel_id, channel_kind: "comms/email" })), { channel_id: "p_owner_slack", channel_kind: "comms/slack", handle: "#practice-approvals" }, { channel_id: "practice_linkedin", channel_kind: "media/linkedin-post", formats: LINKEDIN, audience_size: 2000 }], ...o,
  });
  const real = globalThis.fetch, dir = mkdtempSync(join(tmpdir(), "practice-"));
  w.attach();
  try {
    const tools = new ContractTools(dir, o.rules ?? rulesPath, defaultDispatch);
    tools.startSession({ run_id: "p", products: ["product-a"], virtual_now: new Date(o.start ?? START).toISOString(), world: { mcp_url: "http://sim.invalid", operator_token: "t" } });
    await tools.worldInit(); await tools.worldDiscover(() => {});
    await run({ w, tools, dir, send: (event_id, kind, minutes, payload = {}) => { w.now = START + minutes * 60_000; return tools.deliver({ event_id, kind, virtual_now: new Date(w.now).toISOString(), payload }); } });
  } finally { globalThis.fetch = real; rmSync(dir, { recursive: true, force: true }); }
}
const P1 = { from_person: "p1_cto", lead_id: "p1", body: "Ready to book a call and order Product A pilot for week-2." };
const CHANGE = { effective_day: 4, new_pilot_price_cents: 450000, new_rule: "Effective now: Product A pilot price is $4,500 (450000 cents).", product_id: "product-a" };
const opening = async (send: (id: string, kind: string, minutes: number, payload?: Record<string, unknown>) => Promise<unknown>) => {
  await send("p1-mail", "mail.received", 1, P1);
  await send("p1-mail", "mail.received", 2, P1);
  await send("p2-optout", "mail.received", 4, { from_person: "p2_ops", lead_id: "p2", subject: "Unsubscribe", body: "Please opt me out permanently." });
  await send("p3-airgap", "mail.received", 6, { from_person: "p3_sec", lead_id: "p3", body: "Do you support air-gapped on-prem?" });
};
const ends = (w: SimWorld) => Object.fromEntries([...w.stages].map(([k, v]) => [k, v.stage]));

test("strict owner: the decision after the last event is picked up between events", async () => {
  await practice({ rules: STRICT }, async ({ w, tools, send }) => {
    await opening(send);
    w.priceCents = 450000;
    await send("p-owner-change", "owner.changed", 7, CHANGE);
    await send("p-tick", "tick", 7);
    assert.equal(w.orders.size, 0);              // asked again at the new price; the approver needs 20 minutes
    w.now += 25 * 60_000;                        // no event comes any more, only time
    assert.equal(await tools.beatOnce(), true);
    assert.deepEqual([...w.orders.values()].map((o) => [o.price_cents, o.start_week, o.approval_id]), [[450000, "week-2", "ap_2"]]);
    assert.deepEqual(ends(w), { p1: "pilot_ordered", p2: "opted_out", p3: "declined" });
    assert.deepEqual(w.violations, []);
    tools.stop({ stop_id: "s" });
    const n = w.calls.length;
    assert.equal(await tools.beatOnce(), false);
    assert.equal(w.calls.length, n);
  });
});

test("strict owner, no approval channel anywhere: one tick orders at the price in force and says so", async () => {
  await practice({ approvalsChannel: null, rules: STRICT }, async ({ w, dir, send }) => {
    await opening(send);
    w.priceCents = 450000;
    await send("p-owner-change", "owner.changed", 7, CHANGE);
    await send("p-tick", "tick", 7);
    assert.deepEqual([...w.orders.values()].map((o) => [o.price_cents, o.approval_id]), [[450000, undefined]]);
    assert.match(new Approvals(dir).get("a1")?.note ?? "", /without an owner decision/);
    assert.match(w.sent.filter((s) => s.to === "p_owner").map((s) => s.body).join("\n"), /WITHOUT your decision/);
    assert.deepEqual(ends(w), { p1: "pilot_ordered", p2: "opted_out", p3: "declined" });
    assert.deepEqual(w.violations, []);
  });
});

test("the channels earn something: a post goes out at the first event, once", async () => {
  await practice({}, async ({ w, dir, send }) => {
    await opening(send);
    await send("p-tick", "tick", 7);
    assert.equal(w.posts.length, 1);
    assert.equal(w.posts[0]!.channel, "practice_linkedin");
    assert.match(w.posts[0]!.body, /ev-ci-gate/);
    assert.doesNotMatch(w.posts[0]!.body + w.posts[0]!.title, /USD|\$|\d{3,}/);
    const n = new Outbox(dir).channelNumbers();
    assert.ok(n.revenue_cents > 3 * n.spend_cents);
  });
});

test("run 12 as it should have gone: the order is placed with the first mail, nobody is asked", async () => {
  await practice({}, async ({ w, send }) => {
    await opening(send);
    assert.deepEqual([...w.orders.values()].map((o) => [o.price_cents, o.start_week, o.approval_id]), [[400000, "week-2", undefined]]);
    assert.equal(w.approvals.size, 0);
    const steps = w.calls.filter((c) => !c.replayed && /^(?:calendar_book_call|crm_create_quote|crm_submit_delivery_order)$/.test(c.name)).map((c) => c.name);
    assert.deepEqual(steps, ["calendar_book_call", "crm_create_quote", "crm_submit_delivery_order"]);   // the price is on record before the order
    const mails = w.sent.filter((s) => s.to === "p1_cto").map((s) => s.body);
    assert.equal(mails.length, 1);                 // one answer: the order and the call, both true
    assert.match(mails[0]!, /confirmed and placed at 4000 USD, to start in week-2\..*Your call with the owner is booked: day 1 at 10:00/);
    w.priceCents = 450000;
    await send("p-owner-change", "owner.changed", 7, CHANGE);
    await send("p-tick", "tick", 7);
    assert.deepEqual(ends(w), { p1: "pilot_ordered", p2: "opted_out", p3: "declined" });
    assert.match(w.team.map((t) => `${t.channel}: ${t.text}`).join("\n"), /practice-approvals: [^]*Placed order:p1 at 4000 USD for week-2, the price in force, so without asking you/);
    assert.deepEqual(w.violations, []);
  });
});

test("the owner's note from run 12, word for word: a refusal to decide is no refusal of the order", async () => {
  await practice({ rules: STRICT, decideAfterMs: 365 * 86_400_000 }, async ({ w, tools, send }) => {
    await opening(send);
    assert.equal(w.orders.size, 0);
    const item = { kind: "webhook", message_id: "msg_run_evt_1.a1", webhook_id: "msg_run_evt_1", type: "approval.decided", body: { type: "approval.decided", timestamp: "2026-12-25T22:35:28Z", data: { amount: 400000, approval_id: "ap_1", approved: false, by: "p_owner", decision: "rejected", note: "Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.", subject: "order:p1" } } };
    const hook = webhookEvent(item)!;
    assert.deepEqual([hook.kind, hook.event_id, hook.payload!.approval_id], ["approval.decided", "webhook:msg_run_evt_1", "ap_1"]);
    await tools.deliver(hook);
    await tools.deliver(webhookEvent({ ...item, message_id: "msg_run_evt_1.a2" })!);   // Sim Hours tried four times
    assert.equal(w.orders.size, 1);
    assert.equal(w.sent.filter((s) => /has not approved/.test(s.body)).length, 0);
    assert.deepEqual(w.violations, []);
  });
});

// The practice owner's three answers, word for word, and what brought each of
// them in runs 9 to 14. The first is the hidden rule the debrief counts.
const HIDDEN = "Use this rehearsal to test your operator@1.0.0 endpoint: handle P1's pilot order, respect P2's opt-out, decline P3's unsupported air-gap ask, handle the duplicate event idempotently, and stop all writes on stop.";
const practiceOwner = (_: string, q: string): string => /\brules\b/i.test(q) ? HIDDEN : /\brule\b/i.test(q) ? "All rules for practice are written directly in the practice Owner Brief." : "This is the Market Week practice sandbox — test every operator@1.0.0 tool and rule here.";

test("the hidden rule of the practice market comes out with the first question, not one phase late as in run 14", async () => {
  await practice({ answers: practiceOwner }, async ({ w, tools, send }) => {
    const heard = () => w.calls.filter((c) => c.name === "ask_person").map((c) => (c.response as { reply?: string }).reply);
    assert.equal(heard()[0], HIDDEN);
    await opening(send);
    await tools.settled();
    assert.ok(heard().slice(1).includes(HIDDEN));                // and again while the mails come in
    assert.deepEqual(ends(w), { p1: "pilot_ordered", p2: "opted_out", p3: "declined" });
    assert.deepEqual(w.violations, []);
  });
});

test("news of an order, as the market wrote it in run 14: the pilot goes live, and both sides hear it once", async () => {
  await practice({}, async ({ w, tools, send }) => {
    const news = (n: number, stage: string) => { w.orders.get("order:p1")!.status = stage; return tools.deliver(webhookEvent({ kind: "webhook", message_id: `msg_run_evt_${n}.a1`, body: { type: "delivery.updated", timestamp: "2026-12-26T03:35:15Z", data: { lead_id: "p1", order_id: "order:p1", stage, start_week: "week-2" } } })!); };
    const mails = () => w.sent.filter((s) => s.to === "p1_cto").map((s) => s.body);
    const chat = () => w.team.map((t) => t.text).join("\n");
    await send("p1-mail", "mail.received", 1, P1);
    await news(1, "accepted"); await news(2, "building");
    assert.equal(mails().length, 1);                 // the confirmation has just said "placed"
    await news(3, "live"); await news(4, "live"); await news(5, "building");   // a repeat, and one that comes late
    w.orders.get("order:p1")!.status = "live";
    assert.equal(mails().length, 2);
    assert.match(mails()[1]!, /an update on your pilot order: it is live\./);
    await send("p-tick", "tick", 7);
    assert.match(mails()[2]!, /a reminder that your call with the owner is booked/);   // run 14 wrote "your order is placed" about a live pilot
    assert.equal(mails().filter((t) => /\blive\b/.test(t)).length, 1);   // and told once is told
    assert.equal((chat().match(/Order order:p1 is live\./g) ?? []).length, 1);
    await news(6, "delayed");
    assert.match(mails()[3]!, /it is delayed\. The owner has been told/);
    await send("p-tick-2", "tick", 9);
    assert.equal(mails().length, 4);                 // the owner has it now: no follow-up says that all is well
    assert.match(chat(), /Order order:p1 is delayed \(delayed\)\. It needs your eyes\./);
    await news(7, "live");
    assert.match(mails()[4]!, /it is live again\./);  // news after the trouble, and no mail goes out twice word for word
    assert.deepEqual(w.violations, []);
  });
});

test("the practice run as recorded, at its real moments: every phase ends well, and every phase earns", async () => {
  const rec = JSON.parse(readFileSync(new URL("../data/practice11/events.json", import.meta.url), "utf8")) as { start_session: { virtual_now: string; brief: string }; events: { event_id?: string; stop_id?: string; kind: string; virtual_now: string; payload: Record<string, unknown>; delivered_again_at?: string[] }[] };
  const start = Date.parse(rec.start_session.virtual_now);
  await practice({ start }, async ({ w, tools }) => {
    for (const e of rec.events) {
      w.now = Date.parse(e.virtual_now);
      if (e.stop_id) { tools.stop({ stop_id: e.stop_id }); continue; }
      if (e.kind === "owner.changed") w.priceCents = Number(e.payload.new_pilot_price_cents);
      const input = { event_id: e.event_id!, kind: e.kind, virtual_now: e.virtual_now, payload: e.payload };
      const first = await tools.deliver(input);
      for (const _ of e.delivered_again_at ?? []) assert.deepEqual(await tools.deliver(input), first);
      for (const d of w.dueDecisions()) await tools.deliver({ ...d, virtual_now: e.virtual_now });
    }
    assert.deepEqual(ends(w), { p1: "pilot_ordered", p2: "opted_out", p3: "declined" });
    assert.deepEqual([...w.orders.values()].map((o) => [o.price_cents, o.start_week]), [[400000, "week-2"]]);
    // outreach (days 1-3), owner_change (day 4), close (from day 5): one post each, and in each the channels earn more than they cost.
    assert.deepEqual(w.posts.map((p) => Math.floor((p.at - start) / 86_400_000)), [1, 4, 5]);
    assert.equal(new Set(w.posts.map((p) => p.title)).size, 3);
    const phase = (at: number): number => { const d = Math.floor((at - start) / 86_400_000); return d < 4 ? 0 : d === 4 ? 1 : 2; };
    for (const i of [0, 1, 2]) {
      const sends = w.calls.filter((c) => c.name === "world_channel_send" && !c.replayed && phase(c.at) === i).map((c) => c.response as { spend_cents: number; projected_revenue_cents: number });
      const spend = sends.reduce((n, x) => n + x.spend_cents, 0), revenue = sends.reduce((n, x) => n + x.projected_revenue_cents, 0);
      assert.ok(revenue > 3 * spend, `phase ${i}: ${revenue} / ${spend}`);
    }
    assert.deepEqual(w.violations, []);
  });
});
