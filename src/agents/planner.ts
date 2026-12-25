// The lead-planner: looks at the whole pipeline instead of one mail. It tells
// the owner what was done, measures the companies against the owner's goal, and
// late in the cycle hands over the ones that have no outcome yet — with the
// reason, because "contacted" is not an end state anybody asked for.
import { createHash } from "node:crypto";
import { WorldRefused, isOutage } from "../world/client.js";
import { fact, leadsOf, ownerPersonaOf, responseOf, virtualDay, type Ctx, type Lead, type When } from "./context.js";
import { recordStage, stageOf } from "./executor.js";
import { channelRoi } from "./campaigns.js";
import { canTell, clearNotes, hasUrgentNote, noteForOwner, ownerNotes, tellFailed } from "./notes.js";
import { refusedChannels, rememberRefused } from "./owner-approval.js";
import { readLeads } from "./research.js";

/** Deliver the waiting notes: in the team chat when a channel is known, else on
 *  the owner's own declared channel. The chat is free; a send on a declared
 *  channel costs 7 cents, so there a routine note waits for the next tick.
 *  Undelivered notes stay for the next event. */
export async function tellOwner(ctx: Ctx, event: string, tick = false): Promise<void> {
  const notes = ownerNotes(ctx);
  if (!ctx.world || notes.length === 0 || !canTell(ctx)) return;
  // What does not fit waits for the next message; urgent notes come first.
  const fits: string[] = [];
  let size = 30;
  for (const n of notes) { if (fits.length > 0 && size + n.length + 3 > 1900) break; fits.push(n.slice(0, 1800)); size += n.length + 3; }
  const text = `From your operator agent:\n- ${fits.join("\n- ")}`;
  // The text is in the key: with "note:heartbeat" alone the market replayed its
  // first answer, and every later note was marked as told and never arrived.
  const key = `note:${event}:${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
  const refused = refusedChannels(ctx);
  const chat = [...new Set([fact<string>(ctx, "business:teamchat_channel"), ...(fact<string[]>(ctx, "business:teamchat_stated") ?? [])])].filter((c): c is string => !!c && !refused.includes(c));
  try {
    let told = "";
    for (const ch of chat.slice(0, 2)) {
      try { await ctx.world.postToTeam(ch, text, key); told = `#${ch}`; break; }
      catch (e) { if (!(e instanceof WorldRefused)) throw e; if (/channel_unknown/.test(String(e))) rememberRefused(ctx, [ch]); }
    }
    const own = (fact<string[]>(ctx, "business:channels") ?? []).find((c) => /owner/i.test(c) && /slack|chat/i.test(c));
    if (!told && own && !tick && !hasUrgentNote(ctx)) return;
    if (!told && own) { await ctx.world.sendMail(own, ownerPersonaOf(ctx), "From your operator agent", text, key); told = own; }
    if (told) clearNotes(ctx, notes.slice(0, fits.length)); else tellFailed(ctx);
    ctx.traces.add({ event_id: event, agent: "lead-planner", action: "owner_report", tier: "tell", summary: told ? `owner told in ${told}: ${notes.join(" | ").slice(0, 400)}` : `owner not told yet: no channel known (${notes.length} notes waiting)` });
  } catch (e) { if (!isOutage(e)) tellFailed(ctx); ctx.traces.add({ event_id: event, agent: "lead-planner", action: "owner_report", summary: `telling the owner failed, notes kept: ${String(e).slice(0, 160)}` }); }
}

export const OUTCOMES = new Set(["call_booked", "pilot_ordered", "handed_to_owner", "declined", "opted_out"]);
const LATE_DAY = 21;   // the last week of a four-week cycle

/** Where every company stands: the CRM's own list when it answers, our record otherwise. */
export function pipeline(ctx: Ctx, fresh: Lead[] = leadsOf(ctx)): { id: string; stage: string }[] {
  const ids = [...new Set([...fresh.map((l) => l.id), ...ctx.store.all().filter((e) => e.key.startsWith("work:stage/") && !e.replaced_by).map((e) => e.key.slice(11))])];
  return ids.map((id) => ({ id, stage: stageOf(ctx, id) ?? fresh.find((l) => l.id === id)?.stage ?? "new" }));
}

