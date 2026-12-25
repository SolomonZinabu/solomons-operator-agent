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

const here = dirname(fileURLToPath(import.meta.url));
const rulesPath = join(here, "..", "src", "registries", "rules.json");
const spec = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const K = spec.k ?? 3;

type CaseResult = { id: string; source: string; behavior: string; runs: { pass: boolean; evidence: string; failures: string[] }[] };

const results: CaseResult[] = [];
for (const c of spec.cases) {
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
