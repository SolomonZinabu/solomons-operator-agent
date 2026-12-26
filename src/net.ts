// The line to Sim Hours, measured on 26 December: of 120 new connections 11 hung,
// ten of them for exactly 15.2 seconds, and then worked. Three other sites: 2 of 360.
// A connection that stands is fine. So the worker opens few and keeps them, gives
// up one that hangs after two seconds, and asks again at once. A request whose
// connection never came up was never sent, so asking again cannot do anything twice.
import { Agent, setGlobalDispatcher } from "undici";

const HANGS_MS = 2_000, KEEP_MS = 30_000, TRIES = 4;

/** The connection itself timed out. Any other error may have reached the other side. */
const neverSent = (e: unknown): boolean => (e as { cause?: { code?: string } } | undefined)?.cause?.code === "UND_ERR_CONNECT_TIMEOUT";

/** `plain`, asked again when its connection did not come up. */
export function insisting(plain: typeof fetch): typeof fetch {
  return async (input, init) => {
    for (let i = 1; ; i++) {
      try { return await plain(input, init); }
      catch (e) { if (i >= TRIES || init?.signal?.aborted || !neverSent(e)) throw e; }
    }
  };
}

/** For the live worker: every request of this process, to the relay and to the market. */
export function steadyLine(): void {
  setGlobalDispatcher(new Agent({ connect: { timeout: HANGS_MS }, keepAliveTimeout: KEEP_MS }));
  globalThis.fetch = insisting(globalThis.fetch);
}
