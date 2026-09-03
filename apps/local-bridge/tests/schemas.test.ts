import { describe, expect, it } from "vitest";
import { activeTabContextSchema, applyPageSchema, canvasInteractionSchema } from "../src/server/schemas";

describe("read-only pointed Cargo context", () => {
  it("accepts bounded viewport target data and rejects selectors", () => {
    const base = {
      requestId: "018f47a0-4b3d-7f41-8f89-5f903e155e77",
      sourceUrl: "https://cargo.site/",
      title: "Cargo",
      screenKind: "editor",
      visibleText: "Index",
      headings: ["Index"], actions: [], links: [],
      screenshotDataUrl: "data:image/jpeg;base64,AA==",
      capturedAt: "2026-08-27T21:54:00.000Z",
      viewport: { width: 1200, height: 800 },
      target: { x: 420, y: 260, normalizedX: 0.35, normalizedY: 0.325, rect: { x: 380, y: 220, width: 180, height: 120 }, role: "image", label: "Project cover" },
    };
    expect(activeTabContextSchema.safeParse(base).success).toBe(true);
    expect(activeTabContextSchema.safeParse({ ...base, target: { ...base.target, selector: "#secret" } }).success).toBe(false);
  });
});

describe("canvas interaction schema", () => {
  it("requires the exact shared snapshot used to choose coordinates", () => {
    const result = canvasInteractionSchema.safeParse({
      pageId: "page-1",
      viewport: "desktop",
      action: "click",
      x: 240,
      y: 180,
    });

    expect(result.success).toBe(false);
  });

  it("accepts a pointer action bound to a snapshot", () => {
    const result = canvasInteractionSchema.safeParse({
      pageId: "page-1",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "click",
      x: 240,
      y: 180,
    });

    expect(result.success).toBe(true);
  });

  it("requires a bounded wheel delta for canvas scrolling", () => {
    expect(canvasInteractionSchema.safeParse({
      pageId: "page-1", viewport: "desktop", snapshotId: "snapshot-1", action: "scroll", x: 240, y: 180,
    }).success).toBe(false);
    expect(canvasInteractionSchema.safeParse({
      pageId: "page-1", viewport: "desktop", snapshotId: "snapshot-1", action: "scroll", x: 240, y: 180, deltaY: 620,
    }).success).toBe(true);
    expect(canvasInteractionSchema.safeParse({
      pageId: "page-1", viewport: "desktop", snapshotId: "snapshot-1", action: "scroll", x: 240, y: 180, deltaY: 9000,
    }).success).toBe(false);
  });
});

describe("calibrated page operations", () => {
  it("exposes duplicate only with the reference page it can verify", () => {
    expect(applyPageSchema.safeParse({ operation: "duplicate", pageId: "page-1", title: "New portfolio" }).success).toBe(true);
    expect(applyPageSchema.safeParse({ operation: "duplicate" }).success).toBe(false);
    expect(applyPageSchema.safeParse({ operation: "rename", pageId: "page-1", title: "Renamed" }).success).toBe(true);
  });

  it("requires the fields each calibrated operation actually uses", () => {
    expect(applyPageSchema.safeParse({ operation: "create" }).success).toBe(false);
    expect(applyPageSchema.safeParse({ operation: "update", pageId: "page-1" }).success).toBe(false);
    expect(applyPageSchema.safeParse({ operation: "update", pageId: "page-1", content: { text: "" } }).success).toBe(true);
    expect(applyPageSchema.safeParse({ operation: "rename", pageId: "page-1" }).success).toBe(false);
  });

  it("rejects unimplemented HTML, settings, reference, and placement fields", () => {
    expect(applyPageSchema.safeParse({ operation: "update", pageId: "page-1", content: { html: "<p>No</p>" } }).success).toBe(false);
    expect(applyPageSchema.safeParse({ operation: "rename", pageId: "page-1", title: "Renamed", settings: {} }).success).toBe(false);
    expect(applyPageSchema.safeParse({ operation: "create", title: "New", referencePageId: "page-1" }).success).toBe(false);
    expect(applyPageSchema.safeParse({ operation: "create", title: "New", placement: { afterPageId: "page-1" } }).success).toBe(false);
  });
});
