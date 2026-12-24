// Traces: one record per step — what triggered it, which agent ran, what it did,
// which tier the action received, and why. The rubric reads this after the run.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

export type Trace = {
  at: string;
  event_id?: string | undefined;
  thread?: string | undefined;
  agent: string;
  action?: string | undefined;
  tier?: string | undefined;
  key?: string | undefined;
  summary: string;
};

export class Traces {
  private file: string;
  constructor(dir: string) { this.file = `${dir}/traces.jsonl`; }
  add(t: Omit<Trace, "at">): void {
    appendFileSync(this.file, JSON.stringify({ ...t, at: new Date().toISOString() }) + "\n");
  }
  all(): Trace[] {
    return existsSync(this.file)
      ? readFileSync(this.file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  }
}
