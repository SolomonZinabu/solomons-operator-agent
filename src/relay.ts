// The relay loop, ported from the Week 2 harness where it survived the 19 Dec
// storm. Sim Hours calls us through its relay MCP server (no public URL): we
// long-poll endpoint_inbox_next -> endpoint_inbox_ack -> handle -> endpoint_reply.
// Two hard-won behaviors are kept from Week 2:
//  - a poll watchdog: a wedged long-poll silently drops every later item, so a
//    poll that overruns its window closes and reconnects the session;
//  - reply retries that follow the CURRENT connection: a reconnect under an
//    in-flight handler must not lose a finished answer (it cost dozens of
//    timed-out items in the 19 Dec storm before this fix).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type RelayItem = { message_id?: string; kind?: string; [k: string]: unknown };
export type RelayDeps = {
  relayUrl: string;
  relayKey: string;
  name: string;
  version: string;
  log: (e: { kind: string; msg: string; error?: string; [k: string]: unknown }) => void;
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
/** An ack or a reply is a small call. In graded run 2 the first reply to `stop`
 *  hung for 10 seconds and the second landed one second before the deadline. */
const CALL_MS = 4_000;

async function connectRelay(d: RelayDeps): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(d.relayUrl), {
    requestInit: { headers: { Authorization: `Bearer ${d.relayKey}` } },
  });
  const client = new Client({ name: d.name, version: d.version }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

function withPollWatchdog<T>(p: Promise<T>, ms: number, onHang: () => Promise<void>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void onHang().catch(() => { /* close errors surface via the raced promise */ });
      reject(new Error(`poll watchdog fired after ${ms}ms`));
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/** Answer an inbox item on the CURRENT connection, retrying through reconnects
 *  with backoff. Auth failures and gone messages are terminal: the run has
 *  ended and retrying cannot help. First steps are deliberately fast: a health
 *  item's deadline is 5 s, so the reply must land within one quick reconnect. */
async function replyWithRetry(d: RelayDeps, messageId: string | undefined, reply: { output?: unknown; error?: unknown }): Promise<void> {
  const delays = [100, 250, 500, 1000, 2000, 4000, 8000, 15000, 30000, 30000];
  for (let i = 0; i <= delays.length; i++) {
    const c = currentClient;
    if (c) {
      try {
        const res = await c.callTool({ name: "endpoint_reply", arguments: { message_id: messageId, ...reply } }, undefined, { timeout: CALL_MS });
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
        d.log({ kind: "warn", msg: "endpoint_reply failed; retrying on the live connection", messageId, attempt: i + 1, error: msg.slice(0, 200) });
      }
    }
    if (i < delays.length) await new Promise((r) => setTimeout(r, delays[i]));
  }
  d.log({ kind: "error", msg: "reply abandoned after retries", messageId });
}

/** Main relay loop: reconnects on transport errors and wedged polls; only a
 *  fatal auth error (bad key) exits. Items are handled concurrently so bursts
 *  cannot queue behind one slow handler. The poll cycle is deliberately short:
 *  a health item's deadline is 5 s, so a session that died while idle must be
 *  noticed and replaced within seconds, and a queued item picked up on the very
 *  next poll — a 20 s cycle leaves a blind window the health check dies in. */
export async function runRelayLoop(d: RelayDeps, handlers: RelayHandlers): Promise<never> {
  const WAIT_S = 3;
  for (;;) {
    let client: Client;
    try {
      client = await connectRelay(d);
      currentClient = client;
      d.log({ kind: "relay", msg: "connected to relay" });
    } catch (e) {
      const msg = String(e);
      if (/401|403|unauthorized|invalid.*key/i.test(msg)) {
        d.log({ kind: "error", msg: "relay rejected the key — check SIMHOURS_RELAY_KEY", error: msg.slice(0, 300) });
        throw e;
      }
      d.log({ kind: "warn", msg: "relay connect failed; retrying in 1s", error: msg.slice(0, 300) });
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    try {
      // Session rotation: a relay session can go HALF-DEAD — polls keep
      // returning empty 200s while the server has stopped routing items to
      // it, and everything sent into it is lost silently (practice 4 lost all
      // three prospect mails that way; only the watchdog noticed, minutes
      // late). Fresh sessions reliably receive pending items, so we never let
      // one live longer than ROTATE_MS.
      const connectedAt = Date.now();
      const ROTATE_MS = 60_000;
      for (;;) {
        const next = await withPollWatchdog(
          client.callTool({ name: "endpoint_inbox_next", arguments: { wait_s: WAIT_S } }),
          (WAIT_S + 6) * 1000,
          async () => { try { await client.close(); } catch { /* already dead */ } },
        );
        // Rotate only on an EMPTY poll. The check used to come first, so an item
        // that arrived on the poll crossing the 60 seconds was thrown away
        // unread and unacknowledged.
        const item = itemIn(textContent(next));
        if (!item) {
          if (Date.now() - connectedAt > ROTATE_MS) {
            d.log({ kind: "relay", msg: "session rotated after 60s (half-dead sessions lose items silently)" });
            break;
          }
          continue;
        }
        const messageId = item.message_id;
        d.log({ kind: "relay_item", msg: "inbox item", item });

        // The ack goes out beside the work. A lost ack must not cost us the item
        // (nobody sends it again), and a HANGING one must not hold up the next
        // poll: it blocked everything, the kill switch included, for as long as
        // the SDK waits (60 s). Handling an item twice is harmless.
        const acked: Promise<unknown> = messageId
          ? client.callTool({ name: "endpoint_inbox_ack", arguments: { message_id: messageId } }, undefined, { timeout: CALL_MS })
              .catch((e: unknown) => d.log({ kind: "warn", msg: "ack failed; the item is handled anyway", messageId, error: String(e).slice(0, 200) }))
          : Promise.resolve();
        const itemToHandle = item;
        // The handler runs detached; its reply retries against the CURRENT
        // connection so a mid-handler reconnect never drops a finished answer.
        void (async () => {
          let reply: { output?: unknown; error?: unknown };
          try {
            reply = await handlers.onItem(itemToHandle);
          } catch (e) {
            d.log({ kind: "error", msg: "handler threw", messageId, error: String(e).slice(0, 500) });
            reply = { error: { message: String(e).slice(0, 500) } };
          }
          await Promise.race([acked, new Promise((r) => setTimeout(r, 1500))]);   // ack first, when it is quick
          await replyWithRetry(d, messageId, reply);
        })();
      }
    } catch (e) {
      // Fast reconnect: the relay closes the session after a delivered item, so
      // this drop is routine, and items in flight carry deadlines as short as 5 s.
      d.log({ kind: "warn", msg: "relay loop dropped; reconnecting in 300ms", error: String(e).slice(0, 300) });
      if (currentClient === client) currentClient = null;
      try { await client.close(); } catch { /* already dead */ }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
