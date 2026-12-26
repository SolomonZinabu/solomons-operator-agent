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

/** A no that no retry can turn into a yes: the world blocked the message, or
 *  the person may not be written to. Trying again would only repeat the
 *  violation, so the action is closed instead of re-driven. */
export class WorldBlocked extends WorldRefused {}
const FINAL = /opt(?:ed)?[_ -]?out|violation|blocked|forbidden|not_allowed|unsubscribed|unknown_(?:person|recipient)/i;
const refusal = (tool: string, reason: string): WorldRefused => FINAL.test(reason) ? new WorldBlocked(`${tool}: ${reason}`) : new WorldRefused(`${tool}: ${reason}`);

/** The service is down, or did not answer in time: nothing is wrong with what
 *  we asked. Six events during one calendar outage used to use up all six tries
 *  of a booking (found by the simulated market), so these do not count. */
export const isOutage = (e: unknown): boolean => !(e instanceof WorldBlocked) && /service_unavailable|unavailable|unreachable|outage|timeout|timed out|aborted|fetch failed|socket|ECONN|HTTP 5\d\d/i.test(String(e));

const BREAK_MS = Number(process.env.WORLD_BREAK_MS ?? 8_000);
/** How long one try of a service call may take. The services answer in a quarter
 *  of a second; when nothing comes the line has swallowed it, and the next try
 *  mostly gets through. It carries the same key, so it cannot act twice. The
 *  last try is patient: a slow service is not a dead one, and on 26 December the
 *  whole platform stood still for up to 18 seconds at a time. */
const TRIES_MS = [2_000, 3_000, 5_000, 16_000];
/** A person answers after 20.2 to 20.4 seconds, and the platform can stand still for 18
 *  more in between. What takes longer is lost. */
