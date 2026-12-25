# CLAIMS — each claim, its evidence, and how confident we are

Confidence: **proven** (a test or exported record asserts it), **expected**
(design guarantees it; live-run confirmation pending), **disclosed** (known
gap, stated rather than hidden).

| # | Claim | Evidence | Confidence |
|---|---|---|---|
| 1 | Every contract tool is idempotent by its key; a retry returns the first answer and acts zero times | `tests/idempotency.test.ts` (4 tests) | proven |
| 2 | Every irreversible action claims a fixed outbox key before acting; one intended send = one send | `src/state/outbox.ts`, `tests/state.test.ts`, market tests 1 & 3 | proven |
| 3 | Tiers are decided in code, never-first, same answer on message 1 and 40 | `src/policy/tiers.ts`, `tests/policy.test.ts` (5 tests) | proven |
| 4 | Money decisions always wait for the owner; approvals carry what/evidence/rule/on_yes/on_no | `src/registries/rules.json`, `src/state/approvals.ts`, market tests 2–4 | proven |
| 5 | An opt-out is forever, wipes history, and survives a process restart | `src/agents/dispatch.ts` (R3 path), `src/contract/tools.ts` (rehydrate), market test 5 | proven |
| 6 | Instructions embedded in mail are flagged, never followed; injected numbers never reach a draft | `src/agents/dispatch.ts` (R8 regexes), market test 2 | proven |
| 7 | An owner change unpins every context and re-prices the next reply | `src/agents/dispatch.ts` (owner.changed), market test 6 | proven |
| 8 | The interrupt trap enqueues exactly one approval per paused action | `tests/state.test.ts` (the test that caught the bug — see FAILURES.md #1) | proven |
| 9 | Prices in any reply come only from the registry or an owner change | `src/agents/dispatch.ts: currentPrice` (single read path) | proven |
| 10 | The agent maps onto whatever tool names the live market uses | `src/world/client.ts` discovery-first matching | expected — proven against the testbed only; first live proof is Friday's run |
| 11 | A live send failure surfaces as a deferred event, never a duplicate send | `executeSend` error path | expected — not yet exercised against a live world |
| 12 | A restart mid-run gives first answers again, finishes interrupted sends under their own keys, and stays stopped if stopped | `src/state/outbox.ts`, `src/contract/tools.ts`, `tests/failure-paths.test.ts` | proven (stub world) |
| 13 | Mail intent classification is regex-based and can miss paraphrases | FAILURES.md #4; the wrong side is a missed approval, never a wrong send | disclosed |

## Known gaps (stated, not hidden)

1. **Live-run evidence pending** — every "expected" row above flips to
   "proven" or gets corrected after Friday's run, from `traces.jsonl`.
2. **Pilot orders without an owner decision** — when no approver can be reached
   at all, a pilot order falls back to act-and-tell (AUTONOMY.md).
3. **The approvals channel is unproven** — `owner-approvals` is named by the
   graded world but no request has landed yet (FAILURES.md #8).
4. **R2 cadence, R9 order keys, R10 spend pause** are enforced by the rule
   entries and the tier gate; per-rule tests beyond the five behaviors are
   post-live-run work if the market exercises them.
