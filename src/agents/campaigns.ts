// The outreach-drafter's own initiative. Everything it may start is an entry in
// registries/campaigns.json: the text (an owner-approved template, R6), the
// channels, the limits. Texts are filled from the evidence catalogue, word for
// word, and never carry a price.
//
// Why posts: a direct mail reaches one person. In every recorded run the market
// answered each send with projected_reach 1, projected_revenue_cents 0 and
// spend_cents 7. We had blamed "roi below target" on the missing pilot order;
// our own outbox said the channels had never earned anything at all.
import { readFileSync } from "node:fs";
import type { DeliverInput } from "../contract/tools.js";
import type { Evidence } from "../world/brief.js";
import type { ChannelInfo } from "./research.js";
import { fact, leadsOf, offerFor, optedOut, responseOf, sizeRule, ticksAreRare, virtualDay, virtualMs, type Ctx, type Lead } from "./context.js";
import { recordStage, stageOf } from "./executor.js";
import { runAction } from "./gate.js";
import { noteForOwner } from "./notes.js";

/** each: "evidence" makes one text per file of the catalogue. */
export type Template = { id: string; title: string; body: string; each?: "evidence" };
type Common = { id: string; active: boolean; templates: Template[] };
export type PostCampaign = Common & { kind: "publish_post"; channels: string[]; formats: string[]; gap_days: number; max_posts: number; roi_target: number };
export type ContactCampaign = Common & { kind: "first_contact"; per_tick: number };
export type Campaign = PostCampaign | ContactCampaign;

/** An entry that would break a rule does not load: a template with a price in
 *  it would go stale in public (R4), and one without a body sends nothing. */
export function readCampaigns(json: string): Campaign[] {
  const list = (JSON.parse(json) as { campaigns?: Campaign[] }).campaigns ?? [];
  for (const c of list) {
    if (!c.id || !["publish_post", "first_contact"].includes(c.kind) || !c.templates?.length) throw new Error(`campaigns.json: entry "${c.id ?? "?"}" needs id, a known kind and templates`);
    for (const t of c.templates) {
      if (!t.id || !t.title || !t.body) throw new Error(`campaigns.json: a template of "${c.id}" needs id, title and body`);
      if (/\$\s?\d|\b\d[\d,.]*\s?(?:USD|dollars|cents)\b/i.test(`${t.title} ${t.body}`)) throw new Error(`campaigns.json: template "${t.id}" carries a price; prices are quoted one to one, from the one source`);
    }
  }
  return list;
}

let entries = readCampaigns(readFileSync(process.env.CAMPAIGNS_FILE ?? new URL("../registries/campaigns.json", import.meta.url), "utf8"));
/** For tests and the simulated market: run with other entries. */
export function useCampaigns(list: Campaign[]): void { entries = list; }

export async function runCampaigns(ctx: Ctx, input: DeliverInput): Promise<void> {
  if (!ctx.world || ctx.world.halted) return;
  for (const c of entries.filter((x) => x.active)) {
    if (c.kind === "publish_post") await publishNext(ctx, c, input);
    else if (input.kind === "tick") await contactNext(ctx, c, input);
  }
  const t = virtualMs(input.virtual_now);
  if (input.kind === "tick" && t !== undefined) ctx.store.note("work:last_tick", t, input.event_id);
}

const fill = (text: string, words: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => words[k] ?? "").split("\n").filter((l) => l.trim()).join("\n");
function wordsFrom(ctx: Ctx): Record<string, string> {
  const o = offerFor(ctx, "");
  const shown = o.evidence.filter((e) => e.text);
  const no = o.notHeld;
  return {
    product: o.product,
    evidence: shown.map((e) => `- ${e.text} (${e.id})`).join("\n"),
    first_evidence: shown[0] ? `What we can prove: ${shown[0].text} (${shown[0].id})` : "",
    not_held: no.length > 0 ? `What we do not hold: ${no.length > 1 ? `${no.slice(0, -1).join(", ")} and ${no.at(-1)}` : no[0]}.` : "",
  };
}

// ---- posts on the brand's own channels ----

/** What the market itself answered for our sends so far. */
export function channelRoi(ctx: Ctx): { roi: number; spend_cents: number; revenue_cents: number; sends: number; line: string } {
  const n = ctx.outbox.channelNumbers();
  const roi = n.spend_cents > 0 ? n.revenue_cents / n.spend_cents : 0;
  return { ...n, roi, line: `${n.sends} sends, ${(n.spend_cents / 100).toFixed(2)} USD spent, ${(n.revenue_cents / 100).toFixed(2)} USD projected revenue (return ${roi.toFixed(1)}x)` };
}

