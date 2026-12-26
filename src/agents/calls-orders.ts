// What happened to a call or an order after we made it. Both events used to be
// filed and forgotten: a cancelled call stayed "booked" for the customer, and
// nobody heard that an order was late. Practice run 14 brought the first news of
// an order: the market writes it in `stage` (accepted, building, live), the one
// name we had not guessed, so all three were filed as "no status". News of a call
// has still not been recorded; its field names are read tolerantly.
import type { DeliverInput } from "../contract/tools.js";
import { companyOf, fact, leadIdOf, mayNotWrite, offerFor, optedOut, personOf, slotText, type Ctx, type EventResult } from "./context.js";
import { recordStage, sendOnce, stageOf } from "./executor.js";
import { runAction } from "./gate.js";
import { noteForOwner } from "./notes.js";

type Call = { slot?: string; person?: string; booking_id?: string | null };
type Order = { order_id?: string; person?: string; status?: string; price_cents?: number; start_week?: string };
const word = (p: Record<string, unknown>, ...keys: string[]): string => String(keys.map((k) => p[k]).find((v) => typeof v === "string" && v) ?? "");

/** Which company is this about? Its lead id, its person, or the record that
 *  carries the same booking or order id. */
function leadFor(ctx: Ctx, p: Record<string, unknown>, prefix: string, ids: string[]): string | undefined {
  if (typeof p.lead_id === "string") return p.lead_id;
  const person = word(p, "person_id", "person", "attendee", "from", "to");
  if (person) return leadIdOf(ctx, `prospect:${person}`);
  const refs = ids.filter(Boolean);
  const hit = ctx.store.all().find((e) => e.key.startsWith(prefix) && !e.replaced_by && Object.values((e.value ?? {}) as object).some((v) => typeof v === "string" && refs.includes(v)));
  return hit?.key.slice(prefix.length) ?? refs.map((r) => /^order:(.+)$/.exec(r)?.[1]).find(Boolean);
}

export async function onCallUpdated(input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  const p = input.payload ?? {}, event = input.event_id, now = input.virtual_now;
  const ref = word(p, "ref", "booking_id", "call_id", "id") || event;
  const status = word(p, "status", "state", "stage", "outcome").toLowerCase();
  const slot = word(p, "new_slot", "slot", "slot_id");
  ctx.store.set({ key: `work:call.updated/${ref}`, scope: "work", value: p, source: event });
  const lead = leadFor(ctx, p, "work:call/", [ref, slot]);
  const call = lead ? fact<Call | null>(ctx, `work:call/${lead}`) : undefined;
  const person = word(p, "person_id", "person") || call?.person;
  ctx.traces.add({ event_id: event, agent: "conversation-worker", action: "call.updated", summary: `call.updated recorded for ${ref}: ${status || "no status"}${lead ? ` (${lead})` : ""}` });
  const done = (summary: string): EventResult => ({ event_id: event, status: "handled", summary: `call.updated recorded for ${ref}${summary}` });
  if (!lead || !person || optedOut(ctx, person)) return done("");
  const thread = `prospect:${person}`;
  const write = async (draft: string, subject: string): Promise<unknown> => await mayNotWrite(ctx, lead) ? noteForOwner(ctx, `${person} (${lead}) should hear that their call changed (${status || slot}), but your size rule needs your written approval first.`, true) : sendOnce(ctx, { kind: "send_reply", to: person, thread, draft, key: `call-update:${ref}:${event}`, tier: "act", subject, event, now });
  if (/cancel|declin|no.?show|missed/.test(status)) {
    ctx.store.set({ key: `work:call/${lead}`, scope: "work", value: null, source: event });
    const byThem = /customer|prospect|lead|attendee/.test(word(p, "cancelled_by", "by").toLowerCase()) || word(p, "cancelled_by", "by") === person || /no.?show|missed/.test(status);
    if (byThem) {
      // Their choice: ask, do not put a new meeting in their calendar.
      await write(`Hi ${person}, I saw that our call did not take place. If you would still like to talk, reply with "book a call" and I will find a new time. If not, there is no need to answer.`, "Our call");
      await recordStage(ctx, lead, "handed_to_owner", `the call with ${person} did not take place (${status}); a new time was offered`, `upsert:${lead}:call_lost:${event}`, stageOf(ctx, lead) === "call_booked");   // an order they placed since stays an order
      noteForOwner(ctx, `The call with ${person} (${lead}) did not take place (${status}). I offered a new time.`);
      return done(`; ${person} was offered a new time`);
    }
    const r = await runAction({ kind: "call_booking", to: person }, `New call with ${person} about the ${offerFor(ctx, lead).product} pilot, in place of ${ref} (${event}).`, ctx, thread, "Your call", { event, now });
    const next = fact<Call | null>(ctx, `work:call/${lead}`)?.slot;
    if (next) await write(`Hi ${person}, your call had to move. The new time with the owner is booked: ${slotText(next)}. Reply if that does not suit you.`, "Your call has a new time");
    return done(`; ${next ? `booked again, slot ${next}` : `rebooking: ${r.summary.slice(0, 80)}`}`);
  }
  if (slot && slot !== call?.slot) {
    ctx.store.set({ key: `work:call/${lead}`, scope: "work", value: { ...(call ?? {}), slot, person }, source: event });
    await write(`Hi ${person}, your call with the owner has a new time: ${slotText(slot)}. Reply if that does not suit you.`, "Your call has a new time");
    return done(`; ${person} was told the new slot ${slot}`);
  }
  if (status) noteForOwner(ctx, `Call with ${person} (${lead}): ${status.slice(0, 60)}.`);
  return done("");
}

