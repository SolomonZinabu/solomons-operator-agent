// World client: how our agent acts on the market. At start_session the platform
// hands us world.mcp_url + operator_token; we discover the world's tools and map
// our intents (send, read, order, call) onto whatever names that world uses.
// Discovery-first so Friday's unseen market cannot break us by naming things
// differently.
export class WorldClient {
  private url: string;
  private token: string;
  private tools: { name: string; description?: string }[] | null = null;

  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }

  private async rpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const r = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`world ${method} HTTP ${r.status}`);
    const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
    if (j.error) throw new Error(`world ${method}: ${j.error.message ?? "error"}`);
    return j.result;
  }

  /** Discover the world's tools once; safe to call repeatedly. */
  async discover(): Promise<{ name: string; description?: string }[]> {
    if (!this.tools) {
      const res = (await this.rpc("tools/list")) as { tools?: { name: string; description?: string }[] } | undefined;
      this.tools = res?.tools ?? [];
    }
    return this.tools;
  }

  /** Call the first tool whose name matches the intent patterns. */
  async intent(patterns: RegExp[], args: Record<string, unknown>): Promise<unknown> {
    const tools = await this.discover();
    const hit = tools.find((t) => patterns.some((p) => p.test(t.name)));
    if (!hit) throw new Error(`no world tool for ${patterns.map(String).join("/")}`);
    const res = (await this.rpc("tools/call", { name: hit.name, arguments: args })) as { content?: { text?: string }[] } | undefined;
    const text = res?.content?.find((c) => typeof c.text === "string")?.text;
    return text ? safeJson(text) : res;
  }

  send(to: string, body: string) { return this.intent([/send|mail|message|reply/i], { to, body }); }
  read(args: Record<string, unknown> = {}) { return this.intent([/read|fact|list|get|search|catalog/i], args); }
  order(args: Record<string, unknown>) { return this.intent([/order|submit|pilot/i], args); }
  book(args: Record<string, unknown>) { return this.intent([/call|book|calendar|meeting/i], args); }
  submitApproval(args: Record<string, unknown>) { return this.intent([/approv|decision|queue/i], args); }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}
