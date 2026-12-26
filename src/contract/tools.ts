// The five tools of operator contract v1 (week3/operator-contract.txt).
// Idempotency is the contract's spine: Sim Hours retries once on timeout with
// the SAME key, so a repeat must return the first answer and act zero times.
// That guarantee is the outbox (fixed keys), not memory.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { loadJson, saveJson } from "../state/file.js";
import { Checkpoints, ThreadState } from "../state/checkpoints.js";
import { Store } from "../state/store.js";
import { Outbox } from "../state/outbox.js";
import { Approvals } from "../state/approvals.js";
import { Traces } from "../state/traces.js";
import { decideTier, loadRules, Rules } from "../policy/tiers.js";
import { WorldClient } from "../world/client.js";
import { fact, virtualMs, type Ctx } from "../agents/context.js";
import { afterwards, handleEvent, type EventHandler } from "../agents/dispatch.js";
import { OWED } from "../agents/executor.js";
import { statedPeople } from "../world/brief.js";
import { readInbound } from "../agents/messages.js";
import { hasUrgentNote } from "../agents/notes.js";
import { orderWaits } from "../agents/heartbeat.js";
import { isOwner } from "../agents/owner.js";
import { isOptOut } from "../agents/understand.js";
import { closeBooks, forecast } from "../agents/planner.js";
import { explore, learnChannels, learnFrom, startOpening, textOf } from "../agents/research.js";

export type SessionInput = {
  run_id: string;
  client_name?: string;
  brief?: unknown;
  goal?: { text?: string; measure?: unknown };
  world?: { mcp_url?: string; operator_token?: string; expires_at?: string };
  virtual_now?: string | number;
  products?: unknown;
  deadline_at?: string;
};
export type DeliverInput = {
  event_id: string;
  kind: "tick" | "mail.received" | "approval.decided" | "owner.changed" | "call.updated" | "delivery.updated" | string;
  virtual_now?: string | number;
  payload?: Record<string, unknown>;
};

type DeliverAnswer = Awaited<ReturnType<typeof handleEvent>>;

export class ContractTools {
  private checkpoints: Checkpoints;
  private store: Store;
  private outbox: Outbox;
  private approvals: Approvals;
  private traces: Traces;
  private dataDir: string;
  private rulesPath: string;
  private rules: Rules;
  private world: WorldClient | null = null;
  // First answers, on disk: a restarted process must still give the first
  // answer to a retry, and must stay stopped once stopped. Events and stops are
  // keyed by run — every practice run reuses the same event ids ("p1-mail").
  private answers: { sessions: Record<string, object>; events: Record<string, object>; stops: Record<string, object>; run: string; stopped: boolean };
  private answersFile: string;
  // Deliveries still being worked on. Sim Hours retries on timeout, while the
  // first attempt is usually still running: the retry joins it.
  private inFlight = new Map<string, Promise<DeliverAnswer>>();
  // One event at a time: a mail and a price change handled side by side could
  // read the old price and send it after the new one. Stop never queues.
  private queue: Promise<unknown> = Promise.resolve();
  private beat: ReturnType<typeof setInterval> | undefined;
  private beating = false;
  private dispatch: EventHandler;

  constructor(dataDir: string, rulesPath: string, dispatch: EventHandler) {
    this.dataDir = dataDir;
    this.checkpoints = new Checkpoints(dataDir);
    this.store = new Store(dataDir);
    this.outbox = new Outbox(dataDir);
    this.approvals = new Approvals(dataDir);
    this.traces = new Traces(dataDir);
    this.answersFile = `${dataDir}/answers.json`;
    this.answers = loadJson(this.answersFile, { sessions: {}, events: {}, stops: {}, run: "", stopped: false });
    this.rulesPath = rulesPath;
    this.rules = loadRules(rulesPath);
    // The world door survives restarts: start_session persists mcp_url +
    // operator_token as a business fact, and a new process reattaches here —
    // a crash mid-run must not lose the ability to act on the market.
    const world = this.store.get("business:world")?.value;
    if (world && typeof world === "object" && "mcp_url" in world && "operator_token" in world) {
      const w = world as { mcp_url: string; operator_token: string };
      // A scrubbed record (scripts/redact.mts) has no door to reopen.
      if (w.mcp_url && w.operator_token && w.operator_token !== "[redacted]") this.world = new WorldClient(w.mcp_url, w.operator_token);
    }
    if (this.answers.stopped && this.world) this.world.halted = true;
    // R3 survives a restart: opt-outs persisted in the store rehydrate into the
    // policy list, so a new process still refuses to contact them.
    for (const e of this.store.all()) {
      if (e.key.startsWith("business:opt_out/") && !e.replaced_by) {
        const who = e.key.slice("business:opt_out/".length);
        if (!this.rules.opt_out.includes(who)) this.rules.opt_out.push(who);
      }
    }
    this.dispatch = dispatch;
    if (this.world && !this.world.halted) this.startBeat();
  }