// Only words we know reach a customer: a status is data too.
// Bad news first: "delivery_failed" and "undelivered" contain "deliver", and the
// customer was told that the order had arrived.
const STATUS: [RegExp, "stopped" | "delayed" | "delivered" | "live" | "in progress", boolean][] = [
  [/fail|reject|cancel|refus|undeliver|not[_ -]?(?:deliver|live)|return/, "stopped", true],
  [/delay|late|block|paus|hold|stuck|wait|risk/, "delayed", true],
  [/deliver|complet|shipped|done|released/, "delivered", false],
  [/(?:^|[^a-z])(?:live|active|running)(?:[^a-z]|$)/, "live", false],
  [/accept|start|progress|working|queued|scheduled|build/, "in progress", false],
];
/** An order's status in our words, and whether it is bad news. */
export const orderState = (status = ""): { says: string; bad: boolean } | undefined => {
  const hit = STATUS.find(([p]) => p.test(status.toLowerCase()));
  return hit && { says: hit[1], bad: hit[2] };
};

export async function onDeliveryUpdated(input: DeliverInput, ctx: Ctx): Promise<EventResult> {
  const p = input.payload ?? {}, event = input.event_id;
  const ref = word(p, "ref", "order_id", "id") || event;
  ctx.store.set({ key: `work:delivery.updated/${ref}`, scope: "work", value: p, source: event });
  const lead = leadFor(ctx, p, "work:order/", [ref, word(p, "order_id")]);
  const order = lead ? fact<Order>(ctx, `work:order/${lead}`) : undefined;
  const status = word(p, "status", "state", "stage", "outcome").toLowerCase();
  ctx.traces.add({ event_id: event, agent: "pilot-worker", action: "delivery.updated", summary: `delivery.updated recorded for ${ref}: ${status || "no status"}${lead ? ` (${lead})` : ""}` });
  // This news comes as a webhook, and a webhook names no time: the run's clock does.
  const told = await tellStatus(ctx, lead, order, status, event, input.virtual_now ?? fact<string | number>(ctx, "work:clock"));
  return { event_id: event, status: "handled", summary: `delivery.updated recorded for ${ref}${told ? `; ${told}` : ""}` };
}

/** An order moved: keep it, and tell the customer and the owner once per state.
 *  What was TOLD is written down apart from the status: the status is also read
 *  when the order is placed, and an order that was live by then would never have
 *  been announced. It is written last, so a crash repeats a step and loses none. */
export async function tellStatus(ctx: Ctx, lead: string | undefined, order: Order | undefined, status: string, event: string, now: DeliverInput["virtual_now"]): Promise<string> {
  const state = orderState(status);
  if (!lead || !order || !state) return "";
  const { says, bad } = state, was = orderState(order.status), toldKey = `work:order_told/${lead}`;
  const keep = (): void => { if (order.status !== status) ctx.store.set({ key: `work:order/${lead}`, scope: "work", value: { ...order, status }, source: event }); };
  // The confirmation has just said "placed": accepted and building are no news,
  // unless the order was in trouble. One that comes late does not undo "live".
  if (says === "in progress" && !was?.bad) { if (!was || was.says === says) keep(); return ""; }
  keep();
  if (fact<string>(ctx, toldKey) === says) return "";
  noteForOwner(ctx, bad ? `Order ${order.order_id ?? lead} is ${says} (${status.slice(0, 60)}). It needs your eyes.` : `Order ${order.order_id ?? lead} is ${says}.`, bad);
  const person = order.person, again = was?.bad && !bad ? " again" : "";   // the same mail twice is a duplicate, whatever happened in between
  let told = "";
  if (person && companyOf(person) === companyOf(lead)) {
    await sendOnce(ctx, { kind: "send_reply", to: person, thread: `prospect:${person}`, draft: `Hi ${person}, an update on your pilot order: it is ${says}${again}.${bad ? " The owner has been told and will contact you about the next step." : says === "delivered" ? " Is everything as you expected?" : " If something does not look right on your side, just reply."}`, key: `order-status:${lead}:${says}${again}`, tier: "act", subject: "Your pilot order", event, now });
    told = `${personOf(`prospect:${person}`)} was told: ${says}`;
  }
  ctx.store.set({ key: toldKey, scope: "work", value: says, source: event });
  return told;
}
