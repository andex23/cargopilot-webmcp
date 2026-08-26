import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArtifactStore } from "./artifact-store.js";
import { AssetStagingStore } from "./asset-staging-store.js";
import { AuditLog } from "./audit-log.js";
import { createApp } from "./app.js";
import { BridgeService } from "./bridge-service.js";
import { BrowserController } from "./cargo/browser-controller.js";
import { Cargo3Adapter } from "./cargo/cargo3-adapter.js";
import { ConfirmationStore } from "./confirmation-store.js";
import { MutationQueue } from "./mutation-queue.js";
import { CheckpointStore, TaskStore } from "./collaboration-store.js";
import { RemoteSiteSync } from "./remote-site-sync.js";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(moduleDir, "../..");
const dataRoot = process.env.CARGO_BRIDGE_DATA_DIR
  ? path.resolve(process.env.CARGO_BRIDGE_DATA_DIR)
  : path.join(projectRoot, ".data");
const artifactStore = new ArtifactStore(path.join(dataRoot, "artifacts"));
const stagingStore = new AssetStagingStore(path.join(dataRoot, "imports"));
const importRoots = (process.env.CARGO_BRIDGE_IMPORT_ROOTS ?? projectRoot)
  .split(path.delimiter)
  .map((root) => path.resolve(root));

const controller = new BrowserController(path.join(dataRoot, "cargo-profile"));
const adapter = new Cargo3Adapter(controller, artifactStore, importRoots);
const service = new BridgeService(
  adapter,
  new ConfirmationStore(),
  new MutationQueue(),
  new AuditLog(path.join(dataRoot, "audit.jsonl")),
  new TaskStore(path.join(dataRoot, "tasks.json"), 100),
  new CheckpointStore(path.join(dataRoot, "checkpoints.json"), 30),
);
const port = Number(process.env.PORT ?? 3210);
const production = process.env.NODE_ENV === "production";
const app = createApp(service, artifactStore, stagingStore, production);
// The remote mirror is opt-in and reads its owner-only credentials from .data.
const remoteSync = new RemoteSiteSync(path.join(dataRoot, "remote-site.json"), `http://127.0.0.1:${port}`);

const server = app.listen(port, "127.0.0.1", () => {
  console.log(`Cargo Agent Bridge API: http://127.0.0.1:${port}`);
  if (!production) console.log("Companion UI: http://127.0.0.1:3211");
  void remoteSync.start().then((enabled) => {
    if (enabled) console.log("Remote ChatGPT Site sync is enabled.");
  });
});

async function shutdown() {
  remoteSync.stop();
  server.close();
  await service.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