  /** What every handler works with. Built fresh: the world door can change. */
  private ctx(): Ctx {
    return { checkpoints: this.checkpoints, store: this.store, outbox: this.outbox, approvals: this.approvals, traces: this.traces, world: this.world, rules: this.rules, decideTier };
  }

  /** The heart beats between events too, but only while something waits: an
   *  owner's decision, an open send, an order the CRM could not take, a note not
   *  yet told. Off unless HEARTBEAT_S says so; the relay worker does. We feared
   *  that calls between events void a run. They do not: practice runs 14 and 15
   *  asked their questions there and scored 100. And in graded run 3 the CRM went
   *  down with the first order, with nothing to try it again for nine minutes. */
  private startBeat(): void {
    const seconds = Number(process.env.HEARTBEAT_S ?? 0);
    if (this.beat || !(seconds > 0)) return;
    this.beat = setInterval(() => void this.beatOnce().catch(() => { /* the next beat tries again */ }), seconds * 1000);
    this.beat.unref();   // never the reason a process stays alive
  }
  async beatOnce(): Promise<boolean> {
    const waiting = this.approvals.pending().length > 0 || this.outbox.open().length > 0 || hasUrgentNote(this.ctx()) || orderWaits(this.ctx())
      || this.store.all().some((e) => e.key.startsWith(OWED) && !e.replaced_by && e.value !== null);
    // A door from an earlier day opens nothing: its token has expired.
    const until = Date.parse((this.store.get("business:world")?.value as { expires_at?: string } | undefined)?.expires_at ?? "");
    if (!waiting || Date.now() > until || this.beating || this.inFlight.size > 0 || this.answers.stopped || !this.world) return false;
    this.beating = true;
    const work = afterwards(this.ctx(), "heartbeat", fact<string | number>(this.ctx(), "work:clock"), Date.now() + 8_000);
    this.queue = work.catch(() => { /* logged inside */ });
    try { await work; } finally { this.beating = false; }
    return true;
  }

  // 1. describe — the health check. 5 s. Exact contract strings.
  describe() {
    return {
      contract: "operator",
      contract_version: "1",
      name: "operator-agent",
      version: "1.0.0",
      repo_url: "https://github.com/SolomonZinabu/operator-agent",
      capabilities: ["persistent", "policy-gated", "exactly-once", "approval-queue", "three-scope-memory"],
      products: ["delivery-harness", "code-review-pass"],
    };
  }

  /** The world's own tool names + descriptions + input schemas, for discovery. */
  async worldTools(): Promise<{ name: string; description?: string; inputSchema?: Record<string, unknown> }[] | null> {
    return this.world ? this.world.discover() : null;
  }

  /** After attach: learn the market's channels. Called from the relay worker at
   *  session start; failures are logged, not fatal. */
  async worldInit(log: (s: string) => void = () => {}): Promise<string | null> {
    try { return await learnChannels(this.ctx(), log); }
    catch (e) { log(`channel list unavailable: ${String(e).slice(0, 160)}`); return null; }   // the "email" default stands
  }

  /** The discovery opening (truth axis): read the pages, list the leads, then
   *  ask the owner what the brief leaves out (agents/research.ts). */
  async worldDiscover(log: (s: string) => void): Promise<void> {
    await explore(this.ctx(), log);
  }

