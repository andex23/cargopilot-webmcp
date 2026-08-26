import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { ArtifactStore } from "../src/server/artifact-store";
import { AssetStagingStore } from "../src/server/asset-staging-store";
import { AuditLog } from "../src/server/audit-log";
import { BridgeService } from "../src/server/bridge-service";
import { ConfirmationStore } from "../src/server/confirmation-store";
import { MutationQueue } from "../src/server/mutation-queue";
import { FakeCargoAdapter } from "./helpers/fake-adapter";
import { CheckpointStore, TaskStore } from "../src/server/collaboration-store";

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-bridge-app-test-"));
  const adapter = new FakeCargoAdapter();
  const service = new BridgeService(
    adapter,
    new ConfirmationStore(),
    new MutationQueue(),
    new AuditLog(path.join(directory, "audit.jsonl")),
    new TaskStore(path.join(directory, "tasks.json"), 100),
    new CheckpointStore(path.join(directory, "checkpoints.json"), 30),
  );
  const app = createApp(
    service,
    new ArtifactStore(path.join(directory, "artifacts")),
    new AssetStagingStore(path.join(directory, "imports")),
  );
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind");
  return { adapter, service, url: `http://127.0.0.1:${address.port}` };
}

describe("local API publication authority", () => {
  it("does not accept an agent-supplied confirmation and copied approval header", async () => {
    const { adapter, service, url } = await fixture();
    const prepared = await service.preparePublish("site-1");
    const confirmationId = (prepared.data as { confirmationId: string }).confirmationId;

    const response = await fetch(`${url}/api/publish/commit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Cargo-Human-Approval": "confirmed-in-companion",
      },
      body: JSON.stringify({ confirmationId, confirm: true }),
    });

    expect(response.status).toBe(403);
    expect(adapter.publishCalls).toBe(0);
  });

  it("rejects state-changing requests from a different browser origin", async () => {
    const { url } = await fixture();

    const response = await fetch(`${url}/api/sites/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ siteId: "site-1" }),
    });

    expect(response.status).toBe(403);
  });

  it("stages images for the shared asset tray but rejects foreign origins", async () => {
    const { url } = await fixture();
    const staged = await fetch(`${url}/api/assets/stage?name=hero.png`, {
      method: "POST",
      headers: { "Content-Type": "image/png", Origin: "http://127.0.0.1:3210" },
      body: Buffer.from("png-test"),
    });
    expect(staged.status).toBe(201);
    const stagedBody = await staged.json() as { data: { id: string } };

    const listed = await fetch(`${url}/api/assets/staged`);
    const listedBody = await listed.json() as { data: Array<{ id: string }> };
    expect(listedBody.data.map((item) => item.id)).toContain(stagedBody.data.id);

    const rejected = await fetch(`${url}/api/assets/stage?name=evil.png`, {
      method: "POST",
      headers: { "Content-Type": "image/png", Origin: "https://evil.example" },
      body: Buffer.from("png-test"),
    });
    expect(rejected.status).toBe(403);
  });

  it("accepts a fresh publication only from the companion approval action", async () => {
    const { adapter, service, url } = await fixture();
    const prepared = await service.preparePublish("site-1");
    const confirmationId = (prepared.data as { confirmationId: string }).confirmationId;

    const response = await fetch(`${url}/api/publish/commit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:3210",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "X-Cargo-Human-Approval": "confirmed-in-companion",
      },
      body: JSON.stringify({ confirmationId, confirm: true }),
    });

    expect(response.status).toBe(200);
    expect(adapter.publishCalls).toBe(1);
  });
});
