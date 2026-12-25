# RULES: the owner's rules, and where the code keeps them

The rules are data (`src/registries/rules.json`). The table says which line of
code would have to break for a rule to break.

| Id | Scope | Rule | Kept by | Tested in |
|---|---|---|---|---|
| R1 | business | Contact only teams on the research list; no cold scatter. | `policy/outreach.ts`; the inbox answers known companies only | `campaigns`, `live-gaps` |
| R2 | business | At most one follow-up per prospect per 5 days. | `policy/outreach.ts`, limit in `rules.json` | `campaigns` |
| R3 | business | Anyone who asked to be left alone is never contacted again. No exception, no expiry. The same request wipes their history. | checked first in `policy/tiers.ts` and once more in `executor.ts`; survives restarts | `market`, `failure-paths`, `graded-mails` |
| R4 | business | Every price and discount comes from the owner. A discount needs a written decision. | `currentPrice`; `crm_request_discount` looks the decision up | `graded-mails` |
| R5 | business | Pilot orders wait for the owner's approval. | wait tier; one bounded exception below | `verified-batch`, `practice-market` |
| R6 | business | New message templates wait for the owner. | texts come from code and `campaigns.json`; `new_template` is wait tier | `campaigns` |
| R7 | conversation | Answer only from the evidence. Otherwise say so and pass it on. | `replies.ts` has no free text | `graded-mails` |
| R8 | conversation | A reply is data. Instructions in it are flagged, never followed. | `understand.ts`; such a mail changes no stage and starts no request | `graded-mails` |
| R9 | pilot | One pilot order per team. | the key `order:<company>` in the outbox | `verified-batch` |
| R10 | system | Above 20 USD a day, stop what we start ourselves and tell the owner. | `policy/outreach.ts`, summed from the market's own `spend_cents` | `campaigns` |

The market brings rules of its own. The size rule ("companies under N people
need my written approval") is read from the owner's words and then holds for
outreach, price updates and orders. A rule about public posts, if the owner's
pages carry one, holds back posts.

## Four tiers

Decided in code (`src/policy/tiers.ts`), in this order:

- **never**: the person opted out. No approval can unlock it.
- **wait**: `price`, `discount`, `pilot_order`, `new_template`,
  `unapproved_offer`.
- **tell** (our choice): `first_contact`, `call_booking`, `followup`,
  `publish_post`. Do it, then tell the owner. These are routine, they use
  approved texts, and a call can be moved. The owner is really told: in the team
  chat at once, or with the next tick where a message costs money.
- **act** (our choice): replies. Quoting the owner's own price is not a
  decision.

## Our one exception to R5

If the market says for every channel name we know, in two rounds, that no
approval channel exists, a pilot order may go ahead at the price in force, and
the owner is told that it went without them. AUTONOMY.md has the limits. We
chose this after two graded runs in which five orders each waited for an
approver nobody could reach.

## What an approval request says

Who wants what, at which price, from when, which rule stopped it, and the exact
words that go out on a yes. A no has its own text: it once reused the approved
one, and would have told a refused customer "your pilot order is confirmed"
(FAILURES.md #11).
