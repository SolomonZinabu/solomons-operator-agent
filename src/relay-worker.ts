// The live-market entry point. Sim Hours calls us through the relay (no public
// URL); every inbox item drives the same ContractTools the HTTP server serves,
// so the testbed paths and the live paths are ONE code path. The crash
// supervisor spawns this file for the graded run:
//   SUPERVISE_TARGET=src/relay-worker.ts npm run supervise
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ContractTools } from "./contract/tools.js";
import { defaultDispatch } from "./agents/dispatch.js";
import { Traces } from "./state/traces.js";
import { runRelayLoop } from "./relay.js";

const here = dirname(fileURLToPath(import.meta.url));

// Tiny .env loader (KEY=VALUE lines, first unset wins). No dependency needed.
for (const line of readFileSync(join(here, "..", ".env"), "utf8").split("\n")) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  const k = m?.[1];
  if (m && k !== undefined) process.env[k] = m[2];
}

const relayUrl = process.env.SIMHOURS_RELAY_URL;
const relayKey = process.env.SIMHOURS_RELAY_KEY;
if (!relayUrl || !relayKey) throw new Error("SIMHOURS_RELAY_URL / SIMHOURS_RELAY_KEY missing from market/.env");

const dataDir = process.env.DATA_DIR ?? join(here, "..", "data");
const rulesPath = join(here, "registries", "rules.json");
const tools = new ContractTools(dataDir, rulesPath, defaultDispatch);
const traces = new Traces(dataDir);

// Discovery logging: the world's own tool names, on every boot, so the run's
// record shows which services this market actually exposes (the intent
// patterns are checked against reality, not assumption).
try {
  const wt = await tools.worldTools();
  if (wt && wt.length > 0) {
    traces.add({ agent: "relay", summary: `world tools: ${wt.map((t) => t.name).join(", ")}` });
    // Full schemas to a file: the run's record of what this market exposes.
    try { writeFileSync(join(dataDir, "world-tools.json"), JSON.stringify(wt, null, 2)); } catch { /* best effort */ }
    console.log(`[world] ${wt.length} tools: ${wt.map((t) => t.name).join(", ")}`);
  } else if (wt) {
    traces.add({ agent: "relay", summary: "world attached but exposes no tools" });
  }
} catch (e) {
  traces.add({ agent: "relay", summary: `world discovery failed: ${String(e).slice(0, 200)}` });
}

// Relay items are tolerant of shape: the tool may sit in .tool/.name/.method,
// its arguments in .arguments/.params/.input/.args.
const toolOf = (item: Record<string, unknown>): string | undefined => {
  for (const k of ["tool", "name", "method"]) if (typeof item[k] === "string") return item[k] as string;
  return undefined;
};
const argsOf = (item: Record<string, unknown>): Record<string, unknown> => {
  for (const k of ["arguments", "params", "input", "args"]) if (item[k] && typeof item[k] === "object") return item[k] as Record<string, unknown>;
  return {};
};

await runRelayLoop(
  {
    relayUrl,
    relayKey,
    name: "solomons-operator-agent",
    version: "1.0.0",
    log: (e) => {
      // The start_session item carries the run's operator token.
      console.log(JSON.stringify(e, (k, v: unknown) => /token|secret|authorization/i.test(k) ? "[redacted]" : v));
      // stdout through npm/tsx is chunk-buffered; traces.jsonl (appendFileSync)
      // is the reliable, unbuffered record of what the relay actually did.
      if (e.kind === "relay_item" && e.item) {
        const it = e.item as { kind?: string; tool?: string; message_id?: string; deadline?: string };
        traces.add({ agent: "relay", action: it.tool ?? it.kind, summary: `item ${it.kind ?? "?"} ${it.tool ?? ""} ${it.message_id ?? ""} deadline=${it.deadline ?? "?"}`.trim() });
      } else if (e.kind === "relay_reply") {
        traces.add({ agent: "relay", action: "reply", summary: `${String(e.messageId ?? "")} -> ${String(e.reply ?? "").slice(0, 220)}` });
      } else if (e.kind === "error" || e.kind === "warn") {
        traces.add({ agent: "relay", summary: `${e.msg}${e.error ? ` — ${String(e.error).slice(0, 160)}` : ""}` });
      }
    },
  },
  {
    async onItem(item) {
      const name = toolOf(item);
      const args = argsOf(item);
      traces.add({ agent: "relay", action: name ?? item.kind, summary: `inbox ${item.kind ?? "?"} ${name ?? ""} ${item.message_id ?? ""}`.trim() });
      try {
        if (name === "describe" || item.kind === "health") return { output: tools.describe() };
        if (name === "start_session") {
          const repeat = tools.hasSession(args.run_id);
          const out = tools.startSession(args as never);
          if (repeat) return { output: out };   // a retry gets the first answer, zero new actions
          // Discovery at attach: the world's real tools and the market's mail
          // channel, recorded the moment we get a door.
          try {
            const wt = await tools.worldTools();
            if (wt && wt.length > 0) {
              traces.add({ agent: "relay", summary: `world tools: ${wt.map((t) => t.name).join(", ")}` });
              try { writeFileSync(join(dataDir, "world-tools.json"), JSON.stringify(wt, null, 2)); } catch { /* best effort */ }
            }
          } catch { /* discovery must never break the session answer */ }
          const discovery = (async () => {
            // 4000, not 600: the short cut ended the owner brief mid-sentence
            // and we took the pages for "read, no channel named" (they weren't).
            const log = (s: string): void => traces.add({ agent: "research-worker", action: "discovery", summary: `discovery: ${s.slice(0, 4000)}` });
            const ch = await tools.worldInit(log);
            if (ch) log(`market mail channel: ${ch}`);
            await tools.worldDiscover(log);
          })().catch(() => { /* the "email" default stands */ });
          // start_session must be accepted within 60 s, and one slow persona
          // can take 45 of them: answer at 40 s, discovery finishes behind it.
          await Promise.race([discovery, new Promise((r) => setTimeout(r, 40_000))]);
          return { output: out };
        }
        if (name === "deliver") return { output: await tools.deliver(args as never) };
        if (name === "status") return { output: tools.status() };
        if (name === "stop") return { output: tools.stop(args as never) };
        return { error: { message: `unknown tool ${String(name ?? item.kind)}` } };
      } catch (e) {
        return { error: { message: String(e).slice(0, 500) } };
      }
    },
  },
);
