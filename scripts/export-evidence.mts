// Export every run's evidence into the rubric-named dirs — generated, never
// hand-copied:  data/<run>/traces.jsonl     -> traces/<run>.traces.jsonl
//               data/<run>/store.json       -> memory/<run>.memory.json
//               data/<run>/world-tools.json -> traces/<run>.world-tools.json
// memory/ therefore shows the memory as it stood at each run's end; traces/
// the full step-by-step record the grader replays.  npm run export
// Every store passes through redactTokens: start_session persists the world's
// operator_token (a restart needs it), and the first exports copied it verbatim
// into memory/. data/<run>/store.json is scrubbed too, but only once its token
// has expired — a live run still needs its door after a crash.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hasLiveToken, redactTokens } from "./redact.mts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");
const tracesDir = join(here, "..", "traces");
const memoryDir = join(here, "..", "memory");
mkdirSync(tracesDir, { recursive: true });
mkdirSync(memoryDir, { recursive: true });

/** Scrub one recorded store in place; returns the redacted text. */
const scrub = (file: string): string => {
  const raw = readFileSync(file, "utf8");
  const clean = redactTokens(raw);
  if (clean !== raw) {
    if (hasLiveToken(raw)) console.log(`left as is (token still live): ${file}`);
    else writeFileSync(file, clean);
  }
  return clean;
};
if (existsSync(join(dataDir, "store.json"))) scrub(join(dataDir, "store.json"));   // the default DATA_DIR

const runs = readdirSync(dataDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "sim")   // npm run market writes its own records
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
  if (existsSync(s)) writeFileSync(join(memoryDir, `${run}.memory.json`), scrub(s));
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
index.push("", "## How to read a line", "", "One line of a trace is one step.", "",
  "| Field | Means |", "|---|---|",
  "| `at` | the real time of the step |",
  "| `event_id` | the trigger: the event that caused it, `heartbeat` between events, `webhook:…` for news from the market |",
  "| `agent` | the role that did it; `relay` is the raw traffic with Sim Hours |",
  "| `context` | what the role was given for a decision: the mail, the price in force, how many evidence files |",
  "| `action`, `tier`, `key` | what it did, whether that waits, is told or is done, and the fixed key that stops a repeat |",
  "| `model`, `spend_cents` | the model (always `none`: no step calls one) and what the market charged |",
  "| `summary` | what happened and why, in words; a payload as the market sent it |");
index.push("", "The simulated market (`npm run market`) adds `traces/sim.traces.jsonl` and `memory/sim-week-1.json` to `sim-week-4.json`: the memory as it stood at the end of each simulated week.");
writeFileSync(join(tracesDir, "README.md"), index.join("\n") + "\n");
writeFileSync(join(memoryDir, "README.md"), index.join("\n") + "\n");
console.log(`exported ${runs.length} runs -> traces/, memory/ (see traces/README.md)`);
