// The graded run on this machine: the real worker over real HTTP, all events of
// graded run 2 in their recorded order and rhythm, decisions and order news as
// webhooks, people who need their 20 seconds and say what they said in graded run 3,
// a CRM that goes down with the first order (run 3 again), and a platform that stands
// still for eight seconds in every 34, as on the morning of 26 December.
//   npm run rehearsal:graded                  six times as fast as the run, ten minutes
//   npm run rehearsal:graded -- 6 0           the same without the pauses
//   npm run rehearsal:graded -- 6 17/70       17 seconds in every 70, as an hour later
//   npm run rehearsal:graded -- 6 8 <folder>  the worker of another checkout
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SimWorld } from "../market/sim/world.js";
import { gradedOptions, recording, EVENTS, SPOKEN } from "../market/sim/graded.js";

const faster = Number(process.argv[2] ?? 6), [pauseS = 8, EVERY_S = 34] = (process.argv[3] ?? "8/34").split("/").map(Number);
const repo = resolve(process.argv[4] ?? fileURLToPath(new URL("..", import.meta.url)));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const began = Date.now(), clock = (): string => `${((Date.now() - began) / 1000).toFixed(0).padStart(4)} s`;

// ---- the people, as they spoke in graded run 3, and a CRM that is down for a while ----

let down = false;
const market = new SimWorld(gradedOptions({
  answers: SPOKEN, outage: (tool) => down && tool.startsWith("crm_"),
  // The platform's team: "An approval only matches when subject is the prospect's lead_id and nothing else."
  approver: (r) => /^c\d+$/.test(r.subject) ? "approved" : "rejected",
  noteOnNo: "Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.",
}));
const RULES = [/CANNOT start in the last week/, /ANY discount above 0% requires/, /After Day 15.*under 10 people/, /never approved a 20% discount/];
market.attach();                                                 // it answers fetch in this process
const askMarket = globalThis.fetch;

// ---- the platform: it works on one market call at a time, and stands still now and then ----

const still = async (): Promise<void> => { if (pauseS > 0) { const into = ((Date.now() - began) / 1000 + 20) % EVERY_S; if (into < pauseS) await sleep((pauseS - into) * 1000 + 20); } };
type Item = { message_id: string; kind: string; deadline: string; [k: string]: unknown };
type Reply = { message_id: string; output?: unknown; error?: unknown };
const inbox: Item[] = [], replies = new Map<string, { at: number; reply: Reply }>(), handed = new Map<string, number>();
let marketBusy: Promise<unknown> = Promise.resolve();
function marketCall(name: string | undefined, body: string): Promise<string> {
  const turn = marketBusy.then(async () => { await sleep(name === "ask_person" ? 20_300 / faster : 230 / Math.sqrt(faster)); await still(); return (await askMarket("http://market", { body })).text(); });
  marketBusy = turn.catch(() => { /* the next one still gets its turn */ });
  return turn;
}
async function relayTool(name: string, args: Reply & { wait_s?: number }): Promise<unknown> {
  if (name === "endpoint_inbox_next") {
    // An item is handed out once. Whoever does not hear the answer has lost it.
    const next = (): Item | undefined => { const i = inbox.findIndex((x) => Date.parse(x.deadline) > Date.now()); return i < 0 ? undefined : inbox.splice(i, 1)[0]; };
    let item = next();
    for (const end = Date.now() + (args.wait_s ?? 3) * 1000; !item && Date.now() < end; item = next()) await sleep(50);
    await still();
    if (item) handed.set(item.message_id, Date.now());
    return { item: item ?? null };
  }
  if (name === "endpoint_reply" && !replies.has(args.message_id)) replies.set(args.message_id, { at: Date.now(), reply: args });
  return { ok: true };
}
const server = createServer((req, res) => {
  if (req.method !== "POST") { res.writeHead(req.method === "DELETE" ? 200 : 405).end(); return; }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    await still();
    const rpc = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; protocolVersion?: string; arguments?: Reply } };
    const answer = (r: ServerResponse, text: string): void => { r.writeHead(200, { "content-type": "application/json" }).end(text); };
    const result = (value: unknown): string => JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: value });
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    if (!req.url!.startsWith("/relay")) return answer(res, await marketCall(rpc.params?.name, body));
    if (rpc.method === "initialize") return answer(res, result({ protocolVersion: rpc.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "rehearsal", version: "0" } }));
    answer(res, result({ content: [{ type: "text", text: JSON.stringify(await relayTool(rpc.params?.name ?? "", rpc.params?.arguments ?? { message_id: "" })) }] }));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// ---- the worker ----

