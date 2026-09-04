import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActiveTabContextStore } from "../src/server/active-tab-store";

describe("existing Chrome active-tab store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T19:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("requires one live consent request and removes query and hash", () => {
    const store = new ActiveTabContextStore();
    const request = store.createRequest().data?.request;
    expect(request?.status).toBe("awaiting");
    const result = store.attach({
      requestId: request!.id,
      source: "browser_host_attach",
      sourceUrl: "https://cargo.site/?secret=value#private",
      title: "Cargo",
      screenKind: "dashboard",
      visibleText: "All sites",
      headings: ["All sites"],
      actions: ["New site"],
      links: ["Demosite"],
      screenshotDataUrl: "data:image/jpeg;base64,AA==",
      capturedAt: new Date().toISOString(),
      viewport: { width: 1200, height: 800 },
      target: {
        x: 420, y: 260, normalizedX: 0.35, normalizedY: 0.325,
        rect: { x: 380, y: 220, width: 180, height: 120 },
        role: "image", label: "Project cover",
      },
    });
    expect(result.data?.route).toBe("https://cargo.site/");
    expect(result.data?.source).toBe("browser_host_attach");
    expect(result.data?.target).toMatchObject({ x: 420, y: 260, role: "image", label: "Project cover" });
    expect(result.data).not.toHaveProperty("selector");
    expect(store.state().data?.request?.status).toBe("attached");
    expect(() => store.attach({ ...result.data!, requestId: request!.id } as never)).toThrow(/matching internal Chrome share request/i);
  });

  it("returns stale context instead of silently falling back", () => {
    const store = new ActiveTabContextStore();
    const requestId = store.createRequest().data!.request.id;
    store.attach({
      requestId,
      sourceUrl: "https://cargo.site/",
      title: "Cargo editor",
      screenKind: "editor",
      visibleText: "Index Publish changes",
      headings: ["Index"],
      actions: ["Publish changes"],
      links: [],
      screenshotDataUrl: "data:image/jpeg;base64,AA==",
      capturedAt: new Date().toISOString(),
      viewport: { width: 1200, height: 800 },
      pageTitle: "Index",
    });
    expect(store.editor()?.ok).toBe(true);
    vi.advanceTimersByTime(15_001);
    expect(store.screen()?.data?.freshness.status).toBe("stale");
    expect(store.screen()?.recovery).toMatch(/Share with Codex/i);
  });
});
