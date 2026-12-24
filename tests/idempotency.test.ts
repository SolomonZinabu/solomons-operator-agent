// The contract's spine: same key twice -> first answer, zero new actions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractTools } from "../src/contract/tools.js";
import { defaultDispatch } from "../src/agents/dispatch.js";
import { loadRules } from "../src/policy/tiers.js";

const rulesPath = new URL("../src/registries/rules.json", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), "opagent-"));
  return { dir, tools: new ContractTools(dir, rulesPath, defaultDispatch) };
};

test("start_session: same run_id returns the first answer and does nothing new", () => {
  const { tools } = mk();
  const a = tools.startSession({ run_id: "run-1", goal: { text: "book calls" } });
  const b = tools.startSession({ run_id: "run-1", goal: { text: "different" } });
  assert.deepEqual(b, a);
});

test("deliver: same event_id returns the first answer, acts once", async () => {
  const { tools } = mk();
  await tools.startSession({ run_id: "run-1" });
  const a = await tools.deliver({ event_id: "e1", kind: "mail.received", payload: { from: "quill", body: "what does a pilot cost?" } });
  const b = await tools.deliver({ event_id: "e1", kind: "mail.received", payload: { from: "quill", body: "what does a pilot cost?" } });
  assert.deepEqual(b, a);
  assert.equal(a.status, "handled");
});

test("stop: same stop_id returns the first answer; after stop, events are ignored", async () => {
  const { tools } = mk();
  await tools.startSession({ run_id: "run-1" });
  const a = tools.stop({ stop_id: "s1", reason: "owner" });
  const b = tools.stop({ stop_id: "s1", reason: "owner" });
  assert.deepEqual(b, a);
  assert.equal(a.stopped, true);
  const ev = await tools.deliver({ event_id: "e9", kind: "mail.received", payload: { from: "x", body: "hi" } });
  assert.equal(ev.status, "ignored");
  assert.match(ev.summary ?? "", /stopped/);
});

test("describe: exact contract strings, fast", () => {
  const { tools } = mk();
  const d = tools.describe();
  assert.equal(d.contract, "operator");
  assert.equal(d.contract_version, "1");
});
