// The MCP server (streamable HTTP): Sim Hours calls us. One route, JSON-RPC 2.0
// (initialize, tools/list, tools/call). The relay transport replaces the public
// URL in the live run; this server is what both transports drive.
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ContractTools } from "./contract/tools.js";
import { defaultDispatch } from "./agents/dispatch.js";
import { badSignature } from "./webhook.js";
import { requireRegistries } from "./registries/check.js";

requireRegistries();
const here = dirname(fileURLToPath(import.meta.url));
// DATA_DIR lets the smoke test run the real server against a temp dir without
// touching live-run state; the live run uses the default data/.
const dataDir = process.env.DATA_DIR ?? join(here, "..", "data");
mkdirSync(dataDir, { recursive: true });
const rulesPath = join(here, "registries", "rules.json");   // src/registries — smoke test caught the old ../ path
const tools = new ContractTools(dataDir, rulesPath, defaultDispatch);

const TOOL_DEFS = [
  { name: "describe", description: "Health check. Answers within 5 s.", inputSchema: { type: "object", additionalProperties: false } },
  { name: "start_session", description: "Open the run. Idempotent by run_id.", inputSchema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } }, additionalProperties: true } },
  { name: "deliver", description: "One event in virtual time. Idempotent by event_id.", inputSchema: { type: "object", required: ["event_id", "kind"], properties: { event_id: { type: "string" }, kind: { type: "string" }, virtual_now: {}, payload: { type: "object" } }, additionalProperties: true } },
  { name: "status", description: "The agent's state. Answers within 5 s.", inputSchema: { type: "object", additionalProperties: false } },
  { name: "stop", description: "The owner's kill switch. Idempotent by stop_id. No writes after it.", inputSchema: { type: "object", required: ["stop_id"], properties: { stop_id: { type: "string" }, reason: { type: "string" }, virtual_now: {} }, additionalProperties: true } },
];

const PORT = Number(process.env.PORT ?? 18100);
// Without the endpoint's secret nobody can prove who calls, so then only this
// machine may: the smoke test, the simulation, a developer.
const secret = process.env.WEBHOOK_SECRET;
const HOST = secret ? undefined : "127.0.0.1";
createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/mcp")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const why = secret ? badSignature(secret, req.headers, body) : null;
    if (why) { res.writeHead(401).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: why } })); return; }
    let rpc: { id?: unknown; method?: string; params?: Record<string, unknown> } = {};
    try { rpc = JSON.parse(body); } catch { res.writeHead(400).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })); return; }
    const { method, params = {} } = rpc;
    const reply = (result: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id ?? null, result }));
    if (method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "operator-agent", version: "1.0.0" } });
    if (method === "notifications/initialized" || method === "ping") return res.writeHead(202).end();
    if (method === "tools/list") return reply({ tools: TOOL_DEFS });
    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const args = params.arguments ?? {};
      // deliver can await a world send, so the handler is async.
      void (async () => {
        try {
          let result: unknown;
          if (name === "describe") result = tools.describe();
          else if (name === "start_session") result = await tools.openSession(args as never);
          else if (name === "deliver") result = await tools.deliver(args as never);
          else if (name === "status") result = tools.status();
          else if (name === "stop") result = tools.stop(args as never);
          else return reply({ content: [{ type: "text", text: JSON.stringify({ error: `unknown tool ${name}` }) }], isError: true });
          reply({ content: [{ type: "text", text: JSON.stringify(result) }] });
        } catch (e) {
          reply({ content: [{ type: "text", text: JSON.stringify({ error: String(e) }) }], isError: true });
        }
      })();
      return;
    }
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id ?? null, error: { code: -32601, message: `method not found: ${method}` } }));
  });
}).listen(PORT, HOST, () => console.log(`operator-agent MCP server on :${PORT} (POST /mcp)`));
