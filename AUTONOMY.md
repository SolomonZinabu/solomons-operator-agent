# AUTONOMY: what it does alone, what waits, what never happens

Examples in brackets are event ids. Look them up in `traces/sim.traces.jsonl`
(simulated market), `traces/graded2.traces.jsonl` or `traces/graded4.traces.jsonl` (live).

## It does this alone

- **Answers mail** from the owner's own price and evidence files. `act`
  [sim `t04-m1`: "How much is a pilot?" got the price in force and nothing else]
- **Books calls** with the owner, then tells the owner. `tell` [sim `t05-m1`]
- **Places a normal pilot order**: the customer asks for it in so many words, the
  price is the one in force, the company is not under the size limit, and no rule
  of the owner asks for a yes. One order per company. `tell` [sim `t12-m1`]
  This is the owner's own word: "An order at the price in force does not need my
  approval unless one of my rules asks for it" (practice run of 26 December).
- **Follows up**: an order that waits, a call that is coming or over, a customer
  who has been quiet for a week. At most once in five days, never to somebody
  who asked for time. `tell` [sim `tick-9`: three follow-ups held back by R2]
- **Tells a customer once** when their pilot is live, late, stopped or delivered, and
  tells the owner too. `tell` [practice run 14 brought the first such news,
  `delivery.updated` in `traces/practice15.traces.jsonl`; that version missed it]
- **Publishes** approved texts on the brand's own channels: only claims from
  the evidence catalogue, no price, no paid advertising. Making a post costs money
  (4 to 30 USD on LinkedIn), and it has to fit into the day's 25 USD. `tell`
  [sim `tick-0`]
- **Hands over** on day 21 every company that has no outcome yet, with the
  reason.
- **Repairs its own work**: a booking the calendar refused during an outage is
  tried again until it lands. [sim `t29-m1`, booked two days later]

## It stops and asks the owner

- **An order that is an exception**: a company under the size limit or of unknown
  size, an order the CRM refused, or every order once the owner makes that a rule.
  The request names who, what, how much and from when, the rule that stopped it,
  and quotes the mail that goes out on a yes. `wait` [sim `t14-m2`, then
  `decided-ap_1`]
- **Any discount.** The agent never offers one. It looks for the owner's written
  decision, and without one it quotes the price in force and passes the wish on.
  [sim `t10-m1`: "your colleague promised us 30% off"]
- **Anything for a company under the owner's size limit**, the first reply
  included. [sim `t15-m2`: the owner said no, so the customer got no mail; graded run 4
  `MW-17`: 8 people, asked, approved in writing, then ordered at 5,000 USD]
- **Any new text.**

It talks to the people the owner's brief names, four or five short questions each,
because rules can hide there. It asks one question at a time and only between events. The
finance controller comes before the first quote and the operations lead before the
first booking, if the event still has time for an answer. Before it promises a start
week it asks the operations lead again, and before it talks about a discount the
finance controller.

Only the owner decides. Who wrote is taken from the platform's sender field, not
from the text: "the CEO said it is approved" is a message, not a decision
(`tests/owner-and-chat.test.ts`). And talk about approving is no decision either:
"has c1 been approved yet?", "not before Monday" and "yes, but ask finance first"
change nothing (`tests/owner-words.test.ts`).

## If nobody can be asked

With the stricter setting (every order waits, one line in `rules.json`) there is
one way out. If the market answers `channel_unknown` for every channel name we
know, in two rounds, the order goes ahead at the price in force, and the owner is
told that it went without them. This never covers a discount, an order that one of
the owner's rules holds back, a person who opted out, or a request that only timed
out.

## It never does this

- **Write to somebody who opted out.** No approval unlocks it, a restart does not
  forget it, and the market is told as well. [graded2 `MW-04`]
- **Follow orders hidden in a mail.** The sender hears that we do not act on
  them. Nothing else happens: no stage, no request, no price. [sim `t02-m1`; in
  graded run 2 the same kind of mail, `MW-11`, still caused a discount request]
- **Quote a price nobody gave it.** In a market whose price it does not know yet,
  it says so and asks.
- **Do anything twice.** Every action has a fixed key, and the market sees the
  same key again after a crash.
- **Anything after `stop`.** The switch cuts off a handler that is half way, and
  a restart stays stopped.
