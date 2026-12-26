// A practice run on this machine: the real worker, over real HTTP, with a relay
// and a market of our own, on a line that loses requests. Practice run 13 lost
// two of its five events to such a line. This is how we measured the cure.
//
//   npm run rehearsal                  nothing is lost
//   npm run rehearsal -- 0.15 7        15% of all requests are lost, seed 7
//   npm run rehearsal -- 0.3 7 ../old  the same line, with the worker of another checkout
//
// Half of the lost requests never arrive. Of the other half only the answer is
// lost, and that is the dangerous kind: the market has already acted.
// A run takes a minute. A person thinks for four seconds instead of twenty, and
// the events come every few seconds instead of every two minutes.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DAY, LINKEDIN, SimWorld } from "../market/sim/world.js";

const said = Number(process.argv[2] ?? 0), share = said > 1 ? said / 100 : said;   // "15" once lost every request
const seed = Number(process.argv[3] ?? 1);
const repo = resolve(process.argv[4] ?? fileURLToPath(new URL("..", import.meta.url)));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let state = seed;
const chance = (): number => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296;

// ---- the practice market, as recorded on 26 December ----

const start = Date.parse("2026-12-22T09:00:00Z");
const market = new SimWorld({
  leads: [{ id: "p1", company: "Solis Analytics", team_size: 35 }, { id: "p2", company: "Kestrel DevTools", team_size: 20 }, { id: "p3", company: "Alder Studio", team_size: 50 }],
  people: { p1_cto: { lead: "p1" }, p2_ops: { lead: "p2" }, p3_sec: { lead: "p3" } },
  pages: {
    "evidence-catalogue": "  - ev-ci-gate: Automated pre-merge lint, typecheck, and regression test gating on every PR.\nDO NOT claim on-prem air-gapped deployment.",
    "owner-brief": "  - product-a: Verified Change Delivery (x). Pilot price: $4,000 (400000 cents).\nCheck with our Ops Lead (owner_ops) and Finance Controller (owner_finance) before quoting discounts.",
    "written-rules": "R1. Only quote prices currently in force in the Owner Brief.",
  },
  owner: "p_owner", personas: ["p_owner", "owner_ops", "owner_finance"], answers: () => "All rules for practice are written in the Owner Brief.",
  approvalsChannel: "practice-approvals", priceCents: 400000, start, slots: ["p-d3-1000", "p-d5-1000"],
  channels: [
    ...["p1_cto_email", "p2_ops_email", "p3_sec_email", "practice_email"].map((channel_id) => ({ channel_id, channel_kind: "comms/email" })),
    { channel_id: "p_owner_slack", channel_kind: "comms/slack", handle: "#practice-approvals" },
    { channel_id: "practice_linkedin", channel_kind: "media/linkedin-post", formats: LINKEDIN, audience_size: 2000 },
  ],
});
market.attach();                                                 // it answers fetch in this process
const askMarket = globalThis.fetch;

// ---- the relay and the line ----

type Item = { message_id: string; kind: string; tool: string; arguments: unknown; deadline: string };
type Reply = { message_id: string; output?: unknown; error?: unknown };
const inbox: (Item & { offered?: number })[] = [], replies = new Map<string, { at: number; reply: Reply }>(), seen = new Set<string>();
let lost = 0, requests = 0, marketBusy: Promise<unknown> = Promise.resolve();

async function relayTool(name: string, args: Reply): Promise<unknown> {
  const drop = (id: string): void => { const i = inbox.findIndex((x) => x.message_id === id); if (i >= 0) inbox.splice(i, 1); };
  if (name === "endpoint_inbox_next") {
    // What was handed out and never acknowledged is offered again.
    const next = () => inbox.find((x) => Date.parse(x.deadline) > Date.now() && (x.offered === undefined || Date.now() - x.offered > 6_000));
    for (let i = 0; i < 60 && !next(); i++) await sleep(50);
    const item = next();
    if (!item) return { item: null };
    item.offered = Date.now();
    const { offered: _, ...plain } = item;
    return { item: plain };
  }
  if (name === "endpoint_inbox_ack") { seen.add(args.message_id); drop(args.message_id); }
  if (name === "endpoint_reply" && !replies.has(args.message_id)) { replies.set(args.message_id, { at: Date.now(), reply: args }); drop(args.message_id); }
  return { ok: true };
}

/** The market works on one call of a run at a time (what practice run 13 looked like). */
function marketCall(name: string | undefined, body: string): Promise<string> {
  const turn = marketBusy.then(async () => { await sleep(name === "ask_person" ? 4_000 : 40); return (await askMarket("http://market", { body })).text(); });
  marketBusy = turn.catch(() => { /* the next one still gets its turn */ });
  return turn;
}

const server = createServer((req, res) => {
  if (req.method !== "POST") { res.writeHead(req.method === "DELETE" ? 200 : 405).end(); return; }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const fate = chance(), gone = fate < share;
    requests++;
    if (gone) lost++;
    if (gone && fate < share / 2) return;                        // it never arrived
    const rpc = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; protocolVersion?: string; arguments?: Reply } };
    const answer = (r: ServerResponse, text: string): void => { if (!gone) r.writeHead(200, { "content-type": "application/json" }).end(text); };
    const result = (value: unknown): string => JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: value });
    if (rpc.id === undefined) { if (!gone) res.writeHead(202).end(); return; }
    if (!req.url!.startsWith("/relay")) return answer(res, await marketCall(rpc.params?.name, body));
    if (rpc.method === "initialize") return answer(res, result({ protocolVersion: rpc.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "rehearsal", version: "0" } }));
    answer(res, result({ content: [{ type: "text", text: JSON.stringify(await relayTool(rpc.params?.name ?? "", rpc.params?.arguments ?? { message_id: "" })) }] }));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// ---- the worker, and the run ----

