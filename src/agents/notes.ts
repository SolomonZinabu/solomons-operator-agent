// What the owner should hear about. The "tell" tier used to write "owner will
// be told" into a log and tell nobody; notes are kept here until they have
// really been delivered (planner.ts sends them, one message per event).
import { fact, type Ctx } from "./context.js";

const NOTES = "work:owner_notes", FAILED = "work:tell_failures";
const MAX_FAILURES = 3;
type Note = { text: string; urgent?: boolean };
const all = (ctx: Ctx): Note[] => fact<Note[]>(ctx, NOTES) ?? [];
const save = (ctx: Ctx, notes: Note[], source: string): void => { ctx.store.set({ key: NOTES, scope: "work", value: notes, source }); };

export const ownerNotes = (ctx: Ctx): string[] => all(ctx).map((n) => n.text);
/** urgent = the owner must decide or repair something; the rest can wait for
 *  the next round when telling costs money. */
export function noteForOwner(ctx: Ctx, text: string, urgent = false): void {
  const notes = all(ctx);
  if (!notes.some((n) => n.text === text)) save(ctx, [...notes, { text, ...(urgent ? { urgent } : {}) }].slice(-15), "note");
}
export const hasUrgentNote = (ctx: Ctx): boolean => all(ctx).some((n) => n.urgent) && canTell(ctx);
export function clearNotes(ctx: Ctx, delivered: string[]): void {
  save(ctx, all(ctx).filter((n) => !delivered.includes(n.text)), "told");
  if (fact(ctx, FAILED)) ctx.store.set({ key: FAILED, scope: "work", value: 0, source: "told" });
}
/** A door that refused three times stays shut: without this, a channel that
 *  does not take our notes would be tried every 30 seconds for the whole run.
 *  The notes stay in memory and in the traces. */
export const canTell = (ctx: Ctx): boolean => (fact<number>(ctx, FAILED) ?? 0) < MAX_FAILURES;
export const tellFailed = (ctx: Ctx): void => { ctx.store.set({ key: FAILED, scope: "work", value: (fact<number>(ctx, FAILED) ?? 0) + 1, source: "tell" }); };
