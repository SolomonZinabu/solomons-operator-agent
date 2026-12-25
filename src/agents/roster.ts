// The roster: agents are entries (registries/agents.json), and the entries have
// teeth. Each one names the kinds of action it may propose; the executor looks
// up the proposer of every action here, and an action nobody may propose does
// not run. Taking "followup" out of the outreach-drafter's entry stops
// follow-ups without touching code.
//
// The five agents are ROLES inside one dispatcher, not five processes. One
// queue of events, one outbox and one policy gate leave no race between them —
// the coordination failure our own interim design (s4) worried about.
import { readFileSync } from "node:fs";

export type AgentEntry = { id: string; role: string; context_recipe: Record<string, unknown>; proposes: string[] };

export function readRoster(json: string): AgentEntry[] {
  const agents = (JSON.parse(json) as { agents?: AgentEntry[] }).agents ?? [];
  const taken = new Map<string, string>();
  for (const a of agents) {
    if (!a.id || !a.role || !a.context_recipe || !Array.isArray(a.proposes)) throw new Error(`agents.json: entry "${a.id ?? "?"}" needs id, role, context_recipe and proposes`);
    for (const kind of a.proposes) {
      if (taken.has(kind)) throw new Error(`agents.json: "${kind}" is proposed by both ${taken.get(kind)} and ${a.id}`);
      taken.set(kind, a.id);
    }
  }
  return agents;
}

const roster = readRoster(readFileSync(new URL("../registries/agents.json", import.meta.url), "utf8"));
export const proposerOf = (kind: string, entries: AgentEntry[] = roster): string | undefined => entries.find((a) => a.proposes.includes(kind))?.id;
