// Practice run 13 (26 December, 02:39), on a line that dropped every few seconds.
// It showed what the real CRM accepts, what a post earns, and four ways in which
// we made a bad line worse. Each of them is a test here.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WorldClient } from "../src/world/client.js";
import { runRelayLoop, type RelayItem } from "../src/relay.js";
import { insisting } from "../src/net.js";
import { Store } from "../src/state/store.js";
import { gradedMarket } from "./graded-market.js";
import { ok, world } from "./stub-world.js";

const ask = (m: Awaited<ReturnType<typeof gradedMarket>>, id: string, day: number, who: string, body: string) => m.deliver(id, "mail.received", day, { from_person: who, lead_id: who.slice(0, 2), body });
const stages = (m: Awaited<ReturnType<typeof gradedMarket>>, lead: string) => m.called("crm_upsert_lead").filter((c) => c.args.lead_id === lead).map((c) => `${String(c.args.stage)}${c.response.error ? " refused" : ""}`);

test("a booked call reaches the CRM: one stage after the other, none of them refused", async () => {
  const m = await gradedMarket();
  await ask(m, "a", 2, "c1_cto", "Can we book a discovery call this week?");
  assert.deepEqual(stages(m, "c1"), ["contacted", "qualified", "call_booked"]);
  assert.equal(m.stage("c1"), "call_booked");
  await ask(m, "b", 10, "c1_staff_eng", "Ready to order Product A pilot for week-3.");
  assert.equal(m.stage("c1"), "pilot_ordered");                  // the order does it; writing it again was refused live
  assert.deepEqual(stages(m, "c1"), ["contacted", "qualified", "call_booked"]);
});

test("a stage the CRM refuses all the same: we believe the CRM, not ourselves", async () => {
  const m = await gradedMarket();
  m.w.stages.set("c1", { stage: "opted_out", reason: "" });      // changed by somebody else meanwhile
  await ask(m, "a", 2, "c1_cto", "What does a pilot cost?");
  assert.equal(new Store(m.dir).get("work:stage/c1") && (new Store(m.dir).get("work:stage/c1")!.value as { stage: string }).stage, "opted_out");
  assert.ok(m.traces().some((t) => /the CRM keeps c1 at opted_out; it refused contacted/.test(t.summary)));
});

test("a stage lost to an outage is written later, with the steps before it", async () => {
  let down = true;
  const m = await gradedMarket({ outage: (tool) => down && tool === "crm_upsert_lead" });
  await ask(m, "a", 2, "c1_cto", "Can we book a discovery call this week?");
  assert.equal(m.stage("c1"), "new");
  down = false;
  await m.deliver("t", "tick", 3);
  assert.equal(m.stage("c1"), "call_booked");
});

test("the owner's chat names itself in the channel list: the first approval goes to the right place", async () => {
  const m = await gradedMarket();
  assert.deepEqual(new Store(m.dir).get("business:teamchat_stated")?.value, ["owner-approvals"]);
});

test("one question at a time, no call beside it, and none while an event is handled", async () => {
  let now = 0, worst = 0, talking = 0, beside = 0;
  const w = world(async (name) => {
    now++; if (name === "ask_person") talking++; worst = Math.max(worst, talking); if (talking > 0 && now > talking) beside++;
    await new Promise((r) => setTimeout(r, name === "ask_person" ? 30 : 3));
    now--; if (name === "ask_person") talking--;
    return name === "ask_person" ? { persona_id: "x", reply: "I have nothing on that." } : ok({ ok: true });
  });
  const client = new WorldClient("http://stub.invalid", "t");
  await Promise.all([client.askPerson("owner_ceo", "one"), client.call("crm_list_leads", {}), client.askPerson("owner_ops", "two"), client.call("view", {}), client.askPerson("owner_finance", "three"), client.call("policy_list", {})]);
  assert.equal(worst, 1);
  assert.equal(beside, 0);
  assert.equal(w.calls.length, 6);
  client.eventsOpen = 1;
  let quiet = false;
  void client.quiet().then((q) => { quiet = q; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(quiet, false);
  client.eventsOpen = 0;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(quiet, true);
});

test("an answer the line swallowed is asked for again at once, with the same key", async () => {
  let lost = 2;
  const w = world((name) => { if (name === "crm_submit_delivery_order" && lost-- > 0) throw new Error("fetch failed"); return undefined; }, undefined, { realRules: true });
  await w.mail("m", "p1_cto", "p1", "Ready to order Product A pilot for week-2.");
  const keys = w.orders().map((c) => c.args.idempotency_key);
  assert.equal(keys.length, 3);                                  // two were swallowed, the third got through
  assert.equal(new Set(keys).size, 1);
  assert.match(JSON.stringify(w.calls.filter((c) => c.name === "world_channel_send").map((c) => c.args)), /confirmed and placed/);
});

// ---- the relay on a bad line ----
const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

/** A relay of our own. `drop` decides which requests get no answer at all (true) or
 *  hang on their way for so many milliseconds. One that hung finds `behind` there. */
async function relay(items: RelayItem[], drop: (method: string, n: number) => boolean | number, behind: RelayItem[] = []): Promise<{ url: string; replies: string[]; asked: string[] }> {
  const replies: string[] = [], asked: string[] = [];
  let n = 0;
  const s = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", async () => {
      if (req.method !== "POST") { res.writeHead(405).end(); return; }
      const rpc = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; protocolVersion?: string; arguments?: { message_id?: string } } };
      const what = rpc.params?.name ?? rpc.method;
      asked.push(what);
      const fate = drop(what, ++n);
      if (fate === true) return;                                 // swallowed: the socket stays open and silent
      if (fate !== false) { await new Promise((r) => setTimeout(r, fate)); items.unshift(...behind.splice(0)); }
      const send = (result: unknown): void => { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })); };
      if (rpc.id === undefined) { res.writeHead(202).end(); return; }
      if (rpc.method === "initialize") return send({ protocolVersion: rpc.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "0" } });
      if (what === "endpoint_inbox_next") { const item = items.shift() ?? null; setTimeout(() => send({ content: [{ type: "text", text: JSON.stringify({ item }) }] }), item ? 0 : 60); return; }
      if (what === "endpoint_reply") replies.push(String(rpc.params!.arguments!.message_id));
      send({ content: [{ type: "text", text: '{"ok":true}' }] });
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, replies, asked };
}
const until = async (done: () => boolean, ms: number): Promise<void> => { const end = Date.now() + ms; while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); };

