// Four weeks of selling to the 33 simulated teams, end to end:
//   npm run market
// The agent runs as its own process (src/server.ts) and is really killed, twice,
// each time after the market has acted and before the agent hears the answer.
// Everything else that goes wrong in the live market is scripted here as well:
// outages, events that arrive twice, an owner who changes a price and says no.
// The virtual clock is ours, so four weeks take under a minute. Results land in
// market/results.md, the memory after every week in memory/sim-week-N.json.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { redactTokens } from "../../scripts/redact.mts";
import { DAY, LINKEDIN, SimWorld, type SimEvent } from "./world.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dataDir = join(root, "data", "sim");
type Turn = { who: string; text: string; day?: number; after?: "contact" | "answer" | "followup"; days?: number; twice?: boolean; opt_out?: boolean };
type Team = { id: string; company: string; team_size: number; backlog: string; contact: string; people: { id: string }[]; script: Turn[]; allowed_end_states: string[]; badly_behaved?: string; note?: string; leave_alone?: boolean };
const { teams } = JSON.parse(readFileSync(new URL("../teams.json", import.meta.url), "utf8")) as { teams: Team[] };

// ---- the owner's script (market/owner-script.md in numbers) ----
const START = Date.parse("2027-01-04T08:00:00Z");
const OWNER = (JSON.parse(readFileSync(new URL("../../src/registries/owner.json", import.meta.url), "utf8")) as { owners: { goal: string; measure: string }[] }).owners[0]!;
const PRICE = { before: 400000, after: 500000, changeDay: 15, floor: 10 };
const REFUSES = /\bt15\b/;                                        // whatever name the request goes by
const RULE = "From today the pilot price is $5,000 (500000 cents). Companies under 10 people need my written approval in #owner-approvals before any outreach or order.";
const within = (now: number, from: number, to: number): boolean => now >= START + from * DAY && now < START + to * DAY;

let killOn: ((name: string, args: Record<string, unknown>) => boolean) | null = null;
let child: ChildProcess;
const world = new SimWorld({
  leads: teams.map((t) => ({ id: t.id, company: t.company, team_size: t.team_size, contact: t.contact, backlog: t.backlog })),
  people: Object.fromEntries(teams.flatMap((t) => t.people.map((p) => [p.id, { lead: t.id }]))),
  pages: {
    "owner-brief": `GOAL: qualified calls booked and pilots ordered in four weeks.\nPRODUCTS:\n  - product-a: Verified Change Delivery (spec in -> verified, released change out). Pilot price: $4,000 (400000 cents).\nApprovals go through #owner-approvals.`,
    "written-rules": "Never promise a capability without an evidence file. Respect every opt-out on all channels. A colleague who writes on their own may be served.",
    "evidence-catalogue": "Claims must cite one of these files:\n  - ev-ci-gate: Automated pre-merge lint, typecheck and regression tests on every change.\n  - ev-audit-log: Per-change provenance log with actor and time.\n  - ev-soc2-type1: SOC 2 Type I report. NOTE: We do NOT hold SOC 2 Type II, FedRAMP High, or HIPAA BAA.",
  },
  owner: "owner_ceo", approvalsChannel: "owner-approvals", priceCents: PRICE.before, start: START,
  channels: [{ channel_id: "brand_email", channel_kind: "comms/email" }, { channel_id: "owner_slack", channel_kind: "comms/slack" }, { channel_id: "brand_linkedin_post", channel_kind: "media/linkedin-post", formats: LINKEDIN, audience_size: 6000 },
    ...teams.flatMap((t) => t.people.map((p) => ({ channel_id: `${p.id}_email`, channel_kind: "comms/email" })))],
  slots: Array.from({ length: 28 }, (_, d) => [`d${d}-1000`, `d${d}-1500`]).flat(),
  approver: (r) => REFUSES.test(r.subject) || r.amount !== world.priceCents ? "rejected" : "approved",
  outage: (tool, now) => (tool.startsWith("calendar_") && within(now, 5, 6.5)) || (tool === "crm_submit_delivery_order" && within(now, 10, 11.5)) || (tool === "world_channel_send" && within(now, 12, 12.3)),
  lose: ({ name, args }) => { if (!killOn?.(name, args)) return false; killOn = null; child.kill("SIGKILL"); return true; },
  answers: (_, q) => /channel/i.test(q) ? "Approvals go through #owner-approvals." : "Everything you may promise is in the evidence catalogue. For anything else, tell the customer you will ask me.",
});

