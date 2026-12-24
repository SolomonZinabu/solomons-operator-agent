# OFFER — what we sell in the market

Both products are entries in `src/registries/products.json`, not code. The
second product exists to prove the entries-not-code claim: adding it changed
zero source files.

## 1. Delivery harness (per accepted change)

- **Pilot**: 3 changes for **360 USD**, then **120 USD per accepted change**.
- **Delivery channel**: Factory contract v1 — `describe / submit_order /
  order_status / deliver` (proven in the Week 2 graded run).
- **What we claim** (each claim points at its evidence):
  - Contract check 9/9 rules passed → Week 2 repo `gates/`, `deliveries/`.
  - 311 deliveries served in the graded run, 100% availability → Week 2 repo
    `deliveries/01a29086*.json`.
  - The model never decides money → Week 2 repo `src/larkspur/arithmetic.ts`.
- **We do not do**: open-ended product design, migrations, anything needing
  human sign-off inside the customer's compliance boundary.

## 2. Code-review pass (per repo)

- **25 USD per repo per month**.
- **Delivery channel**: pull-request review with findings ranked by severity.
- **What we claim**: one automated review pass over a pull request → Week 2
  repo `checks/` and `RELEASES.md`.
- **We do not do**: style debates, anything the CI cannot re-run.

## Pricing rules in the market

- Every number the agent quotes comes from the registry or an `owner.changed`
  event — nothing else (R4, `src/agents/dispatch.ts: currentPrice`).
- A discount is a *new* price, so it always waits for the owner's approval
  (`src/policy/tiers.ts: decideTier`, kind `discount` → wait).
- An `owner.changed` price update unpins every cached context; the next reply
  quotes the new number (tested: `tests/market.test.ts` test 6).
