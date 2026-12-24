// Checkpoints: WHERE ONE PIECE OF WORK STANDS (run state).
// One thread = one job, keyed by a stable thread id (prospect:<id>, pilot:<id>).
// Written BEFORE the next step starts (sync durability — the tutorial's slide 9),
// so a crash resumes from the last saved form, never from zero.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export type ThreadState = {
  thread: string;
  step: string;            // "draft" | "policy" | "send" | "await_approval" | "done" | ...
  form: Record<string, unknown>;  // what each step reads and fills in
};

export class Checkpoints {
  private file: string;
  constructor(dir: string) { this.file = `${dir}/checkpoints.json`; }
  private load(): Record<string, ThreadState> {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {};
  }
  private save(all: Record<string, ThreadState>): void {
    writeFileSync(this.file, JSON.stringify(all, null, 2));
  }
  /** Save now, before the next step runs (durability="sync"). */
  put(state: ThreadState): void {
    const all = this.load();
    all[state.thread] = { ...state, updated_at: new Date().toISOString() } as ThreadState;
    this.save(all);
  }
  get(thread: string): ThreadState | undefined {
    return this.load()[thread];
  }
  /** Every thread's current state — owner.changed unpins them all. */
  all(): ThreadState[] {
    return Object.values(this.load());
  }
}
