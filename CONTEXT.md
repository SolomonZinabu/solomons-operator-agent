# CONTEXT: what each role sees, and where facts live

No role gets "everything". Each one is built from named facts, read at the
moment they are needed, and each fact has one place it is read from.

## Per role

| Role | Enters | From | Size | May write | Kept out |
|---|---|---|---|---|---|
| research-worker | policy pages, lead list, channel list with formats and their prices, the owner's answers | the market's tools, once at the start; the lead list on every tick | at most 8 pages; four or five short questions to each person the brief names, each about one subject, one at a time and only between events; two more if the price or the channel is still unknown; the brief once more after every change | shared facts: price, size rule, rule about orders, approval channel, evidence, names | customers' mails |
| outreach-drafter | one campaign entry, the evidence catalogue, one research card, who is waiting or quiet | `campaigns.json`, `store` | one template, one card | posts, first contact, follow-ups | every price; the text of customers' mails |
| conversation-worker | one message, the price in force, the evidence catalogue, this company's call and order | the event, `store` | the message plus about ten facts | replies, bookings, facts about this person | other companies' facts; any number that is not in force |
| pilot-worker | one order, the price in force, the start week the customer named, what the operations lead says about that week | `approvals`, `store` | one item | orders, order status | the rest of the customer's mail |
| lead-planner | the goal, every company's stage, waiting notes | `store`, the CRM list | one line per company, 15 notes, 1,900 characters per message | reports, hand-offs | what customers wrote, except the quote in a hand-off |

The conversation-worker does see the price, and must: customers ask for it.
What keeps it honest is that there is one reader (`currentPrice` in
`src/agents/context.ts`) and one sentence for it (`priceLine` in
`src/agents/replies.ts`). A message that carries orders for the agent is
answered from a fixed text with no facts in it at all.

## Shared facts have one source

| Fact | Kept as | Read by |
|---|---|---|
| Pilot price | `business:owner_price/pilot_usd` | `currentPrice`, `priceFor` |
| Size rule | `business:min_company_size` | `sizeRule` |
| Rule about orders | `business:order_rule` | `ruleAsksFor` |
| Approval channel | `business:teamchat_stated`, `business:teamchat_channel` | `teamchatCandidates` |
| Evidence, and what we do not hold | `business:evidence`, `business:not_held` | `offerFor` |
| A company's call, order, stage | `work:call/…`, `work:order/…`, `work:stage/…` | `stageOf`, the handlers |

If the CRM refuses a stage, its own stage replaces ours (`recordStage`).

A page never overwrites the owner's own word: pages go stale, the owner's last
message does not. After a change the brief is read again, and only a page whose
text is different may bring a new fact. Two different prices in one text count as
no price, and a price the owner names for one company is not everybody's price.

## When a fact changes

The interim scenario s1 was a price that changed while conversations still held
the old one. Here `owner.changed`, or the owner's words in the chat, does six
things: record the fact, clear every checkpoint, update the CRM's policy, look up
again whether a written discount still holds, tell everybody who was quoted the
old price, and ask again for approvals that were asked at the old price. Texts
waiting to be sent get the new number at the moment they leave (`atPrice`). If the
process dies in between, the rest is done after the restart
(`tests/owner-words.test.ts`).

## Memory

Three scopes: **prospect** (one person), **work** (calls, orders, spend, what we
owe), **business** (goal, price, rules, evidence, opt-outs).

- **Entry:** key, value, source event, time.
- **Replacing:** a newer fact marks the older one replaced and keeps it, so the
  record shows what we believed and when.
- **Bookkeeping** (a clock, a counter) is overwritten. Its history is evidence
  of nothing.
- **Forgetting:** an opt-out erases the person's values, older versions
  included. That something was there, and when it went, stays. The opt-out
  itself stays for good, or we would write to them again. The trace keeps what
  was delivered, because it is the audit record.
- **Between runs:** another run is another market. The old state is moved to
  `runs/<id>/`; only the approval channel that worked comes along.

`memory/sim-week-1.json` to `sim-week-4.json` show the memory at the end of each
simulated week, the other files at the end of each live run.

## Nothing lives in a conversation window

There is no transcript to compact, so no promise can be lost in one. A promise
is a row: an open send in the outbox, a question in the approvals queue, a call
or an order in the store. After a crash those rows are read again
(`tests/failure-paths.test.ts`).
