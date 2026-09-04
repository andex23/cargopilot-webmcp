import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toolDefinitions } from "../src/client/webmcp";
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
  vi.unstubAllGlobals();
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
  it("lets a confirmed WebMCP request prepare shared context without a companion pairing step", async () => {
    const {url} = await fixture();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => originalFetch(new URL(input, url), init));
    vi.stubGlobal("window", new EventTarget());
    const request = toolDefinitions().find(tool => tool.name === "request_cargo_context");
    if (!request) throw new Error("The agent cannot request context through WebMCP");
    await expect(request.execute({confirmed:false}, {signal:new AbortController().signal})).rejects.toThrow(/confirm/i);
    const result = await request.execute({confirmed:true}, {signal:new AbortController().signal}) as {ok:boolean; data:{request:{id:string;status:string}}};
    expect(result.ok).toBe(true);
    expect(result.data.request.status).toBe("awaiting");
    const state = await (await originalFetch(`${url}/api/active-tab`)).json() as {data:{request:{id:string}}};
    expect(state.data.request.id).toBe(result.data.request.id);
  });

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

  it("lets the extension consent click create a read-only active-tab request", async () => {
    const { url } = await fixture();

    const response = await fetch(`${url}/api/active-tab/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "chrome-extension://cargopilot-test",
        "X-Cargo-Actor": "human",
      },
      body: "{}",
    });
    const body = await response.json() as { data?: { request?: { status?: string } } };

    expect(response.status).toBe(200);
    expect(body.data?.request?.status).toBe("awaiting");
  });

  it("requires Cargo-origin pairing and extension approval before a verified edit", async () => {
    const { url } = await fixture();
    const gatewayOrigin = "https://portfolio.cargo.site";
    const extensionOrigin = "chrome-extension://cargopilot-test";

    const pair = await fetch(`${url}/api/webmcp/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: gatewayOrigin },
      body: "{}",
    });
    expect(pair.status).toBe(200);

    const enabled = await fetch(`${url}/api/active-tab/actions/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: extensionOrigin, "X-Cargo-Actor": "human" },
      body: JSON.stringify({ gatewayOrigin, sourceUrl: "https://cargo.site/editor", title: "Cargo editor" }),
    });
    const enabledBody = await enabled.json() as { data: { session: { id: string; token: string } } };
    expect(enabled.status).toBe(200);

    const actionResponse = fetch(`${url}/api/webmcp/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: gatewayOrigin },
      body: JSON.stringify({ operation: "set_backdrop", backdrop: "Parallax", idempotencyKey: "backdrop-parallax-001" }),
    });
    const next = await fetch(`${url}/api/active-tab/actions/next?sessionId=${enabledBody.data.session.id}`, {
      headers: { Origin: extensionOrigin, "X-Cargo-Edit-Token": enabledBody.data.session.token },
    });
    const nextBody = await next.json() as { data: { id: string } };
    expect(nextBody.data.id).toBeTruthy();

    const completed = await fetch(`${url}/api/active-tab/actions/${nextBody.data.id}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: extensionOrigin, "X-Cargo-Edit-Token": enabledBody.data.session.token },
      body: JSON.stringify({
        sessionId: enabledBody.data.session.id,
        result: { verified: true, summary: "Backdrop verified.", route: "https://cargo.site/editor", completedAt: new Date().toISOString(), observedValue: "Parallax" },
      }),
    });
    expect(completed.status).toBe(200);
    const actionBody = await (await actionResponse).json() as { ok: boolean; data: { observedValue: string } };
    expect(actionBody).toMatchObject({ ok: true, data: { observedValue: "Parallax" } });

    const rejected = await fetch(`${url}/api/webmcp/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://another.cargo.site" },
      body: JSON.stringify({ operation: "set_backdrop", backdrop: "Slideshow" }),
    });
    expect(rejected.status).toBe(403);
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
