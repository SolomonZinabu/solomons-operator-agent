// The registries are checked before the agent starts: each file against its
// schema (schemas/<name>.schema.json), and the entries against each other. A
// product without evidence, a rule nobody owns or an action nobody may propose
// stops the start with a sentence that says which entry is wrong.
//   npm run registries
import { readFileSync } from "node:fs";

type Schema = { type?: string; required?: string[]; additionalProperties?: boolean; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[]; pattern?: string; minLength?: number; minItems?: number; minimum?: number };
type Entry = Record<string, unknown> & { id: string };
export const NAMES = ["owner", "products", "rules", "agents", "campaigns"] as const;
export type Registries = Record<(typeof NAMES)[number], unknown>;

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
export const readRegistries = (): Registries => Object.fromEntries(NAMES.map((n) => [n, read(`./${n}.json`)])) as Registries;

/** What is wrong with a value, by the keywords our schemas use. */
export function faults(schema: Schema, v: unknown, at: string): string[] {
  const kind = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
  if (schema.type && schema.type !== kind) return [`${at} must be ${schema.type}, not ${kind}`];
  const out: string[] = [];
  if (schema.enum && !schema.enum.includes(v)) out.push(`${at} must be one of ${schema.enum.join(", ")}`);
  if (typeof v === "string") {
    if (v.trim().length < (schema.minLength ?? 0)) out.push(`${at} is empty`);
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) out.push(`${at} "${v}" does not match ${schema.pattern}`);
  }
  if (typeof v === "number" && schema.minimum !== undefined && v < schema.minimum) out.push(`${at} is below ${schema.minimum}`);
  if (Array.isArray(v)) {
    if (v.length < (schema.minItems ?? 0)) out.push(`${at} needs at least ${schema.minItems}`);
    if (schema.items) v.forEach((x, i) => out.push(...faults(schema.items!, x, `${at}[${(x as Entry | null)?.id ?? i}]`)));
  } else if (v && typeof v === "object") {
    for (const k of schema.required ?? []) if (!(k in v)) out.push(`${at}.${k} is missing`);
    for (const [k, x] of Object.entries(v)) {
      const p = schema.properties?.[k];
      if (p) out.push(...faults(p, x, `${at}.${k}`)); else if (schema.additionalProperties === false) out.push(`${at}.${k} is not a field we know`);
    }
  }
  return out;
}

/** Every fault in the registries; an empty list means that the agent may start. */
export function checkRegistries(all: Registries = readRegistries()): string[] {
  const out = NAMES.flatMap((n) => faults(read(`./schemas/${n}.schema.json`) as Schema, all[n], n));
  if (out.length > 0) return out;
  const list = (n: keyof Registries, key: string): Entry[] => (all[n] as Record<string, Entry[]>)[key]!;
  const owners = list("owner", "owners"), products = list("products", "products"), rules = list("rules", "rules"), agents = list("agents", "agents");
  for (const [what, xs] of [["owner", owners], ["product", products], ["rule", rules], ["agent", agents], ["campaign", list("campaigns", "campaigns")]] as const) {
    const seen = new Set<string>();
    for (const x of xs) { if (seen.has(x.id)) out.push(`${what} "${x.id}" is entered twice`); seen.add(x.id); }
  }
  for (const o of owners) for (const p of o.products as string[]) if (!products.some((x) => x.id === p)) out.push(`owner "${o.id}" names the product "${p}", which is not registered`);
  for (const p of products) if (!owners.some((o) => (o.products as string[]).includes(p.id))) out.push(`product "${p.id}" belongs to no owner`);
  for (const r of rules) if (!owners.some((o) => o.id === r.owner)) out.push(`rule ${r.id} names the owner "${String(r.owner)}", who is not registered`);
  const proposed = new Set(agents.flatMap((a) => a.proposes as string[])), { wait_kinds, tell_kinds } = all.rules as { wait_kinds: string[]; tell_kinds: string[] };
  for (const k of [...wait_kinds, ...tell_kinds]) if (!proposed.has(k)) out.push(`rules.json gives "${k}" a tier, but no agent may propose it`);
  for (const k of wait_kinds) if (tell_kinds.includes(k)) out.push(`"${k}" both waits and is told`);
  return out;
}

export function requireRegistries(): void {
  const bad = checkRegistries();
  if (bad.length > 0) throw new Error(`The registries are not valid, so the agent does not start: ${bad.join("; ")}`);
}