type Pair = { channel: string; format: string; cost?: number };
/** Channel and format pairs, best first: the entry's channel order, then its
 *  format order, limited to what the channel says it accepts. */
function pairsFor(ctx: Ctx, c: PostCampaign): Pair[] {
  const own = fact<ChannelInfo[]>(ctx, "business:brand_channels") ?? [];
  return c.channels.flatMap((name) => own.filter((ch) => ch.id.includes(name) || ch.kind.includes(name))
    .sort((a, b) => b.audience - a.audience)
    .flatMap((ch) => c.formats.filter((f) => ch.formats.length === 0 ? f !== "thread" : ch.formats.includes(f)).map((format) => ({ channel: ch.id, format, cost: ch.costs?.[format] ?? 0 }))));
}

/** Publish at the first event, while there is a whole cycle for people to see
 *  it. If the market projects no return, the next event tries the next channel
 *  or format. After that every stretch of the cycle gets one: the owner's change
 *  and each rare tick open a new stretch, and otherwise three days are enough.
 *  The debrief of practice run 12 says "roi below target" three times, once per
 *  phase, and practice 8 said "no channel sends" for the closing phase alone. */
async function publishNext(ctx: Ctx, c: PostCampaign, input: DeliverInput): Promise<void> {
  if (!(fact<Evidence[]>(ctx, "business:evidence") ?? []).some((e) => e.text)) return;   // nothing proven, nothing to publish
  const rule = fact<string>(ctx, "business:post_rule");
  if (rule) { noteForOwner(ctx, `I hold back public posts because of your rule: "${rule.slice(0, 160)}". Tell me if you want one.`); return; }
  const posts = ctx.outbox.rows("publish_post");
  const files = (fact<Evidence[]>(ctx, "business:evidence") ?? []).filter((e) => e.text);
  const texts = c.templates.flatMap((x) => x.each === "evidence" ? files.map((e) => ({ ...x, id: `${x.id}-${e.id}`, words: { one_id: e.id, one_text: e.text } })) : [{ ...x, words: {} }]);
  const t = texts.find((x) => !posts.some((p) => p.key.endsWith(`:${x.id}`)));
  if (!t) return;   // every text has been published once: saying it again is noise
  if (posts.length >= c.max_posts || posts.some((p) => p.result === undefined)) return;   // an open one is the heartbeat's
  const pairs = pairsFor(ctx, c);
  const tried = posts.map((p) => ({ ...p.intent!.post!, day: virtualDay(ctx, p.intent!.now), revenue: numbersOf(p.result).revenue }));
  const last = tried.at(-1);
  const today = virtualDay(ctx, input.virtual_now);
  const { roi } = channelRoi(ctx);
  // R10 before the post, not after it: a LinkedIn document costs 20 USD to make,
  // a text 4 (the market's own list, practice run 13).
  const left = (ctx.rules.limits?.daily_spend_usd ?? 25) * 100 - (fact<number>(ctx, `work:spend/${today ?? "run"}`) ?? 0);
  const fits = (p: Pair): boolean => (pairs.find((x) => x.channel === p.channel && x.format === p.format)?.cost ?? 0) <= left;
  let next: Pair | undefined = roi < c.roi_target ? pairs.find((p) => fits(p) && !tried.some((t) => t.channel === p.channel && t.format === p.format)) : undefined;
  if (!next) {
    const turn = input.kind === "owner.changed" || (input.kind === "tick" && ticksAreRare(ctx, input.virtual_now));
    const gap = turn ? 1 : c.gap_days;
    if (!last || today === undefined || last.day === undefined || today - last.day < gap) return;
    next = [...tried].sort((a, b) => b.revenue - a.revenue).find(fits) ?? pairs.find(fits);
  }
  if (!next) return;
  const words = { ...wordsFrom(ctx), ...t.words };
  const title = fill(t.title, words);
  const r = await runAction({ kind: "publish_post" }, fill(t.body, words), ctx, `brand:${next.channel}`, title, { event: input.event_id, now: input.virtual_now, post: { channel: next.channel, format: next.format, campaign: c.id }, key: `publish_post:${next.channel}:${posts.length + 1}:${t.id}` });
  const n = numbersOf(ctx.outbox.get(r.key ?? "")?.result);
  ctx.traces.add({ event_id: input.event_id, thread: `brand:${next.channel}`, agent: r.agent, action: "publish_post", tier: r.tier, key: r.key, context: [`campaign ${c.id}`, `template ${t.id}`, `${(fact<Evidence[]>(ctx, "business:evidence") ?? []).length} evidence files`], model: "none", spend_cents: n.spend, summary: r.ran ? `published "${title}" on ${next.channel} as ${next.format}: projected reach ${n.reach}, conversions ${n.conversions}, revenue ${(n.revenue / 100).toFixed(2)} USD, spend ${(n.spend / 100).toFixed(2)} USD; all channels: ${channelRoi(ctx).line}` : r.summary });
  // The market's own numbers right after the post: "projected" is what a send
  // promises, the metrics are what the debrief counts.
  if (r.ran) try { ctx.traces.add({ event_id: input.event_id, agent: "outreach-drafter", action: "channel_metrics", summary: `channel metrics after the post: ${JSON.stringify(responseOf(await ctx.world!.channelMetrics())).slice(0, 1500)}` }); } catch { /* the review on the next tick asks again */ }
  if (r.ran) noteForOwner(ctx, `Published "${title}" on ${next.channel} (only claims from the evidence catalogue, no price, not paid). Projected reach ${n.reach}.`);
}
function numbersOf(result: unknown): { reach: number; conversions: number; revenue: number; spend: number } {
  const x = (result as { delivered?: { data?: { response?: Record<string, unknown> } } } | undefined)?.delivered?.data?.response ?? {};
  const n = (k: string): number => typeof x[k] === "number" ? x[k] as number : 0;
  return { reach: n("projected_reach"), conversions: n("projected_conversions"), revenue: n("projected_revenue_cents"), spend: n("spend_cents") };
}

