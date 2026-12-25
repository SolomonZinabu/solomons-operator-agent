// The policy gate: every action gets ONE tier before it runs, decided in code
// (the tutorial's slide 13-15: a rule in a prompt is followed 38-53% of the time;
//  a rule in code runs the same on message 1 and message 40).
// Order matters: never is checked FIRST — no approval can unlock it.
import { readFileSync } from "node:fs";

export type Tier = "act" | "tell" | "wait" | "never";

export type Action = {
  kind: string;            // "send_reply" | "send_followup" | "discount" | "price" | "pilot_order" | "new_template" | ...
  to?: string;             // prospect id, if it targets one
};

export type Rules = {
  opt_out: string[];       // ids that asked to be left alone — never, no exception (R3)
  wait_kinds: string[];    // action kinds that wait for the owner (R4, R5, R6)
  tell_kinds: string[];    // act, then the owner is told (our choice, stated in RULES.md)
  limits?: { followup_gap_days: number; daily_spend_usd: number };   // R2, R10 (policy/outreach.ts)
};

export function loadRules(path: string): Rules {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function decideTier(action: Action, rules: Rules): Tier {
  if (action.to && rules.opt_out.includes(action.to)) return "never";   // checked first
  if (rules.wait_kinds.includes(action.kind)) return "wait";            // prices, discounts, templates, pilot orders
  if (rules.tell_kinds.includes(action.kind)) return "tell";            // our choice: e.g. first contact from an approved template
  return "act";                                                          // everything else: safe, reversible
}
