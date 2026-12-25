// Export every run's evidence into the rubric-named dirs — generated, never
// hand-copied:  data/<run>/traces.jsonl     -> traces/<run>.traces.jsonl
//               data/<run>/store.json       -> memory/<run>.memory.json
//               data/<run>/world-tools.json -> traces/<run>.world-tools.json
// memory/ therefore shows the memory as it stood at each run's end; traces/
// the full step-by-step record the grader replays.  npm run export
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");
const tracesDir = join(here, "..", "traces");
const memoryDir = join(here, "..", "memory");
mkdirSync(tracesDir, { recursive: true });
mkdirSync(memoryDir, { recursive: true });

const runs = readdirSync(dataDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const index = ["# Run exports (generated)", "",
  "Written by `npm run export` (`scripts/export-evidence.mts`) from `data/<run>/` — never hand-copied. `memory/` = the store as it stood at each run's end; `traces/` = the full step record + the world's own tool list as this run saw it.", "",
  "| Run | Traces | Memory | World tools |", "|---|---|---|---|"];
for (const run of runs) {
  const t = join(dataDir, run, "traces.jsonl");
  const s = join(dataDir, run, "store.json");
  const w = join(dataDir, run, "world-tools.json");
  if (!existsSync(t)) continue;
  cpSync(t, join(tracesDir, `${run}.traces.jsonl`));
  if (existsSync(s)) cpSync(s, join(memoryDir, `${run}.memory.json`));
  if (existsSync(w)) cpSync(w, join(tracesDir, `${run}.world-tools.json`));
  const lines = readFileSync(t, "utf8").trim().split("\n").filter(Boolean).length;
  let facts = "—";
  if (existsSync(s)) {
    const store = JSON.parse(readFileSync(s, "utf8"));
    const entries = Array.isArray(store) ? store : (store.entries ?? store.items ?? []);
    facts = `${entries.length} entries`;
  }
  index.push(`| ${run} | ${lines} lines | ${facts} | ${existsSync(w) ? "yes" : "—"} |`);
}
writeFileSync(join(tracesDir, "README.md"), index.join("\n") + "\n");
writeFileSync(join(memoryDir, "README.md"), index.join("\n") + "\n");
console.log(`exported ${runs.length} runs -> traces/, memory/ (see traces/README.md)`);
