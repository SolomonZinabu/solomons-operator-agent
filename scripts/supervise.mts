// Crash supervisor for the live market run (the Week-2 lesson: a world
// -32001 timeout can kill Node through an unhandled rejection — the run must
// survive that). Boots the server and restarts it whenever it exits, with a
// 1 s backoff; every restart is logged so it shows up in the run evidence.
//   npm run supervise          (PORT env honoured; DATA_DIR passed through)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
let restarts = 0;

let currentChild: ReturnType<typeof spawn> | null = null;

const boot = (): void => {
  // SUPERVISE_TARGET switches the supervised process (default: HTTP server;
  // the live market uses src/relay-worker.ts).
  const target = process.env.SUPERVISE_TARGET ?? "src/server.ts";
  const child = spawn(process.execPath, ["--import", "tsx", target], {
    cwd: root,
    env: { ...process.env },   // PORT / DATA_DIR / SIMHOURS_* flow through untouched
    stdio: "inherit",
  });
  currentChild = child;
  child.on("exit", (code) => {
    restarts += 1;
    console.error(`[supervise ${new Date().toISOString()}] server exited code=${code ?? "signal"}; restart #${restarts} in 1 s`);
    setTimeout(boot, 1000);
  });
};

const die = (why: string): never => {
  console.error(`[supervise ${new Date().toISOString()}] ${why}; killing the child and exiting`);
  try { currentChild?.kill(); } catch { /* already dead */ }
  process.exit(0);
};

// Orphan guard (the 25 Dec zombie lesson): if OUR parent (npm/bash wrapper)
// dies, kill the child and exit. Without this, killing the wrapper leaves a
// zombie worker holding the relay inbox — and two workers split the inbox,
// which breaks idempotency (each has its own in-memory event map) and fights
// over the single poll slot (fetch-failed churn, missed health deadlines).
setInterval(() => {
  try {
    if (process.ppid) process.kill(process.ppid, 0);   // signal 0 = liveness check
  } catch {
    die("parent gone");
  }
}, 2000);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => die(sig));
}

boot();
