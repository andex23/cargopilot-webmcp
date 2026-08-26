import { mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/server/artifact-store";

describe("ArtifactStore retention", () => {
  it("removes old screenshots after the configured local retention limit", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-artifacts-test-"));
    const store = new ArtifactStore(directory, 2);

    await store.writeScreenshot(Buffer.from("one"), "one");
    await store.writeScreenshot(Buffer.from("two"), "two");
    await store.writeScreenshot(Buffer.from("three"), "three");

    expect((await readdir(directory)).length).toBe(2);
  });
});
