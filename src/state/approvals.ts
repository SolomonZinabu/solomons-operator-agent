// Approvals: the owner's queue (the tutorial's slide 18).
// Every item says enough to decide — because "Approve? with no detail teaches
// the owner to click yes without reading."
// Waiting is only saved state: the job pauses, the answer resumes it.
import { loadJson, saveJson } from "./file.js";

export type ApprovalItem = {
  id: string;              // also the fixed key of the paused action
  key?: string;            // the exact offer this asks about: the same one is asked once
  thread: string;          // which job waits (its checkpoint stays at await_approval)
  action: string;          // what will happen
  evidence: string;        // exactly what will be sent or done
  tier: "wait";
  rule: string;            // the owner's rule that stopped it, e.g. "R4"
  on_yes: string;          // what happens if approved
  on_no: string;           // what happens instead
  refusal?: string;        // the exact text sent on a no; the approved text is never reused for it
  created_at: string;
  decision?: "yes" | "no";
  decided_at?: string;
  settled?: boolean;       // a "no" that rightly sent nothing is finished work too
  note?: string;           // set when the owner did NOT decide (the act-and-tell fallback)
};

export class Approvals {
  private file: string;
  /** Decisions being carried out right now by this process: the heartbeat's
   *  crash recovery must not mistake them for interrupted ones. */
  readonly busy = new Set<string>();
  constructor(dir: string) { this.file = `${dir}/approvals.json`; }
  private load(): ApprovalItem[] {
    return loadJson(this.file, []);
  }
  private save(all: ApprovalItem[]): void {
    saveJson(this.file, all);
  }
  enqueue(item: Omit<ApprovalItem, "id" | "created_at">): ApprovalItem {
    const all = this.load();
    const full: ApprovalItem = { ...item, id: `a${all.length + 1}`, created_at: new Date().toISOString() };
    all.push(full);
    this.save(all);
    return full;
  }
  decide(id: string, decision: "yes" | "no", note?: string): ApprovalItem | undefined {
    const all = this.load();
    const item = all.find((x) => x.id === id);
    if (item && !item.decision) {
      item.decision = decision;
      item.decided_at = new Date().toISOString();
      if (note) item.note = note;
      this.save(all);
    }
    return item;
  }
  settle(id: string): void {
    const all = this.load();
    const item = all.find((x) => x.id === id);
    if (item) { item.settled = true; this.save(all); }
  }
  /** Put a decided item back in the queue: its order was refused or lost, so
   *  the work is not done and the next tick must see it again. */
  reopen(id: string): void {
    const all = this.load();
    const item = all.find((x) => x.id === id);
    if (item) { delete item.decision; delete item.decided_at; delete item.note; delete item.settled; this.save(all); }
  }
  pending(): ApprovalItem[] { return this.load().filter((x) => !x.decision); }
  all(): ApprovalItem[] { return this.load(); }
  get(id: string): ApprovalItem | undefined { return this.load().find((x) => x.id === id); }
}
