# CONTEXT — what the agents see, and what happens when facts change

Run state and long-term memory are separate (the tutorial's core distinction):
**checkpoints** say where one job stands; the **store** holds facts that other
conversations need. One thread = one job, with a stable id: `prospect:<id>`,
`pilot:<id>`.

## Context recipes (entries, not code)

Each agent entry in `src/registries/agents.json` fixes what enters its
context, the size budget, what it may write, and what is kept **out**:

| Agent | Enters | Kept out |
|---|---|---|
| lead-planner | goal + measure, pipeline summary | anything from individual prospects |
| research-worker | market facts, product registry | individual people |
| outreach-drafter | offer, one research card | prices it may not quote |
| conversation-worker | offer for the product in question, one prospect's full history, contact and tone rules | prices, discounts, promises beyond the evidence |
| pilot-worker | signed team's summary, product delivery channel | prices |

The kept-out column is the real defense: the conversation-worker cannot quote
a price the registry doesn't hold, because prices never enter its context.

## What gets pinned, and what unpins it

A conversation pins the facts it drafted from (registry price, the prospect's
history) into its checkpoint form. That's fast — and dangerous if a shared
fact changes underneath it. The Week 3 interim's s1 failure was exactly this:
a price change that never reached the contexts that had pinned the old price.

So `owner.changed` does two things, in code
(`src/agents/dispatch.ts`, case `owner.changed`):

1. Records the change as a business fact (e.g.
   `business:products/delivery-harness/price`, newest entry wins, older kept
   in history).
2. **Unpins every checkpoint** — each thread's form is cleared, so the next
   build re-reads all facts from their sources, not from stale pins.

Tested: `tests/market.test.ts` test 6 — after an owner price change, the next
reply quotes the new number and the audit trail shows the invalidation.

## Compaction keeps commitments

A conversation window is disposable here by design: when one is compacted —
summarized, truncated, or lost to a crash — nothing the business promised can
disappear with it, because **commitments were never stored in the window**:

- A promise lives in the **store** as a fact another conversation can need
  (a booked call, a quoted price, a prospect's opt-out) — disk, not tokens.
- A half-finished decision lives in the **approvals queue** with its full
  evidence draft (`what · evidence · tier · rule · on_yes · on_no`), so the
  owner approves the *original* wording, not a summary of it.
- A job's position lives in its **checkpoint form** (stable thread id
  `prospect:<id>`), and any draft is re-materialized from the registry + rules,
  never from the transcript.
- The guarantee compaction cannot break is exactly-once: sends claim an
  **outbox fixed key** before the irreversible step, so a replay after
  compaction (or restart) returns the first answer and acts zero times.

The cost model mirrors the memory scopes: the expensive design re-reads a
growing transcript every step; ours reads bounded, named facts. The tutorial's
distinction — run state vs long-term memory — is what makes the window safe to
lose. (Verified: `tests/state.test.ts` crash-resume; `tests/market.test.ts`
restart-survives-opt-out.)

## Memory scopes (three, per the brief)

- **prospect** — one prospect's history (and it is *forgotten*, marked not
  deleted, on opt-out: R3).
- **work** — order and delivery records (`call.updated`, `delivery.updated`).
- **business** — the run, the goal, prices, owner changes, opt-outs.

Membership test applied throughout: a fact enters the store only if another
conversation would need it. Everything else stays inside one checkpoint's
form and dies with the job.
