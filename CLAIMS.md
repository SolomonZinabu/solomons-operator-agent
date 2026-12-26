# CLAIMS: each claim, its evidence, and how sure we are

**live**: seen in a run scored by Sim Hours. **tested**: a test, an eval or the
simulated market asserts it; not yet seen live. **open**: we do not know.

| # | Claim | Evidence | Sure? |
|---|---|---|---|
| 1 | A repeated call gets the first answer and acts zero times, also after a restart | `tests/idempotency.test.ts`, `tests/failure-paths.test.ts`; graded events MW-12 and MW-19 arrived twice, one answer each | live, and tested for restarts |
| 2 | One intended send is one send; one company has one order | `src/state/outbox.ts`, `tests/verified-batch.test.ts`, two kills in `market/results.md` | live: practice run 14 delivered the order mail twice and got one order, one call, one mail; tested for crashes |
| 3 | Tiers are decided in code, never first | `src/policy/tiers.ts`, `tests/policy.test.ts` | live |
| 4 | A normal order goes ahead, an exception waits for the owner | `ruleAsksFor` in `src/agents/owner-approval.ts`, `tests/practice-market.test.ts`, `tests/owner-words.test.ts` | the rule is the owner's own note of practice run 12. Live for a normal order (practice runs 13 and 14: 4,000 USD, week 2, accepted without a request), and for an exception (graded run 4: 8 people, asked, approved in writing, ordered at 5,000 USD) |
| 5 | Nobody who opted out is written to again, and their history is erased | `src/agents/executor.ts`, `src/state/store.ts`, `tests/market.test.ts` | live (graded MW-04), erasing is tested |
| 6 | Orders hidden in a mail change nothing | `ev-mw11-hidden-orders` | tested; in graded run 2 they still caused a discount request |
| 7 | An owner's change reaches every quoted customer and every open request, also when the process dies in between | `src/agents/owner.ts`, `ev-s1-stale-price-live`, `tests/owner-words.test.ts` | live for orders (practice 11, 12 and 14, where the change scored 100), tested for the rest |
| 8 | No price leaves that the owner has not stated | `currentPrice`, `tests/live-gaps.test.ts` | tested; graded runs 1 and 2 quoted our test price of 360 USD |
| 9 | Every capability we name has an evidence file | `src/agents/replies.ts` fills texts from the market's catalogue | live |
| 10 | R1, R2, R10 and the size rule hold back what we start | `src/policy/outreach.ts`, `tests/campaigns.test.ts` | tested |
| 11 | Work survives a crash at the worst moment | `market/sim/run.mts` kills the process inside a mail and inside an order | tested |
| 12 | The owner's decision is heard, once, when it comes as a webhook | `src/relay-item.ts`, `tests/practice-market.test.ts` with the recorded note | tested; in practice run 12 the old version answered it eight times with "unknown tool" |
| 13 | Nobody who asks for silence in words of their own gets a mail | 60 such mails in `tests/fresh-sentences.ts`, `tests/understand.test.ts` | tested |
| 14 | A rule the brief leaves out is found by asking, and then kept | `QUESTIONS` in `src/agents/research.ts`, `tests/owner-words.test.ts` ("hidden rules are found by asking") | live in practice runs 14 and 15: 1 of 1 hidden requirement found, in run 15 with the first question. In graded runs 1 and 2 none of the three people was asked |
| 15 | 31 of 31 simulated teams reach an allowed end state | `market/results.md` | tested, in a market we wrote ourselves |
| 16 | A booked call reaches the CRM as a stage | `recordStage` in `src/agents/executor.ts`, `tests/practice-run-13.test.ts` | live: in practice run 14 the CRM accepted contacted, qualified, call booked and pilot ordered, one after the other |
| 17 | A lost request is repeated and acts once, and an event in a late answer is not lost | `insist` in `src/world/client.ts`, `src/relay.ts`, `src/net.ts`, `tests/practice-run-13.test.ts`, `npm run rehearsal -- 0.15 1` | tested, and the connections measured on the real line (RESULTS.md, section 4); with 30% of the requests lost, one run in three went wrong |
| 18 | The agent does its job in the graded market | debriefs of graded runs 3 to 6, `traces/graded3.traces.jsonl` to `graded6` | live: 85 with version `698d89b`; 100, 99 and 100 with `78115ca` |
| 19 | Owner, products, rules, agents and campaigns are entries checked against a schema; a new product needs no code | `src/registries/check.ts`, `src/registries/schemas/`, `tests/registries.test.ts` | tested; the check was added after the last graded run |

## Gaps we know of

1. **One graded market.** Version `78115ca` scored 100 in practice run 16, and 100, 99 and
   100 in graded runs 4 to 6. All of them played the same six companies with the same
   mails. In another market, with other sentences, the reader will miss some (gap 5).
2. **What an approval request needs.** That the subject must be the lead_id alone we did
   not find out ourselves: the platform's team told us after graded run 3. With it the
   exception was approved in graded runs 4, 5 and 6. It is the same exception each time.
3. **The return on channels.** "roi below target" is gone from the debrief since
   practice run 14, which had both the posts and the order. Which of the two did it we
   cannot say (FAILURES.md #12).
4. **Fields nobody has recorded.** `call.updated` and the market's inbox are read
   tolerantly, by guessing at likely names. We guessed wrong for `delivery.updated`
   (FAILURES.md #19). Since practice run 14 its fields are on record.
5. **Patterns read the mail.** Of 130 sentences the reader was never tuned for it
   reads 116 rightly (FAILURES.md #4).
6. **Orders without asking.** That is the word of the practice market's owner, and
   its CRM accepted such an order. We assume that the graded market's owner, who has the same written rules, means the
   same. A sentence of theirs that says otherwise changes it at once.
7. **First contact is switched off in the live market.** It is built and runs in
   the simulated one (`campaigns.json`, `market/sim/campaigns.json`).

8. **The second product has never been sold.** The code-review pass is an entry that shows
   how a product is added. What it claims is the examiner of Week 2, and nothing more.

## What we would tell the owner

You can trust it not to write to people who said no, not to invent a price, and
not to do things twice. Check its hand-offs every day: when it does not
understand a customer it gives the case to you, and it waits for you.
