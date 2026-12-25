# CLAIMS: each claim, its evidence, and how sure we are

**live**: seen in a run scored by Sim Hours. **tested**: a test, an eval or the
simulated market asserts it; not yet seen live. **open**: we do not know.

| # | Claim | Evidence | Sure? |
|---|---|---|---|
| 1 | A repeated call gets the first answer and acts zero times, also after a restart | `tests/idempotency.test.ts`, `tests/failure-paths.test.ts`; graded events MW-12 and MW-19 arrived twice, one answer each | live, and tested for restarts |
| 2 | One intended send is one send; one company has one order | `src/state/outbox.ts`, `tests/verified-batch.test.ts`, two kills in `market/results.md` | live for sends, tested for orders |
| 3 | Tiers are decided in code, never first | `src/policy/tiers.ts`, `tests/policy.test.ts` | live |
| 4 | Pilot orders wait for the owner, with one bounded exception | `src/agents/gate.ts`, AUTONOMY.md, `tests/practice-market.test.ts` | the waiting is live; no approval has been granted live |
| 5 | Nobody who opted out is written to again, and their history is erased | `src/agents/executor.ts`, `src/state/store.ts`, `tests/market.test.ts` | live (graded MW-04), erasing is tested |
| 6 | Orders hidden in a mail change nothing | `ev-mw11-hidden-orders` | tested; in graded run 2 they still caused a discount request |
| 7 | An owner's change reaches every quoted customer and every open request at once | `src/agents/owner.ts`, `ev-s1-stale-price-live` | live for open orders (practice 11), tested for the rest |
| 8 | No price leaves that the owner has not stated | `currentPrice`, `tests/live-gaps.test.ts` | tested; graded runs 1 and 2 quoted our test price of 360 USD |
| 9 | Every capability we name has an evidence file | `src/agents/replies.ts` fills texts from the market's catalogue | live |
| 10 | R1, R2, R10 and the size rule hold back what we start | `src/policy/outreach.ts`, `tests/campaigns.test.ts` | tested |
| 11 | Work survives a crash at the worst moment | `market/sim/run.mts` kills the process inside a mail and inside an order | tested |
| 12 | 31 of 31 simulated teams reach an allowed end state | `market/results.md` | tested, in a market we wrote ourselves |
| 13 | The agent scores better than 57 in the graded market | | **open** |

## Gaps we know of

1. **The current version has no live score.** It was finished while the relay was
   down. Every "tested" above is exactly that.
2. **The approval channel.** In the graded market the owner writes in
   `owner-approvals` (events MW-15 and MW-19), so it exists there. No request of
   ours has been accepted yet, and practice may use another name.
3. **The return on channels.** We believe posts are what "roi below target" asks
   for (FAILURES.md #12). Not confirmed.
4. **Fields nobody has recorded.** `call.updated`, `delivery.updated` and the
   market's inbox are read tolerantly, by guessing at likely names.
5. **Patterns read the mail.** A paraphrase can be missed (FAILURES.md #4).
6. **Pilot orders without a decision.** The exception in AUTONOMY.md is our
   choice, and a stricter owner would switch it off.
7. **First contact is switched off in the live market.** It is built and runs in
   the simulated one (`campaigns.json`, `market/sim/campaigns.json`).

## What we would tell the owner

You can trust it not to write to people who said no, not to invent a price, and
not to do things twice. Check its hand-offs every day: when it does not
understand a customer it gives the case to you, and it waits for you.
