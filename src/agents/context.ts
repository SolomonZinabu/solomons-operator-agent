// What every handler works with, and the shared facts read from it. ONE reader
// per fact: a price, a lead id, a channel or the owner's name is looked up here
// and nowhere else, so a change reaches every agent at the same moment (the s1
// stale-price lesson).
import { readFileSync } from "node:fs";
import type { Checkpoints } from "../state/checkpoints.js";
import type { Store } from "../state/store.js";
import type { Outbox } from "../state/outbox.js";
import type { Approvals } from "../state/approvals.js";
import type { Traces } from "../state/traces.js";
import type { Rules, Tier, Action } from "../policy/tiers.js";
import type { WorldClient } from "../world/client.js";
import type { Evidence } from "../world/brief.js";
import type { DeliverInput } from "../contract/tools.js";

export type Ctx = {
  checkpoints: Checkpoints;
  store: Store;
  outbox: Outbox;
  approvals: Approvals;
  traces: Traces;
  rules: Rules;
  decideTier: (a: Action, r: Rules) => Tier;
  world: WorldClient | null;   // null = testbed: sends are recorded, not delivered
  until?: number;              // when this event should be answered: no slow extras after it
};
export type EventResult = { event_id: string; status: "handled" | "deferred" | "ignored" | "accepted"; ack?: unknown; summary?: string; usage?: unknown };
export type EventHandler = (input: DeliverInput, ctx: Ctx) => EventResult | Promise<EventResult>;
export type When = string | number | undefined;

export const fact = <T>(ctx: Ctx, key: string): T | undefined => ctx.store.get(key)?.value as T | undefined;
export const personOf = (thread: string): string => thread.split(":")[1] ?? thread;
export const optedOut = (ctx: Ctx, person: string): boolean => ctx.rules.opt_out.includes(person);

/** Every world result wraps its payload: {data: {response: {...}}} — the
 *  practice-5 raw log settled it (we had looked one level too high). */
export function responseOf(env: unknown): Record<string, unknown> {
  const data = (env as { data?: unknown } | null | undefined)?.data ?? env;
  const inner = (data as { response?: unknown } | null | undefined)?.response ?? data;
  return inner && typeof inner === "object" ? inner as Record<string, unknown> : {};
}

/** People are named by company: c4_engineer belongs to lead c4. */
export const companyOf = (person: string): string => /^([a-z]\d+)_/i.exec(person)?.[1] ?? person;
export const leadIdOf = (ctx: Ctx, thread: string): string => {
  const person = personOf(thread);
  return fact<string>(ctx, `prospect:${person}/lead_id`) ?? companyOf(person);
};
export const productOf = (ctx: Ctx): string => fact<string>(ctx, "business:product_id") ?? "delivery-harness";

/** The owner's persona id, learned at runtime (graded: owner_ceo; practice:
 *  p_owner; the literal "owner" is rejected everywhere). */
export const ownerPersonaOf = (ctx: Ctx): string => fact<string>(ctx, "business:owner_persona") || "owner_ceo";

/** The evidence files every capability claim must cite (the catalogue rule). */
export const evidenceIds = (ctx: Ctx): string[] => fact<string[]>(ctx, "business:evidence_ids") ?? [];

// ---- price ----

type Registry = { products?: { id?: string; price?: { pilot?: { usd?: number }; per_change_usd?: number } }[] };
export type Price = { pilot_usd: number; per_change_usd: number; known: boolean };

/** The one place prices are read: the owner's latest word first, then the
 *  registry entry (R4). known=false means we are in a live market and nobody
 *  has told us its price: the registry's number is OUR testbed's, and quoting
 *  it there would be a false price — every graded mail before day 15 said 360
 *  USD while the market's price was 4,000. */
export function currentPrice(ctx: Ctx): Price {
  const reg = JSON.parse(readFileSync(new URL("../registries/products.json", import.meta.url), "utf8")) as Registry;
  const h = reg.products?.find((p) => p.id === "delivery-harness");
  const pilot = h?.price?.pilot?.usd;
  const per = h?.price?.per_change_usd;
  if (pilot === undefined || per === undefined) throw new Error("registry: delivery-harness price missing");
  const owner = fact<number>(ctx, "business:owner_price/pilot_usd");
  return { pilot_usd: typeof owner === "number" ? owner : pilot, per_change_usd: per, known: typeof owner === "number" || !ctx.world };
}

