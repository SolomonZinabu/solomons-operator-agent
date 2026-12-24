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

const boot = (): void => {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: root,
    env: { ...process.env },   // PORT / DATA_DIR flow through untouched
    stdio: "inherit",
  });
  child.on("exit", (code) => {
    restarts += 1;
    console.error(`[supervise ${new Date().toISOString()}] server exited code=${code ?? "signal"}; restart #${restarts} in 1 s`);
    setTimeout(boot, 1000);
  });
};

boot();
