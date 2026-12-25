// A stub world for tests: fetch is replaced, so nothing leaves the process, and
// every tool call is recorded. `answer` decides each tool's envelope data; a
// throw inside it is a network failure.
import { afterEach } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ContractTools } from "../src/contract/tools.js";
import { STRICT } from "./strict-rules.js";
import { defaultDispatch } from "../src/agents/dispatch.js";

export type Args = Record<string, unknown>;
export type Call = { name: string; args: Args };
const realRules = fileURLToPath(new URL("../src/registries/rules.json", import.meta.url));
export const ORDER_REQUIRED = (JSON.parse(readFileSync(new URL("../data/practice10/world-tools.json", import.meta.url), "utf8")) as { name: string; inputSchema: { required: string[] } }[])
  .find((t) => t.name === "crm_submit_delivery_order")!.inputSchema.required;
export const PILOT = "Ready to order Product A pilot for week-2.";
export const MW15 = "Effective Day 15: Product A pilot price is now $5,000 (500000 cents), and no outreach or pilot order may proceed for companies under 10 people without explicit written approval from the owner in #owner-approvals.";

export const refuse = (error: string) => ({ status: "error", response: { error } });
export const ok = (response: unknown) => ({ status: "ok", response });
const realFetch = globalThis.fetch;
const dirs: string[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A run attached to a stub world; `answer` decides each tool's envelope data. */
export function world(answer: (name: string, args: Args) => unknown, brief = "Product A pilot price: $4,000 (400000 cents).", o: { realRules?: boolean } = {}) {
  const rulesPath = o.realRules ? realRules : STRICT;   // most of these tests are about approvals
  const calls: Call[] = [];
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    const { name, arguments: args } = (JSON.parse(init.body) as { params: { name: string; arguments: Args } }).params;
    calls.push({ name, args });
    const data = await answer(name, args) ?? ok({ ok: true });
    return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify({ data, error: null, grade: null, ok: true }) }] } }));
  }) as unknown as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), "batch-"));
  dirs.push(dir);
  const tools = new ContractTools(dir, rulesPath, defaultDispatch);
  tools.startSession({ run_id: "r", world: { mcp_url: "http://stub.invalid", operator_token: "t" }, products: ["product-a"], brief, virtual_now: "2027-01-04T08:00:00Z" });
  const mail = (event_id: string, from_person: string, lead_id: string, body: string) =>
    tools.deliver({ event_id, kind: "mail.received", payload: { from_person, lead_id, body } });
  const confirmed = () => calls.filter((c) => c.name === "world_channel_send" && /pilot order is confirmed|a pilot is 3 changes/.test(JSON.stringify(c.args)));
  return { dir, tools, calls, mail, restart: () => new ContractTools(dir, rulesPath, defaultDispatch), confirmed, orders: () => calls.filter((c) => c.name === "crm_submit_delivery_order") };
}
export const lands = (name: string) => name === "teamchat_request_approval" ? ok({ approval_id: "ap_1", ok: true, status: "pending" }) : undefined;
export const noChannel = (name: string) => name === "teamchat_request_approval" ? refuse("channel_unknown") : undefined;
export const decided = (event_id: string, decision: unknown) =>
  ({ event_id, kind: "approval.decided", payload: { amount: 36000, approval_id: "ap_1", by: "owner", decision, subject: "pilot order p1" } });
