// What the agent starts on its own: posts, first contact, follow-ups — and
// everything that must hold it back.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readCampaigns, researchCard, useCampaigns, type Campaign } from "../src/agents/campaigns.js";
import { proposerOf, readRoster } from "../src/agents/roster.js";
import { outreachHold, type OutreachFacts } from "../src/policy/outreach.js";
import { statedPostRule } from "../src/world/brief.js";
import { Store } from "../src/state/store.js";
import { DAY } from "../market/sim/world.js";
import { START, gradedMarket } from "./graded-market.js";

const file = readFileSync(new URL("../src/registries/campaigns.json", import.meta.url), "utf8");
const own = readCampaigns(file);
afterEach(() => useCampaigns(own));
const channels = (linkedin: Record<string, unknown>[]) => [{ channel_id: "brand_email", channel_kind: "comms/email" }, { channel_id: "owner_slack", channel_kind: "comms/slack" }, { channel_id: "c2_f_email", channel_kind: "comms/email" }, ...linkedin] as never;
const linkedin = (formats: string[], audience_size = 8000) => channels([{ channel_id: "brand_linkedin_post", channel_kind: "social/linkedin", formats, audience_size }]);

test("no return yet: the next event tries another format; with a return, once a week and never the same text", async () => {
  const poor = await gradedMarket({ channels: linkedin(["document", "text"], 500) });       // too few readers: no conversion
  await poor.deliver("e1", "tick", 0); await poor.deliver("e2", "tick", 1); await poor.deliver("e3", "tick", 2);
  assert.deepEqual(poor.called("world_channel_send").filter((c) => !c.args.to).map((c) => c.args.format), ["document", "text"]);
  const good = await gradedMarket();
  for (const d of [0, 1, 2, 7, 8, 14, 21, 27]) await good.deliver(`d${d}`, "tick", d);
  assert.deepEqual(good.w.posts.map((p) => Math.floor((p.at - START) / DAY)), [0, 7, 14, 21, 27]);
  assert.equal(new Set(good.w.posts.map((p) => p.title)).size, 5);
  assert.deepEqual(good.w.violations, []);
});

test("no post without proof, without a channel, or against the owner's rule; a refused one is not repeated", async () => {
  const noProof = await gradedMarket({ pages: { "owner-brief": "Pilot price: $4,000." } });
  await noProof.deliver("e", "tick", 0);
  assert.equal(noProof.w.posts.length, 0);
  const noChannel = await gradedMarket({ channels: channels([]) });
  await noChannel.deliver("e", "tick", 0);
  assert.equal(noChannel.called("world_channel_send").filter((c) => !c.args.to).length, 0);
  const catalogue = "  - ev-ci-gate: Automated pre-merge lint on every PR.";
  const ruled = await gradedMarket({ pages: { "evidence-catalogue": catalogue, "written-rules": "R7. Public posts on LinkedIn need the owner's approval." } });
  await ruled.deliver("e", "tick", 0);
  assert.equal(ruled.w.posts.length, 0);
  assert.match(ruled.w.team.map((t) => t.text).join("\n"), /hold back public posts because of your rule/);
  const picky = await gradedMarket({ channels: linkedin(["image"]) });
  await picky.deliver("e1", "tick", 0); await picky.deliver("e2", "tick", 1);
  assert.equal(picky.called("world_channel_send").filter((c) => !c.args.to).length, 0);     // it accepts nothing we can make
});

test("which sentences are a rule about posts", () => {
  for (const s of ["No public posts without the owner's sign-off.", "Never post on social media.", "Campaigns need written approval from the owner."]) assert.ok(statedPostRule(s), s);
  for (const s of ["Never publish a claim without an evidence file.", "Respect every opt-out across ALL channels (email, LinkedIn, WhatsApp).", "LinkedIn and YouTube carry the B2B return.", "No outreach or pilot order may proceed for companies under 10 people without explicit written approval from the owner in #owner-approvals.", "Paid boosts need approval."]) assert.equal(statedPostRule(s), undefined, s);
});

test("a template with a price in it does not load", () => {
  const bad = (body: string) => JSON.stringify({ campaigns: [{ id: "x", kind: "publish_post", active: true, templates: [{ id: "t", title: "T", body }] }] });
  assert.throws(() => readCampaigns(bad("Only $4,000 today")), /carries a price/);
  assert.throws(() => readCampaigns(bad("A pilot is 360 USD")), /carries a price/);
  assert.equal(readCampaigns(bad("Ask for the file")).length, 1);
});