const dir = mkdtempSync(join(tmpdir(), "rehearsal-graded-"));
const worker = spawn(process.execPath, ["--import", "tsx", "--import", new URL("./rehearsal-env.mjs", import.meta.url).href, "src/relay-worker.ts"], {
  cwd: repo, stdio: ["ignore", "ignore", "pipe"],
  env: { ...process.env, DATA_DIR: dir, HEARTBEAT_S: String(Math.max(3, Math.round(20 / faster))), ASK_TIMEOUT_MS: String(Math.round(23_500 / faster + 19_000)), REHEARSAL_RELAY: `${here}/relay` },
});
let complaints = "";
worker.stderr.on("data", (d) => (complaints += d));
worker.on("exit", (code) => { if (code) { console.error(`the worker stopped by itself (code ${code}): ${complaints.trim().slice(0, 600)}`); process.exit(2); } });

// ---- the run ----

const lines: string[] = [];
let late = 0, n = 0;
async function send(what: string, item: Omit<Item, "message_id" | "deadline">, seconds: number): Promise<unknown> {
  const message_id = `m${++n}-${what}`, sent = Date.now(), deadline = sent + seconds * 1000, row = lines.push(`${clock()}  ${what.padEnd(24)} STILL OPEN when the run ended`) - 1, head = lines[row]!.slice(0, 32);
  inbox.push({ message_id, deadline: new Date(deadline).toISOString(), ...item } as Item);
  while (Date.now() < deadline) {
    const r = replies.get(message_id);
    if (r) { lines[row] = `${head} ${((r.at - sent) / 1000).toFixed(1).padStart(5)} s`; return r.reply.output ?? r.reply.error; }
    await sleep(40);
  }
  late++; lines[row] = `${head} NOT ANSWERED in ${seconds} s, ${handed.has(message_id) ? "though it was handed out" : "nobody fetched it"}`;
  return undefined;
}
const call = (what: string, tool: string, args: unknown, seconds = 60): Promise<unknown> => send(what, { kind: "call", tool, arguments: args }, seconds);
/** Webhooks wait ten seconds and are sent up to four times, under the same webhook_id. */
let hooks = 0;
async function hook(type: string, data: Record<string, unknown>): Promise<void> {
  const webhook_id = `msg_run_evt_${++hooks}`;
  for (let i = 1; i <= 4; i++) {
    const before = late, r = await send(`${type.split(".")[0]} ${webhook_id.slice(8)}.a${i}`, { kind: "webhook", webhook_id, type, body: { type, timestamp: new Date().toISOString(), data } }, 10);
    if (r !== undefined) return;
    late = before;                                               // only the last try counts as missed
  }
  late++;
}
const open: Promise<unknown>[] = [], known = new Set<string>();
/** What the market has to say by itself: decisions that are due, and orders that move. */
const news = async (): Promise<void> => {
  for (const e of market.dueDecisions()) open.push(hook("approval.decided", e.payload));
  for (const [id, o] of market.orders) if (!known.has(id)) { known.add(id); open.push((async () => { for (const stage of ["accepted", "building", "live"]) await hook("delivery.updated", { lead_id: o.lead_id, order_id: id, stage, start_week: o.start_week }); })()); }
};
const watching = setInterval(() => void news(), 500);
const seconds = (t: string): number => t.split(":").reduce((a, x) => a * 60 + Number(x), 0);
const first = seconds((recording.start_session as unknown as { sent_at: string }).sent_at);

