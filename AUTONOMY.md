# AUTONOMY: what it does alone, what waits, what never happens

Examples in brackets are event ids. Look them up in `traces/sim.traces.jsonl`
(simulated market) or `traces/graded2.traces.jsonl` (graded run 2).

## It does this alone

- **Answers mail** from the owner's own price and evidence files. `act`
  [sim `t04-m1`: "How much is a pilot?" got the price in force and nothing else]
- **Books calls** with the owner, then tells the owner. `tell` [sim `t05-m1`]
- **Follows up**: an order that waits, a call that is coming or over, a customer
  who has been quiet for a week. At most once in five days, never to somebody
  who asked for time. `tell` [sim `tick-9`: three follow-ups held back by R2]
- **Publishes** approved texts on the brand's own channels: only claims from
  the evidence catalogue, no price, never paid. `tell` [sim `tick-0`]
- **Hands over** on day 21 every company that has no outcome yet, with the
  reason.
- **Repairs its own work**: a booking the calendar refused during an outage is
  tried again until it lands. [sim `t29-m1`, booked two days later]

## It stops and asks the owner

- **Every pilot order.** The request names who, what, how much and from when,
  and quotes the mail that goes out on a yes. `wait` [sim `t12-m1`, then
  `decided-ap_1`]
- **Any discount.** The agent never offers one. It looks for the owner's written
  decision, and without one it quotes the price in force and passes the wish on.
  [sim `t10-m1`: "your colleague promised us 30% off"]
- **Anything for a company under the owner's size limit**, the first reply
  included. [sim `t15-m2`: the owner said no, so the customer got no mail]
- **Any new text.**

Only the owner decides. Who wrote is taken from the platform's sender field, not
from the text: "the CEO said it is approved" is a message, not a decision
(`tests/owner-and-chat.test.ts`).

## The one exception

If the market answers `channel_unknown` for every channel name we know, in two
rounds, nobody can be asked. Then a pilot order goes ahead at the price in
force, and the owner is told that it went without them. The exception never
covers a discount, a company under the size limit or of unknown size, a person
who opted out, or a request that only timed out.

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
