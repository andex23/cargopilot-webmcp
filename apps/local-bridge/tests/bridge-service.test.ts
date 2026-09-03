import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "../src/server/audit-log";
import { BridgeService } from "../src/server/bridge-service";
import { ConfirmationStore } from "../src/server/confirmation-store";
import { MutationQueue } from "../src/server/mutation-queue";
import { BridgeError } from "../src/server/errors";
import { CheckpointStore, TaskStore } from "../src/server/collaboration-store";
import { FakeCargoAdapter } from "./helpers/fake-adapter";

describe("BridgeService publication", () => {
  let adapter: FakeCargoAdapter;
  let service: BridgeService;

  beforeEach(async () => {
    adapter = new FakeCargoAdapter();
    const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-bridge-test-"));
    service = new BridgeService(
      adapter,
      new ConfirmationStore(),
      new MutationQueue(),
      new AuditLog(path.join(directory, "audit.jsonl")),
      new TaskStore(path.join(directory, "tasks.json"), 100),
      new CheckpointStore(path.join(directory, "checkpoints.json"), 30),
    );
  });

  it("publishes only with a fresh confirmation bound to the draft", async () => {
    const prepared = await service.preparePublish("site-1");
    const confirmationId = (prepared.data as { confirmationId: string }).confirmationId;
    const published = await service.publish(confirmationId, true);
    expect(published.ok).toBe(true);
    expect(adapter.publishCalls).toBe(1);
  });

  it("rejects publication after an external draft change", async () => {
    const prepared = await service.preparePublish("site-1");
    const confirmationId = (prepared.data as { confirmationId: string }).confirmationId;
    adapter.stateVersion = "external-change";
    await expect(service.publish(confirmationId, true)).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(adapter.publishCalls).toBe(0);
  });

  it("routes human and agent canvas actions through the selected Cargo site queue", async () => {
    const result = await service.interactCanvas({
      pageId: "page-1",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "click",
      x: 240,
      y: 180,
    });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ pageId: "page-1", verified: true, stateVersion: "canvas-version-2" });
    expect(service.recentActivity(5).some((entry) => entry.action === "interact_cargo_canvas" && entry.status === "succeeded")).toBe(true);
  });

  it("records whether a shared canvas action came from the human or agent", async () => {
    await service.interactCanvas({
      pageId: "page-1",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "click",
      x: 240,
      y: 180,
      actor: "human",
    } as never);

    expect(service.recentActivity(1)[0]).toMatchObject({
      action: "interact_cargo_canvas",
      actor: "human",
      pageId: "page-1",
      viewport: "desktop",
      snapshotId: "live.png",
    });
  });

  it("records an agent preview with the target snapshot for companion synchronization", async () => {
    await service.preview({ pageId: "page-1", viewports: ["desktop"] }, undefined, "agent");

    expect(service.recentActivity(1)[0]).toMatchObject({
      action: "preview_cargo",
      status: "succeeded",
      actor: "agent",
      pageId: "page-1",
      viewport: "desktop",
      snapshotId: "desktop.png",
    });
  });

  it("returns a fresh active editor context with content-only visual evidence", async () => {
    const result = await service.getEditorContext(undefined, "agent");

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      site: { id: "site-1" },
      page: { id: "page-1", title: "Home" },
      content: { text: "Hello" },
      refreshStatus: "fresh",
      preview: { snapshotId: "editor-context.png", artifactUrl: "/artifacts/editor-context.png" },
    });
    expect(result.artifactUrls).toEqual(["/artifacts/editor-context.png"]);
    expect(service.recentActivity(1)[0]).toMatchObject({
      action: "get_cargo_editor_context",
      actor: "agent",
      pageId: "page-1",
      snapshotId: "editor-context.png",
    });
  });

  it("returns fresh read-only context for the current Cargo screen", async () => {
    const result = await service.getScreenContext(undefined, "agent");

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      contextId: expect.any(String),
      screenKind: "site_list",
      route: "/",
      visibleText: expect.stringContaining("Test Portfolio"),
      freshness: { status: "fresh" },
      preview: { snapshotId: "screen-context.png" },
    });
    expect(result.artifactUrls).toEqual(["/artifacts/screen-context.png"]);
    expect(service.recentActivity(1)[0]).toMatchObject({
      action: "get_cargo_screen_context",
      actor: "agent",
      snapshotId: "screen-context.png",
    });
  });

  it("records a failed canvas action instead of leaving a permanent started entry", async () => {
    adapter.interactCanvas = async () => {
      throw new BridgeError("STATE_CHANGED", "Cargo focus changed.", "Select the target again.");
    };

    await expect(
      service.interactCanvas({
        pageId: "page-1",
        viewport: "desktop",
        snapshotId: "snapshot-1",
        action: "click",
        x: 240,
        y: 180,
        actor: "agent",
      }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });

    expect(service.recentActivity(1)[0]).toMatchObject({
      action: "interact_cargo_canvas",
      status: "failed",
      actor: "agent",
    });
  });

  it("rejects and records an unverified canvas postcondition", async () => {
    adapter.interactCanvas = async (input) => ({
      pageId: input.pageId,
      viewport: input.viewport,
      preview: {
        snapshotId: "unverified.png",
        viewport: input.viewport,
        width: 1440,
        height: 1000,
        artifactUrl: "/artifacts/unverified.png",
        alt: "Unverified canvas",
      },
      verified: false,
      stateVersion: adapter.stateVersion,
    });

    await expect(service.interactCanvas({
      pageId: "page-1",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "click",
      x: 240,
      y: 180,
    })).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(service.recentActivity(1)[0]).toMatchObject({ action: "interact_cargo_canvas", status: "failed" });
  });

  it("rejects and records an unverified structured page mutation", async () => {
    adapter.applyPage = async () => ({
      changes: ["Cargo did not retain the update."],
      verified: false,
      draftState: "unknown",
      stateVersion: adapter.stateVersion,
    });

    await expect(service.applyPage({ operation: "update", pageId: "page-1", content: { text: "Changed" } }))
      .rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(service.recentActivity(1)[0]).toMatchObject({ action: "apply_cargo_page", status: "failed" });
  });

  it("starts a portfolio draft from a reference and returns the remaining canvas step honestly", async () => {
    const result = await service.composePage({
      title: "New Work",
      referencePageId: "page-1",
      text: "Selected projects",
      assetPaths: ["/approved/hero.png"],
    });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      page: { id: "page-2", title: "New Work" },
      layoutStatus: "needs_canvas_arrangement",
      textStatus: "applied",
      nextAction: expect.stringContaining("interact_cargo_canvas"),
    });
    expect(result.artifactUrls).toEqual(["/artifacts/desktop.png", "/artifacts/mobile.png"]);
  });

  it("serializes preview and canvas input through the one mutable Cargo controller", async () => {
    const order: string[] = [];
    adapter.preview = async () => {
      order.push("preview-start");
      await new Promise((resolve) => setTimeout(resolve, 25));
      order.push("preview-end");
      return {
        previews: [{ snapshotId: "desktop.png", viewport: "desktop", width: 1440, height: 1000, artifactUrl: "/artifacts/desktop.png", alt: "Desktop preview" }],
        draftState: "draft",
        stateVersion: adapter.stateVersion,
        capturedAt: new Date().toISOString(),
      };
    };
    adapter.interactCanvas = async (input) => {
      order.push("canvas-start");
      const result = await FakeCargoAdapter.prototype.interactCanvas.call(adapter, input);
      order.push("canvas-end");
      return result;
    };

    await Promise.all([
      service.preview({ pageId: "page-1", viewports: ["desktop"] }),
      service.interactCanvas({ pageId: "page-1", viewport: "desktop", snapshotId: "snapshot-1", action: "click", x: 240, y: 180 }),
    ]);

    expect(order).toEqual(["preview-start", "preview-end", "canvas-start", "canvas-end"]);
  });

  it("serializes workspace refreshes before later controller actions", async () => {
    const order: string[] = [];
    let workspaceCall = 0;
    adapter.getWorkspace = async () => {
      workspaceCall += 1;
      const call = workspaceCall;
      order.push(`workspace-${call}-start`);
      if (call === 1) await new Promise((resolve) => setTimeout(resolve, 25));
      order.push(`workspace-${call}-end`);
      return {
        connected: true,
        authenticated: true,
        browserVisible: true,
        sites: [adapter.site],
        selectedSite: adapter.site,
        pages: [{ id: "page-1", title: "Home", type: "page", depth: 0 }],
        draftState: "draft",
        stateVersion: adapter.stateVersion,
      };
    };

    await Promise.all([
      service.getWorkspace(true),
      service.interactCanvas({ pageId: "page-1", viewport: "desktop", snapshotId: "snapshot-1", action: "click", x: 240, y: 180 }),
    ]);

    expect(order.slice(0, 4)).toEqual([
      "workspace-1-start",
      "workspace-1-end",
      "workspace-2-start",
      "workspace-2-end",
    ]);
  });

  it("creates a visual task with a recoverable checkpoint", async () => {
    const checkpoint = await service.createCheckpoint({ pageId: "page-1", viewport: "desktop", label: "Before headline" }, undefined, "human");
    const checkpointId = (checkpoint.data as { id: string }).id;
    const task = await service.createTask({
      pageId: "page-1",
      viewport: "desktop",
      instruction: "Make this headline more direct.",
      checkpointId,
      target: { pageId: "page-1", viewport: "desktop", snapshotId: "desktop.png", x: 320, y: 180, label: "Headline" },
    }, undefined, "human");

    expect(task.data).toMatchObject({ status: "queued", actor: "human", checkpointId });
    expect((await service.listTasks({ pageId: "page-1" })).data).toHaveLength(1);
    expect((await service.listCheckpoints({ pageId: "page-1" })).artifactUrls).toEqual(["/artifacts/desktop.png"]);
  });

  it("restores and verifies a text checkpoint", async () => {
    const checkpoint = await service.createCheckpoint({ pageId: "page-1", viewport: "desktop", label: "Original" });
    const checkpointId = (checkpoint.data as { id: string }).id;
    adapter.pageTitle = "Changed";
    adapter.pageText = "Different";

    const restored = await service.restoreCheckpoint(checkpointId, undefined, "human");

    expect(restored.ok).toBe(true);
    expect(adapter.pageTitle).toBe("Home");
    expect(adapter.pageText).toBe("Hello");
    expect(restored.artifactUrls).toEqual(["/artifacts/desktop.png"]);
  });
});