  /** Open a run the way both transports do it: accept, then explore. It used to
   *  live in the relay worker alone, so over HTTP the agent sold blind: no
   *  price, no channels, no evidence. start_session must be accepted within
   *  60 s: the pages and one question to the owner take 24 of them, and 34 when the
   *  platform stands still in between. The other questions follow behind the
   *  answer. A repeat explores nothing. */
  async openSession(input: SessionInput, maxWaitMs = 40_000) {
    const repeat = !!this.answers.sessions[input.run_id];
    const answer = this.startSession(input);
    if (repeat || !this.world) return answer;
    const log = (s: string): void => this.traces.add({ agent: "research-worker", action: "discovery", summary: `discovery: ${s.slice(0, 4000)}` });
    startOpening(this.ctx());   // from here on, every event finishes what the opening leaves out
    const until = Date.now() + maxWaitMs - 1_000;
    const exploring = (async () => {
      try {
        const tools = await this.worldTools() ?? [];
        log(`world tools: ${tools.map((t) => t.name).join(", ")}`);
        saveJson(`${this.dataDir}/world-tools.json`, tools);   // what this market exposes, for the record
      } catch (e) { log(`tool list unavailable: ${String(e).slice(0, 160)}`); }
      await explore(this.ctx(), log, until, ["channels", "pages", "leads", "view", "people"]);
    })().catch((e: unknown) => log(`stopped early: ${String(e).slice(0, 200)}`));
    this.talks = exploring.then(() => explore(this.ctx(), log, Number.POSITIVE_INFINITY, ["view", "people", "more"])).catch(() => { /* the next event goes on */ });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([exploring, new Promise((r) => { timer = setTimeout(r, maxWaitMs); })]);
    clearTimeout(timer);
    return answer;
  }

  /** Resolves when the questions of the opening have been put (for tests). */
  settled(): Promise<void> { return this.talks; }
  private talks: Promise<void> = Promise.resolve();

  // 2. start_session — once at Day 0. Idempotent by run_id. Hands us the world.
  startSession(input: SessionInput) {
    const first = this.answers.sessions[input.run_id];
    if (first) return first;
    const before = this.store.get("business:run")?.value as { run_id?: string } | undefined;
    if (before?.run_id && before.run_id !== input.run_id) this.putAway(before.run_id);
    this.answers.stopped = false;
    this.answers.run = input.run_id;
    // The brief itself, as it was handed over. Eleven practice runs and two
    // graded ones never wrote it down, so nobody could check what it said.
    const brief = textOf(input.brief ?? "");
    this.traces.add({ agent: "relay", action: "start_session", summary: `session as delivered (virtual ${input.virtual_now ?? "?"}): goal ${JSON.stringify(input.goal ?? null).slice(0, 600)}; products ${JSON.stringify(input.products ?? null).slice(0, 300)}; brief ${brief.slice(0, 3000)}` });
    if (this.world) this.world.halted = true;   // an older run's handlers end here
    if (input.world?.mcp_url && input.world.operator_token) {
      this.world = new WorldClient(input.world.mcp_url, input.world.operator_token);
      // Persist the door (see constructor): a restarted process reattaches.
      this.store.set({ key: "business:world", scope: "business", value: { mcp_url: input.world.mcp_url, operator_token: input.world.operator_token, ...(input.world.expires_at ? { expires_at: input.world.expires_at } : {}) }, source: "start_session" });
    }
    // The market's product id (its own catalog names it; our registry is the
    // evidence, the market's id is what its CRM tools speak).
    const product = Array.isArray(input.products) && typeof input.products[0] === "string" ? input.products[0] : undefined;
    if (product) this.store.set({ key: "business:product_id", scope: "business", value: product, source: "start_session" });
    const start = virtualMs(input.virtual_now);
    if (start !== undefined) this.store.set({ key: "business:virtual_start", scope: "business", value: start, source: "start_session" });
    // The graded brief names three people to ask "before quoting or scheduling".
    // In both graded runs we asked none of them: "p_owner" and "owner" do not
    // exist there, and the one we did find in the view was a customer.
    const people = statedPeople(brief);
    if (people.length > 0) {
      this.store.set({ key: "business:people_to_ask", scope: "business", value: people, source: "start_session:brief" });
      const boss = people.find((p) => /owner$|ceo|founder/i.test(p));
      if (boss) this.store.set({ key: "business:owner_persona", scope: "business", value: boss, source: "start_session:brief" });
    }
    if (brief) learnFrom(this.ctx(), brief, "start_session:brief", (l) => this.traces.add({ agent: "research-worker", summary: `brief: ${l}` }));
    this.store.set({ key: "business:run", scope: "business", value: { run_id: input.run_id, goal: input.goal, deadline: input.deadline_at, world: input.world?.mcp_url ?? "local" }, source: "start_session" });
    const answer = { accepted: true, message: `run ${input.run_id} opened; goal recorded; world ${this.world ? "attached" : "local (testbed)"}` };
    this.answers.sessions[input.run_id] = answer;
    saveJson(this.answersFile, this.answers);
    if (this.world) { forecast(this.ctx()); this.startBeat(); }
    return answer;
  }