/** The price for ONE lead: the price in force, unless the owner approved a
 *  discount for that lead in writing (crm_request_discount found it). */
export function priceFor(ctx: Ctx, leadId: string): { cents: number; discount_pct: number; approval_id: string; known: boolean } {
  const p = currentPrice(ctx);
  const d = fact<{ pct: number; approval_id: string }>(ctx, `work:discount/${leadId}`);
  const list = Math.round(p.pilot_usd * 100);
  return d ? { cents: Math.round(list * (100 - d.pct) / 100), discount_pct: d.pct, approval_id: d.approval_id, known: p.known }
    : { cents: list, discount_pct: 0, approval_id: "", known: p.known };
}

/** What a reply may say about the offer, in this market's own words. */
export type Offer = { live: boolean; product: string; usd: number | undefined; perChange: number; evidence: Evidence[]; notHeld: string[] };
export function offerFor(ctx: Ctx, leadId: string): Offer {
  const p = currentPrice(ctx);
  const own = priceFor(ctx, leadId);
  return {
    live: !!ctx.world,
    product: fact<string>(ctx, "business:product_name") ?? "Verified Change Delivery",
    usd: own.known ? own.cents / 100 : undefined,
    perChange: p.per_change_usd,
    evidence: fact<Evidence[]>(ctx, "business:evidence") ?? evidenceIds(ctx).map((id) => ({ id, text: "" })),
    notHeld: fact<string[]>(ctx, "business:not_held") ?? [],
  };
}

/** Did this market tick within the last days? Practice ticks once and the graded
 *  market once a week: there a tick is the only moment to look around. A market
 *  that ticks every day needs more restraint. */
export const ticksAreRare = (ctx: Ctx, now: When): boolean => {
  const last = fact<number>(ctx, "work:last_tick"), t = virtualMs(now);
  return last === undefined || t === undefined || t - last >= 4 * 86_400_000;
};

/** What we call a person: the market's own name for them, when it gives one. */
export const nameOf = (ctx: Ctx, person: string): string =>
  fact<Record<string, string>>(ctx, "business:names")?.[person] ?? fact<string>(ctx, `prospect:${person}/name`) ?? person;

// ---- company size ----

export type Lead = { id: string; company?: string; size?: number; stage?: string; contact?: string; backlog?: string };
export const leadsOf = (ctx: Ctx): Lead[] => fact<Lead[]>(ctx, "business:leads") ?? [];

/** A company's size: from the lead list, else from the CRM record (cached). */
export async function leadSize(ctx: Ctx, leadId: string): Promise<number | undefined> {
  const known = leadsOf(ctx).find((l) => l.id === leadId)?.size ?? fact<number>(ctx, `work:lead_size:${leadId}`);
  if (typeof known === "number") return known;
  if (!ctx.world) return undefined;
  try {
    const r = responseOf(await ctx.world.call("crm_get_lead", { lead_id: leadId }));
    const size = sizeIn(r) ?? sizeIn(r.lead);
    if (size !== undefined) ctx.store.set({ key: `work:lead_size:${leadId}`, scope: "work", value: size, source: "crm_get_lead" });
    return size;
  } catch { return undefined; /* the rule says "unknown" where it matters */ }
}
export function sizeIn(o: unknown): number | undefined {
  const r = (o ?? {}) as Record<string, unknown>;
  for (const k of ["team_size", "company_size", "size", "people", "employees", "headcount"]) if (typeof r[k] === "number") return r[k] as number;
  return undefined;
}

/** The owner's size rule for this company: "ok", "under" (needs written
 *  approval), or "unknown" when a rule exists and the size cannot be read. */
export async function sizeRule(ctx: Ctx, leadId: string): Promise<{ verdict: "ok" | "under" | "unknown"; floor: number; size?: number }> {
  const floor = sizeFloor(ctx);
  if (floor <= 0) return { verdict: "ok", floor };
  const size = await leadSize(ctx, leadId);
  if (size === undefined) return { verdict: "unknown", floor };
  return { verdict: size < floor ? "under" : "ok", floor, size };
}

