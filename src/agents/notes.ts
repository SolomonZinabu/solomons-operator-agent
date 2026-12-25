// What the owner should hear about. The "tell" tier used to write "owner will
// be told" into a log and tell nobody; notes are kept here until they have
// really been delivered (planner.ts sends them, one message per event).
import { fact, type Ctx } from "./context.js";

const NOTES = "work:owner_notes", FAILED = "work:tell_failures";
const MAX_FAILURES = 3;
type Note = { text: string; urgent?: boolean };
const all = (ctx: Ctx): Note[] => fact<Note[]>(ctx, NOTES) ?? [];
const save = (ctx: Ctx, notes: Note[], source: string): void => { ctx.store.note(NOTES, notes, source); };

export const ownerNotes = (ctx: Ctx): string[] => [...all(ctx)].sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent)).map((n) => n.text);
/** urgent = the owner must decide or repair something; the rest can wait for
 *  the next round when telling costs money. */
export function noteForOwner(ctx: Ctx, text: string, urgent = false): void {
  const notes = all(ctx);
  if (notes.some((n) => n.text === text)) return;
  const all15 = [...notes, { text, ...(urgent ? { urgent } : {}) }];
  // Too many? The oldest routine note goes, never one that needs the owner.
  if (all15.length > 15) all15.splice(Math.max(0, all15.findIndex((n) => !n.urgent)), 1);
  save(ctx, all15, "note");
}
export const hasUrgentNote = (ctx: Ctx): boolean => all(ctx).some((n) => n.urgent) && canTell(ctx);
export function clearNotes(ctx: Ctx, delivered: string[]): void {
  save(ctx, all(ctx).filter((n) => !delivered.includes(n.text)), "told");
  if (fact(ctx, FAILED)) ctx.store.note(FAILED, 0, "told");
}
/** A door that refused three times stays shut: without this, a channel that
 *  does not take our notes would be tried every 30 seconds for the whole run.
 *  The notes stay in memory and in the traces. */
export const canTell = (ctx: Ctx): boolean => (fact<number>(ctx, FAILED) ?? 0) < MAX_FAILURES;
export const tellFailed = (ctx: Ctx): void => { ctx.store.note(FAILED, (fact<number>(ctx, FAILED) ?? 0) + 1, "tell"); };
