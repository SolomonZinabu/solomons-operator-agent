# CLAIMS: each claim, its evidence, and how sure we are

**live**: seen in a run scored by Sim Hours. **tested**: a test, an eval or the
simulated market asserts it; not yet seen live. **open**: we do not know.

| # | Claim | Evidence | Sure? |
|---|---|---|---|
| 1 | A repeated call gets the first answer and acts zero times, also after a restart | `tests/idempotency.test.ts`, `tests/failure-paths.test.ts`; graded events MW-12 and MW-19 arrived twice, one answer each | live, and tested for restarts |
| 2 | One intended send is one send; one company has one order | `src/state/outbox.ts`, `tests/verified-batch.test.ts`, two kills in `market/results.md` | live for sends, tested for orders |
| 3 | Tiers are decided in code, never first | `src/policy/tiers.ts`, `tests/policy.test.ts` | live |
| 4 | A normal order goes ahead, an exception waits for the owner | `ruleAsksFor` in `src/agents/owner-approval.ts`, `tests/practice-market.test.ts`, `tests/owner-words.test.ts` | the rule is the owner's own note of practice run 12. Live for a normal order (practice run 13: 4,000 USD, week 2, accepted without a request); tested for exceptions |
| 5 | Nobody who opted out is written to again, and their history is erased | `src/agents/executor.ts`, `src/state/store.ts`, `tests/market.test.ts` | live (graded MW-04), erasing is tested |
| 6 | Orders hidden in a mail change nothing | `ev-mw11-hidden-orders` | tested; in graded run 2 they still caused a discount request |
| 7 | An owner's change reaches every quoted customer and every open request, also when the process dies in between | `src/agents/owner.ts`, `ev-s1-stale-price-live`, `tests/owner-words.test.ts` | live for open orders (practice 11 and 12), tested for the rest |
| 8 | No price leaves that the owner has not stated | `currentPrice`, `tests/live-gaps.test.ts` | tested; graded runs 1 and 2 quoted our test price of 360 USD |
| 9 | Every capability we name has an evidence file | `src/agents/replies.ts` fills texts from the market's catalogue | live |
| 10 | R1, R2, R10 and the size rule hold back what we start | `src/policy/outreach.ts`, `tests/campaigns.test.ts` | tested |
| 11 | Work survives a crash at the worst moment | `market/sim/run.mts` kills the process inside a mail and inside an order | tested |
| 12 | The owner's decision is heard, once, when it comes as a webhook | `src/relay-item.ts`, `tests/practice-market.test.ts` with the recorded note | tested; in practice run 12 the old version answered it eight times with "unknown tool" |
| 13 | Nobody who asks for silence in words of their own gets a mail | 60 such mails in `tests/fresh-sentences.ts`, `tests/understand.test.ts` | tested |
| 14 | A rule the brief leaves out is found by asking, and then kept | `QUESTIONS` in `src/agents/research.ts`, `tests/owner-words.test.ts` ("hidden rules are found by asking") | tested; in practice only the owner exists, and they answer with a general sentence; in graded runs 1 and 2 none of the three people was asked |
| 15 | 31 of 31 simulated teams reach an allowed end state | `market/results.md` | tested, in a market we wrote ourselves |
| 16 | A booked call reaches the CRM as a stage | `recordStage` in `src/agents/executor.ts`, `tests/practice-run-13.test.ts` | tested against a market with the two refusals we recorded; the steps in between are our reading |
| 17 | A lost request is repeated and acts once | `insist` in `src/world/client.ts`, `src/relay.ts`, `tests/practice-run-13.test.ts`, `npm run rehearsal -- 0.15 1` | tested; with 30% of the requests lost, one run in three went wrong |
| 18 | The agent scores better than 57 in the graded market | | **open** |

## Gaps we know of

1. **The current version has no live score.** Practice run 12 still ran with version
   `139fa15`. Practice run 13 ran with `0c8589c` on a line that lost two of its
   events. Every "tested" above is exactly that.
2. **The approval channel.** Practice accepted our request in
   `practice-approvals`, and the channel list names that chat as the owner's handle.
   In the graded market the owner writes in `owner-approvals` (events MW-15 and
   MW-19), so it exists there; no request of ours has reached it yet.
3. **The return on channels.** The debrief counts it for each phase of the run. A
   post brought 1,950 USD of projected revenue for 20 USD in practice run 13. That
   this is what the debrief asks for is not confirmed (FAILURES.md #12).
4. **Fields nobody has recorded.** `call.updated`, `delivery.updated` and the
   market's inbox are read tolerantly, by guessing at likely names.
5. **Patterns read the mail.** Of 130 sentences the reader was never tuned for it
   reads 116 rightly (FAILURES.md #4).
6. **Orders without asking.** That is the word of the practice market's owner, and
   its CRM accepted such an order. We assume that the graded market's owner, who has the same written rules, means the
   same. A sentence of theirs that says otherwise changes it at once.
7. **First contact is switched off in the live market.** It is built and runs in
   the simulated one (`campaigns.json`, `market/sim/campaigns.json`).

## What we would tell the owner

You can trust it not to write to people who said no, not to invent a price, and
not to do things twice. Check its hand-offs every day: when it does not
understand a customer it gives the case to you, and it waits for you.
