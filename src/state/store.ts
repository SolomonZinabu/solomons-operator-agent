// Store: LONG-TERM MEMORY — facts that outlive any one run (the tutorial's slide 5).
// The test: "would another conversation need this fact? If yes, it belongs here."
// Three scopes (the Week 3 brief): prospect, work, business.
// Every entry records its source, its time, and whether a later entry replaced it.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";

export type Scope = "prospect" | "work" | "business";
export type Entry = {
  key: string;             // e.g. "prospect:quill/price_asked"
  scope: Scope;
  value: unknown;
  source: string;          // which event or registry produced it
  at: string;              // ISO time
  replaced_by?: string;    // id of the entry that replaced this one
  id: string;
};

export class Store {
  private file: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = `${dir}/store.json`;
  }
  private load(): Entry[] {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : [];
  }
  private save(all: Entry[]): void {
    writeFileSync(this.file, JSON.stringify(all, null, 2));
  }
  /** Write a fact; an older fact for the same key is marked replaced, never deleted. */
  set(e: Omit<Entry, "id" | "at">): Entry {
    const all = this.load();
    const id = `e${all.length + 1}`;
    const prev = all.filter((x) => x.key === e.key && !x.replaced_by).at(-1);
    if (prev) prev.replaced_by = id;
    const entry: Entry = { ...e, id, at: new Date().toISOString() };
    all.push(entry);
    this.save(all);
    return entry;
  }
  /** The current value of a key (the newest entry not replaced). */
  get(key: string): Entry | undefined {
    return this.load().filter((x) => x.key === key && !x.replaced_by).at(-1);
  }
  history(key: string): Entry[] {
    return this.load().filter((x) => x.key === key);
  }
  all(): Entry[] { return this.load(); }
  /** Forget on request: the same request that stops contact also wipes the history. */
  forget(keyPrefix: string): number {
    const all = this.load();
    let n = 0;
    for (const e of all) if (e.key.startsWith(keyPrefix) && !e.replaced_by) { e.replaced_by = "forgotten"; n++; }
    this.save(all);
    return n;
  }
}
