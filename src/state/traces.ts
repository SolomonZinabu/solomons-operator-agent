// Traces: one record per step — what triggered it, which agent ran, what facts
// it used, what it did, which tier the action received, what it cost, and why.
// The rubric reads this after the run, and so do we: every fix in this repo
// started from a line in here (or from a line that was missing).
import { appendFileSync, existsSync, readFileSync } from "node:fs";

export type Trace = {
  at: string;
  event_id?: string | undefined;
  thread?: string | undefined;
  agent: string;
  action?: string | undefined;
  tier?: string | undefined;
  key?: string | undefined;
  context?: string[] | undefined;    // the facts this step was built from, with their source
  model?: string | undefined;        // "none": this agent calls no AI model
  spend_cents?: number | undefined;  // what the market charged for it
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
