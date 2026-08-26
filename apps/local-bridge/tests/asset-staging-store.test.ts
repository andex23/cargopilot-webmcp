import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AssetStagingStore } from "../src/server/asset-staging-store";

describe("asset staging store", () => {
  it("copies a supported image into a private approved import area", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-assets-"));
    const store = new AssetStagingStore(directory);
    const source = Buffer.from("not-a-real-png-but-safe-for-store-tests");

    const asset = await store.stage(source, "../My hero!.png", "image/png");
    const resolved = await store.resolveIds([asset.id]);

    expect(asset.name).toBe("My hero.png");
    expect(path.basename(resolved[0]!)).toBe("My hero.png");
    expect(asset.previewUrl).toBe(`/staged-assets/${asset.id}`);
    expect(await readFile(resolved[0]!)).toEqual(source);
    expect((await stat(resolved[0]!)).mode & 0o777).toBe(0o600);
    expect((await store.list()).map((item) => item.id)).toContain(asset.id);
  });

  it("rejects unsupported content types and unknown IDs", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "cargo-assets-"));
    const store = new AssetStagingStore(directory);
    await expect(store.stage(Buffer.from("hello"), "notes.txt", "text/plain")).rejects.toMatchObject({ status: 415 });
    await expect(store.resolveIds(["00000000-0000-0000-0000-000000000000"])).rejects.toMatchObject({ status: 404 });
  });
});
