# operator-agent

The Week 3 market-week agent. It runs a small business inside the Sim Hours
market: it sells two products — a delivery harness and a code-review pass —
by answering prospect mail, drafting from the product registry, queuing money
decisions for the owner, and placing pilot orders. Sim Hours drives it through
operator contract v1; everything it remembers, decides, and sends is on disk
and re-checkable.

## The business in one paragraph

We are selling what we already proved in Week 2: a delivery harness that ships
verified changes (311 of 312 deliveries answered in time in its graded run, every claim
citing its file) and an automated code-review pass. The agent's job is not
to be clever — it is to be **trustworthy under pressure**: the same reply on
message 1 and message 40, no price the owner didn't set, no instruction from a
prospect's email ever followed, one send per intended send, and an audit trail
(traces) that a grader or the owner can replay afterwards.

## What it scored

| | Scores, from the platform's debriefs |
|---|---|
| Practice market, last three runs | 100, 100, 100 |
| Graded market, all six runs in order | 57, 57, 85, 100, 99, 100 |

Every run, what decided it and where its record is: [RESULTS.md](RESULTS.md). What went
wrong on the way, and what we changed: [FAILURES.md](FAILURES.md).

## Quickstart

```bash
npm install
npm run typecheck     # strict TypeScript
npm test              # 174 tests, about 10 seconds
npm run evals         # 21 cases, three times each; 12 replay mails of graded run 2
npm run market        # four simulated weeks, 33 teams, about 30 seconds
npm run smoke         # the real server over real HTTP
npm run registries    # every entry against its schema: owner, products, rules, agents, campaigns
npm run rehearsal     # the real worker through a relay on this machine, one minute; add 0.15 to lose 15% of all requests
npm run rehearsal:graded   # all events of graded run 2 at six times the speed, on a platform that stands still now and then; ten minutes
npm start             # MCP server on PORT (default 18100), POST /mcp
```

Node 22.19 or later. No key and no model is needed for any of these. The live run
uses `npm run supervise` with `SUPERVISE_TARGET=src/relay-worker.ts` and the
relay address and key in `.env` (never committed). Give each run its own folder
with `DATA_DIR=data/<run>`.

The agent answers the five tools of operator contract v1: `describe`,
`start_session`, `deliver`, `status`, `stop`.

## Where to look

| To see | Open |
|---|---|
| how it is built, and why it is one process | [ARCHITECTURE.md](ARCHITECTURE.md) |
| what each role sees, and how memory works | [CONTEXT.md](CONTEXT.md) |
| the owner's rules and the line of code behind each | [RULES.md](RULES.md) |
| what it does alone, what waits, what never happens | [AUTONOMY.md](AUTONOMY.md) |
| scores, simulation, evals, cost | [RESULTS.md](RESULTS.md) |
| what broke, and the interim scenarios | [FAILURES.md](FAILURES.md) |
| every claim with its evidence, and the open gaps | [CLAIMS.md](CLAIMS.md) |
| what we sell | [OFFER.md](OFFER.md) |

## Repo map

| Path | What it is |
|---|---|
| `src/relay-worker.ts`, `src/relay.ts`, `src/relay-item.ts`, `src/net.ts` | the live entry: Sim Hours through its relay, calls and webhooks, and the connections underneath |
| `src/server.ts`, `src/webhook.ts` | the same agent over HTTP, with signed calls |
| `src/contract/tools.ts` | the five tools, first answers, one event at a time |
| `src/agents/` | the front door (`dispatch`), the five roles, the gate and the executor |
| `src/policy/` | the four tiers; the limits on what we start ourselves |
| `src/state/` | checkpoints, memory, outbox, approvals, traces |
| `src/world/` | the market's tools; the parser for the owner's pages |
| `src/registries/` | the owner, products, rules, agents, campaigns: entries with schemas, not code |
| `tests/` | contract, policy, state, failures, every recorded graded mail, and 750 labelled sentences |
| `evals/` | sourced cases, the runner, the results |
| `market/` | the simulated market: teams, owner's script, runner, results, transcript |
| `traces/`, `memory/` | records of every run, written by `npm run export` and `npm run market` |
| `scripts/` | supervisor, smoke test, rehearsal of a practice run, export, token scrubber |

## Credits: what is reused, what is ours

**Reused, with thanks:** the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
(`@modelcontextprotocol/sdk`) for the streamable-HTTP client/server and the
relay transport; `undici`, Node's own HTTP client, for the settings of its connections;
`tsx` and `node:test` as the toolchain; the relay
long-poll/reply/retry loop is ported from **our own Week 2 delivery harness**
(hardened in its 19 Dec storm — poll watchdog, session rotation,
current-connection reply retries); the run-state vs long-term-memory
distinction, policy tiers, and the interrupt-trap lesson come from the Week 3
module tutorial (*Persistent Agents: Checkpoints, Approvals & Exactly-Once*);
the market-week contract shape (five tools, idempotent keys, event kinds) is
operator contract v1 as specified by 10 Academy's Sim Hours.

**Ours (written for this repo):** the five contract tools and their idempotency
maps, the policy gate and executor, the three-scope store with
source+time+replaced-by history, the send-once outbox, the approvals queue
format, the registries and their entries, the world client's typed service
layer, every test, every eval case, and all documents. The simulated market is ours too: three
of its teams come from the interim world, the other thirty are invented. No
external dataset is used. Code, tests and documents were written with AI coding
agents (Claude Code and ZCode) under our direction; the labelled sentences in
`tests/fresh-sentences.ts` come from an AI model. No LLM calls at runtime: drafts are
template-assembled from registry entries in code, so the same mail always gets the same
answer (why: ARCHITECTURE.md, "Choices we would defend").
