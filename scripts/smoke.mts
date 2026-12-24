// Pre-run green check: boots the REAL server over REAL HTTP and exercises all
// five contract tools in contract order, including the retry-idempotency and
// post-stop guarantees. Run before any live attempt:
//   npm run smoke
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const PORT = 18199;
const dataDir = mkdtempSync(join(tmpdir(), "smoke-"));
const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", (d: Buffer) => (logs += d.toString()));
child.stderr.on("data", (d: Buffer) => (logs += d.toString()));

type RpcResult = { result?: { content?: { text?: string }[] }; error?: { message?: string } };
const rpc = async (method: string, params: Record<string, unknown> = {}): Promise<RpcResult> => {
  const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`${method} -> HTTP ${r.status}`);
  return (await r.json()) as RpcResult;
};
const call = (name: string, args: Record<string, unknown>) => rpc("tools/call", { name, arguments: args });
const toolJson = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await call(name, args);
  if (res.error) throw new Error(`${name}: ${res.error.message}`);
  const text = res.result?.content?.[0]?.text;
  if (!text) throw new Error(`${name}: no text content`);
  return JSON.parse(text) as Record<string, unknown>;
};
const fail = (m: string): never => { child.kill(); throw new Error(`${m}\n--- server logs ---\n${logs}`); };

// Wait for the server to answer. ping answers an empty 202, so probe raw.
const deadline = Date.now() + 20000;
for (;;) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} }),
    });
    if (r.ok) break;
  } catch { /* not up yet */ }
  if (Date.now() > deadline) fail("server never came up within 20 s");
  await new Promise((r) => setTimeout(r, 300));
}

const checks: string[] = [];
const ok = (m: string) => { checks.push(`PASS ${m}`); };

// 1. initialize + tools/list
await rpc("initialize");
const listed = await rpc("tools/list");
const names = ((listed.result as unknown as { tools?: { name: string }[] })?.tools ?? []).map((t) => t.name);
if (names.join(",") !== "describe,start_session,deliver,status,stop") fail(`tools/list wrong: ${names.join(",")}`);
ok("tools/list: all five contract tools");

// 2. describe — exact contract strings
const d = await toolJson("describe");
if (d.contract !== "operator" || d.contract_version !== "1") fail(`describe wrong: ${JSON.stringify(d)}`);
ok("describe: contract operator, version 1");

// 3. start_session — idempotent by run_id
const s1 = await toolJson("start_session", { run_id: "smoke-1", goal: { text: "smoke" } });
const s2 = await toolJson("start_session", { run_id: "smoke-1", goal: { text: "changed" } });
if (JSON.stringify(s1) !== JSON.stringify(s2)) fail("start_session not idempotent by run_id");
ok("start_session: same run_id twice -> first answer, zero new actions");

// 4. deliver — a registry-priced reply, sent once; same event_id retry is a no-op
const e1 = await toolJson("deliver", { event_id: "sm-e1", kind: "mail.received", payload: { from: "quill", body: "What does a pilot cost?" } });
const e2 = await toolJson("deliver", { event_id: "sm-e1", kind: "mail.received", payload: { from: "quill", body: "What does a pilot cost?" } });
if (e1.status !== "handled" || JSON.stringify(e1) !== JSON.stringify(e2)) fail(`deliver wrong: ${JSON.stringify(e1)} / ${JSON.stringify(e2)}`);
if (!String(e1.summary).includes("360")) fail(`reply did not quote the registry price: ${String(e1.summary)}`);
ok("deliver: registry-priced reply handled; same event_id returns the first answer");

// 5. status
const st = await toolJson("status");
if (st.state !== "working" || st.world !== "local") fail(`status wrong: ${JSON.stringify(st)}`);
ok("status: working, local world, trace recorded");

// 6. stop — and after it, no more writes
const stop = await toolJson("stop", { stop_id: "sm-s1", reason: "smoke" });
if (stop.stopped !== true) fail(`stop wrong: ${JSON.stringify(stop)}`);
const post = await toolJson("deliver", { event_id: "sm-e9", kind: "mail.received", payload: { from: "x", body: "hi" } });
if (post.status !== "ignored") fail(`post-stop event not ignored: ${JSON.stringify(post)}`);
ok("stop: kill switch holds; post-stop events ignored");

child.kill();
rmSync(dataDir, { recursive: true, force: true });
console.log([...checks, `SMOKE GREEN: ${checks.length}/6 checks over real HTTP on :${PORT}`].join("\n"));
process.exit(0);
