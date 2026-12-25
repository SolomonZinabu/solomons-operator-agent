# ARCHITECTURE — one request's path (≤2 pages)

```
Sim Hours ── HTTP POST /mcp (JSON-RPC 2.0) ──> server.ts
                                                │
                                    contract/tools.ts   (the 5 tools; idempotency by
                                                │         run_id / event_id / stop_id)
                                                │
                                    agents/dispatch.ts   (route the event; draft the reply
                                                │         FROM THE REGISTRY, never from the mail)
                                                │
                         ┌──────────────────────┼──────────────────────┐
                         ▼                      ▼                      ▼
                 policy/tiers.ts         state/* (on disk)       world/client.ts
                 one tier, in code:      checkpoints  run state   discovery-first tool
                 never→wait→tell→act     store        memory      matching; send/read/
                         │               outbox       exactly-    order/book mapped onto
                         │               approvals    once keys   whatever the live market
                         │               traces       audit trail names its tools
                         ▼
              one executor (runAction / executeSend):
              claim fixed key FIRST → send → complete → checkpoint → trace
```

## The five contract tools (`src/contract/tools.ts`)

`describe` (health, exact strings `operator` / `1`), `start_session`
(idempotent by `run_id`; attaches the world client from `world.mcp_url` +
`operator_token`), `deliver` (idempotent by `event_id`; routes every event),
`status` (in-flight approvals, memory version, trace count), `stop`
(idempotent by `stop_id`; after it, every event is ignored, ticks included — no world
writes).

## Why each piece exists (each = one tutorial guarantee)

- **Checkpoints** (`state/checkpoints.ts`): where one thread stands, saved
  *before* the next step (durability = sync). A crash resumes from the saved
  form, never from zero.
- **Store** (`state/store.ts`): long-term memory, three scopes (prospect /
  work / business). Test for membership: "would another conversation need
  this fact?" Every entry records source, time, and what replaced it.
- **Outbox** (`state/outbox.ts`): the fixed-key send-once ledger. A checkpoint
  only guarantees at-least-once; the fixed key makes the repeat harmless.
- **Approvals** (`state/approvals.ts`): the owner's queue. Waiting is only
  saved state; the decision resumes the thread.
- **Traces** (`state/traces.ts`): one JSONL record per step — event, agent,
  action, tier, key, why. This is what the run's record is graded from.
- **Policy gate** (`policy/tiers.ts`): tiers in code, checked at action time,
  never-first ordering.
- **Registries** (`registries/`): rules, products, agents as data. The second
  product entry was added with zero source-file changes.

## The one executor

Every action an agent proposes passes through `runAction`
(`agents/dispatch.ts`) — if an agent could act any other way, the policy would
not exist. Order of operations for an irreversible step: **claim the fixed
outbox key, then act, then record.** A repeat (Sim Hours' retry, or the
interrupt trap re-running a node) hits the same key and does nothing.

## Design decisions worth defending

1. **Discovery-first world client.** Friday's market names its own tools; we
   match intents (`send`, `read`, `order`, `book`) onto the discovered names
   at call time instead of hard-coding them.
2. **Async deliver.** A world send is real HTTP; `deliver` awaits it, so a
   timeout surfaces as a deferred event, not a lost one.
3. **Testbed = production path.** The tests run the same dispatch with
   `world: null`: sends land in the outbox, verified — the live run swaps in
   the WorldClient and the paths are identical.
4. **TypeScript, Python from Week 4.** This repo is TypeScript (weeks 1–3
   continuity); from Week 4 the course stack (LangGraph) is Python-first.
