import { randomUUID } from "node:crypto";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export class ArtifactStore {
  constructor(
    private readonly root: string,
    private readonly maxFiles = 160,
  ) {}

  async initialize() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
  }

  async writeScreenshot(buffer: Buffer, label: string, format: "png" | "jpeg" = "png") {
    await this.initialize();
    const safeLabel = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const extension = format === "jpeg" ? "jpg" : "png";
    const id = `${new Date().toISOString().replaceAll(":", "-")}-${safeLabel}-${randomUUID().slice(0, 8)}.${extension}`;
    await writeFile(path.join(this.root, id), buffer, { mode: 0o600 });
    await this.prune();
    return { id, url: `/artifacts/${encodeURIComponent(id)}` };
  }

  private async prune() {
    const files = (await readdir(this.root)).filter((name) => /\.(png|jpe?g)$/i.test(name)).sort();
    const stale = files.slice(0, Math.max(0, files.length - this.maxFiles));
    await Promise.all(stale.map((name) => unlink(path.join(this.root, name)).catch(() => undefined)));
  }

  resolve(id: string) {
    const base = path.basename(id);
    if (base !== id || !/\.(png|jpe?g)$/i.test(base)) return undefined;
    return path.resolve(this.root, base);
  }
}
