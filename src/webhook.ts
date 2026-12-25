// Is this request really from Sim Hours? A public endpoint gets every call
// signed (Standard Webhooks: HMAC-SHA256 over "id.timestamp.body" with the
// endpoint's whsec_ secret). Our live endpoint uses the relay, where nothing is
// signed and nobody can reach us; this guards the other way of registering.
import { createHmac, timingSafeEqual } from "node:crypto";

type Headers = Record<string, string | string[] | undefined>;
const one = (h: Headers, k: string): string => { const v = h[k]; return Array.isArray(v) ? v[0] ?? "" : v ?? ""; };

/** Null when the signature holds, else the reason it does not. */
export function badSignature(secret: string, headers: Headers, body: string, nowMs = Date.now()): string | null {
  const id = one(headers, "webhook-id"), ts = one(headers, "webhook-timestamp"), given = one(headers, "webhook-signature");
  if (!id || !ts || !given) return "unsigned request";
  // The contract: "Reject timestamps more than 5 minutes off".
  if (!(Math.abs(nowMs / 1000 - Number(ts)) <= 300)) return "timestamp more than 5 minutes off";
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const want = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest();
  for (const part of given.split(" ")) {
    const [version, sig] = part.split(",");
    const got = Buffer.from(sig ?? "", "base64");
    if (version === "v1" && got.length === want.length && timingSafeEqual(got, want)) return null;
  }
  return "signature does not match";
}
