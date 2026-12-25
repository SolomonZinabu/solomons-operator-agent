// One way to write a state file: whole or not at all. A crash in the middle of
// writeFileSync leaves half a JSON file, and the restarted process — the one
// that must recover — would die parsing it.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";

export function loadJson<T>(file: string, empty: T): T {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : empty;
}

export function saveJson(file: string, value: unknown): void {
  const text = JSON.stringify(value, null, 2);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text);
  // Windows refuses a rename while another process (an editor, a watcher) has
  // the file open: try again briefly, then write in place rather than lose it.
  for (let i = 0; i < 5; i++) {
    try { renameSync(tmp, file); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }
  }
  writeFileSync(file, text);
}
