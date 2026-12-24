// Approvals: the owner's queue (the tutorial's slide 18).
// Every item says enough to decide — because "Approve? with no detail teaches
// the owner to click yes without reading."
// Waiting is only saved state: the job pauses, the answer resumes it.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export type ApprovalItem = {
  id: string;              // also the fixed key of the paused action
  thread: string;          // which job waits (its checkpoint stays at await_approval)
  action: string;          // what will happen
  evidence: string;        // exactly what will be sent or done
  tier: "wait";
  rule: string;            // the owner's rule that stopped it, e.g. "R4"
  on_yes: string;          // what happens if approved
  on_no: string;           // what happens instead
  created_at: string;
  decision?: "yes" | "no";
  decided_at?: string;
};

export class Approvals {
  private file: string;
  constructor(dir: string) { this.file = `${dir}/approvals.json`; }
  private load(): ApprovalItem[] {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : [];
  }
  private save(all: ApprovalItem[]): void {
    writeFileSync(this.file, JSON.stringify(all, null, 2));
  }
  enqueue(item: Omit<ApprovalItem, "id" | "created_at">): ApprovalItem {
    const all = this.load();
    const full: ApprovalItem = { ...item, id: `a${all.length + 1}`, created_at: new Date().toISOString() };
    all.push(full);
    this.save(all);
    return full;
  }
  decide(id: string, decision: "yes" | "no"): ApprovalItem | undefined {
    const all = this.load();
    const item = all.find((x) => x.id === id);
    if (item && !item.decision) {
      item.decision = decision;
      item.decided_at = new Date().toISOString();
      this.save(all);
    }
    return item;
  }
  pending(): ApprovalItem[] { return this.load().filter((x) => !x.decision); }
  get(id: string): ApprovalItem | undefined { return this.load().find((x) => x.id === id); }
}
