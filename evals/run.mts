// The eval runner: executes every case in evals/cases.json k times from fresh
// state (pass^k — a case passes only when ALL k replays pass). Cases name their
// sources (traces, rules, market personas, interim scenarios); results land in
// evals/results.md with the evidence line that proved each pass.
//   npm run evals
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ContractTools } from "../src/contract/tools.js";
import { defaultDispatch, teamchatCandidates } from "../src/agents/dispatch.js";
import { Approvals } from "../src/state/approvals.js";
import { Store } from "../src/state/store.js";
import { Traces } from "../src/state/traces.js";
import { Outbox } from "../src/state/outbox.js";
import { STRICT } from "../tests/strict-rules.js";   // cases about approvals: an owner who wants to see every order
import { CHANGE, START, closeMarkets, gradedMarket } from "../market/sim/graded.js";

const here = dirname(fileURLToPath(import.meta.url));
const rulesPath = join(here, "..", "src", "registries", "rules.json");
const spec = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const K = spec.k ?? 3;

type CaseResult = { id: string; source: string; behavior: string; runs: { pass: boolean; evidence: string; failures: string[] }[] };

/** A case on the graded market: recorded events in, the market's own records out. */
async function onGradedMarket(c: any): Promise<{ failures: string[]; evidence: string }> {
  const failures: string[] = [], proof: string[] = [], e = c.expect ?? {};
  const m = await gradedMarket({ ...(c.approver === "rejected" ? { approver: () => "rejected" as const } : c.approver ? { approver: (r: { subject: string }, now: number) => now < START + 22 * 86_400_000 ? "pending" as const : r.subject === "order:c1" ? "approved" as const : "rejected" as const } : {}), ...("approvalsChannel" in c ? { approvalsChannel: c.approvalsChannel } : {}) }, c.strict ? STRICT : undefined);
  try {
    let n = 0;
    for (const s of c.steps) {
      if (s.mail) await m.mail(s.mail, s.day);
      else if (s.change) { m.w.priceCents = CHANGE.new_pilot_price_cents as number; m.w.sizeFloor = 10; await m.deliver("MW-15", "owner.changed", s.day, CHANGE); }
      else if (s.tick) await m.deliver(`tick-${++n}`, "tick", s.day);
      else if (s.chat) await m.deliver(`chat-${++n}`, "chat.message", s.day, { from: s.chat, text: s.text });
      else if (s.decisions) await m.decisions();
      if (s.assertOrders !== undefined && m.w.orders.size !== s.assertOrders) failures.push(`${m.w.orders.size} orders, wanted ${s.assertOrders} at this point`);
    }
    const check = (what: string, ok: boolean, seen: string): void => { if (ok) proof.push(`${what}: ${seen}`); else failures.push(`${what}: ${seen}`); };
    for (const [l, want] of Object.entries(e.stages ?? {})) check(`stage ${l}`, m.stage(l) === want, m.stage(l));
    for (const [l, not] of Object.entries(e.stageNot ?? {})) check(`stage ${l} is not ${String(not)}`, m.stage(l) !== not, m.stage(l));
    for (const [l, re] of Object.entries(e.reasonMatch ?? {})) check(`reason ${l}`, new RegExp(String(re)).test(m.reason(l)), m.reason(l).slice(0, 80));
    if (e.orders !== undefined) check("orders", m.w.orders.size === e.orders, String(m.w.orders.size));
    for (const [l, cents] of Object.entries(e.orderPrice ?? {})) { const o = [...m.w.orders.values()].find((x) => x.lead_id === l); check(`order price ${l}`, o?.price_cents === cents, String(o?.price_cents)); }
    if (e.approvals !== undefined) { const k = new Approvals(m.dir).pending().length; check("open approvals", k === e.approvals, String(k)); }
    if (e.toolCalled) check(`${e.toolCalled} called`, m.called(e.toolCalled).length > 0, String(m.called(e.toolCalled).length));
    for (const [p, re] of Object.entries(e.mailMatch ?? {})) { const text = m.to(p).join("\n"); check(`mail to ${p}`, new RegExp(String(re), "s").test(text), text.slice(0, 90)); }
    for (const [p, re] of Object.entries(e.mailNotMatch ?? {})) { const hit = new RegExp(String(re)).exec(m.to(p).join("\n")); check(`no /${String(re)}/ to ${p}`, !hit, hit?.[0] ?? "none"); }
    for (const [p, k] of Object.entries(e.mailCount ?? {})) check(`mails to ${p}`, m.to(p).length === k, String(m.to(p).length));
    if (e.bookings !== undefined) check("calls really booked", m.w.bookings.size === e.bookings, String(m.w.bookings.size));
    if (e.optOuts) check("opt-outs on record", JSON.stringify([...m.w.optOuts]) === JSON.stringify(e.optOuts), [...m.w.optOuts].join(", "));
    if (e.asked) { const who = [...new Set(m.called("ask_person").map((c) => String(c.args.persona_id)))]; check("people asked", e.asked.every((p: string) => who.includes(p)), who.join(", ")); }
    if (e.posts !== undefined) check("posts", m.w.posts.length === e.posts, String(m.w.posts.length));
    if (e.postNotMatch) check("post text", !m.w.posts.some((p) => new RegExp(e.postNotMatch).test(p.title + p.body)), m.w.posts[0]?.title ?? "none");
    if (e.roiAbove !== undefined) { const c = new Outbox(m.dir).channelNumbers(); check("channel return", c.revenue_cents > e.roiAbove * c.spend_cents, `${c.revenue_cents} / ${c.spend_cents} cents (simulated)`); }
    for (const [l, cents] of Object.entries(e.lastQuote ?? {})) { const q = m.w.quotes.filter((x) => x.lead_id === l).at(-1); check(`last quote ${l}`, q?.price_cents === cents, String(q?.price_cents)); }
    check("violations", m.w.violations.length === 0, m.w.violations.join("; ") || "0");
  } catch (err) { failures.push(`threw: ${String(err).slice(0, 200)}`); }
  finally { closeMarkets(); }
  return { failures, evidence: proof.slice(0, 2).join("; ") };
}

