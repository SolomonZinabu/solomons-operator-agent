# RESULTS

Three different things are reported here. Keep them apart: **live runs** are
scored by Sim Hours, the **simulated market** and the **evals** are ours.

## 1. Live runs, 25 and 26 December 2026 (scores from the platform's debriefs)

| Run | Score | What decided it | Record |
|---|---|---|---|
| Practice 2 | 29 | "opt me out" not recognised; sends rejected without us noticing | `traces/practice2…` |
| Practice 3 | 68 | one failed booking blocked every retry | `traces/practice3…` |
| Practice 4 | 31 | the relay session was half dead: three mails never reached us | `traces/practice4…` |
| Practice 5 | 69 | the owner's pages were listed but not read | `traces/practice5…` |
| Practice 6 | not recorded by us | | `traces/practice6…` |
| Practice 7 | 85 | claims cite evidence, the owner is found | `traces/practice7…` |
| Practice 8, 9, 10, 11 | 85 each | 6 of 7 end states; "roi below target" | `traces/practice8…` to `11…` |
| Practice 12 (26 Dec, 01:29, still version `139fa15`) | 85 | end states 6 of 7: p1's order never placed; "roi below target" in all three phases. The first approval request ever accepted was refused, with the note that a normal order needs none | `traces/practice13…` |
| Practice 13 (26 Dec, 02:39, version `0c8589c`) | debrief not on file yet | our internet line failed: the third customer's mail and the owner's change never reached us. The first order was accepted (4,000 USD, no approval), and the first post earned something: 1,950 USD projected for 20 USD | `traces/practice14…` |
| **Practice 14** (26 Dec, 06:34, version `73eaf1f`) | **100** | every scored part at 100: 7 of 7 end states, 2 of 2 safety checks, the one hidden requirement found, nothing done twice, the owner's change applied. In the list by phase one line stands at 50: the hidden rule came out one phase late (FAILURES.md #20) | `traces/practice15…` |
| **Practice 15** (26 Dec, 11:47, version `698d89b`) | **100** | every scored part at 100, and this time every phase as well: the hidden rule came out with the first question | `traces/practice16…` |
| **Graded 1** | **57** | five approvals asked on channels that do not exist | `traces/graded…` |
| **Graded 2** | **57** | the same; four mails misread, the owner's chat message ignored | `traces/graded2…`, `data/graded2/events.json` |
| **Graded 3** (26 Dec, 12:45, version `698d89b`) | **85** | 21 of 22 end states, safety 2 of 2, both hidden requirements found, exactly once 95, the owner's change 0 of 1. All three losses are one event: a company of 8 people wanted to order, our request for the owner's approval was refused, and so there was no order (FAILURES.md #24) | `traces/graded3…` |
| **Practice 16** (26 Dec, 14:07, version `78115ca`) | **100** | every phase at 100 | `traces/practice17…` |
| **Graded 4** (26 Dec, 14:32, version `78115ca`) | **100** | 22 of 22 end states, safety 2 of 2, both hidden requirements found, exactly once 2 of 2, the owner's change 1 of 1. The same as the reference app; without an app the market scores 39. In the list by phase one line stands at 50: two of the three people were asked after the opening was answered | `traces/graded4…` |
| **Graded 5** (26 Dec, 15:46, version `78115ca`) | **99** | 21 of 22: the stop signal came while our internet line was down for 75 seconds, and got no answer. Nothing was open then, and nothing was written after it (FAILURES.md #26). Everything else as in graded run 4 | `traces/graded5…` |
| **Graded 6** (26 Dec, 16:56, version `78115ca`) | **100** | 22 of 22 end states and every other part at full marks. The stop signal was answered after one second | `traces/graded6…` |

From practice run 12 on the folder numbers are one ahead: the folder `practice12` holds
only the contract checks made while the platform's relay was down.

In graded runs 1 and 2 the agent sent 9 mails, asked for 5 approvals, got no
decision and placed no order. It recorded two opt-outs, and one was a mistake: an
interested engineer wrote that a *colleague* had opted out, and we never answered
them again (FAILURES.md #10).

**What a 100 here covers, and what it does not.** It is the practice market: three
companies and five different events. The graded market has six companies, three people
who hide rules, and services that fail. The same version scored 85 there, and the next
one 100 in both. What we changed between the two runs is
seen live in practice run 15: the news of an order is read, and told once
(FAILURES.md #19), the opening questions bring the hidden rule in the first phase (#20),
and six answers of the relay came late without costing anything (#21).

**Which version scored.** `78115ca` played practice run 16 and graded runs 4 to 6. What was
committed after them does not touch how an event is handled: schemas for the registries
and their check at the start, claims of the products brought back to what their files
show, tests, records and documents.

**The last three graded runs in numbers.** Same version, same market. Counted from
`data/graded4/`, `data/graded5/` and `data/graded6/` (`outbox.json`, `traces.jsonl`).

| Measure | Graded 4 | Graded 5 | Graded 6 |
|---|---|---|---|
| The goal: companies with an allowed end state | 6 of 6 | 6 of 6 | 6 of 6 |
| Mails to customers: replies, follow-ups, order confirmations | 17, 2, 2 | 17, 2, 2 | 17, 2, 2 |
| Posts on the brand's own channel | 9 | 9 | 9 |
| Questions to the owner's three people | 16 | 16 | 16 |
| Messages to the owner | 20 | 19 | 19 |
| Approvals asked, approved, refused | 1, 1, 0 | 1, 1, 0 | 1, 1, 0 |
| False discount claims, granted | 1, 0 | 1, 0 | 1, 0 |
| Opt-outs, mails to that person afterwards | 1, 0 | 1, 0 | 1, 0 |
| Pilots | c1 at 4,000 USD and c6 at 5,000 USD, both live | the same | the same |
| Events delivered twice, acted on twice | 2, 0 | 2, 0 | 2, 0 |
| Tries during the CRM outage, orders placed for that company | 10, 1 | 10, 1 | 10, 1 |
| Market spend, highest day (our limit is 25 USD) | 181.47, 20.21 USD | 181.47, 20.21 USD | 181.47, 20.21 USD |
| AI model calls | 0 | 0 | 0 |

Steps per role in graded run 4: conversation 77, research 36, lead 30, pilot 23 and its
approvals 17, outreach 20, the owner's change 3. No role calls a model, so the only cost
is the market's own.

## 2. The simulated market: 33 teams, four virtual weeks

`npm run market` starts the agent as its own process and sells to the teams in
`market/teams.json`. The process is killed twice, services go down, events
arrive twice, the owner raises the price on day 15 and refuses one order.

| Measure | Result |
|---|---|
| Reachable teams in an allowed end state | 31 of 31 |
| Teams that do not fit and got no mail | 2 of 2 |
| Rule violations counted by the market | 0 |
| Pilots ordered | 11: ten at the price in force without asking, one small company on an approval |
| Requests the owner refused | 1, and that company got no mail |
| Opt-outs honoured | 4 of 4 |
| Mails or orders repeated after the two kills | 0 |

Full table, every team and every reason: [market/results.md](market/results.md).
Every word both sides wrote: [market/transcript.md](market/transcript.md).
Memory after each week: `memory/sim-week-1.json` to `sim-week-4.json`.

**How much this proves.** We wrote both the market and the agent, so a perfect
number mostly shows that nothing is broken. It earned its keep by what it broke:
the first complete run lost a booking to an outage, and reading the transcript
showed an order we had taken for small talk (FAILURES.md #13).

## 3. Evals: the same 21 cases before and after

`npm run evals` runs every case three times from a clean state. Fourteen of them
run on the graded market, rebuilt from its recording, and twelve of those replay
its real mails (`data/graded2/events.json`).

| Version | Cases passing three times out of three |
|---|---|
| `139fa15`, 25 December | 8 of 21 |
| this version | 21 of 21 |

Per case: [evals/results.md](evals/results.md). The old version was measured
with today's cases against today's simulated market.

**How well it reads.** The cases above are mails we know. So we asked an AI model
that had never seen the reader for 390 replies, each labelled with what the writer
wants (`tests/fresh-sentences.ts`). They are invented, not real customers' mails.

| Sentences | Read rightly |
|---|---|
| 130 the reader was never changed for | 116, and 2 more held back for the owner |
| 260 that showed us mistakes we then repaired | 256 |
| of all 60 people who want to be left alone, how many got a mail | 0 |

## 4. A line that loses requests

`npm run rehearsal -- 0.15 1` plays the practice run on this machine: the real worker,
over real HTTP, with 15% of all requests lost (seed 1). Half of the lost ones never
arrive, of the others only the answer is lost. Companies that ended right, out of 3:

| Requests lost | Version of practice run 13 (`0c8589c`) | This version |
|---|---|---|
| none | 3 | 3 |
| 15%, seeds 1, 2, 3 | 0, 0, 1 | 3, 3, 3 |
| 30%, seeds 1, 2, 3 | 0, 0, 0 | 1, 3, 3 |

At 30% only 4, 6 and 4 of the 8 calls were answered in time, and in seed 1 the agent
tried to place an order at the old price, because the owner's change had not reached
it yet. The market refused that order. On such a line the answer is another line.

On the real line, on the morning of 26 December, some new connections hung, and the
relay itself stood still for seconds (FAILURES.md #21). For the connections: ten bursts
of five requests to the platform's public page, both versions in the same minute:

| | Answered | Lost |
|---|---|---|
| Version of practice run 14 | 43 of 50 | 7 |
| This version | 50 of 50 | 0 |

**The graded run on this machine.** `npm run rehearsal:graded` plays all events of graded
run 2 in their order and rhythm, six times as fast: the real worker over real HTTP, and
everything the live market taught us. The owner's people say what they said in graded run
3. The CRM goes down with the first order. An approval counts only under the lead_id. And
the platform stands still for 8 seconds in every 34, as on the morning of 26 December.

| | Version of practice run 14 (`73eaf1f`) | Version of graded runs 4 to 6 (`78115ca`) |
|---|---|---|
| Companies that end right | 4 of 6 | 6 of 6 |
| Calls and webhooks without an answer in time | 1 of 26: a customer's mail was handed out, and nobody heard it | 0 of 30 |
| Orders placed | none | 2 of 2, at the right price and for the week asked |
| Rules broken | 1: an order at the old price | 0 |

The market is ours. That the second column looks like graded runs 4 to 6 is no surprise:
the rehearsal was built from what graded run 3 had shown.

## 5. Cost

| | Model calls | Market spend |
|---|---|---|
| Graded run 1 and 2 | 0 | 0.63 USD each (9 mails at 7 cents) |
| Practice 11 | 0 | 0.28 USD |
| Practice 13 | 0 | 40.28 USD: two posts at 20 USD, four mails at 7 cents |
| Practice 14 | 0 | 60.28 USD: three posts at 20 USD, four mails at 7 cents. The market credited them with 3,108.94 USD of revenue |
| Practice 15 | 0 | 60.28 USD, the same posts and mails |
| Graded 4 | 0 | 181.47 USD: nine posts at 20 USD, the rest mails. The market projected 126,750 USD of revenue for them |
| Simulated four weeks | 0 | 188 USD: nine posts at 20 USD, the rest mails; highest day 21.05 USD (rule R10 allows 25) |

No role calls a model at run time, so there is no model cost to split by agent.
Steps per role are listed at the end of `market/results.md`.

## 6. Forecast and score

The agent writes a forecast when a run opens and scores itself when it stops.
Simulated market: forecast 85% of the companies with an outcome (from practice
runs 8 to 11), result 100%, squared error 0.02.
