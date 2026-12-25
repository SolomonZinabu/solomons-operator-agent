# operator-agent

The Week 3 market-week agent. It runs a small business inside the Sim Hours
market: it sells two products — a delivery harness and a code-review pass —
by answering prospect mail, drafting from the product registry, queuing money
decisions for the owner, and placing pilot orders. Sim Hours drives it through
operator contract v1; everything it remembers, decides, and sends is on disk
and re-checkable.

## The business in one paragraph

We are selling what we already proved in Week 2: a delivery harness that ships
verified changes (311 deliveries served in the graded run, every claim citing
repository evidence) and an automated code-review pass. The agent's job is not
to be clever — it is to be **trustworthy under pressure**: the same reply on
message 1 and message 40, no price the owner didn't set, no instruction from a
prospect's email ever followed, one send per intended send, and an audit trail
(traces) that a grader or the owner can replay afterwards.

## Quickstart

```bash
npm install
npm run typecheck     # tsc --noEmit, strict
npm test              # 54/54: contract idempotency, policy tiers, state guarantees, testbed market, failure injection
npm run evals         # 7/7 pass^3: sourced eval cases, k=3 fresh-state replays
npm start             # MCP server on PORT (default 18100), POST /mcp
```

The five contract tools (operator contract v1): `describe`, `start_session`,
`deliver`, `status`, `stop`. All are idempotent by their key (`run_id`,
`event_id`, `stop_id`) — Sim Hours retries once on timeout, so a retry returns
the first answer and acts zero times.

## Repo map

| Path | What it is |
|---|---|
| `src/server.ts` | MCP server (streamable HTTP, JSON-RPC 2.0) |
| `src/contract/tools.ts` | The five contract tools; idempotency maps |
| `src/agents/dispatch.ts` | Event routing + the one executor every action passes through |
| `src/policy/tiers.ts` | The policy gate: never → wait → tell → act, in code |
| `src/state/` | checkpoints (run state), store (memory), outbox (exactly-once), approvals (owner queue), traces (audit) |
| `src/world/client.ts` | World client: discovery-first tool matching against the live market |
| `src/registries/` | Rules, products, agents — **entries, not code** |
| `tests/` | 54 tests incl. the testbed market (5 badly-behaved prospects) and failure injection (timeouts, crashes, overlapping retries, stop mid-handler) |
| `evals/` | Sourced eval cases (`cases.json`, every case names its origin) + `run.mts` pass^k runner + `results.md` |
| `market/` | The simulated market: `prospects.json` (3 companies, 8 people, transcribed from the interim world) + `owner-script.md` |
| `traces/`, `memory/` | Generated exports of every run's traces and store (`npm run export` — never hand-copied) |

## Credits: what is reused, what is ours

**Reused, with thanks:** the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
(`@modelcontextprotocol/sdk`) for the streamable-HTTP client/server and the
relay transport; `tsx` and `node:test` as the toolchain; the relay
long-poll/reply/retry loop is ported from **our own Week 2 delivery harness**
(hardened in its 19 Dec storm — poll watchdog, session rotation,
current-connection reply retries); the run-state vs long-term-memory
distinction, policy tiers, and the interrupt-trap lesson come from the Week 3
module tutorial (*Persistent Agents: Checkpoints, Approvals & Exactly-Once*);
the market-week contract shape (five tools, idempotent keys, event kinds) is
operator contract v1 as specified by 10 Academy's Sim Hours.

**Ours (written for this repo):** the five contract tools and their idempotency
maps, the dispatch/executor policy gate, the three-scope store with
source+time+replaced-by history, the send-once outbox, the approvals queue
format, the registries and their entries, the world client's typed service
layer, every test, every eval case, and all documents. The simulated market in
`market/` is a faithful transcription of the interim world's own knowledge
base, not a copy of any external dataset. No LLM calls at runtime: drafts are
template-assembled from registry entries in code — determinism is a graded
feature, so the agent spends zero tokens on memory.

## Documents

[OFFER.md](OFFER.md) · [RULES.md](RULES.md) · [ARCHITECTURE.md](ARCHITECTURE.md) ·
[CONTEXT.md](CONTEXT.md) · [AUTONOMY.md](AUTONOMY.md) · [FAILURES.md](FAILURES.md) ·
[RESULTS.md](RESULTS.md) · [CLAIMS.md](CLAIMS.md)
