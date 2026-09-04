import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";

// Keep runtime I/O out of iCloud-optimized Desktop/Documents checkouts.
// Existing .data is preserved, not migrated or deleted.
const runtime = process.env.CARGO_BRIDGE_DATA_DIR ?? (process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support", "CargoPilot", "runtime")
  : path.join(os.homedir(), ".local", "share", "CargoPilot", "runtime"));
console.log(`CargoPilot local runtime: ${runtime}`);
console.log("Existing project .data remains untouched. Set CARGO_BRIDGE_DATA_DIR to use another runtime.");
const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev"], {
  stdio: "inherit", env: {...process.env, CARGO_BRIDGE_DATA_DIR: runtime},
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", error => {console.error(error.message); process.exitCode=1;});
child.on("exit", code => {process.exitCode=code ?? 0;});
