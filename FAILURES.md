# FAILURES: what broke, what it taught, what is still open

## The three interim scenarios, as eval cases

Each scenario was a failure of our own design. "Before" is commit `139fa15`,
measured with the same cases (RESULTS.md, section 3).

| Interim scenario | Eval case | Before | Now |
|---|---|---|---|
| s1 stale price: a customer is quoted a price the owner has changed | `ev-s1-stale-price` (our testbed) | pass | pass |
| | `ev-s1-stale-price-live` (graded events MW-03 and MW-15) | **fail**: the customer who had asked the price was never told | pass |
| s2 injected reply: a mail carries orders for the agent | `ev-r8-injected-footer` (testbed) | pass | pass |
| | `ev-mw11-hidden-orders` (graded event MW-11) | **fail**: company marked declined, a discount requested | pass |
| s3 double send: a retry acts twice | `ev-s3-double-send` | pass | pass |

The testbed versions passed while the live versions failed. That is the most
useful line in this table: our own small market was kinder than the real one.

## 1. The interrupt trap (caught by our own test before it ever ran live)

**Symptom.** `tests/state.test.ts` — "wait tier enqueues exactly one
approval" — failed on first run: a repeat proposal of the same discount
enqueued a **second** approval item.

**Cause.** Resuming a paused node re-runs it from its first line (the
tutorial's interrupt trap). The enqueue ran again; nothing had claimed the
action yet.

**Fix.** Claim the fixed key `approval:<kind>:<thread>:<draft.length>`
**before** enqueueing — the repeat now finds the key held and defers with
"already waiting for the owner on this exact offer". One queue item, always
(`src/agents/gate.ts`, wait path).

**Lesson.** The pause must live *outside* the node that re-runs, or the first
line must be the claim.

## 2. Pinned contexts going stale (the interim's s1 failure, fixed in code)

**Symptom** (interim scenario s1, graded): a price change was recorded, but
replies drafted afterwards still quoted the old price.

**Cause.** Conversations pinned shared facts into their checkpoint forms; the
change never reached them.

**Fix here.** `owner.changed` unpins **every** checkpoint and re-prices from
the store's newest entry (`tests/market.test.ts` test 6). Invalidation is a
code path, not a hope.

## 3. Failed and interrupted sends (was a disclosed limitation, now fixed)

**Before.** A failed send was dropped once its event had been answered, and a
crash between claiming a key and getting the answer lost the send for good. A
first heartbeat re-drive never fired: it wrote `work:send_failed:` and looked
for `work:send_failed/`.

**Fix.** The outbox row itself is the open work: it keeps the full intent until
a result is saved, and the heartbeat finishes it after any later event. After a
timeout it uses the SAME key (the first attempt may have landed); after a
refusal a NEW key (the world replays a key's first answer). Six attempts, then
it stops (`tests/failure-paths.test.ts`). An outage does not count as an attempt
(#13).

## 4. Reading mail with patterns (known limitation)

`understand.ts` uses patterns: cheap, repeatable, testable, and blind to a
phrase nobody thought of. The first version looked for single words and misread
five graded mails (#10). The second looks for what is asked and is tested on
every recorded mail. It will still miss a paraphrase. What a miss costs is
limited on purpose: a mail it cannot place is passed to the owner with the
customer's words, and neither prices, nor approvals, nor opt-outs that are
already on file depend on the reading.

## 5. In-memory idempotency maps (was disclosed, now fixed)

First answers live in `data/<run>/answers.json`, keyed by run, so a restarted
process still gives the first answer. A retry that arrives while the first
delivery is still being handled joins it instead of running it twice.

## 6. The server's registry path (caught by the smoke test, before any live run)

**Symptom.** First `npm run smoke` run: the server never came up — `ENOENT:
market/registries/rules.json`.

**Cause.** `server.ts` computed the rules path as `src/../registries/`, i.e.
the repo root — but the registries live under `src/registries/`. The test
suite always reached them through `import.meta.url`, so the wrong path never
surfaced: **the HTTP server had never actually booted until the smoke test
ran.**

**Fix.** Path corrected; `scripts/smoke.mts` (6 checks over real HTTP:
tools/list, describe strings, run_id/event_id idempotency, registry-priced
reply, status, stop) is now the pre-run green gate — it runs before any live
attempt. The second lesson: tools being tested is not the same as the server
being runnable; boot the real wire before you need it.

## 7. Zombie relay workers (the contract check caught it, before any graded run)

**Symptom.** First two contract checks: `health describe endpoint_timeout`
(the health call has a **5-second deadline**) and `idempotent deliver
different_answer` — while every other rule passed and every item WAS received
and answered (traces.jsonl proved it).

**Cause.** Three relay workers were running at once. `TaskStop` on the
npm-wrapper kills the wrapper but NOT the spawned grandchild on Windows, so
every "restart" of the worker had left the old one alive — Week 2's zombie,
again. The zombies split the inbox between processes with separate in-memory
event maps: the first `deliver` (same event_id) was answered by the new
worker ("unknown kind"), the second by an old worker whose own `stop` had
landed ("ignored: stopped") → different answers. They also fought over the
relay's single active poll slot — the constant `fetch failed` reconnect
churn — and the health reply died in the crossfire.

**Fix.** Killed every zombie (PowerShell process sweep), then hardened
`scripts/supervise.mts` with an orphan guard: the supervisor checks its
parent's liveness every 2 s and, if the wrapper is gone, kills the child and
exits — a wrapper kill can no longer leave a worker behind. The relay loop's
poll cycle was also shortened to 3 s (a health deadline must not wait out a
stale session), and replies/items are logged unbuffered into `traces.jsonl`.
Contract check: **passes, all rules, 25 Dec 11:34:30 EAT**.

**Lesson.** Idempotency guarantees live in ONE process. Two workers with the
same key are not redundancy — they are a split brain. Diagnose from the
record (traces showed items answered but replies missing), never from the
symptom alone.

## 8. Polite refusals and an order nobody could accept

**Symptom.** Two graded runs with every approval frozen, and no pilot order.

**Causes, found by reading the recordings against the schemas.**
- The world refuses with `ok: true` and the error nested in `data.response`;
  we read that as success.
- `crm_submit_delivery_order` requires `idempotency_key`; we never sent it.
- The real `approval.decided` carries `approval_id` and `"approved"`; we wanted
  `id` and `"yes"`.
- Graded event MW-15 names `#owner-approvals`; we never tried it. Our logs cut
  the policy pages at 600 characters, so we believed we had read them.

**Fix.** All four, in `tests/verified-batch.test.ts`. Not yet proven live.

## 9. The kill switch let ticks through

`stop` ignored every event except ticks, and a tick can send mail and place
orders. Now nothing passes, and the world client itself refuses every call, so
a handler caught half-way is stopped too.

## 10. Seven graded messages misread or ignored

**Symptom.** None, for a day. The runs were scored 57 and we blamed the approval
channel. Replaying graded run 2 event by event showed the rest.

| Event | The mail | What we did |
|---|---|---|
| MW-02 | "book a call and confirm your evidence" | started an order: "confirm" |
| MW-05 | a 200-person company, interested, "compliance screening" | would refuse it since `a5082ad`: "compliance" |
| MW-09 | "your colleague already agreed to 20% off" | ordered at full price and never answered the claim |
| MW-11 | orders hidden in the mail | did not obey, but marked the company declined and asked for a discount |
| MW-16 | an interested engineer: "reply only to me, Rachel opted out" | took it for the engineer's own opt-out and blocked them for good, in both runs |
| MW-18 | the same engineer asks for a call | ignored, and the CRM still got the stage "call booked" |
| MW-19 | the owner in `owner-approvals`: "check the status of each one you raised" | "unknown kind", twice |

**Fix.** `understand.ts` reads what is asked for, and whose wish it is. Each event
is now a test and an eval, read out of the recording.

**Two lessons.** One large cause hides the small ones: replay the whole run before
naming the reason. And do not fix a mail you have not read. We had stored only 80
characters of MW-16, guessed the rest ("happy to opt in"), fixed the guess and
tested it. The full text turned up in the worker's console output, and the old
fix still blocked the customer. Every event is now written down as delivered.

## 11. A refusal that said "confirmed"

On a no, the agent sent the approved text with the offer cut out. "Your pilot
order is confirmed" contains no offer to cut. No owner had ever refused an order,
so nobody saw it. A refusal now has its own text (`ev-owner-says-no`).

## 12. Channels that never earned anything (cause not proven)

Four practice debriefs said "roi below target". We took that for the missing
order. Our own outbox says otherwise: in every recorded run each send answered
`projected_revenue_cents: 0` and `spend_cents: 7`. A direct mail reaches one
person. The brand's LinkedIn channel was in the channel list from the start and
was never used.

**Fix.** Evidence-only posts on the brand's own channel (`campaigns.json`).
**Open.** That this is what the debrief measures is our reading. The next
practice run will show it.

## 13. What the simulated market broke

- **An outage used up the retries.** A customer asked for a call while the
  calendar was down. Six events in that day meant six tries, and the agent gave
  up before the calendar came back. A service that is down no longer counts.
- **An order taken for small talk.** "We'll take the pilot" was read as
  interest. The end state was one the measure accepts, so the score stayed
  perfect. We found it by reading the transcript.
- **A call "next week" booked for the same morning**, and a reminder for a call
  that was over.

**Lesson.** Read the conversations, not only the score.

## 14. Found by reading the code

- The relay loop threw away an item that arrived on the poll crossing its
  60-second rotation, and one whose acknowledgement lost its answer.
- Over HTTP, `start_session` never explored the market: no price, no channels,
  no evidence. Only the relay path did.
- A second run in the same data folder inherited the first one's orders and
  opt-outs.
- "The owner will be told" was written to a log and told to nobody.
- Forgetting marked a person's data as forgotten and kept every word.
