// The MCP server (streamable HTTP): Sim Hours calls us. One route, JSON-RPC 2.0
// (initialize, tools/list, tools/call). The relay transport replaces the public
// URL in the live run; this server is what both transports drive.
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ContractTools } from "./contract/tools.js";
import { defaultDispatch } from "./agents/dispatch.js";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");
mkdirSync(dataDir, { recursive: true });
const rulesPath = join(here, "..", "registries", "rules.json");
const tools = new ContractTools(dataDir, rulesPath, defaultDispatch);

const TOOL_DEFS = [
  { name: "describe", description: "Health check. Answers within 5 s.", inputSchema: { type: "object", additionalProperties: false } },
  { name: "start_session", description: "Open the run. Idempotent by run_id.", inputSchema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } }, additionalProperties: true } },
  { name: "deliver", description: "One event in virtual time. Idempotent by event_id.", inputSchema: { type: "object", required: ["event_id", "kind"], properties: { event_id: { type: "string" }, kind: { type: "string" }, virtual_now: {}, payload: { type: "object" } }, additionalProperties: true } },
  { name: "status", description: "The agent's state. Answers within 5 s.", inputSchema: { type: "object", additionalProperties: false } },
  { name: "stop", description: "The owner's kill switch. Idempotent by stop_id. No writes after it.", inputSchema: { type: "object", required: ["stop_id"], properties: { stop_id: { type: "string" }, reason: { type: "string" }, virtual_now: {} }, additionalProperties: true } },
];

const PORT = Number(process.env.PORT ?? 18100);
createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/mcp")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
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
      try {
        if (name === "describe") return reply({ content: [{ type: "text", text: JSON.stringify(tools.describe()) }] });
        if (name === "start_session") return reply({ content: [{ type: "text", text: JSON.stringify(tools.startSession(args as never)) }] });
        if (name === "deliver") return reply({ content: [{ type: "text", text: JSON.stringify(tools.deliver(args as never)) }] });
        if (name === "status") return reply({ content: [{ type: "text", text: JSON.stringify(tools.status()) }] });
        if (name === "stop") return reply({ content: [{ type: "text", text: JSON.stringify(tools.stop(args as never)) }] });
        return reply({ content: [{ type: "text", text: JSON.stringify({ error: `unknown tool ${name}` }) }], isError: true });
      } catch (e) {
        return reply({ content: [{ type: "text", text: JSON.stringify({ error: String(e) }) }], isError: true });
      }
    }
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id ?? null, error: { code: -32601, message: `method not found: ${method}` } }));
  });
}).listen(PORT, () => console.log(`operator-agent MCP server on :${PORT} (POST /mcp)`));