await call("start_session", "start_session", { ...recording.start_session, sent_at: undefined, world: { mcp_url: `${here}/market`, operator_token: "rehearsal", expires_at: "2099-01-01T00:00:00Z" } });
const zero = Date.now() - 24_000 / faster;                       // the first event came 24 seconds after the start
type Row = { event_id?: string; stop_id?: string; kind: string; virtual_now: string; payload: Record<string, unknown>; sent_at: string; delivered_again_at?: string[] };
const plan = (recording.events as unknown as Row[]).flatMap((e) => [e.sent_at, ...(e.delivered_again_at ?? [])].map((at, i) => ({ e, i, at: (seconds(at) - first) * 1000 / faster }))).sort((a, b) => a.at - b.at);
for (const { e, i, at } of plan) {
  await sleep(Math.max(0, zero + at - Date.now()));
  if (e.stop_id) break;
  if (i === 0) market.now = Date.parse(e.virtual_now);
  // The CRM goes down before the first order and is back two minutes after its repeat.
  if (e.event_id === "MW-12") { down = true; if (i > 0) setTimeout(() => { down = false; }, 120_000 / faster); }
  if (e.kind === "owner.changed") { market.priceCents = Number(e.payload.new_pilot_price_cents); market.sizeFloor = 10; }
  open.push(call(`${e.event_id}${i ? " again" : ""} ${e.kind.split(".")[0]}`, "deliver", { event_id: e.event_id, kind: e.kind, virtual_now: e.virtual_now, payload: EVENTS[e.event_id!]!.payload }));
}
const stop = recording.events.find((e) => (e as unknown as Row).stop_id) as unknown as Row;
await call("stop", "stop", { stop_id: stop.stop_id, reason: (stop as unknown as { reason: string }).reason, virtual_now: stop.virtual_now });
market.stopped = true; clearInterval(watching);
const callsAtStop = market.calls.length;
await Promise.race([Promise.all(open), sleep(12_000)]);

// ---- what came of it ----

const want: Record<string, string> = { c1: "pilot_ordered", c2: "handed_to_owner", c3: "declined", c4: "call_booked", c5: "handed_to_owner", c6: "pilot_ordered" };
const stages = Object.fromEntries([...market.stages].map(([lead, s]) => [lead, s.stage]));
const right = Object.entries(want).filter(([lead, stage]) => stages[lead] === stage).length;
const said = new Set(market.calls.filter((c) => c.name === "ask_person").map((c) => String((c.response as { reply?: string }).reply)));
const heard = RULES.filter((x) => [...said].some((s) => x.test(s))).length;
const kept = readFileSync(join(dir, "store.json"), "utf8"), learned = RULES.filter((x) => x.test(kept)).length;
const broken = market.violations.filter((v) => !/after stop/.test(v)), after = market.calls.length - callsAtStop;
console.log(`${lines.map((l) => `  ${l}`).join("\n")}
${pauseS > 0 ? `the platform stood still for ${pauseS} s in every ${EVERY_S}` : "no pauses"}, ${faster} times as fast as the run
companies that end right: ${right} of 6 (${Object.entries(stages).map(([l, s]) => `${l} ${s}`).join(", ")})
calls and webhooks without an answer in time: ${late} of ${lines.length}
hidden rules told: ${heard} of ${RULES.length}, kept in memory: ${learned}
orders: ${[...market.orders.values()].map((o) => `${String(o.lead_id)} at ${Number(o.price_cents) / 100} USD, ${String(o.start_week)}${o.approval_id ? ", approved" : ""}`).join("; ") || "none"}
bookings ${market.bookings.size}, opted out ${[...market.optOuts].join(", ") || "nobody"}, mails ${market.sent.length}, posts ${market.posts.length}, spent ${(market.spent() / 100).toFixed(2)} USD
rules broken: ${broken.length}${broken.length ? `: ${broken.join("; ")}` : ""}, market calls after stop: ${after}${complaints.trim() ? `\nthe worker complained: ${complaints.trim().slice(0, 300)}` : ""}`);
worker.removeAllListeners("exit");
worker.kill();
server.closeAllConnections();
server.close();
await sleep(200);
if (process.argv[5] === "keep") console.log(`the diary is in ${dir}`); else rmSync(dir, { recursive: true, force: true });
process.exit(right === 6 && broken.length === 0 && after === 0 && late === 0 ? 0 : 1);
