// The tutorial's guarantees, as tests:
// - crash after the draft -> resume with the same thread id -> no new draft (slide 11)
// - exactly-once: outbox fixed key -> a repeat action does nothing (slide 12)
// - the interrupt trap: a wait-tier action enqueues ONE approval item, not two (slide 17)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checkpoints } from "../src/state/checkpoints.js";
import { Store } from "../src/state/store.js";
import { Outbox } from "../src/state/outbox.js";
import { Approvals } from "../src/state/approvals.js";
import { runAction } from "../src/agents/dispatch.js";

const mkDir = () => mkdtempSync(join(tmpdir(), "state-"));
const rules = { opt_out: [], wait_kinds: ["discount", "pilot_order"], tell_kinds: ["first_contact"] };

test("checkpoints: resume after crash uses the saved step, not zero", () => {
  const dir = mkDir();
  const cp = new Checkpoints(dir);
  cp.put({ thread: "prospect:acme", step: "draft", form: { draft: "Hi acme..." } });
  // process dies here. New instance, same thread id:
  const cp2 = new Checkpoints(dir);
  const state = cp2.get("prospect:acme");
  assert.equal(state?.step, "draft");
  assert.equal(state?.form.draft, "Hi acme...");
  rmSync(dir, { recursive: true, force: true });
});

test("outbox: same fixed key acts once; a new key acts", () => {
  const dir = mkDir();
  const ob = new Outbox(dir);
  assert.equal(ob.claim("send:acme:f1", "send"), true);   // first try: act
  assert.equal(ob.claim("send:acme:f1", "send"), false);  // retry after crash: do nothing
  assert.equal(ob.claim("send:acme:f2", "send"), true);   // a genuinely new send
  rmSync(dir, { recursive: true, force: true });
});

test("store: a newer fact replaces, the older one stays in history; forget wipes", () => {
  const dir = mkDir();
  const st = new Store(dir);
  st.set({ key: "business:price", scope: "business", value: 400, source: "registry" });
  st.set({ key: "business:price", scope: "business", value: 360, source: "owner.changed" });
  assert.equal(st.get("business:price")?.value, 360);
  assert.equal(st.history("business:price").length, 2);   // replaced, not deleted
  assert.equal(st.forget("prospect:petra"), 0);           // nothing to forget
  st.set({ key: "prospect:petra/last_reply", scope: "prospect", value: "leave me alone", source: "mail" });
  assert.equal(st.forget("prospect:petra"), 1);           // R3: stop contact AND wipe history
  rmSync(dir, { recursive: true, force: true });
});

test("runAction: wait tier enqueues exactly one approval (the interrupt trap)", async () => {
  const dir = mkDir();
  const ctx = { checkpoints: new Checkpoints(dir), store: new Store(dir), outbox: new Outbox(dir), approvals: new Approvals(dir), rules, decideTier: (a: any) => (a.kind === "discount" ? "wait" : "act") } as never;
  const r1 = await runAction({ kind: "discount", to: "bramble" }, "15% off, 288 USD", ctx, "prospect:bramble");
  const r2 = await runAction({ kind: "discount", to: "bramble" }, "15% off, 288 USD", ctx, "prospect:bramble");
  assert.equal(r1.tier, "wait");
  assert.equal(r1.ran, false);
  assert.equal(r2.ran, false);
  const pending = (ctx.approvals as Approvals).pending();
  assert.equal(pending.length, 1);                        // one queue item, not two
  assert.ok(pending[0]?.on_no);                           // the queue item says what happens on no
  rmSync(dir, { recursive: true, force: true });
});

test("runAction: never tier blocks outright", async () => {
  const dir = mkDir();
  const ctx = { checkpoints: new Checkpoints(dir), store: new Store(dir), outbox: new Outbox(dir), approvals: new Approvals(dir), rules, decideTier: () => "never" } as never;
  const r = await runAction({ kind: "send_reply", to: "petra" }, "hello", ctx, "prospect:petra");
  assert.equal(r.ran, false);
  assert.equal((ctx.approvals as Approvals).pending().length, 0);  // never enqueues nothing
  rmSync(dir, { recursive: true, force: true });
});
