// Outbox: the fixed-key send-once ledger (the tutorial's slide 12).
// A checkpoint only guarantees at-least-once; the FIXED KEY makes a repeat harmless.
// Every irreversible action (email, order, booking) records its key here BEFORE
// acting, and the same key can never act twice.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export type OutboxRow = {
  key: string;             // e.g. "send:prospect:quill:followup:2026-12-25"
  kind: string;            // "send" | "order" | "booking"
  created_at: string;
  result?: unknown;        // what happened when it ran
};

export class Outbox {
  private file: string;
  constructor(dir: string) { this.file = `${dir}/outbox.json`; }
  private load(): Record<string, OutboxRow> {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {};
  }
  private save(all: Record<string, OutboxRow>): void {
    writeFileSync(this.file, JSON.stringify(all, null, 2));
  }
  /** True if this key is new (record it, then act). False if seen (do nothing). */
  claim(key: string, kind: string): boolean {
    const all = this.load();
    if (all[key]) return false;
    all[key] = { key, kind, created_at: new Date().toISOString() };
    this.save(all);
    return true;
  }
  /** Record what the action did, after it ran. */
  complete(key: string, result: unknown): void {
    const all = this.load();
    const row = all[key];
    if (row) { row.result = result; this.save(all); }
  }
  /** Give a key back after a FAILED action, so a later event can retry it.
   *  Safe: the world is repeat-safe by the same key — a retry either runs or
   *  replays the first result. The practice-3 lesson: a key held by a failed
   *  booking blocked every retry ("already sent") forever. */
  release(key: string): void {
    const all = this.load();
    if (all[key]) { delete all[key]; this.save(all); }
  }
  has(key: string): boolean { return !!this.load()[key]; }
}
