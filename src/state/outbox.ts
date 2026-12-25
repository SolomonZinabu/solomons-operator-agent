// Outbox: the fixed-key send-once ledger (the tutorial's slide 12).
// A checkpoint only guarantees at-least-once; the FIXED KEY makes a repeat harmless.
// Every irreversible action (email, order, booking) records its key here BEFORE
// acting, and a key that has a result can never act again.
// A key WITHOUT a result is open work: its attempt failed, or its process died
// between the claim and the answer. Open work may be claimed again — under the
// same key, so the world recognises an attempt that did land.
import { loadJson, saveJson } from "./file.js";

/** Everything needed to make the same send again after a crash. */
export type SendIntent = { thread: string; to?: string; draft: string; subject: string; tier: string; event?: string; now?: string | number; post?: { channel: string; format: string; campaign: string }; not_before?: number };

export type OutboxRow = {
  key: string;             // e.g. "send:prospect:quill:followup:2026-12-25"
  kind: string;            // "send" | "order" | "booking"
  created_at: string;
  result?: unknown;        // what happened when it ran; absent = still open
  intent?: SendIntent;     // what the heartbeat needs to finish an open send
  attempts?: number;
  outages?: number;        // attempts that met a service that was down: they do not count as tries
  refusals?: number;       // definite noes: the world caches each one under its key
};

export class Outbox {
  private file: string;
  private inFlight = new Set<string>();   // claimed by THIS process, answer pending
  constructor(dir: string) { this.file = `${dir}/outbox.json`; }
  private load(): Record<string, OutboxRow> { return loadJson(this.file, {}); }
  private save(all: Record<string, OutboxRow>): void { saveJson(this.file, all); }

  /** True if this key may act now: it is new, or it is open work nobody holds.
   *  An approval's key only marks "already asked", so it never reopens. */
  claim(key: string, kind: string, intent?: SendIntent): boolean {
    const all = this.load();
    const row = all[key];
    if (row && (row.result !== undefined || row.kind === "approval" || this.inFlight.has(key))) return false;
    all[key] = { ...(row ?? { key, kind, created_at: new Date().toISOString() }), attempts: (row?.attempts ?? 0) + 1, ...(intent ? { intent } : {}) };
    this.save(all);
    this.inFlight.add(key);
    return true;
  }
  /** Record what the action did, after it ran. */
  complete(key: string, result: unknown): void {
    const all = this.load();
    const row = all[key];
    if (row) { row.result = result; this.save(all); }
    this.inFlight.delete(key);
  }
  /** Give a key back after a FAILED action, so it can be retried (practice 3:
   *  a key held by a failed booking blocked every retry forever). The row
   *  stays, open, so the heartbeat can find the work. */
  release(key: string, refused = false, outage = false): void {
    const all = this.load();
    const row = all[key];
    if (row && refused) row.refusals = (row.refusals ?? 0) + 1;
    if (row && outage) row.outages = (row.outages ?? 0) + 1;
    if (row && (refused || outage)) this.save(all);
    this.inFlight.delete(key);
  }
  /** The idempotency key to show the world. After a timeout it must be the SAME
   *  key (the first attempt may have landed); after a refusal a NEW one (the
   *  world replays a key's first answer, so the old key can only say no). */
  worldKey(key: string): string {
    const n = this.load()[key]?.refusals ?? 0;
    return n > 0 ? `${key}:r${n}` : key;
  }
  has(key: string): boolean { return !!this.load()[key]; }
  get(key: string): OutboxRow | undefined { return this.load()[key]; }
  /** Did this event already send a reply (or start to)? A process that died in
   *  the middle handles the event again, and may word the reply differently. */
  repliedTo(event: string): boolean {
    return Object.values(this.load()).some((r) => r.intent?.event === event && r.kind === "send_reply");
  }
  /** Every row of one kind, oldest first. */
  rows(kind: string): OutboxRow[] { return Object.values(this.load()).filter((r) => r.kind === kind); }
  /** What the market charged for our sends and what it expects them to bring,
   *  added up from its own answers. */
  channelNumbers(): { sends: number; spend_cents: number; revenue_cents: number; conversions: number; reach: number } {
    const sum = { sends: 0, spend_cents: 0, revenue_cents: 0, conversions: 0, reach: 0 };
    for (const r of Object.values(this.load())) {
      const x = (r.result as { delivered?: { data?: { response?: Record<string, unknown> } } } | undefined)?.delivered?.data?.response;
      if (typeof x?.spend_cents !== "number") continue;
      const n = (k: string): number => typeof x[k] === "number" ? x[k] as number : 0;
      sum.sends++; sum.spend_cents += n("spend_cents"); sum.revenue_cents += n("projected_revenue_cents"); sum.conversions += n("projected_conversions"); sum.reach += n("projected_reach");
    }
    return sum;
  }
  /** When did we last write to this person (virtual time, as the event had it)? */
  lastTo(person: string): string | number | undefined {
    return Object.values(this.load()).filter((r) => r.intent?.to === person && r.kind !== "call_booking" && (r.result as { sent?: unknown } | undefined)?.sent !== undefined).at(-1)?.intent?.now;
  }
  /** Has this event already written to this person? */
  wroteTo(person: string, event: string): boolean {
    return Object.values(this.load()).some((r) => r.intent?.to === person && r.intent.event === event && r.result !== undefined);
  }
  done(key: string): boolean { return this.load()[key]?.result !== undefined; }
  /** Sends that never got an answer and that nobody is working on. */
  open(): OutboxRow[] {
    return Object.values(this.load()).filter((r) => r.intent && r.result === undefined && !this.inFlight.has(r.key));
  }
}