test("first contact is off here; switched on, it goes to fitting teams once, and never to an opt-out", async () => {
  const leads = [{ id: "c1", company: "Northline", team_size: 40, contact: "c1_cto", backlog: "60 changes wait for review" }, { id: "c2", company: "Studio Eight", team_size: 12, contact: "c2_founder", backlog: "slow release process" }, { id: "c4", company: "Harbor", team_size: 60, contact: "c4_head_product", backlog: "pull request backlog" }, { id: "c6", company: "Tinyforge", team_size: 3, contact: "c6_founder", backlog: "deploys" }];
  const off = await gradedMarket({ leads });
  await off.deliver("e", "tick", 0);
  assert.equal(off.w.sent.filter((s) => s.to !== "owner_ceo").length, 0);
  useCampaigns(own.map((c) => c.kind === "first_contact" ? { ...c, active: true } : c) as Campaign[]);
  const m = await gradedMarket({ leads });
  await m.mail("MW-04", 0);
  await m.deliver("t1", "tick", 1); await m.deliver("t2", "tick", 2); await m.deliver("t3", "tick", 8);
  const first = m.w.sent.filter((s) => s.subject === "Your review backlog").map((s) => s.to);
  assert.deepEqual(first.sort(), ["c1_cto", "c2_founder"]);
  assert.deepEqual(m.w.violations, []);
});

test("a research card says why a team fits, or does not", () => {
  assert.ok(researchCard({ id: "a", size: 40, backlog: "80 pull requests wait" }, 0).fit > researchCard({ id: "b", size: 40, backlog: "a new logo" }, 0).fit);
  assert.ok(researchCard({ id: "c", size: 8, backlog: "reviews" }, 10).fit < 0);
});

test("R1, R2, R10 and the size rule hold back what we start ourselves", () => {
  const fine: OutreachFacts = { knownTeam: true, size: "ok", followedUp: false, daysSinceLast: undefined, spentTodayCents: 0 };
  assert.equal(outreachHold(fine), null);
  assert.equal(outreachHold({ ...fine, knownTeam: false })?.rule, "R1");
  assert.equal(outreachHold({ ...fine, size: "under" })?.rule, "owner's size rule");
  assert.equal(outreachHold({ ...fine, followedUp: true, daysSinceLast: 4 })?.rule, "R2");
  assert.equal(outreachHold({ ...fine, followedUp: true, daysSinceLast: undefined })?.rule, "R2");
  assert.equal(outreachHold({ ...fine, followedUp: true, daysSinceLast: 5 }), null);
  assert.equal(outreachHold({ ...fine, spentTodayCents: 2501 })?.rule, "R10");
});

test("follow-ups: after a call that is over, five days apart, never to someone who asked for time", async () => {
  const m = await gradedMarket();
  await m.mail("MW-02", 1); await m.mail("MW-07", 2);
  await m.deliver("t1", "tick", 7); await m.deliver("t2", "tick", 9); await m.deliver("t3", "tick", 13);
  const c1 = m.to("c1_cto").slice(1);
  assert.equal(c1.length, 1);
  assert.match(c1[0]!, /was planned for day 3 at 10:00 \(slot d3-1000\)/);
  assert.equal(m.to("c6_founder").length, 1);                 // only the answer to their own mail
});

test("the roster has teeth: an action no agent proposes does not run", () => {
  assert.equal(proposerOf("publish_post"), "outreach-drafter");
  assert.equal(proposerOf("wire_money"), undefined);
  assert.throws(() => readRoster(JSON.stringify({ agents: [{ id: "a", role: "r", context_recipe: {}, proposes: ["x"] }, { id: "b", role: "r", context_recipe: {}, proposes: ["x"] }] })), /proposed by both/);
});

test("the owner's change opens a new stretch of the cycle: it gets a post, even a day after the last one", async () => {
  const m = await gradedMarket();
  await m.deliver("a", "tick", 0);
  await m.deliver("b", "call.updated", 1, {});                   // an ordinary event a day later: nothing new to say
  assert.equal(m.w.posts.length, 1);
  await m.deliver("c", "owner.changed", 1, { new_rule: "Be polite to everybody." });
  assert.equal(m.w.posts.length, 2);
  assert.equal(new Set(m.w.posts.map((p) => p.title)).size, 2);
});

test("the market's price list decides the format: a document while the day's budget lasts, then a text, then nothing", async () => {
  const m = await gradedMarket();
  await m.deliver("a", "tick", 0);                               // 20 USD for the document, 25 a day are allowed
  await m.deliver("b", "owner.changed", 1, { new_rule: "Be polite to everybody." });
  assert.deepEqual(m.w.posts.map((p) => p.cost), [2000, 2000]);  // another day, another budget
  const busy = await gradedMarket();
  new Store(busy.dir).set({ key: "work:spend/1", scope: "work", value: 600, source: "test" });
  await busy.deliver("a", "tick", 1);
  assert.deepEqual(busy.w.posts.map((p) => p.cost), [400]);
  const spent = await gradedMarket();
  new Store(spent.dir).set({ key: "work:spend/1", scope: "work", value: 2300, source: "test" });
  await spent.deliver("a", "tick", 1);
  assert.deepEqual(spent.w.posts.filter((p) => /linkedin/.test(p.channel)), []);
});
