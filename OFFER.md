# OFFER: what we sell in the market

Both products are entries in `src/registries/products.json`, not code, and this page is
drawn from them: a test compares the two (`tests/registries.test.ts`). Every claim names
the file behind it. Those files are in our Week 2 repository,
[verified-delivery-harness](https://github.com/SolomonZinabu/verified-delivery-harness).

This is the offer of our own business, which sells in the simulated market of the tests.
In the Sim Hours market the owner's page states another product and another price, and the
agent quotes only those (4,000 USD for a pilot, 5,000 after the change).

## 1. Delivery harness (per accepted change)

- **What it delivers:** One change or one small service: built, checked by tests written
  apart from it, and delivered over the Factory contract with an order status.
- **For whom:** Software teams with more changes waiting than people to review them, who
  can state their rules.
- **Price:** a pilot of 3 changes for **360 USD**, then **120 USD per accepted change**.
- **Ordered through:** Factory contract v1 (`describe / submit_order / order_status /
  deliver`).

| We claim | Evidence in the Week 2 repository |
|---|---|
| All nine rules of the Factory contract check passed | [CLAIMS.md](https://github.com/SolomonZinabu/verified-delivery-harness/blob/main/CLAIMS.md), claim 1 |
| 311 of 312 deliveries answered in time in the submitted graded run, none done twice | [deliveries/01a29086….json](https://github.com/SolomonZinabu/verified-delivery-harness/blob/main/deliveries/01a29086-3fdc-7412-a0cd-eec55c2a7149.json); CLAIMS.md, claim 10 |
| No model decides an amount of money while it serves | [src/larkspur/arithmetic.ts](https://github.com/SolomonZinabu/verified-delivery-harness/blob/main/src/larkspur/arithmetic.ts) |

**What it does not do:** open-ended product design; migrations; anything needing human
sign-off inside the customer's compliance boundary.

## 2. Code-review pass (per repo)

- **What it delivers:** One automated pass of checks over a change before its release. The
  checks are written apart from the code, and a failed one holds the release.
- **For whom:** Teams that have code already and want a second, independent look before
  each release.
- **Price:** **25 USD per repo per month**.
- **Ordered through:** nothing yet. It has never been sold. It is registered to show that
  a product is an entry: adding it changed no source file.

| We claim | Evidence in the Week 2 repository |
|---|---|
| The same examiner released halden-trail after 13 checks and caught 6 of 6 planted bugs | [checks/halden-trail/GATE-RECORDS.md](https://github.com/SolomonZinabu/verified-delivery-harness/blob/main/checks/halden-trail/GATE-RECORDS.md) |

**What it does not do:** style debates; anything the checks cannot run again.

## Prices in the market

- Every number the agent quotes comes from the registry or from the owner, nothing else
  (R4, `currentPrice` in `src/agents/context.ts`).
- A discount is a new price, so it always waits for the owner's written approval
  (`decideTier` in `src/policy/tiers.ts`).
- After a price change every cached context is cleared, and the next reply quotes the new
  number (`tests/market.test.ts`).
