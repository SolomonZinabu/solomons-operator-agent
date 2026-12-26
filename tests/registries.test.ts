// The brief: agents, the owner and products are schema-checked entries, and a new
// product is an entry, not code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { checkRegistries, readRegistries } from "../src/registries/check.js";

type Any = Record<string, any>;
const changed = (change: (all: Any) => void): string => { const all = structuredClone(readRegistries()) as Any; change(all); return checkRegistries(all as never).join("; "); };

test("the registries as they are: valid, one by one and together", () => assert.deepEqual(checkRegistries(), []));

test("a third product is an entry: no code changes", () => {
  assert.equal(changed((a) => { a.products.products.push({ ...a.products.products[1], id: "release-notes" }); a.owner.owners[0].products.push("release-notes"); }), "");
});

test("a broken entry is named, and the agent would not start", () => {
  assert.match(changed((a) => { a.products.products[0].claims = []; }), /products\.products\[delivery-harness\]\.claims needs at least 1/);
  assert.match(changed((a) => { delete a.products.products[0].claims[0].evidence; }), /evidence is missing/);
  assert.match(changed((a) => { a.rules.rules[0].owner = "nobody"; }), /rule R1 names the owner "nobody", who is not registered/);
  assert.match(changed((a) => { delete a.agents.agents[0].context_recipe.kept_out; }), /agents\[lead-planner\]\.context_recipe\.kept_out is missing/);
  assert.match(changed((a) => { a.agents.agents[4].proposes = []; }), /rules\.json gives "pilot_order" a tier, but no agent may propose it/);
  assert.match(changed((a) => { a.owner.owners[0].products = ["something-else"]; }), /"something-else", which is not registered.*"delivery-harness" belongs to no owner/);
});

test("OFFER.md is drawn from the product entries, and every tool an agent names exists in the market", () => {
  const all = readRegistries() as Any, offer = readFileSync(new URL("../OFFER.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  for (const p of all.products.products) for (const t of [p.delivers, p.for_whom, ...p.claims.map((c: Any) => c.text), ...p.does_not_do]) assert.ok(offer.includes(t), `OFFER.md does not say: ${t}`);
  const market = (JSON.parse(readFileSync(new URL("../data/practice10/world-tools.json", import.meta.url), "utf8")) as { name: string }[]).map((t) => t.name);
  for (const a of all.agents.agents) for (const t of a.tools) assert.ok(market.includes(t), `${a.id}: ${t}`);
  // What the products' files in the Week 2 repository are called can only be checked where that repository is.
  const week2 = new URL("../../../week2/technical-challenge/", import.meta.url);
  if (existsSync(week2)) for (const p of all.products.products) for (const c of p.claims) for (const f of String(c.evidence).matchAll(/[\w./-]+\.(?:md|ts|json)\b/g)) assert.ok(existsSync(new URL(f[0], week2)), f[0]);
});
