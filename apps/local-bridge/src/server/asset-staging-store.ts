import { chmod, mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { StagedAsset } from "../shared/types.js";
import { BridgeError } from "./errors.js";

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
};

const MAX_ASSET_BYTES = 15 * 1024 * 1024;

function cleanName(value: string, extension: string) {
  const parsed = path.parse(path.basename(value || `asset${extension}`));
  const stem = parsed.name
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9._ -]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[-._ ]+$/g, "")
    .trim()
    .slice(0, 120) || "asset";
  return `${stem}${extension}`;
}

export class AssetStagingStore {
  constructor(private readonly directory: string, private readonly maxAssets = 100) {}

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await chmod(this.directory, 0o700).catch(() => undefined);
  }

  async stage(buffer: Buffer, requestedName: string, mimeType: string): Promise<StagedAsset> {
    await this.initialize();
    const extension = MIME_EXTENSIONS[mimeType];
    if (!extension) {
      throw new BridgeError(
        "INVALID_INPUT",
        "Only PNG, JPEG, WebP, GIF, and AVIF images can be staged.",
        "Choose an image file in one of the supported formats.",
        415,
      );
    }
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_ASSET_BYTES) {
      throw new BridgeError(
        "INVALID_INPUT",
        "The image must be between 1 byte and 15 MB.",
        "Choose a smaller image and try again.",
        413,
      );
    }
    const id = randomUUID();
    const name = cleanName(requestedName, extension);
    const createdAt = new Date().toISOString();
    const assetDirectory = path.join(this.directory, id);
    await mkdir(assetDirectory, { mode: 0o700 });
    const filePath = path.join(assetDirectory, name);
    await writeFile(filePath, buffer, { mode: 0o600, flag: "wx" });
    await writeFile(
      path.join(this.directory, `${id}.json`),
      JSON.stringify({ id, name, mimeType, size: buffer.byteLength, kind: "image", createdAt }),
      { mode: 0o600, flag: "wx" },
    );
    await this.prune();
    return { id, name, mimeType, size: buffer.byteLength, kind: "image", previewUrl: `/staged-assets/${id}`, createdAt };
  }

  async list(): Promise<StagedAsset[]> {
    await this.initialize();
    const entries = await readdir(this.directory);
    const assets = await Promise.all(entries.filter((entry) => entry.endsWith(".json")).map(async (entry) => {
      try {
        const value = JSON.parse(await readFile(path.join(this.directory, entry), "utf8")) as Omit<StagedAsset, "previewUrl">;
        if (!value.id || !value.name || !MIME_EXTENSIONS[value.mimeType]) return undefined;
        const filePath = await this.resolveFile(value.id);
        if (!filePath) return undefined;
        const info = await stat(filePath);
        return { ...value, size: info.size, previewUrl: `/staged-assets/${value.id}` } satisfies StagedAsset;
      } catch {
        return undefined;
      }
    }));
    return assets.filter((asset): asset is StagedAsset => Boolean(asset)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async resolveIds(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    const paths = await Promise.all(uniqueIds.map(async (id) => {
      const filePath = await this.resolveFile(id);
      if (!filePath) throw new BridgeError("INVALID_INPUT", `Staged asset ${id} was not found.`, "Refresh the asset tray and choose a current asset ID.", 404);
      return filePath;
    }));
    return paths;
  }

  async resolveFile(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
    await this.initialize();
    try {
      const metadata = JSON.parse(await readFile(path.join(this.directory, `${id}.json`), "utf8")) as { name?: string };
      if (metadata.name && path.basename(metadata.name) === metadata.name) {
        const nested = path.join(this.directory, id, metadata.name);
        if ((await stat(nested)).isFile()) return nested;
      }
    } catch {
      // Fall through to the legacy flat-file layout.
    }
    for (const extension of Object.values(MIME_EXTENSIONS)) {
      const candidate = path.join(this.directory, `${id}${extension}`);
      try {
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {
        // Continue to the next approved extension.
      }
    }
    return undefined;
  }

  private async prune() {
    const assets = await this.list();
    for (const asset of assets.slice(this.maxAssets)) {
      const filePath = await this.resolveFile(asset.id);
      if (filePath) await unlink(filePath).catch(() => undefined);
      await rmdir(path.join(this.directory, asset.id)).catch(() => undefined);
      await unlink(path.join(this.directory, `${asset.id}.json`)).catch(() => undefined);
    }
  }
}
