import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { ActivityEntry } from "../shared/types.js";

const SECRETISH = /password|cookie|authorization|token|secret|session/i;

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !SECRETISH.test(key))
        .map(([key, item]) => [key, sanitize(item)]),
    );
  }
  if (typeof value === "string" && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
}

export class AuditLog {
  private readonly entries: ActivityEntry[] = [];

  constructor(private readonly filePath: string) {}

  async record(
    action: string,
    status: ActivityEntry["status"],
    summary: string,
    metadata: Record<string, unknown> = {},
  ) {
    const entry: ActivityEntry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      action,
      status,
      summary,
      ...(metadata.actor === "human" || metadata.actor === "agent" || metadata.actor === "system"
        ? { actor: metadata.actor }
        : {}),
      ...(typeof metadata.siteId === "string" ? { siteId: metadata.siteId } : {}),
      ...(typeof metadata.pageId === "string" ? { pageId: metadata.pageId } : {}),
      ...(metadata.viewport === "desktop" || metadata.viewport === "mobile" ? { viewport: metadata.viewport } : {}),
      ...(typeof metadata.snapshotId === "string" ? { snapshotId: metadata.snapshotId } : {}),
      ...(Array.isArray(metadata.artifactIds)
        ? { artifactIds: metadata.artifactIds.filter((id): id is string => typeof id === "string") }
        : {}),
    };
    this.entries.unshift(entry);
    this.entries.splice(50);
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(
      this.filePath,
      `${JSON.stringify({ ...entry, metadata: sanitize(metadata) })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    return entry;
  }

  recent(limit = 20) {
    return this.entries.slice(0, Math.max(1, Math.min(limit, 50)));
  }
}