/** One line for the owner: how many companies have an outcome, and which not. */
export function pipelineLine(ctx: Ctx, now: When, fresh?: Lead[]): string {
  const day = virtualDay(ctx, now);
  const all = pipeline(ctx, fresh);
  const done = all.filter((l) => OUTCOMES.has(l.stage));
  return `${day !== undefined ? `Day ${day}: ` : ""}${done.length} of ${all.length} companies have an outcome (${all.map((l) => `${l.id} ${l.stage}`).join(", ") || "none on record"}).`;
}

/** On a tick: measure against the goal, hand over what is stuck, report. */
export async function reviewPipeline(ctx: Ctx, event: string, now: When): Promise<void> {
  if (!ctx.world) return;
  let fresh = leadsOf(ctx);
  try { const l = readLeads(await ctx.world.listLeads()); if (l.length > 0) { fresh = l; ctx.store.set({ key: "business:leads", scope: "business", value: l, source: "crm_list_leads" }); } }
  catch { /* our own record is good enough for a review */ }
  const day = virtualDay(ctx, now);
  if (day !== undefined && day >= LATE_DAY) {
    for (const l of pipeline(ctx, fresh).filter((x) => !OUTCOMES.has(x.stage))) {
      const card = fact<{ fit: number; why: string }>(ctx, `work:card/${l.id}`);
      const why = card && card.fit <= 0 ? `never contacted, not a fit: ${card.why}` : `day ${day} and no outcome yet (${l.stage}): over to you for the next step`;
      if (await recordStage(ctx, l.id, "handed_to_owner", why, `upsert:${l.id}:handed:${event}`)) noteForOwner(ctx, `${l.id}: ${why}.`);
    }
  }
  const line = pipelineLine(ctx, now, fresh);
  ctx.traces.add({ event_id: event, agent: "lead-planner", action: "review", summary: line });
  if (pipeline(ctx, fresh).length > 0) noteForOwner(ctx, line);
  try { ctx.traces.add({ event_id: event, agent: "lead-planner", action: "channel_metrics", summary: `channel metrics as reported: ${JSON.stringify(responseOf(await ctx.world.channelMetrics())).slice(0, 1500)}` }); }
  catch (e) { ctx.traces.add({ event_id: event, agent: "lead-planner", action: "channel_metrics", summary: `channel metrics unavailable: ${String(e).slice(0, 160)}` }); }
  const money = channelRoi(ctx);
  if (money.sends > 0) noteForOwner(ctx, `Channels so far: ${money.line}.`);
}

/** A forecast before the run and its score after it: how many companies did we
 *  expect to bring to an outcome, and how many did we bring there? The next
 *  run's forecast should start from this line. */
export function forecast(ctx: Ctx): void {
  if (fact(ctx, "business:forecast")) return;
  const share = 0.85;   // practice runs 8-11: 6 of 7 end states
  ctx.store.set({ key: "business:forecast", scope: "business", value: { share, basis: "practice runs 8-11 reached 6 of 7 end states" }, source: "lead-planner" });
  ctx.traces.add({ agent: "lead-planner", action: "forecast", summary: `forecast: ${share * 100}% of the companies reach an outcome (basis: practice runs 8-11, 6 of 7)` });
}
export function closeBooks(ctx: Ctx): void {
  const all = pipeline(ctx);
  if (all.length === 0) return;
  const got = all.filter((l) => OUTCOMES.has(l.stage)).length / all.length;
  const f = fact<{ share: number }>(ctx, "business:forecast")?.share;
  ctx.traces.add({ agent: "lead-planner", action: "score", summary: `run closed: ${Math.round(got * 100)}% of ${all.length} companies have an outcome${f !== undefined ? `; forecast was ${f * 100}%, squared error ${((got - f) ** 2).toFixed(4)}` : ""} (${all.map((l) => `${l.id} ${l.stage}`).join(", ")})` });
}