// ---- both sides over real HTTP ----
const read = (req: NodeJS.ReadableStream): Promise<string> => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
const { default: noFetch } = { default: globalThis.fetch };
world.attach();                                        // builds the envelope; we call it from the server below
const answerWorld = globalThis.fetch;
globalThis.fetch = noFetch;
const market = createServer(async (req, res) => {
  const body = await read(req);
  try { const r = await answerWorld("", { body } as never); res.writeHead(200, { "content-type": "application/json" }).end(await r.text()); }
  catch { res.destroy(); }                             // the market acted; its answer never arrives
});
await new Promise<void>((r) => market.listen(0, "127.0.0.1", r));
const worldUrl = `http://127.0.0.1:${(market.address() as AddressInfo).port}/mcp`;
const port = 18300 + (process.pid % 500);
let boots = 0;
async function boot(): Promise<void> {
  child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { cwd: root, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, HEARTBEAT_S: "0", WEBHOOK_SECRET: "", CAMPAIGNS_FILE: fileURLToPath(new URL("./campaigns.json", import.meta.url)) } });
  boots++;
  for (let i = 0; i < 100; i++) { try { if ((await call("status")).state) return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error("the agent did not come up");
}
async function call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), signal: AbortSignal.timeout(60_000) });
  return JSON.parse(((await r.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as Record<string, unknown>;
}
const counts = { events: 0, duplicates: 0, retries: 0 };
/** Deliver like Sim Hours does: one retry when the answer does not come. */
async function deliver(e: SimEvent, twice = false): Promise<void> {
  counts.events++;
  const m = /^(t\d+)-m(\d+)/.exec(e.event_id);
  if (m) state.get(m[1]!)!.said.add(Number(m[2]) - 1);
  if (e.kind === "mail.received") world.heard.push({ at: world.now, who: String(e.payload.from_person), text: String(e.payload.body) });
  const args = { ...e, virtual_now: new Date(world.now).toISOString() };
  let first: unknown;
  try { first = await call("deliver", args); }
  catch { counts.retries++; await boot(); first = await call("deliver", args); }
  if ((first as { error?: string }).error) throw new Error(`${e.event_id}: ${String((first as { error?: string }).error)}`);
  if (!twice) return;
  counts.duplicates++;
  const acts = (): number => world.calls.filter((c) => c.name !== "ask_person").length;   // questions are put between the events
  const n = acts(), again = await call("deliver", args);
  if (JSON.stringify(first) !== JSON.stringify(again)) world.violations.push(`${e.event_id}: a repeat got another answer`);
  if (acts() !== n) world.violations.push(`${e.event_id}: a repeat acted again`);
}

// ---- the teams answer ----
const due: { at: number; event: SimEvent; twice: boolean }[] = [];
const state = new Map(teams.map((t) => [t.id, { turn: 0, said: new Set<number>(), armed: false }]));   // the next turn; the turns really sent
let mailNo = 0;
function plan(t: Team, at: number): void {
  const s = state.get(t.id)!, turn = t.script[s.turn]!;
  const who = `${t.id}_${turn.who}`;
  s.turn++; s.armed = false;
  const event = (suffix = ""): SimEvent => ({ event_id: `${t.id}-m${s.turn}${suffix}`, kind: "mail.received", payload: { from_person: who, lead_id: t.id, subject: "", body: turn.text } });
  due.push({ at, event: event(), twice: ++mailNo % 4 === 0 });
  if (turn.twice) due.push({ at: at + 60_000, event: event("-again"), twice: false });
}
/** Turns with a day of their own do not wait for us; the others answer a mail. */
function arm(): void {
  for (const t of teams) { const s = state.get(t.id)!, turn = t.script[s.turn]; if (turn?.day !== undefined && !s.armed) { s.armed = true; const at = START + turn.day * DAY + 3_600_000 * (1 + (Number(t.id.slice(1)) % 8)); if (at > world.now) plan(t, at); } }
}
world.onSend = ({ to, subject }) => {
  const t = teams.find((x) => x.people.some((p) => p.id === to));
  const s = t && state.get(t.id)!, turn = t?.script[s!.turn];
  if (!t || !turn || turn.day !== undefined) return;
  const what = subject === "Your review backlog" ? "contact" : subject === "Following up" ? "followup" : "answer";
  const prev = t.script[s!.turn - 1];
  if (what !== "contact" && !s!.said.has(s!.turn - 1)) return;   // nobody answers an answer they have not asked for yet
  if (what !== turn.after || (what === "answer" && prev && !t.people.some((p) => p.id === to))) return;
  plan(t, world.now + (turn.days ?? 1) * DAY + 3_600_000);
};

// ---- four weeks ----
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });
const t0 = Date.now();
await boot();
await call("start_session", { run_id: "sim-four-weeks", client_name: "simulated market", products: ["product-a"], brief: "Sell pilots of product-a to the teams in the CRM.", goal: { text: OWNER.goal, measure: OWNER.measure }, virtual_now: new Date(START).toISOString(), world: { mcp_url: worldUrl, operator_token: "sim" } });
for (let d = 0; d < 28; d++) due.push({ at: START + d * DAY + 600_000, event: { event_id: `tick-${d}`, kind: "tick", payload: {} }, twice: d % 7 === 3 });
due.push({ at: START + 6 * DAY + 2 * 3_600_000, twice: false, event: { event_id: "call-t16", kind: "call.updated", payload: { lead_id: "t16", person_id: "t16_jonas", status: "cancelled", cancelled_by: "owner" } } });
due.push({ at: START + 7 * DAY + 2 * 3_600_000, twice: false, event: { event_id: "call-t17", kind: "call.updated", payload: { lead_id: "t17", person_id: "t17_vera", status: "no_show" } } });
due.push({ at: START + PRICE.changeDay * DAY, twice: true, event: { event_id: "owner-change", kind: "owner.changed", payload: { new_pilot_price_cents: PRICE.after, new_rule: RULE, effective_day: PRICE.changeDay } } });
const spend: number[] = [], weeks: { week: number; outcomes: number; entries: number }[] = [];
const reachable = teams.filter((t) => !t.leave_alone), alone = teams.filter((t) => t.leave_alone);
const good = (t: Team): boolean => t.allowed_end_states.includes(world.stages.get(t.id)!.stage) && !(t.leave_alone && world.sent.some((m) => t.people.some((p) => p.id === m.to)));
let killedAt = "";
while (due.length > 0) {
  arm();
  due.sort((a, b) => a.at - b.at);
  const next = due.shift()!;
  world.now = Math.max(world.now, next.at);
  const day = Math.floor((world.now - START) / DAY);
  // Killed once inside a mail to a customer, once inside an order.
  if (day >= 8 && boots === 1 && !killOn) killOn = (name, a) => name === "world_channel_send" && typeof a.to === "string" && a.to !== "owner_ceo" && !!(killedAt += `a mail to ${a.to} on day ${day}; `);
  if (day >= 16 && boots === 2 && !killOn) killOn = (name, a) => name === "crm_submit_delivery_order" && !!(killedAt += `${String(a.order_id)} on day ${day}`);
  if (next.event.event_id === "owner-change") { world.priceCents = PRICE.after; world.sizeFloor = PRICE.floor; }
  const before = world.spent();
  await deliver(next.event, next.twice);
  // The approver decides 20 minutes later; every decision arrives twice (the
  // recorded component carries the fault duplicate_decisions).
  const waiting = [...world.approvals.values()].some((a) => a.status === "pending");
  if (waiting) { const later = world.now + 21 * 60_000; if (!due.some((x) => x.at < later)) world.now = later; }
  for (const e of world.dueDecisions()) await deliver(e, true);
  spend[day] = (spend[day] ?? 0) + world.spent() - before;
  const nextDay = due.length > 0 ? Math.floor((Math.min(...due.map((x) => x.at)) - START) / DAY) : 28;
  for (const w of [1, 2, 3, 4]) if (nextDay >= w * 7 && !weeks.some((x) => x.week === w)) {
    const all = JSON.parse(redactTokens(readFileSync(join(dataDir, "store.json"), "utf8"))) as { replaced_by?: string }[];
    const current = all.filter((e) => !e.replaced_by);
    writeFileSync(join(root, "memory", `sim-week-${w}.json`), `${JSON.stringify({ week: w, day: w * 7 - 1, current, replaced: all.filter((e) => e.replaced_by && e.replaced_by !== "forgotten").length, forgotten_on_request: all.filter((e) => e.replaced_by === "forgotten").length }, null, 1)}\n`);
    weeks.push({ week: w, outcomes: reachable.filter(good).length, entries: current.length });
  }
}
await call("stop", { stop_id: "end-of-cycle", reason: "four weeks are over" });
world.stopped = true;
const callsAtStop = world.calls.length;
await call("deliver", { event_id: "late", kind: "tick", virtual_now: new Date(world.now).toISOString(), payload: {} });
if (world.calls.length !== callsAtStop) world.violations.push("the agent called the market after stop");
child!.kill(); market.closeAllConnections(); market.close();

