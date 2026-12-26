# Run exports (generated)

Written by `npm run export` (`scripts/export-evidence.mts`) from `data/<run>/` — never hand-copied. `memory/` = the store as it stood at each run's end; `traces/` = the full step record + the world's own tool list as this run saw it.

| Run | Traces | Memory | World tools |
|---|---|---|---|
| graded | 132 lines | 35 entries | yes |
| graded2 | 146 lines | 37 entries | yes |
| graded3 | 253 lines | 199 entries | yes |
| graded4 | 363 lines | 223 entries | yes |
| graded5 | 378 lines | 223 entries | yes |
| graded6 | 1731 lines | 223 entries | yes |
| practice10 | 93 lines | 19 entries | yes |
| practice11 | 1814 lines | 20 entries | yes |
| practice12 | 867 lines | — | — |
| practice13 | 4733 lines | 23 entries | yes |
| practice14 | 138 lines | 76 entries | yes |
| practice15 | 585 lines | 91 entries | yes |
| practice16 | 735 lines | 95 entries | yes |
| practice17 | 102 lines | 95 entries | yes |
| practice2 | 110 lines | 7 entries | yes |
| practice3 | 55 lines | 14 entries | yes |
| practice4 | 18 lines | 7 entries | yes |
| practice5 | 46 lines | 13 entries | yes |
| practice6 | 45 lines | 13 entries | yes |
| practice7 | 59 lines | 15 entries | yes |
| practice8 | 5803 lines | 16 entries | yes |
| practice9 | 85 lines | 20 entries | yes |

## How to read a line

One line of a trace is one step.

| Field | Means |
|---|---|
| `at` | the real time of the step |
| `event_id` | the trigger: the event that caused it, `heartbeat` between events, `webhook:…` for news from the market |
| `agent` | the role that did it; `relay` is the raw traffic with Sim Hours |
| `context` | what the role was given for a decision: the mail, the price in force, how many evidence files |
| `action`, `tier`, `key` | what it did, whether that waits, is told or is done, and the fixed key that stops a repeat |
| `model`, `spend_cents` | the model (always `none`: no step calls one) and what the market charged |
| `summary` | what happened and why, in words; a payload as the market sent it |

The simulated market (`npm run market`) adds `traces/sim.traces.jsonl` and `memory/sim-week-1.json` to `sim-week-4.json`: the memory as it stood at the end of each simulated week.
