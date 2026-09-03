import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("active Cargo tab attachment", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T18:30:00.000Z"));
    vi.resetModules();
  });

  afterEach(() => vi.useRealTimers());

  it("requires user consent and stores only sanitized short-lived context", async () => {
    const attach = await import("../src/client/attach");
    expect(() => attach.attachCargoContext({
      requestId: "missing",
      sourceUrl: "https://cargo.site/?token=secret#private",
      title: "Cargo",
      screenKind: "dashboard",
      visibleText: "Sites",
      headings: ["Sites"],
      actions: ["New Site"],
      links: ["Demosite"],
      screenshotDataUrl: "data:image/png;base64,AA==",
      capturedAt: new Date().toISOString(),
      viewport: { width: 1200, height: 800 },
    })).toThrow(/matching internal share request/i);

    const request = attach.requestCargoTabAttachment();
    const result = attach.attachCargoContext({
      requestId: request.id,
      sourceUrl: "https://cargo.site/?token=secret#private",
      title: "Cargo dashboard",
      screenKind: "dashboard",
      visibleText: "Sites\u0000 Demosite",
      headings: ["Sites"],
      actions: ["New Site"],
      links: ["Demosite"],
      screenshotDataUrl: "data:image/png;base64,AA==",
      capturedAt: new Date().toISOString(),
      viewport: { width: 1200, height: 800 },
      siteName: "Demosite",
    });

    expect(result.ok).toBe(true);
    expect(result.data?.route).toBe("https://cargo.site/");
    expect(result.data?.route).not.toContain("secret");
    expect(result.data?.visibleText).toBe("Sites Demosite");
    expect(attach.getCargoAttachState().request?.status).toBe("attached");
  });

  it("marks attached context stale after fifteen seconds", async () => {
    const attach = await import("../src/client/attach");
    const request = attach.requestCargoTabAttachment();
    attach.attachCargoContext({
      requestId: request.id,
      sourceUrl: "https://cargo.site/",
      title: "Cargo",
      screenKind: "site_list",
      visibleText: "All sites",
      headings: ["All sites"],
      actions: [],
      links: [],
      screenshotDataUrl: "data:image/png;base64,AA==",
      capturedAt: new Date().toISOString(),
      viewport: { width: 1200, height: 800 },
    });

    expect(attach.getAttachedScreenContext()?.ok).toBe(true);
    vi.advanceTimersByTime(15_001);
    const stale = attach.getAttachedScreenContext();
    expect(stale?.ok).toBe(false);
    expect(stale?.data?.freshness.status).toBe("stale");
    expect(stale?.recovery).toMatch(/Share with Codex/i);
  });
});
