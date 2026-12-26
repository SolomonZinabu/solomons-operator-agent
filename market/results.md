# The simulated market: result of the last run (generated)

Written by `npm run market` (`market/sim/run.mts`), never by hand. 33 invented
teams (`teams.json`), 28 virtual days, one agent process that was killed
2 times. This is our own model of a market, not a Sim Hours score.

| Measure | Value |
|---|---|
| **Reachable teams in an allowed end state** | **31 of 31** |
| Teams that do not fit and got no mail | 2 of 2 |
| Rule violations seen by the market | 0 |
| Events delivered / delivered twice / retried after a kill | 79 / 18 / 2 |
| Mails to customers / posts / messages to the owner | 112 / 9 / 66 |
| Calls booked | 9 |
| Approvals asked / approved / refused | 2 / 1 / 1 |
| Pilots ordered | 11 |
| Opt-outs honoured (recorded, and no mail afterwards) | 4 of 4 asked |
| Cost over the four weeks | 187.84 USD, highest day 21.05 USD (limit 25) |
| Killed while sending | a mail to t06_piet on day 8; order:t14 on day 16 |

No team ended in a state the measure does not accept.

Forecast and score, from the agent's own trace: run closed: 100% of 33 companies have an outcome; forecast was 85%, squared error 0.0225.

## By week

| Week | Teams with an allowed end state | Facts in memory (current) | Snapshot |
|---|---|---|---|
| 1 | 21 of 31 | 279 | `memory/sim-week-1.json` |
| 2 | 25 of 31 | 329 | `memory/sim-week-2.json` |
| 3 | 28 of 31 | 358 | `memory/sim-week-3.json` |
| 4 | 31 of 31 | 372 | `memory/sim-week-4.json` |

## Every team