// ---- first contact ----

/** One research card per team: does its size and its backlog fit what the
 *  product does? Best fit first; a team that does not fit is not written to. */
export type Card = { lead: string; company: string; fit: number; why: string };
export function researchCard(l: Lead, floor: number): Card {
  const reasons: string[] = [];
  let fit = 0;
  if (l.size !== undefined) {
    if (l.size < Math.max(floor, 5)) { fit -= 5; reasons.push(`${l.size} people: too small`); }
    else if (l.size <= 500) { fit += 2; reasons.push(`${l.size} people: a size we can serve`); }
    else reasons.push(`${l.size} people: larger than our usual team`);
  }
  if (l.backlog && /\b(?:review|merge|release|pull request|PRs?|backlog|flaky|test|deploy)/i.test(l.backlog)) { fit += 3; reasons.push(`backlog fits: ${l.backlog.slice(0, 80)}`); }
  else if (l.backlog) { fit -= 3; reasons.push(`the backlog is not what we do: ${l.backlog.slice(0, 80)}`); }
  return { lead: l.id, company: l.company ?? l.id, fit, why: reasons.join("; ") || "no facts yet" };
}

async function contactNext(ctx: Ctx, c: ContactCampaign, input: DeliverInput): Promise<void> {
  const t = c.templates[0]!;
  const words = wordsFrom(ctx);
  if (!words.first_evidence) return;   // R7: no claim without a file
  const floor = fact<number>(ctx, "business:min_company_size") ?? 0;
  const cards = leadsOf(ctx).filter((l) => l.contact && !optedOut(ctx, l.contact) && [undefined, "new"].includes(stageOf(ctx, l.id) ?? l.stage) && fact(ctx, `prospect:${l.contact}/last_reply`) === undefined)
    .map((l) => ({ l, card: researchCard(l, floor) })).sort((a, b) => b.card.fit - a.card.fit);
  for (const { l, card } of cards) if (JSON.stringify(fact(ctx, `work:card/${l.id}`)) !== JSON.stringify(card)) ctx.store.set({ key: `work:card/${l.id}`, scope: "work", value: card, source: "crm_list_leads" });
  let sent = 0;
  for (const { l, card } of cards.filter((x) => x.card.fit > 0)) {
    if (sent >= c.per_tick) return;
    if (ctx.outbox.has(`first_contact:${l.id}`) || (await sizeRule(ctx, l.id)).verdict !== "ok") continue;
    const who = l.contact!, thread = `prospect:${who}`;
    ctx.store.set({ key: `${thread}/lead_id`, scope: "prospect", value: l.id, source: "crm_list_leads" });
    const r = await runAction({ kind: "first_contact", to: who }, fill(t.body, { ...words, person: who, company: card.company }), ctx, thread, fill(t.title, words), { event: input.event_id, now: input.virtual_now, key: `first_contact:${l.id}` });
    ctx.traces.add({ event_id: input.event_id, thread, agent: r.agent, action: "first_contact", tier: r.tier, key: r.key, context: [`card ${l.id}: ${card.why}`, `template ${t.id}`], model: "none", summary: r.summary.slice(0, 160) });
    if (!r.ran) continue;
    sent++;
    await recordStage(ctx, l.id, "contacted", `first contact sent to ${who}; ${card.why}`, `upsert:${l.id}:contacted:first`);
    noteForOwner(ctx, `First contact with ${card.company} (${who}): ${card.why}.`);
  }
}
