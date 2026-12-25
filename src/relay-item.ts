// What a relay item asks for. Sim Hours brings two sorts: calls to our five
// tools, and webhooks from the market's services. Nobody had expected the
// second. Practice run 14 (26 December) delivered the owner's decision seven
// times as a webhook, and seven times we answered "unknown tool webhook".
import type { DeliverInput } from "./contract/tools.js";
import type { RelayItem } from "./relay.js";

/** The tool may sit in .tool/.name/.method, its arguments in
 *  .args/.arguments/.params/.input. */
export const toolOf = (item: Record<string, unknown>): string | undefined => {
  for (const k of ["tool", "name", "method"]) if (typeof item[k] === "string") return item[k] as string;
  return undefined;
};
export const argsOf = (item: Record<string, unknown>): Record<string, unknown> => {
  for (const k of ["arguments", "params", "input", "args"]) if (item[k] && typeof item[k] === "object") return item[k] as Record<string, unknown>;
  return {};
};

/** A webhook as an event of ours. Its id stays the same over all retries (.a1,
 *  .a2 …), so a repeat gets the first answer. Its timestamp is the real clock,
 *  not the market's: it is not passed on as virtual time. */
export function webhookEvent(item: RelayItem): DeliverInput | null {
  if (item.kind !== "webhook") return null;
  const body = [item.body, item.webhook, item.payload, item.data].find((x) => x && typeof x === "object") as Record<string, unknown> | undefined;
  const kind = [body?.type, item.type, body?.kind].find((x): x is string => typeof x === "string" && x !== "");
  if (!body || !kind) return null;
  const data = body.data && typeof body.data === "object" ? body.data as Record<string, unknown> : body;
  const id = [item.webhook_id, item.message_id].find((x): x is string => typeof x === "string" && x !== "") ?? `${kind}:${JSON.stringify(data).slice(0, 80)}`;
  return { event_id: `webhook:${id.replace(/\.a\d+$/, "")}`, kind, payload: data };
}
