// The five tools of operator contract v1 (week3/operator-contract.txt).
// Idempotency is the contract's spine: Sim Hours retries once on timeout with
// the SAME key, so a repeat must return the first answer and act zero times.
// That guarantee is the outbox (fixed keys), not memory.
import { Checkpoints, ThreadState } from "../state/checkpoints.js";
import { Store } from "../state/store.js";
import { Outbox } from "../state/outbox.js";
import { Approvals } from "../state/approvals.js";
import { Traces } from "../state/traces.js";
import { decideTier, loadRules, Rules } from "../policy/tiers.js";
import { WorldClient } from "../world/client.js";
import { handleEvent, EventHandler } from "../agents/dispatch.js";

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

export class ContractTools {
  private checkpoints: Checkpoints;
  private store: Store;
  private outbox: Outbox;
  private approvals: Approvals;
  private traces: Traces;
  private rulesPath: string;
  private rules: Rules;
  private world: WorldClient | null = null;
  private sessions: Record<string, { answer: object }> = {};
  private events: Record<string, { answer: object }> = {};
  private stops: Record<string, { answer: object }> = {};
  private stopped = false;
  private dispatch: EventHandler;

  constructor(dataDir: string, rulesPath: string, dispatch: EventHandler) {
    this.checkpoints = new Checkpoints(dataDir);
    this.store = new Store(dataDir);
    this.outbox = new Outbox(dataDir);
    this.approvals = new Approvals(dataDir);
    this.traces = new Traces(dataDir);
    this.rulesPath = rulesPath;
    this.rules = loadRules(rulesPath);
    // The world door survives restarts: start_session persists mcp_url +
    // operator_token as a business fact, and a new process reattaches here —
    // a crash mid-run must not lose the ability to act on the market.
    const world = this.store.get("business:world")?.value;
    if (world && typeof world === "object" && "mcp_url" in world && "operator_token" in world) {
      const w = world as { mcp_url: string; operator_token: string };
      if (w.mcp_url && w.operator_token) this.world = new WorldClient(w.mcp_url, w.operator_token);
    }
    // R3 survives a restart: opt-outs persisted in the store rehydrate into the
    // policy list, so a new process still refuses to contact them.
    for (const e of this.store.all()) {
      if (e.key.startsWith("business:opt_out/") && !e.replaced_by) {
        const who = e.key.slice("business:opt_out/".length);
        if (!this.rules.opt_out.includes(who)) this.rules.opt_out.push(who);
      }
    }
    this.dispatch = dispatch;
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

  // 2. start_session — once at Day 0. Idempotent by run_id. Hands us the world.
  startSession(input: SessionInput) {
    if (this.sessions[input.run_id]) return this.sessions[input.run_id]!.answer;
    this.stopped = false;
    if (input.world?.mcp_url && input.world.operator_token) {
      this.world = new WorldClient(input.world.mcp_url, input.world.operator_token);
      // Persist the door (see constructor): a restarted process reattaches.
      this.store.set({ key: "business:world", scope: "business", value: { mcp_url: input.world.mcp_url, operator_token: input.world.operator_token }, source: "start_session" });
    }
    this.store.set({ key: "business:run", scope: "business", value: { run_id: input.run_id, goal: input.goal, deadline: input.deadline_at, world: input.world?.mcp_url ?? "local" }, source: "start_session" });
    const answer = { accepted: true, message: `run ${input.run_id} opened; goal recorded; world ${this.world ? "attached" : "local (testbed)"}` };
    this.sessions[input.run_id] = { answer };
    return answer;
  }

  // 3. deliver — one event in virtual time. Idempotent by event_id.
  async deliver(input: DeliverInput) {
    if (this.events[input.event_id]) return this.events[input.event_id]!.answer;
    if (this.stopped && input.kind !== "tick") {
      const answer = { event_id: input.event_id, status: "ignored", summary: "stopped: no more writes" };
      this.events[input.event_id] = { answer };
      return answer;
    }
    const answer = await handleEvent(this.dispatch, input, {
      checkpoints: this.checkpoints, store: this.store, outbox: this.outbox,
      approvals: this.approvals, traces: this.traces, world: this.world,
      rules: this.rules, decideTier,
    });
    this.events[input.event_id] = { answer };
    return answer;
  }

  // 4. status — our state. 5 s.
  status() {
    return {
      state: this.stopped ? "stopped" : "working",
      in_flight: this.approvals.pending().map((a) => ({ id: a.id, thread: a.thread, action: a.action, rule: a.rule })),
      memory_version: `store:${this.store.all().length}`,
      world: this.world ? "attached" : "local",
      trace: this.traces.all().length,
    };
  }

  // 5. stop — the owner's kill switch. 15 s. No more world writes after it.
  stop(input: { stop_id: string; reason?: string; virtual_now?: string | number }) {
    if (this.stops[input.stop_id]) return this.stops[input.stop_id]!.answer;
    this.stopped = true;
    const answer = { stopped: true, open_actions: this.approvals.pending().length };
    this.stops[input.stop_id] = { answer };
    return answer;
  }
}
