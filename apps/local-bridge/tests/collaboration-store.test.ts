import { mkdtemp, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CheckpointStore, TaskStore } from "../src/server/collaboration-store";

describe("persistent collaboration stores", () => {
  it("persists task state and validates transitions", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-task-store-"));
    const filePath = path.join(directory, "tasks.json");
    const store = new TaskStore(filePath, 10);
    const task = await store.create({
      siteId: "site-1",
      pageId: "page-1",
      viewport: "desktop",
      instruction: "Tighten the headline.",
      actor: "human",
    });

    await store.updateStatus(task.id, "working", "Agent started.");
    await store.updateStatus(task.id, "review", "Ready to review.");
    const reloaded = new TaskStore(filePath, 10);

    expect(await reloaded.list({ siteId: "site-1" })).toMatchObject([
      { id: task.id, status: "review", result: "Ready to review." },
    ]);
    await expect(reloaded.updateStatus(task.id, "queued")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it("keeps only the configured number of checkpoints", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-checkpoint-store-"));
    const filePath = path.join(directory, "checkpoints.json");
    const store = new CheckpointStore(filePath, 2);
    const base = {
      siteId: "site-1",
      pageId: "page-1",
      actor: "human" as const,
      stateVersion: "v1",
      page: { title: "Home", content: { text: "Hello" } },
      preview: { snapshotId: "one.png", viewport: "desktop" as const, width: 1440, height: 1000, artifactUrl: "/artifacts/one.png", alt: "Home" },
      restorable: true,
    };
    await store.create({ ...base, label: "First" });
    await store.create({ ...base, label: "Second" });
    await store.create({ ...base, label: "Third" });

    const checkpoints = await new CheckpointStore(filePath, 2).list({ siteId: "site-1" });
    expect(checkpoints.map((checkpoint) => checkpoint.label)).toEqual(["Third", "Second"]);
  });
});