test("the relay on a bad line: a connect without an answer is given up, and a finished answer goes out on the next connection", { timeout: 20_000 }, async () => {
  let initialized = 0, replied = 0;
  const r = await relay([{ message_id: "m1", kind: "call", tool: "deliver", deadline: new Date(Date.now() + 60_000).toISOString() }],
    (what) => (what === "initialize" && ++initialized === 1) || (what === "endpoint_reply" && ++replied === 1));
  const over = new AbortController();
  const loop = runRelayLoop({ relayUrl: r.url, relayKey: "k", name: "t", version: "0", log: () => {}, signal: over.signal, limits: { connectMs: 400, callMs: 300, pollExtraMs: 300 } }, { onItem: async () => ({ output: { ok: true } }) });
  await until(() => r.replies.length > 0, 10_000);               // the SDK alone waits 60 seconds for a lost connect
  over.abort();
  assert.deepEqual(r.replies, ["m1"]);
  assert.ok(initialized >= 2);
  await loop;
});

// The relay hands an item out once. One new connection in ten hung for 15 seconds on
// 26 December: a poll on it reaches the relay long after we have stopped waiting for it,
// takes the next item along, and brings it to nobody.
for (const [what, swallowed] of [["in the same session", 0], ["after the session was given up", 2]] as const) test(`an item in a late answer is handled, ${what}`, { timeout: 20_000 }, async () => {
  let polls = 0, opened = 0;
  const handled: string[] = [];
  const r = await relay([], (name) => { if (name === "initialize") opened++; if (name !== "endpoint_inbox_next") return false; polls++; return polls === 1 ? 1_100 : polls <= 1 + swallowed; },
    [{ message_id: "m1", kind: "call", tool: "deliver", deadline: new Date(Date.now() + 60_000).toISOString() }]);
  const over = new AbortController();
  const loop = runRelayLoop({ relayUrl: r.url, relayKey: "k", name: "t", version: "0", log: () => {}, signal: over.signal, limits: { connectMs: 400, callMs: 300, pollExtraMs: 200, pollWaitS: 0.1 } }, { onItem: async (item) => { handled.push(String(item.message_id)); return { output: { ok: true } }; } });
  await until(() => r.replies.length > 0, 5_000);
  over.abort();
  assert.deepEqual([handled, r.replies], [["m1"], ["m1"]]);
  assert.equal(opened > 1, swallowed > 0);
  await loop;
});

test("a request whose connection never came up is asked again at once; one that may have arrived is not", async () => {
  const failing = (code: string, times: number) => { let n = 0; return Object.assign((async () => { if (n++ < times) throw new TypeError("fetch failed", { cause: { code } }); return new Response("ok"); }) as typeof fetch, { calls: () => n }); };
  const hung = failing("UND_ERR_CONNECT_TIMEOUT", 2);
  assert.equal(await (await insisting(hung)("http://x")).text(), "ok");
  assert.equal(hung.calls(), 3);
  const reset = failing("ECONNRESET", 1);                        // the order may have been placed: that is the caller's to decide
  await assert.rejects(insisting(reset)("http://x"), /fetch failed/);
  assert.equal(reset.calls(), 1);
  const dead = failing("UND_ERR_CONNECT_TIMEOUT", 99);
  await assert.rejects(insisting(dead)("http://x"), /fetch failed/);
  assert.equal(dead.calls(), 4);
});
