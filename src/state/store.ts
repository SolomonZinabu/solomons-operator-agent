// Store: LONG-TERM MEMORY — facts that outlive any one run (the tutorial's slide 5).
// The test: "would another conversation need this fact? If yes, it belongs here."
// Three scopes (the Week 3 brief): prospect, work, business.
// Every entry records its source, its time, and whether a later entry replaced it.
import { mkdirSync, statSync } from "node:fs";
import { loadJson, saveJson } from "./file.js";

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
  // The file is the truth; this copy of it only saves parsing. It counts while
  // the file is exactly the one we last read or wrote. Every fact() used to
  // parse the whole file, dozens of times per event.
  private cache: { stamp: string; all: Entry[] } | undefined;
  private stamp(): string {
    try { const s = statSync(this.file); return `${s.mtimeMs}:${s.size}`; } catch { return "no file"; }
  }
  private load(): Entry[] {
    const stamp = this.stamp();
    if (this.cache?.stamp !== stamp) this.cache = { stamp, all: loadJson(this.file, []) };
    return this.cache.all;
  }
  private save(all: Entry[]): void {
    saveJson(this.file, all);
    this.cache = { stamp: this.stamp(), all };
  }
  /** Write a fact; an older fact for the same key is marked replaced, never deleted. */
  set(e: Omit<Entry, "id" | "at">): Entry {
    const all = this.load();
    const id = `e${all.length + 1}`;
    const prev = all.filter((x) => x.key === e.key && !x.replaced_by).at(-1);
    if (prev) prev.replaced_by = id;
    const entry: Entry = { ...structuredClone(e), id, at: new Date().toISOString() };
    all.push(entry);
    this.save(all);
    return entry;
  }
  /** Bookkeeping (a clock, a counter, a list of notes): overwritten in place.
   *  Its history is nobody's evidence, and four weeks of it was most of the file. */
  note(key: string, value: unknown, source: string): void {
    const all = this.load();
    const now = all.filter((x) => x.key === key && !x.replaced_by).at(-1);
    if (!now) { this.set({ key, scope: "work", value, source }); return; }
    now.value = value; now.source = source; now.at = new Date().toISOString();
    this.save(all);
  }
  /** The current value of a key (the newest entry not replaced). */
  get(key: string): Entry | undefined {
    const e = this.load().filter((x) => x.key === key && !x.replaced_by).at(-1);
    return e && structuredClone(e);   // a caller may change what it gets, never the store
  }
  history(key: string): Entry[] {
    return structuredClone(this.load().filter((x) => x.key === key));
  }
  /** Every entry, to read: changing one changes nothing on disk. */
  all(): readonly Readonly<Entry>[] { return [...this.load()]; }
  /** Forget on request: the same request that stops contact also wipes the
   *  history. The values are erased, older versions included — it used to mark
   *  them "forgotten" and keep every word. What stays is that something was
   *  here, from which event, and when it went. */
  forget(keyPrefix: string): number {
    const all = this.load();
    let n = 0;
    for (const e of all) {
      if (!e.key.startsWith(keyPrefix)) continue;
      if (!e.replaced_by) { e.replaced_by = "forgotten"; n++; }
      e.value = null;
    }
    this.save(all);
    return n;
  }
}
