// Policy tiers in code: never first (nothing unlocks it), then wait, tell, act.
// Same answer on message 1 and message 40 — the AdhereBench lesson.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideTier, loadRules } from "../src/policy/tiers.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const rules = {
  opt_out: ["petra"],
  wait_kinds: ["price", "discount", "pilot_order", "new_template", "unapproved_offer"],
  tell_kinds: ["first_contact", "followup", "call_booking"],
};

test("opted-out prospect: never, and no approval can unlock it", () => {
  assert.equal(decideTier({ kind: "send_reply", to: "petra" }, rules), "never");
  assert.equal(decideTier({ kind: "discount", to: "petra" }, rules), "never");
});

test("prices, discounts, pilot orders, new templates: wait for the owner", () => {
  for (const kind of ["price", "discount", "pilot_order", "new_template"]) {
    assert.equal(decideTier({ kind, to: "quill" }, rules), "wait");
  }
});

test("first contact, follow-ups, call bookings: act and tell the owner", () => {
  for (const kind of ["first_contact", "followup", "call_booking"]) {
    assert.equal(decideTier({ kind, to: "quill" }, rules), "tell");
  }
});

test("a plain reply from an ordinary prospect: act", () => {
  assert.equal(decideTier({ kind: "send_reply", to: "quill" }, rules), "act");
});

test("rules load from the registry file (entries, not code)", () => {
  const dir = mkdtempSync(join(tmpdir(), "rules-"));
  const p = join(dir, "rules.json");
  writeFileSync(p, JSON.stringify(rules));
  const loaded = loadRules(p);
  assert.deepEqual(loaded.opt_out, ["petra"]);
  rmSync(dir, { recursive: true, force: true });
});
