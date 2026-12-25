// The stricter owner: every order waits for a yes. It is one line in rules.json
// ("standard_order" in wait_kinds), and until 26 December it was our only mode.
// Tests about approvals use it, so that they can use an ordinary order.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const rules = JSON.parse(readFileSync(new URL("../src/registries/rules.json", import.meta.url), "utf8")) as { wait_kinds: string[]; tell_kinds: string[] };
rules.tell_kinds = rules.tell_kinds.filter((k) => k !== "standard_order");
rules.wait_kinds.push("standard_order");
export const STRICT = join(mkdtempSync(join(tmpdir(), "strict-")), "rules.json");
writeFileSync(STRICT, JSON.stringify(rules));
