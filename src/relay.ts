// The relay loop, ported from the Week 2 harness where it survived the 19 Dec
// storm. Sim Hours calls us through its relay MCP server (no public URL): we
// long-poll endpoint_inbox_next -> endpoint_inbox_ack -> handle -> endpoint_reply.
// Two hard-won behaviors are kept from Week 2:
//  - a poll watchdog: a wedged long-poll silently drops every later item, so a
//    poll that overruns its window is given up, and after three of them the
//    session as well;
//  - reply retries that follow the CURRENT connection: a reconnect under an
//    in-flight handler must not lose a finished answer (it cost dozens of
//    timed-out items in the 19 Dec storm before this fix).
//
// And one from practice run 13, on a line that swallowed every third request:
// wait seconds, not a minute, for an answer that normally takes a second, and
// give up as little as possible at once. A lost poll costs one request; a new
// session costs three.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type RelayItem = { message_id?: string; kind?: string; [k: string]: unknown };
type Limits = { connectMs: number; callMs: number; pollExtraMs: number; pollWaitS: number };
/** A connect takes about a second, a small call a quarter, an empty poll its
 *  waiting time and a little more. */
const LIMITS: Limits = { connectMs: 4_500, callMs: 2_500, pollExtraMs: 2_500, pollWaitS: 3 };
/** How long a poll we no longer wait for may still bring its answer. On the line
 *  of 26 December one connection in eight hung for 15 seconds and then went on. */
const LATE_MS = 100_000;
export type RelayDeps = {
  relayUrl: string;
  relayKey: string;
  name: string;
  version: string;
  log: (e: { kind: string; msg: string; error?: string; [k: string]: unknown }) => void;
  signal?: AbortSignal;                                   // ends the loop (tests); the live worker runs until it is stopped
  limits?: Partial<Limits>;                               // shorter in tests
};
export interface RelayHandlers {
  onItem(item: RelayItem): Promise<{ output?: unknown; error?: unknown }>;
}

function textContent(result: unknown): unknown {
  const r = result as { content?: Array<{ type?: string; text?: string }> };
  const text = r?.content?.find((c) => c.type === "text")?.text;
  if (text === undefined) return result;
  try { return JSON.parse(text); } catch { return text; }
}

/** The item in a poll's answer, or null. The inbox wraps the payload:
 *  {"item": {...}}, or {"item": null} when there is nothing. */
export function itemIn(parsed: unknown): RelayItem | null {
  if (!parsed || typeof parsed !== "object") return null;
  const outer = parsed as RelayItem & { item?: unknown; empty?: boolean };
  const item = outer.item && typeof outer.item === "object" ? outer.item as RelayItem : outer;
  if (outer.item === null || outer.empty === true) return null;
  return item.message_id === undefined && item.kind === undefined ? null : item;
}

