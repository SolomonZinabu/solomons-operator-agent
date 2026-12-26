// Loaded before the worker in a rehearsal (rehearsal.mts). The worker sees a
// made-up .env, so the real relay key is never read, and it can talk to nothing
// but this machine.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const relay = process.env.REHEARSAL_RELAY;
if (!relay) throw new Error("REHEARSAL_RELAY is missing: not starting, or this would be the real relay");

const read = fs.readFileSync;
fs.readFileSync = function (path, ...rest) {
  if (/(^|[\\/])\.env$/.test(String(path))) return `SIMHOURS_RELAY_URL=${relay}\nSIMHOURS_RELAY_KEY=rehearsal\n`;
  return read.call(this, path, ...rest);
};
syncBuiltinESMExports();

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  if (url.hostname !== "127.0.0.1") throw new Error(`a rehearsal does not call ${url.hostname}`);
  return realFetch(input, init);
};
