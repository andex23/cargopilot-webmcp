import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bridgeUrl = (process.env.CARGO_BRIDGE_URL ?? "http://127.0.0.1:3210").replace(/\/$/, "");
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
let bridge: ChildProcess | undefined;

async function bridgeIsReady() {
  try {
    const response = await fetch(`${bridgeUrl}/api/health`, { signal: AbortSignal.timeout(700) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForBridge() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await bridgeIsReady()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`CargoPilot could not start its local bridge at ${bridgeUrl}.`);
}

async function startBridge() {
  if (await bridgeIsReady()) return;
  const builtServer = path.resolve(moduleDir, "../server/index.js");
  if (!existsSync(builtServer)) {
    throw new Error("CargoPilot is not built. Run npm run build inside apps/local-bridge, then reconnect the MCP.");
  }
  bridge = spawn(process.execPath, [builtServer], {
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  await waitForBridge();
}

function stopBridge() {
  if (bridge && !bridge.killed) bridge.kill("SIGTERM");
}

await startBridge();
process.on("exit", stopBridge);
process.on("SIGINT", stopBridge);
process.on("SIGTERM", stopBridge);
await import("./server.js");
