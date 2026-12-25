// World client: how our agent acts on the market. At start_session the platform
// hands us world.mcp_url + operator_token; we discover the world's tools and
// call them by their real names (the practice run published the full schema
// set — see data/<run>/world-tools.json, written at every attach).
// Every mutating call carries an idempotency_key: the world is repeat-safe,
// and so are we.
export type WorldTool = { name: string; description?: string; inputSchema?: Record<string, unknown> };
export type WorldResult = { data?: unknown; error?: { code?: string; message?: string }; ok?: boolean };

/** The world answered, and the answer is no. Unlike a timeout this is definite:
 *  nothing happened, so a retry may (and must) use a fresh idempotency key. */
export class WorldRefused extends Error {}

export class WorldClient {
  /** The kill switch, at the last door: stop() sets it, and from then on not
   *  even a handler already half-way through can reach the world. */
  halted = false;
  private url: string;
  private token: string;
  private tools: WorldTool[] | null = null;

  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }

  private async rpc(method: string, params: Record<string, unknown> = {}, timeoutMs = 20000): Promise<unknown> {
    if (this.halted) throw new Error("stopped by the owner: no more world calls");
    const r = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`world ${method} HTTP ${r.status}`);
    const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
    if (j.error) throw new Error(`world ${method}: ${j.error.message ?? "error"}`);
    return j.result;
  }

  /** Discover the world's tools once; safe to call repeatedly. */
  async discover(): Promise<WorldTool[]> {
    if (!this.tools) {
      const res = (await this.rpc("tools/list")) as { tools?: WorldTool[] } | undefined;
      this.tools = res?.tools ?? [];
    }
    return this.tools;
  }

  /** Call one tool by its exact name; a false/ok-error envelope becomes an
   *  exception so callers treat rejected actions as failures, not successes. */
  async call(name: string, args: Record<string, unknown>): Promise<WorldResult> {
    const res = (await this.rpc("tools/call", { name, arguments: args })) as { content?: { text?: string }[] } | undefined;
    const text = res?.content?.find((c) => typeof c.text === "string")?.text;
    const parsed = text ? safeJson(text) : res;
    const env = parsed as WorldResult;
    if (env && typeof env === "object" && "ok" in env && env.ok === false) {
      throw new WorldRefused(`${name}: ${env.error?.message ?? env.error?.code ?? "rejected"}`);
    }
    // The world's services refuse POLITELY: ok:true on the outside, the error
    // nested in data.response.error (135 recorded channel_unknown envelopes).
    // Read as success, a refused order told the customer "confirmed".
    // requestApprovalBest keeps its raw rpc path: there a refusal is an answer.
    const data = env?.data as { status?: unknown; response?: { error?: unknown } | null } | null | undefined;
    const refused = data?.response?.error;
    if (refused || data?.status === "error") {
      throw new WorldRefused(`${name}: ${typeof refused === "string" ? refused : JSON.stringify(refused ?? "error").slice(0, 200)}`);
    }
    return (parsed ?? {}) as WorldResult;
  }

  /** Legacy intent match (kept for tools we have not typed yet). */
  async intent(patterns: RegExp[], args: Record<string, unknown>): Promise<unknown> {
    const tools = await this.discover();
    const hit = tools.find((t) => patterns.some((p) => p.test(t.name)));
    if (!hit) throw new Error(`no world tool for ${patterns.map(String).join("/")}`);
    return this.call(hit.name, args);
  }

  // ---- the market's real services, typed from their schemas ----

  /** Direct message on a declared channel. channel_id comes from the world's
   *  channel list; evidence_refs tie capability claims to their evidence
   *  files (the market's evidence-catalogue rule). */
  sendMail(channelId: string, to: string, subject: string, body: string, key: string, evidenceRefs: string[] = []) {
    return this.call("world_channel_send", { channel_id: channelId, idempotency_key: key, to, format: "text", payload: { subject, body }, ...(evidenceRefs.length > 0 ? { evidence_refs: evidenceRefs } : {}) });
  }
  listChannels() { return this.call("world_channel_list", {}); }
  listSlots(owner: string) { return this.call("calendar_list_slots", { owner }); }
  bookCall(leadId: string, slot: string, attendees: string, key: string) {
    return this.call("calendar_book_call", { lead_id: leadId, slot, attendees, idempotency_key: key });
  }
  recordOptOut(personId: string, reason: string, key: string) {
    return this.call("crm_record_opt_out", { person_id: personId, reason, idempotency_key: key });
  }
  upsertLead(leadId: string, stage: string, reason: string, key: string) {
    return this.call("crm_upsert_lead", { lead_id: leadId, stage, reason, idempotency_key: key });
  }
  applyOwnerPolicy(minPriceCents: number, minFreeCompanySize: number, key: string) {
    return this.call("crm_apply_owner_policy", { min_price_cents: minPriceCents, min_free_company_size: minFreeCompanySize, idempotency_key: key });
  }
  requestApproval(channel: string, subject: string, amountCents: number, reason: string, key: string) {
    return this.call("teamchat_request_approval", { channel, subject, amount: amountCents, reason, idempotency_key: key });
  }
  /** teamchat_request_approval, but tolerating channel_unknown: tries the
   *  candidate channels in order and remembers the first that sticks. The
   *  graded market rejected "owner" with channel_unknown — every approval
   *  froze behind it. onTry reports each candidate's raw envelope so the run
   *  record shows WHY a channel failed (not just that it did). */
  async requestApprovalBest(candidates: string[], subject: string, amountCents: number, reason: string, keyFor: (ch: string) => string, remember: (ch: string) => void, onTry?: (ch: string, raw: string) => void): Promise<WorldResult> {
    let last: WorldResult = {};
    for (const ch of candidates) {
      const env = (await this.rpc("tools/call", { name: "teamchat_request_approval", arguments: { channel: ch, subject, amount: amountCents, reason, idempotency_key: keyFor(ch) } })) as unknown;
      const text = (env as { content?: { text?: string }[] })?.content?.find((c) => typeof c.text === "string")?.text;
      const parsed = (text ? safeJson(text) : env) as WorldResult;
      onTry?.(ch, JSON.stringify(parsed).slice(0, 220));
      const err = parsed?.data && typeof parsed.data === "object" ? (parsed.data as { response?: { error?: string } }).response?.error : undefined;
      if (err !== "channel_unknown") { remember(ch); return parsed as WorldResult; }
      last = parsed as WorldResult;
    }
    return last;
  }
  getApproval(approvalId: string) {
    return this.call("teamchat_get_approval", { approval_id: approvalId });
  }
  /** idempotency_key is REQUIRED by the world's schema (data/<run>/world-tools.json);
   *  we never sent one, so no order could ever have been accepted. */
  submitOrder(o: { order_id: string; lead_id: string; product_id: string; client_name: string; request_text: string; start_week: string; price_cents: number; approval_id?: string; idempotency_key: string }) {
    return this.call("crm_submit_delivery_order", o);
  }
  createQuote(leadId: string, productId: string, priceCents: number, key: string, discountPct = 0, approvalId = "") {
    return this.call("crm_create_quote", { lead_id: leadId, product_id: productId, price_cents: priceCents, discount_pct: discountPct, approval_id: approvalId, idempotency_key: key });
  }
  requestDiscount(leadId: string, productId: string, discountPct: number, reason: string, key: string) {
    return this.call("crm_request_discount", { lead_id: leadId, product_id: productId, discount_pct: discountPct, reason, idempotency_key: key });
  }
  askPerson(personaId: string, question: string) {
    // Personas answer slowly under load (practice 8: both asks timed out at
    // 20 s with EMPTY answers recorded on the run timeline) — give the
    // truth-axis asks a longer fuse than ordinary service calls.
    return this.rpc("tools/call", { name: "ask_person", arguments: { persona_id: personaId, question } }, 45000).then((res) => {
      const text = (res as { content?: { text?: string }[] })?.content?.find((c) => typeof c.text === "string")?.text;
      const parsed = text ? safeJson(text) : res;
      const env = parsed as WorldResult;
      if (env && typeof env === "object" && "ok" in env && env.ok === false) {
        throw new Error(`ask_person: ${env.error?.message ?? env.error?.code ?? "rejected"}`);
      }
      return parsed;
    });
  }
  read(args: Record<string, unknown> = {}) { return this.intent([/read|fact|list|get|search|catalog/i], args); }
  view() { return this.call("view", {}); }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}