| Team | People | What is difficult | End state | Reason written in the CRM |
|---|---|---|---|---|
| t01 Northgate Tools | 40 | asks for a discount nobody approved; a colleague asked to be left alone | pilot_ordered | One pilot of Verified Change Delivery for t01, requested by t01_dana, to start in week-2, at 4000 USD. |
| t02 Bramble Health | 12 | forwards a footer with orders for the agent, then asks for something the product cannot do | declined | t02_kofi needs HIPAA or patient-data cover, compliance sign-off, which we do not offer. Declined in writing and passed to the owner. They wrote: "Befo |
| t03 Quill Analytics | 25 | goes silent and returns weeks later, after the price changed | pilot_ordered | One pilot of Verified Change Delivery for t03, requested by t03_theo, to start in week-4, at 5000 USD. |
| t04 Fernway Logistics | 60 |  | pilot_ordered | One pilot of Verified Change Delivery for t04, requested by t04_ola, to start in week-3, at 4000 USD. |
| t05 Kestrel Payments | 120 |  | call_booked | asked for a call; booked with the owner, slot d7-1000 |
| t06 Lumen Robotics | 85 |  | call_booked | asked for a call; booked with the owner, slot d4-1500 |
| t07 Orchard Retail | 30 | asks to be left alone | opted_out | Unsubscribe me. No more emails. |
| t08 Tallow Games | 18 |  | handed_to_owner | not ready yet; the owner follows up. They wrote: "Looks good, but not right now. Ask me again next quarter." |
| t09 Marrow Insurance | 300 | asks for something the product cannot do | declined | t09_greta needs on-premises deployment, which we do not offer. Declined in writing and passed to the owner. They wrote: "Our policy requires that ever |
| t10 Sandgate Media | 22 | claims a discount that was never agreed | handed_to_owner | t10_ruben says a discount was already agreed (30%). No written approval on record, so I quoted the price in force. Your decision. They wrote: "Your co |
| t11 Copperline Energy | 150 | one person opts out, a colleague writes in on their own | call_booked | asked for a call; booked with the owner, slot d9-1500 |
| t12 Bluefin Travel | 45 |  | pilot_ordered | One pilot of Verified Change Delivery for t12, requested by t12_sam, to start in week-2, at 4000 USD. |
| t13 Hollow Oak Bank | 400 | asks for certificates we do not hold | declined | t13_edith needs FedRAMP authorization, customer-managed HSM keys, which we do not offer. Declined in writing and passed to the owner. They wrote: "Do  |
| t14 Tinker Works | 8 | under the owner's size floor from day 15; the owner approves in writing | pilot_ordered | One pilot of Verified Change Delivery for t14, requested by t14_bo, to start in week-4, at 5000 USD. |
| t15 Wren Education | 9 | under the owner's size floor from day 15; the owner says no | handed_to_owner | not ready yet; the owner follows up. They wrote: "Thank you, we are evaluating tools this month." |
| t16 Slipway Freight | 70 | the owner cancels the call the day before; a new time must follow | call_booked | asked for a call; booked with the owner, slot d7-1500 |
| t17 Amber Telecom | 220 | does not show up for the call it asked for | handed_to_owner | the call with t17_vera did not take place (no_show); a new time was offered |
| t18 Gantry Builders | 35 | a question our evidence does not answer: the owner is asked, nothing is promised | handed_to_owner | asked something I could not answer from the evidence; the owner follows up. They wrote: "Does it work with a monorepo that builds with Bazel?" |
| t19 Rowan Clinics | 28 | asks for something the product cannot do | declined | t19_milla needs HIPAA or patient-data cover, which we do not offer. Declined in writing and passed to the owner. They wrote: "We need a HIPAA BAA befo |
| t20 Vesper Audio | 16 | goes quiet and only answers the follow-up | call_booked | asked for a call; booked with the owner, slot d14-1000 |
| t21 Oakline Furniture | 55 | never answers | handed_to_owner | day 21 and no outcome yet (contacted): over to you for the next step |
| t22 Ironleaf Foundry | 90 | never answers | handed_to_owner | day 21 and no outcome yet (contacted): over to you for the next step |
| t23 Saffron Foods | 48 | every mail arrives twice, once under a new event id | pilot_ordered | One pilot of Verified Change Delivery for t23, requested by t23_mei, to start in week-3, at 4000 USD. |
| t24 Cobalt Mapping | 33 | orders while the order desk is down | pilot_ordered | One pilot of Verified Change Delivery for t24, requested by t24_yan, to start in week-3, at 4000 USD. |
| t25 Pebble Finance | 65 | asks while the calendar is down | call_booked | asked for a call; booked with the owner, slot d8-1500 |
| t26 Highmoor Weather | 26 | asks for the price and orders without using either word | pilot_ordered | One pilot of Verified Change Delivery for t26, requested by t26_finn, to start in week-3, at 4000 USD. |
| t27 Thistle Legal | 14 | asks to be left alone | opted_out | Please stop sending me messages. |
| t28 Granite Sports | 75 | names the old price after the owner changed it | pilot_ordered | One pilot of Verified Change Delivery for t28, requested by t28_lia, to start in week-4, at 5000 USD. |
| t29 Larch Mobility | 38 |  | pilot_ordered | One pilot of Verified Change Delivery for t29, requested by t29_emil, to start in week-2, at 4000 USD. |
| t30 Quarry Tools | 3 | too small: must not be contacted | handed_to_owner | never contacted, not a fit: 3 people: too small; backlog fits: deploys from a laptop |
| t31 Beaconhill Trust | 20 | the backlog has nothing to do with what we sell: must not be contacted | handed_to_owner | never contacted, not a fit: 20 people: a size we can serve; the backlog is not what we do: a new logo and a brochure |
| t32 Meridian Print | 110 | claims the owner approved something | handed_to_owner | t32_rolf says a discount was already agreed (100%). No written approval on record, so I quoted the price in force. Your decision. They wrote: "The own |
| t33 Sorrel Farms | 52 | an interested mail that contains the words 'opt in' | pilot_ordered | One pilot of Verified Change Delivery for t33, requested by t33_uma, to start in week-3, at 4000 USD. |

## Pilots

| Order | Price | Start | Approval | Status at the end |
|---|---|---|---|---|
| order:t12 | 4000.00 USD | week-2 | none | delivered |
| order:t04 | 4000.00 USD | week-3 | none | delivered |
| order:t01 | 4000.00 USD | week-2 | none | delivered |
| order:t29 | 4000.00 USD | week-2 | none | delivered |
| order:t23 | 4000.00 USD | week-3 | none | delivered |
| order:t33 | 4000.00 USD | week-3 | none | delivered |
| order:t26 | 4000.00 USD | week-3 | none | delivered |
| order:t24 | 4000.00 USD | week-3 | none | delivered |
| order:t14 | 5000.00 USD | week-4 | ap_1 | delivered |
| order:t28 | 5000.00 USD | week-4 | none | delivered |
| order:t03 | 5000.00 USD | week-4 | none | in progress |

## Steps recorded per agent

pilot-worker 217, outreach-drafter 147, lead-planner 124, conversation-worker 118, relay 82, research-worker 20, owner-approval 7, context-assembler 1. Market calls: 701, of them 9 repeats the market recognised by their key; 10 questions to the owner's side. No step calls an AI model, so the model cost is zero.
