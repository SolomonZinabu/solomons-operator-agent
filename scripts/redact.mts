// Token scrub for everything that leaves this machine. A run's operator_token
// is a bearer key to its world; it belongs in the live store (a restarted
// process reattaches with it) and nowhere else.
const TOKEN = /swanrun\.v\d+\.[A-Za-z0-9_.-]+/g;

/** Redact by field name AND by token shape, so a token quoted elsewhere goes too. */
export function redactTokens(text: string): string {
  return text.replace(/("operator_token"\s*:\s*")[^"]*"/g, '$1[redacted]"').replace(TOKEN, "[redacted]");
}

/** True unless every token in the text is provably expired: its own payload
 *  carries exp, and one we cannot read counts as live (never break a run). */
export function hasLiveToken(text: string, now = Date.now()): boolean {
  const tokens = [...text.matchAll(/"operator_token"\s*:\s*"([^"]*)"/g)].map((m) => m[1] ?? "").concat(text.match(TOKEN) ?? []);
  return tokens.filter((t) => t && t !== "[redacted]").some((t) => {
    try {
      const { exp } = JSON.parse(Buffer.from(t.split(".")[3] ?? "", "base64url").toString("utf8")) as { exp?: unknown };
      return typeof exp !== "number" || exp * 1000 > now;
    } catch { return true; }
  });
}
