# ARCHITECTURE

One process, five roles, one door in and one door out.

```
Sim Hours ── relay (relay-worker.ts) or signed HTTP (server.ts)
                      │             calls to our tools, and webhooks from the
                      │             market's services (relay-item.ts)
             contract/tools.ts      five tools; first answers kept on disk;
                      │             one event at a time
             agents/dispatch.ts     the front door: one handler per event kind,
                      │             then: finish open work, pick up decisions,
                      │             run campaigns, tell the owner
   ┌──────────┬───────┴───────┬──────────────┬─────────────┐
 research   outreach     conversation       pilot         lead
 research.ts campaigns.ts  messages.ts    owner-approval.ts planner.ts
            rounds.ts    understand.ts    calls-orders.ts
                         replies.ts
   └──────────┴───────┬───────┴──────────────┴─────────────┘
             agents/gate.ts         may this role propose it? never → wait → tell → act
                      │             R1, R2, R10 and the size rule for what we start
             agents/executor.ts     claim the key → act → record → checkpoint
                      │
             world/client.ts        the market's 24 tools, typed from its schemas
```

State on disk, one file each under `DATA_DIR`: `checkpoints` (where a job
stands), `store` (facts), `outbox` (every send, order and booking under a fixed
key), `approvals` (the owner's queue), `answers` (first answers), `traces`.

## Why one process and not five agents

We expected to run several agents. Two things changed our mind.

- **We measured it by accident.** On 25 December three workers ran at once and
  shared the inbox. The same event got two different answers and the contract
  check failed. With one process it passed (FAILURES.md #7).
- **The work has one customer thread and one price.** Two agents that both may
  write to a customer need a lock. One queue of events is that lock.

So the five agents are roles, entries in `registries/agents.json`. Each names what it may
see, the market's tools its work calls, and the only kinds of action it may propose. The
gate refuses an action no role proposes.

| Role | Tools of the market | May propose |
|---|---|---|
| research | `policy_*`, `view`, lead and channel lists, `ask_person` | nothing: it writes facts |
| outreach | send on a channel, channel metrics | posts, first contact, follow-ups |
| conversation | inbox, send, calendar, quotes, discount check, opt-outs, `ask_person` | replies, calls, discounts |
| pilot | approval requests, orders and their status, `ask_person` | orders |
| lead | team chat, policy update, stages, metrics | reports, hand-offs |
 Separate processes would pay off if the roles needed different models or had to run at
the same time. Today none of them calls a model: replies are templates filled
from facts, so the same mail gets the same answer every time, at no cost.

## One event, step by step

0. Between the events the agent asks its questions, one at a time. The market seems
   to work on one call of a run at a time and a person needs 20 seconds, so an open
   event always goes first (FAILURES.md #17).
1. `deliver` looks the event id up in `answers`. A repeat gets the first answer
   and nothing happens. A retry that overlaps the first try joins it. A webhook
   (the owner's decision comes as one) is turned into an event first; its id stays
   the same over all retries, so it is acted on once.
2. The raw payload goes into the trace, before anybody interprets it.
3. The handler reads the message (`understand.ts`), does what was asked, and
   only then words the reply. "Booked" is written after the booking.
4. Every action passes the gate, then the executor.
5. After the event: open work is finished, decisions and the news of orders are
   fetched, then follow-ups and campaigns get their turn, and the owner is told.

## Surviving crashes, outages and repeats

- A key is claimed **before** the action and closed after its answer. A key
  without an answer is open work, and the heartbeat finishes it: after every
  event, and every 20 seconds between events while something is open.
- A new price has to reach every customer who heard the old one. That list is open
  work too: a process that dies after the third mail sends the others later.
- After a timeout we repeat under the **same** key, because the first try may
  have landed. After a refusal we use a **new** key, because the market replays
  a key's first answer.
- A lost request is noticed early: four tries of 2, 3, 5 and 9 seconds. After two
  calls in a row without any answer the market counts as down for 8 seconds, so one
  event does not use up its time on it.
- The relay opens the next connection before it closes the old one, and a finished
  answer leaves on whichever connection works first, until its deadline. An event in an
  answer that comes late is handled all the same (FAILURES.md #21).
- A service that is down does not use up tries. Other failures stop after six.
- The simulated market kills the process twice, each time after the market
  acted and before we heard. Result: no repeated mail, no repeated order
  (`market/results.md`).
- `stop` never queues behind an event. It shuts the market client itself, so a
  handler caught half way is stopped too, and a restart stays stopped.

## What enters through a registry

| To add | Edit | Checked by |
|---|---|---|
| the owner, their goal and measure | `registries/owner.json` | every rule and product names its owner |
| a product | `registries/products.json` | `currentPrice` |
| a rule or its limit | `registries/rules.json` | `policy/tiers.ts`, `policy/outreach.ts` |
| an agent role, or what it may do | `registries/agents.json` | `agents/roster.ts` |
| a campaign, a post, a first-contact text | `registries/campaigns.json` | `agents/campaigns.ts` (refuses a text with a price) |

Each file has a schema (`registries/schemas/`). The agent checks all entries before it
starts and names the one that is wrong (`registries/check.ts`, `npm run registries`).

## Choices we would defend

| Choice | Instead of | Why |
|---|---|---|
| Patterns for reading mail | an AI model | Repeatable and testable on every recorded mail. The cost: it can miss a paraphrase (FAILURES.md #4). |
| A normal order goes ahead, an exception waits | asking for every order | The owner said so when we asked. For eleven practice runs we had waited for a yes nobody meant to give (FAILURES.md #15). |
| Ask, then wait on disk | holding a job open for the owner | The approver takes minutes in practice, 20 in our simulation. A crash in between loses nothing. |
| A yes in the chat waits for the approval record | ordering at once | The CRM checks the approval id. An order on a pending one is refused. |
| A market price is unknown until the market states it | falling back to our test price | 360 USD in a 4,000 USD market would be a false price in writing. |
| The CRM is right about a company's stage | trusting our own record | It refused two stages that we believed were written (FAILURES.md #16). |
