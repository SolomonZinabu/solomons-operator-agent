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

## 3. Send failure holds the key (known limitation, disclosed)

If a world send throws, `executeSend` completes the outbox row with the error
and returns deferred — the key is held, so a retry of the *same* event does
not resend. Correct for "don't double-send", too conservative for "retry with
backoff": a genuinely failed send needs a new event or owner action. Open by
design until the live run shows how the platform signals send failures.

## 4. Regex-based intent (known limitation, disclosed)

Mail classification (price / discount / opt-out / instruction-like) is regex
over the body — cheap, deterministic, testable, and blind to paraphrase.
A "please make it cheaper, my boss wants a number" gets the price answer, not
the discount wait. In the live market we accept this: a wrong-tier action on
the *wait* side is a missed approval, never a wrong send; the never- and
money-gates are not regex-dependent (opt-out list, registry prices).

## 5. In-memory idempotency maps (disclosed)

`run_id` / `event_id` / `stop_id` answer maps live in the process. A process
restart mid-run would re-handle an already-answered event — the *action*
level is still protected (outbox keys), so the worst case is a duplicate
deferred/handled answer, never a duplicate send. The live run runs under a
crash supervisor; full event-map persistence is a post-run fix if the platform
restarts us.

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