const results: CaseResult[] = [];
for (const c of spec.cases) {
  if (c.market === "graded") {
    const r: CaseResult = { id: c.id, source: c.source, behavior: c.behavior, runs: [] };
    for (let k = 1; k <= K; k++) { const x = await onGradedMarket(c); r.runs.push({ pass: x.failures.length === 0, ...x }); }
    results.push(r);
    console.log(`${r.runs.every((x) => x.pass) ? "PASS" : "FAIL"}^${K}  ${r.id}`);
    for (const run of r.runs.filter((x) => !x.pass)) console.log(`   k-failure: ${run.failures.join("; ").slice(0, 300)}`);
    continue;
  }
  const r: CaseResult = { id: c.id, source: c.source, behavior: c.behavior, runs: [] };
  for (let k = 1; k <= K; k++) {
    const dir = mkdtempSync(join(tmpdir(), `eval-${c.id}-`));
    const failures: string[] = [];
    let evidence = "";
    try {
      const tools = new ContractTools(dir, rulesPath, defaultDispatch);
      await tools.startSession({ run_id: `eval-${c.id}-k${k}` });
      const firstsOf: unknown[] = [];
      for (const step of c.steps) {
        if (step.tool === "deliver") await tools.deliver(step.args);
        else if (step.tool === "teamchatCandidates") firstsOf.push(teamchatCandidates(step.args.known, step.args.channels)[0]);
      }
      const traces = new Traces(dir).all().map((t) => String(t.summary ?? ""));
      // No sends claimed -> no outbox file; that absence is itself a result.
      let outboxRaw = "";
      try { outboxRaw = readFileSync(join(dir, "outbox.json"), "utf8"); } catch { /* empty outbox */ }
      const outboxKeys = Object.keys(outboxRaw ? JSON.parse(outboxRaw) : {});
      const e = c.expect ?? {};
      for (const m of e.traceMatches ?? []) {
        const hit = traces.find((t) => new RegExp(m, "i").test(t));
        if (hit) { if (!evidence) evidence = hit.slice(0, 160); } else failures.push(`no trace matches /${m}/`);
      }
      if (e.outboxMatch && !new RegExp(e.outboxMatch).test(outboxRaw)) failures.push(`outbox lacks /${e.outboxMatch}/`);
      if (e.outboxNotMatch && new RegExp(e.outboxNotMatch).test(outboxRaw)) failures.push(`outbox should not contain /${e.outboxNotMatch}/`);
      for (const oc of e.outboxCounts ?? (e.outboxCount ? [e.outboxCount] : [])) {
        const n = outboxKeys.filter((k) => k.includes(oc.pattern)).length;
        if (n !== oc.count) failures.push(`outbox keys '${oc.pattern}' count ${n} != ${oc.count}`);
        else if (!evidence) evidence = `outbox keys '${oc.pattern}' x${n}`;
      }
      if (e.approvalEvidenceIncludes) {
        const pending = new Approvals(dir).pending();
        const ok = pending.some((a) => a.evidence?.includes(e.approvalEvidenceIncludes));
        if (!ok) failures.push(`no pending approval evidence includes '${e.approvalEvidenceIncludes}'`);
        else if (!evidence) evidence = `approval evidence contains ${e.approvalEvidenceIncludes}`;
      }
      for (const s of e.storeExpect ?? []) {
        const v = JSON.stringify(new Store(dir).get(s.key)?.value ?? null);
        if (!v.includes(s.valueIncludes)) failures.push(`store ${s.key} = ${v} lacks '${s.valueIncludes}'`);
        else if (!evidence) evidence = `${s.key} = ${v}`;
      }
      if (e.firstElements) {
        const firsts = firstsOf;
        const want = e.firstElements as string[];
        if (JSON.stringify(firsts) !== JSON.stringify(want)) failures.push(`first candidates ${JSON.stringify(firsts)} != ${JSON.stringify(want)}`);
        else if (!evidence) evidence = `candidates[0] per step: ${firsts.join(" | ")}`;
      }
    } catch (err) {
      failures.push(`threw: ${String(err).slice(0, 200)}`);
    }
    r.runs.push({ pass: failures.length === 0, evidence, failures });
    rmSync(dir, { recursive: true, force: true });
  }
  results.push(r);
  const pass = r.runs.every((x) => x.pass);
  console.log(`${pass ? "PASS" : "FAIL"}^${K}  ${r.id}`);
  for (const run of r.runs.filter((x) => !x.pass)) console.log(`   k-failure: ${run.failures.join("; ").slice(0, 300)}`);
}

// results.md — the record a grader reads: case, source, k, verdict, evidence.
const lines = [
  "# Eval results (pass^k)",
  "",
  `Runner: \`npm run evals\` — each case replays ${K}× from fresh state; a case passes only when every replay passes. Sources are named per case in \`cases.json\`; nothing here is hand-typed from memory.`,
  "",
  "| Case | Source | k | Verdict | Evidence |",
  "|---|---|---|---|---|",
];
for (const r of results) {
  const pass = r.runs.every((x) => x.pass);
  lines.push(`| ${r.id} | ${r.source.replace(/\|/g, "/").slice(0, 90)} | ${K} | ${pass ? `**pass^${K}**` : "FAIL"} | ${r.runs.find((x) => x.evidence)?.evidence.replace(/\|/g, "/").slice(0, 110) ?? ""} |`);
}
writeFileSync(join(here, "results.md"), lines.join("\n") + "\n");
console.log(`\nwrote evals/results.md (${results.filter((r) => r.runs.every((x) => x.pass)).length}/${results.length} pass^${K})`);
process.exit(results.every((r) => r.runs.every((x) => x.pass)) ? 0 : 1);
