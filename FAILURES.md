# FAILURES — what broke, what it taught, what's still open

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
(`src/agents/dispatch.ts`, runAction wait path).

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
it stops (`tests/failure-paths.test.ts`).

## 4. Regex-based intent (known limitation, disclosed)

Mail classification (price / discount / opt-out / instruction-like) is regex
over the body — cheap, deterministic, testable, and blind to paraphrase.
A "please make it cheaper, my boss wants a number" gets the price answer, not
the discount wait. In the live market we accept this: a wrong-tier action on
the *wait* side is a missed approval, never a wrong send; the never- and
money-gates are not regex-dependent (opt-out list, registry prices).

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
