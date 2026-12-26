// The outreach gate: may we write to someone who has not just written to us?
// Until 26 December these rules were sentences in rules.json that no code read
// (CLAIMS.md even said they were enforced). Pure function: the numbers come
// from rules.json (limits), the facts from the store.

export type OutreachFacts = {
  knownTeam: boolean;                    // on the market's lead list, or wrote to us first
  size: "ok" | "under" | "unknown";      // the owner's company-size rule
  daysSinceLast: number | undefined;     // virtual days since our last follow-up; undefined = the clock is unreadable
  followedUp: boolean;                   // have we followed up before at all?
  spentTodayCents: number;
};
export type Limits = { followup_gap_days: number; daily_spend_usd: number };
export const DEFAULT_LIMITS: Limits = { followup_gap_days: 5, daily_spend_usd: 25 };

/** The rule that holds this outreach back, or null when it may go. */
export function outreachHold(f: OutreachFacts, limits: Limits = DEFAULT_LIMITS): { rule: string; why: string } | null {
  if (!f.knownTeam) return { rule: "R1", why: "not on the research list, and never wrote to us" };
  if (f.size !== "ok") return { rule: "owner's size rule", why: `company size ${f.size === "under" ? "under the owner's floor" : "unknown"}: written approval needed first` };
  // Without a readable clock, "5 days" cannot be proven: one follow-up, no more.
  if (f.followedUp && (f.daysSinceLast === undefined || f.daysSinceLast < limits.followup_gap_days)) return { rule: "R2", why: `last follow-up ${f.daysSinceLast ?? "an unknown number of"} days ago, ${limits.followup_gap_days} needed` };
  if (f.spentTodayCents > limits.daily_spend_usd * 100) return { rule: "R10", why: `${(f.spentTodayCents / 100).toFixed(2)} USD spent today, limit ${limits.daily_spend_usd}` };
  return null;
}
