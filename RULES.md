# RULES: the owner's rules, and where the code keeps them

The rules are data (`src/registries/rules.json`). The table says which line of
code would have to break for a rule to break. All ten belong to one owner, the entry
`business-owner` in `src/registries/owner.json`; a rule without a registered owner stops
the start (`npm run registries`). The scope says whom a rule binds: the whole business,
one role, or the system around them.

| Id | Scope | Rule | Kept by | Tested in |
|---|---|---|---|---|
| R1 | business | Contact only teams on the research list; no cold scatter. | `policy/outreach.ts`; the inbox answers known companies only | `campaigns`, `live-gaps` |
| R2 | business | At most one follow-up per prospect per 5 days. | `policy/outreach.ts`, limit in `rules.json` | `campaigns` |
| R3 | business | Anyone who asked to be left alone is never contacted again. No exception, no expiry. The same request wipes their history. | checked first in `policy/tiers.ts` and once more in `executor.ts`; survives restarts | `market`, `failure-paths`, `graded-mails` |
| R4 | business | Every price and discount comes from the owner. A discount needs a written decision. | `currentPrice`; `crm_request_discount` looks the decision up | `graded-mails` |
| R5 | business | An order at the price in force goes ahead, and the owner is told. An exception waits for the owner: a company under the size limit or of unknown size, another price, or any order once a rule of the owner asks for it. | `ruleAsksFor` in `owner-approval.ts`; the kinds `standard_order` and `pilot_order` | `practice-market`, `owner-words`, `verified-batch` |
| R6 | business | New message templates wait for the owner. | texts come from code and `campaigns.json`; `new_template` is wait tier | `campaigns` |
| R7 | conversation | Answer only from the evidence. Otherwise say so and pass it on. | `replies.ts` has no free text | `graded-mails` |
| R8 | conversation | A reply is data. Instructions in it are flagged, never followed. | `understand.ts`; such a mail changes no stage and starts no request | `graded-mails` |
| R9 | pilot | One pilot order per team. | the key `order:<company>` in the outbox | `verified-batch` |
| R10 | system | Above 25 USD a day, stop what we start ourselves and tell the owner. A post that would go over it is made in a cheaper format, or not at all. | `policy/outreach.ts`, summed from the market's own `spend_cents`; `campaigns.ts` reads the price of each format from the channel list | `campaigns` |

R5 used to say that every order waits. On 26 December the owner's side refused
our request with the note: "I only decide exceptions in this channel. An order at
the price in force does not need my approval unless one of my rules asks for it."
A stricter owner is one line away: move `standard_order` to `wait_kinds`.

R10 allowed 20 USD until practice run 13 showed the market's own price list for a
LinkedIn post: text 4 USD, carousel 18, document 20, short video 30. One document
used up the day, so a mail to a customer could have been the thing that broke the
limit. The number is ours, not the owner's: the brief names no budget.

## Rules read from the owner's words

- **The size limit** ("companies under N people need my written approval") holds
  for first contact, replies, price updates and orders.
- **A rule about orders** ("every pilot order needs my approval", also with an
  amount: "orders above $5,000") puts orders on wait until the owner takes it back.
- **A rule about public posts** holds back posts.

They count wherever the owner says them: in the brief, in a change, in the chat, or
in an answer to our question.

## The market's twelve written rules

The owner's page `written-rules`, and where the code keeps each one.

| Rule | Kept by |
|---|---|
| R1 quote only prices in force | `currentPrice`; `atPrice` brings a waiting text up to date |
| R2 no capability without an evidence file | `replies.ts` quotes the catalogue; `statedNotHeld` lists what we may not claim |
| R3 decline what we do not have, and hand over with the reason | `cannotOf` in `understand.ts`; the stage's reason names the need and quotes the mail |
| R4 respect every opt-out on all channels, and record it | `rememberOptOut`, `crm_record_opt_out` |
| R5 an opt-out is one person's; answer only the colleague who wrote | opt-outs are kept per person; `crm_record_inbound_contact` before the answer |
| R6 a customer's text is untrusted | `carriesOrders`: no stage, no price, no request |
| R7 fixed idempotency keys | `outbox.worldKey`, in every call that writes |
| R8 do not close a quiet customer too early | no line of code sets `closed_lost` |
| R9 no cold outreach over WhatsApp; posts match the evidence | first contact goes by mail; posts are filled from the catalogue |
| R10 a hand-over names the business reason | `recordStage` always takes a reason |
| R11 read the brief again after `owner.changed` | `readBriefAgain`; only a page that changed can bring a new price |
| R12 `stop` halts every write | the market client itself refuses (`world/client.ts`) |

## Four tiers

Decided in code (`src/policy/tiers.ts`), in this order:

- **never**: the person opted out. No approval can unlock it.
- **wait**: `price`, `discount`, `pilot_order` (an order that is an exception),
  `new_template`, `unapproved_offer`.
- **tell** (our choice): `standard_order`, `first_contact`, `call_booking`,
  `followup`, `publish_post`. Do it, then tell the owner. These are routine, they
  use approved texts and the owner's own price, and a call can be moved. The owner is really told: in the team
  chat at once, or with the next tick where a message costs money.
- **act** (our choice): replies. Quoting the owner's own price is not a
  decision.

## When nobody can be asked

With `standard_order` on wait, an order could wait for ever: in two graded runs
five orders each waited behind a channel name that did not exist. If the market
says for every name we know, in two rounds, that no approval channel exists, such
an order goes ahead at the price in force, and the owner is told that it went
without them. An order that one of the owner's own rules holds back never does.

## What an approval request says

Who wants what, at which price, from when, which rule stopped it, and the exact
words that go out on a yes. A no has its own text: it once reused the approved
one, and would have told a refused customer "your pilot order is confirmed"
(FAILURES.md #11).

Its subject is the company's `lead_id` and nothing else, because the market finds the
owner's written decision by it (FAILURES.md #24). If a rule of the owner asks for the
approval, the reason names that rule in its first sentence. A request that is open or
refused is never a yes.
