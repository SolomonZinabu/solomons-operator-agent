// The live-market entry point. Sim Hours calls us through the relay (no public
// URL); every inbox item drives the same ContractTools the HTTP server serves,
// so the testbed paths and the live paths are ONE code path. The crash
// supervisor spawns this file for the graded run:
//   SUPERVISE_TARGET=src/relay-worker.ts npm run supervise
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ContractTools } from "./contract/tools.js";
import { defaultDispatch } from "./agents/dispatch.js";
import { Traces } from "./state/traces.js";
import { runRelayLoop } from "./relay.js";
import { argsOf, toolOf, webhookEvent } from "./relay-item.js";
import { steadyLine } from "./net.js";
import { requireRegistries } from "./registries/check.js";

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

requireRegistries();
steadyLine();
process.env.HEARTBEAT_S ??= "20";                                // open work is tried again between events

const dataDir = process.env.DATA_DIR ?? join(here, "..", "data");
const rulesPath = process.env.RULES_FILE ?? join(here, "registries", "rules.json");
const tools = new ContractTools(dataDir, rulesPath, defaultDispatch);
const traces = new Traces(dataDir);

// Reattached to a run that was open when the last process died: note which
// tools its market has. Beside the relay loop, never before it: a market that
// is down would hold every message, and every 5-second health check, for 20 s.
void (async () => {
  try {
    const wt = await tools.worldTools();
    if (wt) traces.add({ agent: "relay", summary: `reattached to the open run; world tools: ${wt.map((t) => t.name).join(", ") || "none"}` });
  } catch (e) { traces.add({ agent: "relay", summary: `reattached, but the market does not answer yet: ${String(e).slice(0, 200)}` }); }
})();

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
        const hook = webhookEvent(item);
        if (hook) {
          // Acknowledged at once: a webhook waits 10 seconds for us and an event
          // may be busy for 20. If we die in between, the poll after the next
          // event finds the same decision.
          void tools.deliver(hook)
            .then((r) => traces.add({ agent: "relay", action: hook.kind, summary: `webhook handled: ${String(r.summary ?? r.status).slice(0, 300)}` }))
            .catch((e: unknown) => traces.add({ agent: "relay", action: hook.kind, summary: `webhook failed: ${String(e).slice(0, 300)}` }));
          return { output: { ok: true, received: true } };
        }
        if (name === "describe" || item.kind === "health") return { output: tools.describe() };
        if (name === "start_session") return { output: await tools.openSession(args as never) };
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