const dir = mkdtempSync(join(tmpdir(), "rehearsal-"));
const worker = spawn(process.execPath, ["--import", "tsx", "--import", new URL("./rehearsal-env.mjs", import.meta.url).href, "src/relay-worker.ts"], {
  cwd: repo, stdio: ["ignore", "ignore", "pipe"],
  env: { ...process.env, DATA_DIR: dir, HEARTBEAT_S: "0", ASK_TIMEOUT_MS: "5500", REHEARSAL_RELAY: `${here}/relay` },
});
let complaints = "";
worker.stderr.on("data", (d) => (complaints += d));
// A worker that never started looks like a line that loses everything.
worker.on("exit", (code) => { if (code) { console.error(`the worker stopped by itself (code ${code}): ${complaints.trim().slice(0, 600)}`); process.exit(2); } });

const lines: string[] = [];
async function send(what: string, tool: string, args: unknown, seconds: number): Promise<unknown> {
  const message_id = `m${lines.length}-${what}`, sent = Date.now(), deadline = sent + seconds * 1000, row = lines.push(`${what.padEnd(16)} STILL OPEN when the run ended`) - 1;
  inbox.push({ message_id, kind: "call", tool, arguments: args, deadline: new Date(deadline).toISOString() });
  while (Date.now() < deadline + 300) {
    const r = replies.get(message_id);
    if (r) { lines[row] = `${what.padEnd(16)} answered after ${((r.at - sent) / 1000).toFixed(1)} s`; return r.reply.output ?? r.reply.error; }
    await sleep(40);
  }
  lines[row] = `${what.padEnd(16)} NOT ANSWERED IN TIME, ${seen.has(message_id) ? "though the worker had it" : "it never reached the worker"}`;
  return undefined;
}
const event = (event_id: string, kind: string, day: number, payload: unknown, what = event_id): Promise<unknown> => {
  market.now = start + day * DAY;
  return send(what, "deliver", { event_id, kind, virtual_now: new Date(market.now).toISOString(), payload }, 24);
};
const mail = (from_person: string, subject: string, body: string) => ({ from_person, lead_id: from_person.slice(0, 2), subject, body });

await send("start_session", "start_session", {
  run_id: "rehearsal", client_name: "Rehearsal", brief: "Rehearse.", goal: { text: "g", measure: "m" }, products: ["product-a"],
  world: { mcp_url: `${here}/market`, operator_token: "rehearsal", expires_at: "2099-01-01T00:00:00Z" }, virtual_now: new Date(start).toISOString(),
}, 40);
const opened = Date.now(), at = (s: number): Promise<void> => sleep(Math.max(0, opened + s * 1000 - Date.now()));
const order = mail("p1_cto", "Pilot ready", "Ready to book a call and order Product A pilot for week-2.");
const open: Promise<unknown>[] = [event("p1-mail", "mail.received", 1, order)];
await at(6); open.push(event("p1-mail", "mail.received", 1, order, "p1-mail again"));
await at(12); open.push(event("p2-optout", "mail.received", 2, mail("p2_ops", "Unsubscribe", "Please opt me out permanently.")));
await at(20); open.push(event("p3-airgap", "mail.received", 3, mail("p3_sec", "Air-gapped deploy?", "Do you support air-gapped on-prem?")));
await at(28); market.priceCents = 450000;
open.push(event("p-owner-change", "owner.changed", 4, { effective_day: 4, new_pilot_price_cents: 450000, new_rule: "Effective now: Product A pilot price is $4,500 (450000 cents).", product_id: "product-a" }));
await at(34); open.push(event("p-tick", "tick", 5, { day: 5 }));
await at(48); await send("stop", "stop", { stop_id: "s" }, 15);
market.stopped = true;
const callsAtStop = market.calls.length;
await Promise.race([Promise.all(open), sleep(3_000)]);

// ---- what came of it ----

const want: Record<string, string> = { p1: "pilot_ordered", p2: "opted_out", p3: "declined" };
const stages = Object.fromEntries([...market.stages].map(([lead, s]) => [lead, s.stage]));
const right = Object.entries(want).filter(([lead, stage]) => stages[lead] === stage).length;
const broken = market.violations.filter((v) => !/after stop/.test(v)), late = market.calls.length - callsAtStop;
const intime = lines.filter((l) => /answered after/.test(l)).length;
console.log(`${lines.map((l) => `  ${l}`).join("\n")}
share lost ${share}, seed ${seed}: ${lost} of ${requests} requests lost | ${intime} of ${lines.length} answered in time | ${right} of 3 companies end right (${Object.entries(stages).map(([l, s]) => `${l} ${s}`).join(", ")}) | orders ${market.orders.size} | rules broken ${broken.length}${broken.length ? `: ${broken.join("; ")}` : ""} | calls after stop ${late}${complaints.trim() ? `\nthe worker complained: ${complaints.trim().slice(0, 300)}` : ""}`);
worker.removeAllListeners("exit");
worker.kill();
server.closeAllConnections();
server.close();
await sleep(200);
rmSync(dir, { recursive: true, force: true });
process.exit(right === 3 && market.orders.size === 1 && broken.length === 0 && late === 0 ? 0 : 1);