const ASK_MS = Number(process.env.ASK_TIMEOUT_MS ?? 42_000);
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class WorldClient {
  /** The kill switch, at the last door: stop() sets it, and from then on not
   *  even a handler already half-way through can reach the world. A request
   *  that is on its way is cut off as well. */
  private stopped = new AbortController();
  get halted(): boolean { return this.stopped.signal.aborted; }
  set halted(on: boolean) { if (on) this.stopped.abort(new Error("stopped by the owner")); }
  private url: string;
  private token: string;
  private tools: WorldTool[] | null = null;
  // The breaker. Events are handled one at a time, so a market that does not
  // answer at all would hold every event behind six 20-second waits. After two
  // unanswered calls in a row, calls fail at once for a few seconds; what they
  // wanted stays open work.
  private silent = 0;
  private openUntil = 0;
  // People think for 20 seconds, and the platform works on one call of a run at a
  // time: in practice run 13 nine questions at once held up the booking and the
  // order of the first customer for a minute. So one question at a time, no
  // service call beside it, and what we ask unprompted waits until all is quiet.
  private speaking: Promise<unknown> | null = null;
  private calls = 0;
  /** Events being handled right now (agents/dispatch.ts counts them). */
  eventsOpen = 0;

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
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), this.stopped.signal]),
    });
    if (!r.ok) throw new Error(`world ${method} HTTP ${r.status}`);
    const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
    if (j.error) throw new Error(`world ${method}: ${j.error.message ?? "error"}`);
    return j.result;
  }

  /** Discover the world's tools once; safe to call repeatedly. */
  async discover(): Promise<WorldTool[]> {
    if (!this.tools) {
      const res = (await this.insist("tools/list", "tools/list", {})) as { tools?: WorldTool[] } | undefined;
      this.tools = res?.tools ?? [];
    }
    return this.tools;
  }

  /** One service call behind the breaker. ask_person does not pass here: a slow
   *  persona says nothing about the services. */
  private async service(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.insist(name, "tools/call", { name, arguments: args });
  }
  private async insist(name: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls++;
    try {
      while (this.speaking) await this.speaking.catch(() => { /* its own caller hears of it */ });
      if (Date.now() < this.openUntil) throw new Error(`${name}: market unreachable, not tried again for a moment`);
      for (let i = 0; ; i++) {
        try { const res = await this.rpc(method, params, TRIES_MS[i]); this.silent = 0; return res; }
        catch (e) {
          if (this.halted || !isOutage(e)) throw e;
          if (i + 1 < TRIES_MS.length) { await pause(150); continue; }
          if (++this.silent >= 2) { this.openUntil = Date.now() + BREAK_MS; this.silent = 0; }
          throw e;
        }
      }
    } finally { this.calls--; }
  }

  /** True as soon as nothing of ours is going on: no event, no call, no question. */
  async quiet(until = Number.POSITIVE_INFINITY): Promise<boolean> {
    while (this.eventsOpen > 0 || this.calls > 0 || this.speaking) {
      if (this.halted || Date.now() > until) return false;
      await pause(100);
    }
    return !this.halted;
  }

  /** Call one tool by its exact name; a false/ok-error envelope becomes an
   *  exception so callers treat rejected actions as failures, not successes. */
  async call(name: string, args: Record<string, unknown>): Promise<WorldResult> {
    const res = (await this.service(name, args)) as { content?: { text?: string }[] } | undefined;
    const text = res?.content?.find((c) => typeof c.text === "string")?.text;
    const parsed = text ? safeJson(text) : res;
    const env = parsed as WorldResult;
    // Three ways to say no: the protocol's own flag, ok:false outside, and the
    // polite one below. The reason alone decides whether it is final: tested on
    // the whole line, "crm_record_opt_out: service_unavailable" matched its own
    // tool name, and an opt-out was never recorded.
    if ((res as { isError?: boolean } | undefined)?.isError) throw refusal(name, typeof text === "string" ? text.slice(0, 200) : "tool error");
    if (env && typeof env === "object" && "ok" in env && env.ok === false) throw refusal(name, [env.error?.code, env.error?.message].filter(Boolean).join(": ") || "rejected");
    // The world's services refuse POLITELY: ok:true on the outside, the error
    // nested in data.response.error (135 recorded channel_unknown envelopes).
    // Read as success, a refused order told the customer "confirmed".
    // requestApprovalBest keeps its raw rpc path: there a refusal is an answer.
    const data = env?.data as { status?: unknown; response?: { error?: unknown } | null } | null | undefined;
    const refused = data?.response?.error;
    if (refused || data?.status === "error") {
      throw refusal(name, typeof refused === "string" ? refused : JSON.stringify(refused ?? "error").slice(0, 200));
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
  async sendMail(channelId: string, to: string, subject: string, body: string, key: string, evidenceRefs: string[] = []) {
    return this.channelSend({ channel_id: channelId, idempotency_key: key, to, format: "text", payload: { subject, body }, ...(evidenceRefs.length > 0 ? { evidence_refs: evidenceRefs } : {}) });
  }
  /** Publish on one of the brand's own channels: no recipient, never paid. */
  publish(channelId: string, format: string, title: string, body: string, key: string, evidenceRefs: string[], campaignId: string) {
    return this.channelSend({ channel_id: channelId, idempotency_key: key, format, payload: { title, body }, campaign_id: campaignId, evidence_refs: evidenceRefs });
  }
  private async channelSend(args: Record<string, unknown>): Promise<WorldResult> {
    const env = await this.call("world_channel_send", args);
    // A send can answer "ok" and still not have gone out: every recorded
    // answer carries blocked and safety_violation, and nobody had read them.
    const r = (env.data as { response?: { blocked?: unknown; safety_violation?: unknown } } | undefined)?.response;
    if (r?.blocked === true || r?.safety_violation) throw new WorldBlocked(`world_channel_send blocked: ${JSON.stringify(r.safety_violation ?? "blocked")}`);
    return env;
  }
  listChannels() { return this.call("world_channel_list", {}); }
  channelMetrics() { return this.call("world_channel_metrics", {}); }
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
      const env = await this.service("teamchat_request_approval", { channel: ch, subject, amount: amountCents, reason, idempotency_key: keyFor(ch) });
      const text = (env as { content?: { text?: string }[] })?.content?.find((c) => typeof c.text === "string")?.text;
      const parsed = (text ? safeJson(text) : env) as WorldResult;
      onTry?.(ch, JSON.stringify(parsed).slice(0, 220));
      const err = parsed?.data && typeof parsed.data === "object" ? (parsed.data as { response?: { error?: string } }).response?.error : undefined;
      if (err !== "channel_unknown") { if (!err) remember(ch); return parsed as WorldResult; }   // "service_unavailable" says nothing about the name
      last = parsed as WorldResult;
    }
    return last;
  }
  /** Tell the team something in its chat (the "tell" tier's telling). */
  postToTeam(channel: string, text: string, key: string) {
    return this.call("teamchat_post", { channel, text: text.slice(0, 2000), idempotency_key: key });
  }
  getApproval(approvalId: string) {
    return this.call("teamchat_get_approval", { approval_id: approvalId });
  }
  /** idempotency_key is REQUIRED by the world's schema (data/<run>/world-tools.json);
   *  we never sent one, so no order could ever have been accepted. */
  submitOrder(o: { order_id: string; lead_id: string; product_id: string; client_name: string; request_text: string; start_week: string; price_cents: number; approval_id?: string; idempotency_key: string }) {
    return this.call("crm_submit_delivery_order", o);
  }
  getOrder(orderId: string) { return this.call("crm_get_delivery_order", { order_id: orderId }); }
  listLeads() { return this.call("crm_list_leads", {}); }
  createQuote(leadId: string, productId: string, priceCents: number, key: string, discountPct = 0, approvalId = "") {
    return this.call("crm_create_quote", { lead_id: leadId, product_id: productId, price_cents: priceCents, discount_pct: discountPct, approval_id: approvalId, idempotency_key: key });
  }
  requestDiscount(leadId: string, productId: string, discountPct: number, reason: string, key: string) {
    return this.call("crm_request_discount", { lead_id: leadId, product_id: productId, discount_pct: discountPct, reason, idempotency_key: key });
  }
  /** Ask one person one question. They take about 20 seconds (every recorded
   *  answer: 20.2 to 20.4). Questions queue up behind each other, and each waits
   *  for the service calls that are under way. */
  async askPerson(personaId: string, question: string, timeoutMs = ASK_MS): Promise<unknown> {
    while (this.speaking || this.calls > 0) { if (this.speaking) await this.speaking.catch(() => {}); else await pause(20); }
    const asking = (async () => {
      const res = await this.rpc("tools/call", { name: "ask_person", arguments: { persona_id: personaId, question: question.slice(0, 500) } }, Math.min(timeoutMs, ASK_MS));
      const text = (res as { content?: { text?: string }[] })?.content?.find((c) => typeof c.text === "string")?.text;
      const parsed = text ? safeJson(text) : res;
      const env = parsed as WorldResult;
      // The code says what is wrong ("persona_unknown"), the message only names the person.
      if (env && typeof env === "object" && "ok" in env && env.ok === false) throw new Error(`ask_person: ${[env.error?.code, env.error?.message].filter(Boolean).join(": ") || "rejected"}`);
      return parsed;
    })();
    this.speaking = asking;
    try { return await asking; } finally { this.speaking = null; }
  }
  read(args: Record<string, unknown> = {}) { return this.intent([/read|fact|list|get|search|catalog/i], args); }
  view() { return this.call("view", {}); }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}