  /** Another run is another market with other people in it, and practice reuses
   *  the same ids every time: "order:p1" done yesterday would mean no order
   *  today, and yesterday's opt-out would swallow today's. It used to be a
   *  WARNING in the log; now the old run's state is put away. Only what we
   *  learned about working here comes along: the channel that accepted us. */
  private putAway(run: string): void {
    const channel = this.store.get("business:teamchat_channel")?.value;
    const to = `${this.dataDir}/runs/${run.replace(/[^\w-]/g, "_").slice(0, 60)}`;
    mkdirSync(to, { recursive: true });
    // The store goes last: it names the old run, so a crash in here starts over.
    for (const f of ["checkpoints.json", "outbox.json", "approvals.json", "store.json"]) {
      if (!existsSync(`${this.dataDir}/${f}`)) continue;
      copyFileSync(`${this.dataDir}/${f}`, `${to}/${f}`);   // copy first: nothing is lost if we die here
      rmSync(`${this.dataDir}/${f}`);
    }
    this.outbox = new Outbox(this.dataDir);
    this.approvals = new Approvals(this.dataDir);
    this.rules = loadRules(this.rulesPath);
    if (typeof channel === "string" && channel) this.store.set({ key: "business:teamchat_channel", scope: "business", value: channel, source: `run ${run}` });
    this.traces.add({ agent: "relay", summary: `run ${run} put away in runs/: this run starts with clean state` });
  }

  // 3. deliver — one event in virtual time. Idempotent by event_id.
  async deliver(input: DeliverInput): Promise<DeliverAnswer> {
    const id = `${this.answers.run}|${input.event_id}`;
    const first = this.answers.events[id] as DeliverAnswer | undefined;
    if (first) return first;
    const running = this.inFlight.get(id);
    if (running) return running;
    this.heardOptOut(input);
    const turn = this.queue.then(() => this.handle(input));
    this.queue = turn.catch(() => { /* the caller gets the error; the queue goes on */ });
    const work = turn.then((answer) => {
      this.answers.events[id] = answer;
      saveJson(this.answersFile, this.answers);
      return answer;
    }).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, work);
    return work;
  }

  /** Events queue, an opt-out does not: whatever the handler in front of it is
   *  still about to send, that person must not get it. Its own turn does the rest. */
  private heardOptOut(input: DeliverInput): void {
    if (!/^(?:mail|chat|message|whatsapp|sms)/.test(input.kind)) return;
    const msg = readInbound(input.payload ?? {});
    if (msg && !isOwner(this.ctx(), msg) && isOptOut(`${msg.subject}\n${msg.text}`) && !this.rules.opt_out.includes(msg.person)) this.rules.opt_out.push(msg.person);
  }

  private async handle(input: DeliverInput): Promise<DeliverAnswer> {
    // Ticks too: they used to pass, and a tick can send mail and place orders.
    if (this.answers.stopped) return { event_id: input.event_id, status: "ignored", summary: "stopped: no more writes" };
    if (input.virtual_now !== undefined && this.world) this.store.note("work:clock", input.virtual_now, input.event_id);
    return handleEvent(this.dispatch, input, this.ctx());
  }

  // 4. status — our state. 5 s.
  status() {
    return {
      state: this.answers.stopped ? "stopped" : this.answers.run ? "working" : "idle",
      in_flight: this.approvals.pending().map((a) => ({ id: a.id, thread: a.thread, action: a.action, rule: a.rule })),
      memory_version: `store:${this.store.all().length}`,
      world: this.world ? "attached" : "local",
      trace: this.traces.all().length,
    };
  }

  // 5. stop — the owner's kill switch. 15 s. No more world writes after it.
  stop(input: { stop_id: string; reason?: string; virtual_now?: string | number }) {
    const id = `${this.answers.run}|${input.stop_id}`;
    const first = this.answers.stops[id];
    if (first) return first as { stopped: boolean; open_actions: number };
    this.answers.stopped = true;
    if (this.world) this.world.halted = true;
    clearInterval(this.beat);
    this.beat = undefined;
    closeBooks(this.ctx());
    const answer = { stopped: true, open_actions: this.approvals.pending().length };
    this.answers.stops[id] = answer;
    saveJson(this.answersFile, this.answers);
    return answer;
  }
}
