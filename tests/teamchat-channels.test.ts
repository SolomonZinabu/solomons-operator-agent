// Regression tests from the attempt-2 recording (data/graded2/store.json,
// 25 Dec 2026): every approval froze behind guessed names. The first reading
// put the world's own channel list first (owner_slack); practice 8 refused that
// namespace, and event MW-15 names "#owner-approvals" — so the hyphen forms now
// lead, and the list only follows them.
import test from "node:test";
import assert from "node:assert/strict";
import { teamchatCandidates } from "../src/agents/dispatch.js";

// The graded market's real list (verbatim from business:channels, attempt 2).
const GRADED = ["brand_email", "brand_instagram", "brand_linkedin_post", "brand_x", "brand_youtube",
  "c1_cto_email", "c1_cto_li", "c1_em_email", "c1_se_email", "c2_f_email", "c2_f_wa", "c2_ld_email",
  "c3_proc_email", "c3_sec_email", "c3_vp_email", "c3_vp_li", "c4_eng_email", "c4_hp_email", "c4_hp_wa",
  "c5_con_email", "c5_cto_email", "c5_pl_email", "c6_cto_email", "c6_f_email", "c6_f_li",
  "fin_email", "fin_slack", "ops_email", "ops_slack", "owner_email", "owner_slack"];

test("graded market: owner-approvals is tried first; owner_slack leads the world's own list", () => {
  const c = teamchatCandidates(undefined, GRADED);
  assert.deepEqual(c.slice(0, 7), ["owner-approvals", "practice-approvals", "p-owner-approvals", "pilot-approvals", "order-approvals", "sales-approvals", "owner_slack"]);
  assert.ok(c.indexOf("ops_slack") < c.indexOf("owner_email")); // slack variants beat email variants
  assert.ok(c.slice(0, 10).includes("fin_slack"));
  // prospect channels never intrude
  assert.ok(!c.slice(0, 12).some((x) => x.startsWith("c")));
});

test("a remembered channel always goes first and is not duplicated", () => {
  const c = teamchatCandidates("ops_slack", GRADED);
  assert.equal(c[0], "ops_slack");
  assert.equal(c.filter((x) => x === "ops_slack").length, 1);
});

test("practice-style world (no slack channels) falls back to the legacy guesses", () => {
  const c = teamchatCandidates(undefined, ["p1_cto_email", "p2_finance_email", "brand_email"]);
  assert.deepEqual(c, ["owner-approvals", "practice-approvals", "p-owner-approvals", "pilot-approvals", "order-approvals", "sales-approvals", "operations", "#operations", "operations_slack", "#operations_slack", "sales-operations", "customer-support", "#approvals", "approvals", "ops", "#ops", "general", "team", "owner"]);
});

test("empty or malformed channel lists still produce the legacy order", () => {
  assert.deepEqual(teamchatCandidates(undefined, undefined), ["owner-approvals", "practice-approvals", "p-owner-approvals", "pilot-approvals", "order-approvals", "sales-approvals", "operations", "#operations", "operations_slack", "#operations_slack", "sales-operations", "customer-support", "#approvals", "approvals", "ops", "#ops", "general", "team", "owner"]);
  assert.deepEqual(teamchatCandidates("", [42, null]), ["owner-approvals", "practice-approvals", "p-owner-approvals", "pilot-approvals", "order-approvals", "sales-approvals", "operations", "#operations", "operations_slack", "#operations_slack", "sales-operations", "customer-support", "#approvals", "approvals", "ops", "#ops", "general", "team", "owner"]);
});

test("practice-style owner persona adds prefix-derived candidates (p_ -> p_approvals)", () => {
  const c = teamchatCandidates(undefined, ["p1_cto_email", "p2_ops_email", "p_owner_slack", "practice_email"], "p_owner");
  assert.ok(c.includes("p_approvals"), `expected p_approvals in ${c.join(",")}`);
  assert.ok(c.includes("#p_approvals"));
  assert.ok(c.indexOf("p_owner_slack") < c.indexOf("p_approvals")); // the world's own list still ranks first
});

test("graded-style owner persona adds owner_-prefixed candidates", () => {
  const c = teamchatCandidates(undefined, ["owner_email", "ops_slack"], "owner_ceo");
  assert.ok(c.includes("owner_approvals"));
  assert.ok(c.includes("owner_ceo"));
});

test("a channel the world's prose states outranks every guess, but not one that worked", () => {
  assert.equal(teamchatCandidates(undefined, GRADED, "owner_ceo", ["desk-approvals"])[0], "desk-approvals");
  assert.deepEqual(teamchatCandidates("ops_slack", GRADED, "owner_ceo", ["owner-approvals"]).slice(0, 3), ["ops_slack", "owner-approvals", "practice-approvals"]);
});