let currentClient: Client | null = null;
// Finished answers wait for the next connection, not for a clock. In practice
// run 13 the line dropped every few seconds; answers that were retried after 15
// and 30 seconds kept missing the moments in which it worked, and two were lost.
let connections = 0;
const waiting = new Set<() => void>();
function connectedAs(c: Client): void { currentClient = c; connections++; for (const go of [...waiting]) go(); waiting.clear(); }
/** A connection newer than number `seen`, or `ms` later, whichever is first. */
function nextConnection(seen: number, ms: number): Promise<void> {
  if (connections > seen && currentClient) return Promise.resolve();
  return new Promise((r) => { const go = (): void => { clearTimeout(t); waiting.delete(go); r(); }; const t = setTimeout(go, ms); waiting.add(go); });
}
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** The promise, or an error after `ms`. What it was waiting for goes on unheard. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => { /* reported by the race, or too late to matter */ });
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} after ${ms}ms`)), ms); })]).finally(() => clearTimeout(timer));
}

/** Connect, with a second try beside the first when that one takes long: the SDK
 *  would wait 60 seconds for an answer that got lost, and two events of practice
 *  run 13 expired unseen meanwhile. Whichever is first wins, the other is closed. */
async function connectRelay(d: RelayDeps): Promise<Client> {
  const limit = d.limits?.connectMs ?? LIMITS.connectMs;
  const opened: Client[] = [];
  let won: Client | undefined;
  const attempt = async (after: number): Promise<Client> => {
    if (after > 0) await pause(after);
    if (won) throw new Error("not needed any more");
    const client = new Client({ name: d.name, version: d.version }, { capabilities: {} });
    opened.push(client);
    const transport = new StreamableHTTPClientTransport(new URL(d.relayUrl), { requestInit: { headers: { Authorization: `Bearer ${d.relayKey}` } } });
    await within(client.connect(transport, { timeout: limit }), limit, "no connection");
    return client;
  };
  try { won = await Promise.any([attempt(0), attempt(limit / 3)]); return won; }
  catch (e) { throw (e as AggregateError).errors?.[0] ?? e; }
  finally { for (const c of opened) if (c !== won) void c.close().catch(() => { /* it never opened */ }); }
}

/** Answer an inbox item, on whichever connection works first, until its deadline
 *  has passed. Auth failures and gone messages are terminal: the run has ended
 *  and retrying cannot help. A health item's deadline is 5 s, so the first tries
 *  come fast. */
async function replyWithRetry(d: RelayDeps, item: RelayItem, reply: { output?: unknown; error?: unknown }): Promise<void> {
  const messageId = item.message_id;
  const deadline = Date.parse(String(item.deadline ?? ""));
  const until = Math.max(Number.isNaN(deadline) ? Date.now() + 90_000 : deadline, Date.now()) + 15_000;   // their clock is not ours
  for (let attempt = 1; Date.now() < until && !d.signal?.aborted; attempt++) {
    const c = currentClient, seen = connections;
    if (c) {
      try {
        const res = await c.callTool({ name: "endpoint_reply", arguments: { message_id: messageId, ...reply } }, undefined, { timeout: d.limits?.callMs ?? LIMITS.callMs });
        if ((res as { isError?: boolean }).isError) throw new Error(`endpoint_reply: ${JSON.stringify(textContent(res)).slice(0, 200)}`);
        d.log({ kind: "relay_reply", msg: "replied", messageId, reply: JSON.stringify(reply).slice(0, 300) });
        return;
      } catch (e) {
        const msg = String(e);
        // "Session not found" is about our connection, not about the message: the
        // next connection can still deliver the answer.
        if (!/session/i.test(msg) && /401|403|unauthorized|invalid.*key|unknown message|not found|expired/i.test(msg)) {
          d.log({ kind: "error", msg: "reply terminal (run closed or message gone)", messageId, error: msg.slice(0, 200) });
          return;
        }
        d.log({ kind: "warn", msg: "endpoint_reply failed; retrying on the next connection", messageId, attempt, error: msg.slice(0, 200) });
      }
    }
    await nextConnection(seen, Math.min(100 * 2 ** Math.min(attempt, 5), Math.max(100, until - Date.now())));
  }
  d.log({ kind: "error", msg: "reply given up: its deadline has passed", messageId });
}

// "Given up" means that the loop asks again, not that the answer is unwanted. The
// relay hands an item out once. A poll that hung on its way and arrived 15 seconds
// later took the item with it, and its answer was thrown away: that is how practice
// run 13 can have lost two events. So whatever still comes back is handled, and a
// session is closed only when its open polls are done.
const openPolls = new WeakMap<Client, Set<Promise<unknown>>>();
function pollOf(c: Client, wait_s: number): Promise<RelayItem | null> {
  const poll = c.callTool({ name: "endpoint_inbox_next", arguments: { wait_s } }, undefined, { timeout: LATE_MS }).then((r) => itemIn(textContent(r)));
  const open = openPolls.get(c) ?? new Set<Promise<unknown>>();
  openPolls.set(c, open.add(poll));
  poll.catch(() => { /* the loop hears of it, or it is too late to matter */ }).finally(() => open.delete(poll));
  return poll;
}

/** Main relay loop. Only a fatal auth error (bad key) or the caller's signal ends
 *  it. Items are handled concurrently so bursts cannot queue behind one slow
 *  handler. The poll cycle is deliberately short: a health item's deadline is
 *  5 s, so a queued item has to be picked up on the very next poll. */
export async function runRelayLoop(d: RelayDeps, handlers: RelayHandlers): Promise<void> {
  const WAIT_S = d.limits?.pollWaitS ?? LIMITS.pollWaitS, extra = d.limits?.pollExtraMs ?? LIMITS.pollExtraMs;
  // Session rotation: a relay session can go HALF-DEAD — polls keep returning
  // empty 200s while the server has stopped routing items to it, and everything
  // sent into it is lost silently (practice 4 lost all three prospect mails that
  // way). Fresh sessions reliably receive pending items, so none lives longer
  // than this. The new one is opened before the old one is let go.
  const ROTATE_MS = 60_000, MISSES = 3;
  const connect = async (): Promise<Client | null> => {
    try {
      const c = await connectRelay(d);
      connectedAs(c);
      d.log({ kind: "relay", msg: "connected to relay" });
      return c;
    } catch (e) {
      const msg = String(e);
      if (/401|403|unauthorized|invalid.*key/i.test(msg)) {
        d.log({ kind: "error", msg: "relay rejected the key — check SIMHOURS_RELAY_KEY", error: msg.slice(0, 300) });
        throw e;
      }
      d.log({ kind: "warn", msg: "relay connect failed; retrying", error: msg.slice(0, 300) });
      return null;
    }
  };
  const letGo = (c: Client): void => {
    if (currentClient === c) currentClient = null;
    void Promise.allSettled(openPolls.get(c) ?? []).then(() => within(c.close(), 1_000, "still closing")).catch(() => { /* already dead */ });
  };

  let client: Client | null = null, since = 0, misses = 0;
  while (!d.signal?.aborted) {
    if (!client) {
      client = await connect();
      if (!client) { await pause(500); continue; }
      since = Date.now(); misses = 0;
    }
    let item: RelayItem | null = null;
    // After a lost poll a short one: something may be waiting already.
    const asked: Client = client, wait = misses > 0 ? Math.min(1, WAIT_S) : WAIT_S, poll = pollOf(asked, wait), sent = Date.now();
    try {
      item = await within(poll, wait * 1000 + extra, "poll given up");
      misses = 0;
    } catch (e) {
      const lost = /poll given up/.test(String(e));
      if (lost) {
        const after = (): string => `after ${((Date.now() - sent) / 1000).toFixed(1)} s`;
        void poll.then((late) => {
          d.log({ kind: late ? "warn" : "relay", msg: `a late answer came ${after()}, ${late ? "with an item" : "empty"}`, ...(late ? { messageId: late.message_id } : {}) });
          if (late) take(d, currentClient ?? asked, late, handlers);
        }, (why: unknown) => d.log({ kind: "relay", msg: `a poll never got its answer, given up for good ${after()}`, error: String(why).slice(0, 160) }));
      }
      if (lost && ++misses < MISSES) { d.log({ kind: "warn", msg: "a poll got no answer; asking again", error: String(e).slice(0, 200) }); continue; }
      // The relay closes the session after a delivered item, so this drop is
      // routine, and items in flight carry deadlines as short as 5 s.
      d.log({ kind: "warn", msg: "relay loop dropped; reconnecting", error: String(e).slice(0, 300) });
      letGo(client);
      client = null;
      if (!lost) await pause(300);
      continue;
    }
    // Rotate only on an EMPTY poll: an item that arrived on the poll crossing the
    // 60 seconds used to be thrown away unread and unacknowledged.
    if (!item) {
      if (Date.now() - since > ROTATE_MS) {
        const old: Client = client, next = await connect();
        if (next) { client = next; since = Date.now(); letGo(old); d.log({ kind: "relay", msg: "session rotated after 60s (half-dead sessions lose items silently)" }); }
        else since += 15_000;                                    // the old one still answers: keep it, try again soon
      }
      continue;
    }
    take(d, client, item, handlers);
  }
  if (client) { currentClient = null; await within(client.close(), 1_000, "still closing").catch(() => { /* already dead */ }); }
}

/** Acknowledge an item, handle it, answer it — beside the polling. */
function take(d: RelayDeps, client: Client, item: RelayItem, handlers: RelayHandlers): void {
  const messageId = item.message_id;
  d.log({ kind: "relay_item", msg: "inbox item", item });
  // The ack goes out beside the work. A lost ack must not cost us the item, and a
  // HANGING one must not hold up the next poll: it blocked everything, the kill
  // switch included. Handling an item twice is harmless.
  const acked: Promise<unknown> = messageId
    ? client.callTool({ name: "endpoint_inbox_ack", arguments: { message_id: messageId } }, undefined, { timeout: d.limits?.callMs ?? LIMITS.callMs })
        .catch((e: unknown) => d.log({ kind: "warn", msg: "ack failed; the item is handled anyway", messageId, error: String(e).slice(0, 200) }))
    : Promise.resolve();
  // The handler runs detached; its reply retries against the CURRENT connection
  // so a mid-handler reconnect never drops a finished answer.
  void (async () => {
    let reply: { output?: unknown; error?: unknown };
    try {
      reply = await handlers.onItem(item);
    } catch (e) {
      d.log({ kind: "error", msg: "handler threw", messageId, error: String(e).slice(0, 500) });
      reply = { error: { message: String(e).slice(0, 500) } };
    }
    await Promise.race([acked, pause(1500)]);                    // ack first, when it is quick
    await replyWithRetry(d, item, reply);
  })();
}