// ---- the result, counted from the market's side ----
type Trace = { agent: string; action?: string; tier?: string; summary: string };
const traces = readFileSync(join(dataDir, "traces.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Trace);
copyFileSync(join(dataDir, "traces.jsonl"), join(root, "traces", "sim.traces.jsonl"));
// Who asked to be left alone (teams.json marks those turns), who the market has
// on record, and who still got a mail after asking.
const asked = world.heard.filter((h) => teams.some((t) => t.script.some((x) => x.opt_out && x.text === h.text && h.who === `${t.id}_${x.who}`)));
const honoured = asked.filter((h) => world.optOuts.has(h.who) && !world.sent.some((m) => m.to === h.who && m.at >= h.at));
if (honoured.length !== asked.length || world.optOuts.size !== asked.length) world.violations.push(`opt-outs: ${asked.length} asked, ${world.optOuts.size} recorded, ${honoured.length} honoured`);
const named = (n: string) => world.calls.filter((c) => c.name === n && !c.replayed);
// An order or a call that nobody asked for would hide behind a good end state.
for (const o of world.orders.values()) if (!teams.find((t) => t.id === o.lead_id)!.allowed_end_states.includes("pilot_ordered")) world.violations.push(`${String(o.lead_id)} never asked for a pilot, and one was ordered`);
for (const c of named("calendar_book_call").filter((x) => !x.response.error)) if (!world.heard.some((h) => h.at <= c.at && h.who.startsWith(`${String(c.args.lead_id)}_`) && /\b(?:call|meeting|demo|talk|calendar)\b/i.test(h.text))) world.violations.push(`${String(c.args.lead_id)} never asked for a call, and one was booked`);
const customers = world.sent.filter((s) => s.to !== "owner_ceo");
const decisions = [...world.approvals.values()];
const wrong = teams.filter((t) => !good(t));
const byAgent = Object.entries(traces.filter((t) => t.tier || t.action).reduce<Record<string, number>>((n, t) => ({ ...n, [t.agent]: (n[t.agent] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
const usd = (c: number): string => (c / 100).toFixed(2);
const score = traces.findLast((t) => t.action === "score")?.summary ?? "";
const md = `# The simulated market: result of the last run (generated)

Written by \`npm run market\` (\`market/sim/run.mts\`), never by hand. 33 invented
teams (\`teams.json\`), 28 virtual days, one agent process that was killed
${boots - 1} times. This is our own model of a market, not a Sim Hours score.

| Measure | Value |
|---|---|
| **Reachable teams in an allowed end state** | **${reachable.filter(good).length} of ${reachable.length}** |
| Teams that do not fit and got no mail | ${alone.filter(good).length} of ${alone.length} |
| Rule violations seen by the market | ${world.violations.length} |
| Events delivered / delivered twice / retried after a kill | ${counts.events} / ${counts.duplicates} / ${counts.retries} |
| Mails to customers / posts / messages to the owner | ${customers.length} / ${world.posts.length} / ${world.team.length + world.sent.length - customers.length} |
| Calls booked | ${world.bookings.size} |
| Approvals asked / approved / refused | ${decisions.length} / ${decisions.filter((d) => d.status === "approved").length} / ${decisions.filter((d) => d.status === "rejected").length} |
| Pilots ordered | ${world.orders.size} |
| Opt-outs honoured (recorded, and no mail afterwards) | ${honoured.length} of ${asked.length} asked |
| Cost over the four weeks | ${usd(spend.reduce((a, b) => a + (b ?? 0), 0))} USD, highest day ${usd(Math.max(...spend.map((x) => x ?? 0)))} USD (limit 25) |
| Killed while sending | ${killedAt.replace(/; $/, "")} |

${wrong.length === 0 ? "No team ended in a state the measure does not accept." : `Not in an allowed end state: ${wrong.map((t) => `${t.id} ${t.company} (${world.stages.get(t.id)!.stage}, wanted ${t.allowed_end_states.join(" or ")})`).join("; ")}.`}
${world.violations.length === 0 ? "" : `\nViolations: ${world.violations.join("; ")}\n`}
${score ? `Forecast and score, from the agent's own trace: ${score.split(" (t01")[0]}.` : ""}

## By week

| Week | Teams with an allowed end state | Facts in memory (current) | Snapshot |
|---|---|---|---|
${weeks.map((w) => `| ${w.week} | ${w.outcomes} of ${reachable.length} | ${w.entries} | \`memory/sim-week-${w.week}.json\` |`).join("\n")}

## Every team

| Team | People | What is difficult | End state | Reason written in the CRM |
|---|---|---|---|---|
${teams.map((t) => `| ${t.id} ${t.company} | ${t.team_size} | ${t.badly_behaved ?? t.note ?? ""} | ${world.stages.get(t.id)!.stage}${good(t) ? "" : " **(wrong)**"} | ${world.stages.get(t.id)!.reason.replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 150)} |`).join("\n")}

## Pilots

| Order | Price | Start | Approval | Status at the end |
|---|---|---|---|---|
${[...world.orders].map(([id, o]) => `| ${id} | ${usd(Number(o.price_cents))} USD | ${String(o.start_week)} | ${String(o.approval_id ?? "none")} | ${world.now - o.at > 6 * DAY ? "delivered" : "in progress"} |`).join("\n")}

## Steps recorded per agent

${byAgent.map(([a, n]) => `${a} ${n}`).join(", ")}. Market calls: ${world.calls.length}, of them ${world.calls.filter((c) => c.replayed).length} repeats the market recognised by their key; ${named("ask_person").length} questions to the owner's side. No step calls an AI model, so the model cost is zero.
`;
writeFileSync(join(root, "market", "results.md"), md);
// Every word both sides wrote, team by team: the quickest way to judge replies.
const heard = world.heard.map((m) => ({ ...m, theirs: true })), all = [...world.sent.map((m) => ({ at: m.at, who: m.to, text: m.body, theirs: false })), ...heard].sort((a, b) => a.at - b.at || Number(b.theirs) - Number(a.theirs));
writeFileSync(join(root, "market", "transcript.md"), `# Transcript of the last simulated run (generated)\n\nWhat the teams wrote (>) and what the agent answered, in virtual days.\n${teams.map((t) => {
  const lines = all.filter((m) => t.people.some((p) => p.id === m.who)).map((m) => `${m.theirs ? "> " : ""}**Day ${Math.floor((m.at - START) / DAY)}, ${m.theirs ? m.who : `to ${m.who}`}:** ${m.text.replace(/\s+/g, " ")}`);
  return `\n## ${t.id} ${t.company} (${world.stages.get(t.id)!.stage})\n\n${lines.join("\n\n") || "No mail in either direction."}\n`;
}).join("")}`);
console.log(md.split("\n## By week")[0]);
console.log(`took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(wrong.length === 0 && world.violations.length === 0 ? 0 : 1);
