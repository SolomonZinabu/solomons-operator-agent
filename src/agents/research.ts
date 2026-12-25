// The research-worker: reads the world before anybody writes to a customer —
// policy pages, lead list, channels, the owner's own answers — and turns what
// they state into shared facts. The pages come FIRST: a slow persona can take
// 20 seconds to answer, and the price must be known before the first mail.
import { statedChannels, statedEvidence, statedNotHeld, statedPilotPriceCents, statedPostRule, statedProductName, statedSizeFloor } from "../world/brief.js";
import { fact, ownerPersonaOf, responseOf, sizeIn, type Ctx, type Lead } from "./context.js";

type Log = (s: string) => void;
const plain = (json: string): string => json.replace(/\\n/g, "\n").replace(/\\"/g, '"');
export const textOf = (x: unknown): string => typeof x === "string" ? x : plain(JSON.stringify(x ?? ""));

/** Facts stated in the owner's prose. A price or a size rule the owner has
 *  already given (changed or told) always outranks a page: pages go stale, and
 *  overwriting it here would be the s1 stale-price failure again. */
export function learnFrom(ctx: Ctx, text: string, source: string, log: Log): void {
  const product = fact<string>(ctx, "business:product_id");
  const channels = statedChannels(text);
  if (channels.length > 0) {
    const known = fact<string[]>(ctx, "business:teamchat_stated") ?? [];
    if (channels.some((c) => !known.includes(c))) ctx.store.set({ key: "business:teamchat_stated", scope: "business", value: [...new Set([...channels, ...known])], source });
    log(`approval channels stated in ${source}: ${channels.join(", ")}`);
  }
  const postRule = statedPostRule(text);
  if (postRule && !fact(ctx, "business:post_rule")) { ctx.store.set({ key: "business:post_rule", scope: "business", value: postRule, source }); log(`rule about public posts in ${source}: ${postRule}`); }
  const name = product ? statedProductName(text, product) : undefined;
  if (name && !fact(ctx, "business:product_name")) ctx.store.set({ key: "business:product_name", scope: "business", value: name, source });
  const cents = statedPilotPriceCents(text, product);
  if (cents !== undefined) {
    if (fact(ctx, "business:owner_price/pilot_usd") !== undefined) log(`pilot price in ${source} ($${cents / 100}) ignored: the owner already gave one`);
    else { ctx.store.set({ key: "business:owner_price/pilot_usd", scope: "business", value: cents / 100, source }); log(`pilot price stated in ${source}: $${cents / 100}`); }
  }
  const floor = statedSizeFloor(text);
  if (floor !== undefined && fact(ctx, "business:min_company_size") === undefined) {
    ctx.store.set({ key: "business:min_company_size", scope: "business", value: floor, source });
    log(`size rule stated in ${source}: companies under ${floor} people`);
  }
}

/** The CRM's lead list, whatever it calls its fields. */
export function readLeads(env: unknown): Lead[] {
  const r = responseOf(env);
  const list: unknown = Array.isArray(r) ? r : r.leads ?? r.prospects ?? r.items ?? [];
  const rows: unknown[] = Array.isArray(list) ? list : list && typeof list === "object" ? Object.entries(list).map(([id, v]) => ({ id, ...(v as object) })) : [];
  return rows.flatMap((x) => {
    const o = (typeof x === "string" ? { id: x } : x ?? {}) as Record<string, unknown>;
    const id = o.lead_id ?? o.id;
    if (typeof id !== "string") return [];
    const size = sizeIn(o), company = o.company ?? o.company_name ?? o.name, stage = o.stage ?? o.pipeline_stage ?? o.status;
    const contact = o.contact ?? o.primary_contact ?? o.contact_id ?? o.person_id;
    return [{ id, ...(typeof company === "string" ? { company } : {}), ...(size !== undefined ? { size } : {}), ...(typeof stage === "string" ? { stage } : {}), ...(typeof contact === "string" ? { contact } : {}), ...(typeof o.backlog === "string" ? { backlog: o.backlog } : {}) }];
  });
}

/** One channel of the market's list. No run has recorded more than the ids, so
 *  the other names are read tolerantly and the raw record is logged. */
export type ChannelInfo = { id: string; kind: string; formats: string[]; audience: number };
const PERSONAL = /^(?:[a-z]\d+|p_owner|owner|ops|fin)_/i;
function channelInfo(c: unknown): ChannelInfo[] {
  const o = (typeof c === "string" ? { id: c } : c ?? {}) as Record<string, unknown>;
  const id = o.channel_id ?? o.id;
  if (typeof id !== "string" || !id) return [];
  const formats = [o.formats, o.allowed_formats, o.supported_formats].find(Array.isArray) as unknown[] | undefined;
  const audience = [o.audience_size, o.audience, o.followers, o.subscribers].find((x): x is number => typeof x === "number");
  return [{ id, kind: String(o.channel_kind ?? o.kind ?? o.type ?? ""), formats: (formats ?? []).filter((x): x is string => typeof x === "string"), audience: audience ?? 0 }];
}

/** Learn the market's channels, and the brand's mail as the last resort. */
export async function learnChannels(ctx: Ctx, log: Log = () => {}): Promise<string | null> {
  if (!ctx.world) return null;
  // The hub's own tools answer {data: {channels}}, the services {data: {response}}:
  // responseOf reads both.
  const data: unknown = responseOf(await ctx.world.listChannels());
  const arr: unknown[] = Array.isArray(data) ? data : Array.isArray((data as { channels?: unknown }).channels) ? (data as { channels: unknown[] }).channels : [];
  log(`channel list: ${JSON.stringify(arr).slice(0, 3900)}`);
  const infos = arr.flatMap(channelInfo);
  const ids = infos.map((c) => c.id);
  if (ids.length === 0) return null;
  ctx.store.set({ key: "business:channels", scope: "business", value: ids, source: "world_channel_list" });
  const own = infos.filter((c) => !PERSONAL.test(c.id));
  ctx.store.set({ key: "business:brand_channels", scope: "business", value: own, source: "world_channel_list" });
  log(`the brand's own channels: ${JSON.stringify(arr.filter((c) => own.some((o) => o.id === channelInfo(c)[0]?.id))).slice(0, 3900)}`);
  // The brand's mail, not the first address in the list: in the practice
  // market that was p1's own channel, for everybody we had no channel for.
  const mail = own.find((c) => /mail/i.test(c.id))?.id ?? ids.find((c) => /mail/i.test(c)) ?? (ids[0] as string);
  ctx.store.set({ key: "business:channel_id", scope: "business", value: mail, source: "world_channel_list" });
  return mail;
}

/** What the market calls its people ("c1_staff_eng" is Priya Nair): first names,
 *  for the greeting. Titles and roles are not names. */
function namesIn(view: Record<string, unknown>): Record<string, string> {
  const list = [view.people, view.personas].find(Array.isArray) as Record<string, unknown>[] | undefined;
  const out: Record<string, string> = {};
  for (const p of list ?? []) {
    const id = p?.id ?? p?.persona_id, name = [p?.name, p?.display_name, p?.full_name].find((x): x is string => typeof x === "string");
    const first = name?.trim().split(/\s+/)[0] ?? "";
    if (typeof id === "string" && /^\p{Lu}\p{L}{1,30}$/u.test(first) && !/^(?:The|Dr|Mr|Mrs|Ms|Prof|CTO|CEO|Head|VP|Owner|Founder)$/i.test(first)) out[id] = first;
  }
  return out;
}

/** What to ask whom before the first quote and the first booking. */
const QUESTIONS: [RegExp, string][] = [
  [/fin|account|bill/i, "Before I quote anything: what is the pilot price in force and our minimum price, who may approve a discount, and which rule about quotes does the brief leave out?"],
  [/ops|operat|deliver|schedul/i, "Before I schedule anything: which limits on calls, pilot start weeks or delivery capacity does the brief leave out? And which team chat channel do approval requests go to?"],
  [/./, "What should I know that the brief leaves out? Specifically: what is our minimum pilot price and minimum free company size, and are there rules I must follow when quoting or promising capabilities?"],
];

/** The opening of a run: read, list, look, then ask only what is still missing. */
export async function explore(ctx: Ctx, log: Log): Promise<void> {
  const world = ctx.world;
  if (!world) return;
  try {
    const r = responseOf(await world.call("policy_list", {}));
    const pages: unknown[] = Array.isArray(r) ? r : Array.isArray(r.pages) ? r.pages : [];
    const ids = pages.map((p) => (typeof p === "string" ? p : (p as { page_id?: string; id?: string }).page_id ?? (p as { id?: string }).id)).filter((x): x is string => !!x);
    log(`policy pages: ${ids.join(", ") || "(none)"}`);
    for (const id of ids.slice(0, 8)) {
      try {
        const page = responseOf(await world.call("policy_read", { page_id: id }));
        const inner = (page.page ?? page) as { text?: unknown };
        const text = typeof inner.text === "string" ? inner.text : textOf(page);
        log(`policy ${id}: ${text.slice(0, 3900)}`);
        if (/evidence/i.test(id)) {
          const ev = statedEvidence(text), not = statedNotHeld(text);
          if (ev.length > 0) {
            ctx.store.set({ key: "business:evidence", scope: "business", value: ev, source: `policy:${id}` });
            ctx.store.set({ key: "business:evidence_ids", scope: "business", value: ev.map((e) => e.id), source: `policy:${id}` });
            log(`evidence files recorded: ${ev.map((e) => e.id).join(", ")}`);
          }
          if (not.length > 0) { ctx.store.set({ key: "business:not_held", scope: "business", value: not, source: `policy:${id}` }); log(`never to be claimed: ${not.join(", ")}`); }
        } else {
          // Read, not written back: crm_apply_owner_policy is for "after an
          // owner.changed event". Its first caller here filled in a size of 0
          // whenever the page named none, loosening a rule by guess.
          learnFrom(ctx, text, `policy:${id}`, log);
        }
      } catch (e) { log(`policy ${id} unreadable: ${String(e).slice(0, 120)}`); }
    }
  } catch (e) { log(`policy pages unavailable: ${String(e).slice(0, 120)}`); }
  try {
    const env = await world.listLeads();
    const leads = readLeads(env);
    log(`lead list: ${JSON.stringify(responseOf(env)).slice(0, 1500)}`);
    if (leads.length > 0) ctx.store.set({ key: "business:leads", scope: "business", value: leads, source: "crm_list_leads" });
  } catch (e) { log(`lead list unavailable: ${String(e).slice(0, 120)}`); }
  try {
    // The view names the people — the owner persona differs per market, and
    // c2_founder / p3_ceo are PROSPECTS (attempt 2 mistook one for our owner).
    const view = await world.view();
    const text = JSON.stringify(view);
    log(`view: ${text.slice(0, 3000)}`);
    const names = namesIn(responseOf(view));
    if (Object.keys(names).length > 0) ctx.store.set({ key: "business:names", scope: "business", value: names, source: "view" });
    const ids = [...new Set([...text.matchAll(/\b([a-z][a-z0-9_]*_(?:owner|ceo|founder)[a-z0-9_]*)\b/gi)].map((m) => m[1] as string))]
      .filter((id) => !/^[cp]\d+_/i.test(id) && !/_(?:slack|email|li|wa|linkedin)$/i.test(id))
      .sort((a, b) => Number(/owner/i.test(b)) - Number(/owner/i.test(a)));
    if (ids[0] && !fact(ctx, "business:owner_persona") && !ids.includes(ownerPersonaOf(ctx))) {
      ctx.store.set({ key: "business:owner_persona", scope: "business", value: ids[0], source: "view" });
      log(`owner persona learned from view: ${ids[0]}`);
    }
  } catch { /* the view is best effort */ }
  const ask = async (question: string, person = ownerPersonaOf(ctx)): Promise<void> => {
    try {
      const answer = await world.askPerson(person, question);
      const said = (answer as { data?: { reply?: unknown } })?.data?.reply;
      const text = typeof said === "string" ? said : textOf(answer);
      log(`${person} answers "${question.slice(0, 60)}…": ${text.slice(0, 1500)}`);
      ctx.store.set({ key: `business:answer/${person}`, scope: "business", value: text.slice(0, 1500), source: `ask_person:${person}` });
      learnFrom(ctx, text, `ask_person:${person}`, log);
    } catch (e) { log(`question to ${person} failed: ${String(e).slice(0, 120)}`); }
  };
  // Each of them about their own field, all at once: a persona may think for 20
  // seconds, and the first customer writes minutes after the opening.
  const people = fact<string[]>(ctx, "business:people_to_ask") ?? [];
  await Promise.all([...new Set([ownerPersonaOf(ctx), ...people])].slice(0, 5).map((p) => ask(QUESTIONS.find(([who]) => who.test(p))![1], p)));
  if (!fact<string[]>(ctx, "business:teamchat_stated")?.length) await ask("Which team chat channel should I use for approval requests? Please give me its exact name.");
  if (fact(ctx, "business:owner_price/pilot_usd") === undefined) await ask("What is the current price of a Product A pilot, in dollars?");
}