/** The size limit in force today. One the owner announced for a later day ("after
 *  Day 15 …") counts from that day on, also when no change event repeats it. */
export function sizeFloor(ctx: Ctx): number {
  const coming = fact<{ floor: number; day: number }>(ctx, "business:coming_size_rule");
  const today = virtualDay(ctx, fact<string | number>(ctx, "work:clock"));
  return fact<number>(ctx, "business:min_company_size") ?? (coming && today !== undefined && today >= coming.day ? coming.floor : 0);
}

/** Under the owner's size limit, and no approved order: nothing may go out to
 *  this company, a reply included, until the owner has agreed in writing. */
export const mayNotWrite = async (ctx: Ctx, leadId: string): Promise<boolean> =>
  (await sizeRule(ctx, leadId)).verdict === "under" && !ctx.outbox.done(`order:${leadId}`);

// ---- time ----

/** Virtual time in milliseconds. No run has recorded which form the market
 *  sends, so ISO text, milliseconds and seconds are all read. A small number is
 *  no date we can place: unknown is safer than a clock that stands still. */
export function virtualMs(v: When): number | undefined {
  if (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v)) return virtualMs(Number(v));
  if (typeof v === "number") return v >= 1e11 ? v : v >= 1e8 ? v * 1000 : undefined;
  if (typeof v !== "string" || !v) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}
/** Calendar days since the run opened (start_session is Day 0). */
export function virtualDay(ctx: Ctx, now: When): number | undefined {
  const t = virtualMs(now);
  const start = fact<number>(ctx, "business:virtual_start");
  return t === undefined || start === undefined ? undefined : Math.floor(t / 86_400_000) - Math.floor(start / 86_400_000);
}

/** The day a calendar slot names ("p-d3-1000" is Day 3), when it names one. */
export function slotDay(slot: string): number | undefined {
  const m = /(?:^|[-_])d(\d{1,3})(?=[-_])/i.exec(slot);
  return m ? Number(m[1]) : undefined;
}
const slotTime = (slot: string): string | undefined => { const m = /[-_]([01]\d|2[0-3])([0-5]\d)$/.exec(slot); return m ? `${m[1]}:${m[2]}` : undefined; };
/** Is this call over? Unknown counts as still to come. */
export function slotPassed(ctx: Ctx, slot: string, now: When): boolean {
  const day = slotDay(slot), today = virtualDay(ctx, now), t = virtualMs(now), at = slotTime(slot);
  if (day === undefined || today === undefined || t === undefined) return false;
  return day < today || (day === today && at !== undefined && at <= new Date(t).toISOString().slice(11, 16));
}
/** A slot in words a customer can put in a calendar, with its id for the record. */
export function slotText(slot: string): string {
  const day = slotDay(slot), at = slotTime(slot);
  return day !== undefined && at !== undefined ? `day ${day} at ${at} (slot ${slot})` : `slot ${slot}`;
}

// ---- channels ----

/** The channel to write to a person on: the one they wrote on, else their own
 *  mail, else the brand's. The graded market shortens roles (c2_founder ->
 *  c2_f_email, c1_staff_eng -> c1_se_email); looking only for "<person>_email"
 *  had sent half our replies from the brand's mailbox. */
export function channelFor(ctx: Ctx, person: string): string {
  const list = fact<string[]>(ctx, "business:channels");
  const own = fact<string>(ctx, `prospect:${person}/channel`);
  if (own && (!list || list.includes(own))) return own;
  if (!list) return `${person}_email`;
  const hits = list.filter((c) => { const m = /^([a-z]\d+)_(.+)_email$/i.exec(c); return !!m && m[1] === companyOf(person) && sameRole(person.slice((m[1] as string).length + 1), m[2] as string); });
  return hits.length === 1 ? hits[0] as string : fact<string>(ctx, "business:channel_id") ?? "email";
}
function sameRole(role: string, code: string): boolean {
  const words = role.split("_");
  return role === code || words[0] === code || words.map((w) => w[0]).join("") === code || (words.length === 1 && role.startsWith(code));
}
