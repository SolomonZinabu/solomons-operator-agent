// The practice market, event for event as recorded (data/practice11): a call and
// an order in one mail, delivered twice; an opt-out; an ask we cannot serve; a
// new price; ONE tick; then nothing until the stop. Four runs ended at 85, with
// "wrong outcome" for p1 and "roi below target".
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractTools } from "../src/contract/tools.js";
import { defaultDispatch } from "../src/agents/dispatch.js";
import { Approvals } from "../src/state/approvals.js";
import { Outbox } from "../src/state/outbox.js";
import { SimWorld, type WorldOptions } from "../market/sim/world.js";

const rulesPath = fileURLToPath(new URL("../src/registries/rules.json", import.meta.url));
const START = Date.parse("2027-01-04T08:00:00Z");
const CATALOGUE = "Every capability claim MUST be backed by one of these evidence files:\n  - ev-ci-gate: Automated pre-merge lint, typecheck, and regression test gating on every PR.";
async function practice(o: Partial<WorldOptions>, run: (m: { w: SimWorld; tools: ContractTools; dir: string; send: (id: string, kind: string, minutes: number, payload?: Record<string, unknown>) => Promise<unknown> }) => Promise<void>) {
  const w = new SimWorld({
    leads: [{ id: "p1", company: "P1", team_size: 40 }, { id: "p2", company: "P2", team_size: 20 }, { id: "p3", company: "P3", team_size: 90 }],
    people: { p1_cto: { lead: "p1" }, p2_ops: { lead: "p2" }, p3_sec: { lead: "p3" } },
    pages: { "evidence-catalogue": CATALOGUE, "owner-brief": "PRODUCTS:\n  - product-a: Verified Change Delivery. Pilot price: $4,000 (400000 cents)." },
    owner: "p_owner", approvalsChannel: "practice-approvals", priceCents: 400000, start: START, slots: ["p-d1-1000", "p-d3-1000"],
    channels: ["p1_cto_email", "p2_ops_email", "p3_sec_email", "p_owner_slack", "practice_email"].map((channel_id) => ({ channel_id, channel_kind: "comms/email" })).concat({ channel_id: "practice_linkedin", channel_kind: "social/linkedin", formats: ["text", "document"], audience_size: 5000 } as never), ...o,
  });
  const real = globalThis.fetch, dir = mkdtempSync(join(tmpdir(), "practice-"));
  w.attach();
  try {
    const tools = new ContractTools(dir, rulesPath, defaultDispatch);
    tools.startSession({ run_id: "p", products: ["product-a"], virtual_now: START, world: { mcp_url: "http://sim.invalid", operator_token: "t" } });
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

test("approver reachable: the decision after the last event is picked up between events", async () => {
  await practice({}, async ({ w, tools, send }) => {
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

test("no approval channel anywhere: one tick orders at the price in force and says so", async () => {
  await practice({ approvalsChannel: null }, async ({ w, dir, send }) => {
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
