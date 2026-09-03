import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActiveTabActionStore } from "../src/server/active-tab-action-store";

describe("selected Cargo tab actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-28T10:00:00.000Z"));
  });

  afterEach(() => vi.useRealTimers());

  it("requires exact Cargo gateway pairing and returns only verified results", async () => {
    const store = new ActiveTabActionStore();
    store.requestPair("https://portfolio.cargo.site");
    const enabled = store.enable({
      gatewayOrigin: "https://portfolio.cargo.site",
      sourceUrl: "https://cargo.site/admin/site-1/page-1?private=1#editor",
      title: "Cargo editor",
    });
    const session = enabled.data!.session;

    const resultPromise = store.enqueue("https://portfolio.cargo.site", {
      operation: "replace_text",
      expectedText: "Old caption",
      text: "New caption",
      idempotencyKey: "caption-change-0001",
    });
    const command = await store.next(session.id, session.token);
    expect(command).toMatchObject({ operation: "replace_text", expectedText: "Old caption", text: "New caption" });
    expect(command?.route).toBe("https://cargo.site/admin/site-1/page-1");

    store.complete(session.id, session.token, command!.id, {
      verified: true,
      summary: "Caption changed and verified.",
      route: "https://cargo.site/admin/site-1/page-1",
      completedAt: new Date().toISOString(),
      observedValue: "New caption",
    });
    await expect(resultPromise).resolves.toMatchObject({ ok: true, data: { verified: true, observedValue: "New caption" } });
  });

  it("accepts the configured public companion as a visible WebMCP gateway", () => {
    const store = new ActiveTabActionStore();
    const paired = store.requestPair("https://cargopilot-webmcp.vercel.app");
    expect(paired.data?.pair.origin).toBe("https://cargopilot-webmcp.vercel.app");
    const enabled = store.enable({
      gatewayOrigin: "https://cargopilot-webmcp.vercel.app",
      sourceUrl: "https://cargo.site/editor",
      title: "Cargo editor",
    });
    expect(enabled.data?.session.gatewayOrigin).toBe("https://cargopilot-webmcp.vercel.app");
  });

  it("lets the configured companion drive a human-approved Cargo-origin session", async () => {
    const store = new ActiveTabActionStore();
    store.requestPair("https://portfolio.cargo.site");
    const session = store.enable({
      gatewayOrigin: "https://portfolio.cargo.site",
      sourceUrl: "https://cargo.site/editor",
      title: "Cargo editor",
    }).data!.session;
    const resultPromise = store.enqueue("https://cargopilot-webmcp.vercel.app", {
      operation: "replace_text",
      expectedText: "Old caption",
      text: "New caption",
      idempotencyKey: "delegated-caption-001",
    });
    const command = await store.next(session.id, session.token);
    expect(command).toMatchObject({ operation: "replace_text", expectedText: "Old caption" });
    store.complete(session.id, session.token, command!.id, {
      verified: true,
      summary: "Caption verified.",
      route: "https://cargo.site/editor",
      completedAt: new Date().toISOString(),
      observedValue: "New caption",
    });
    await expect(resultPromise).resolves.toMatchObject({ ok: true });
  });

  it("fails closed for an unapproved origin and a mismatched postcondition route", async () => {
    const store = new ActiveTabActionStore();
    store.requestPair("https://portfolio.cargo.site");
    const session = store.enable({ gatewayOrigin: "https://portfolio.cargo.site", sourceUrl: "https://cargo.site/editor", title: "Cargo" }).data!.session;

    expect(() => store.enqueue("https://other.cargo.site", { operation: "set_backdrop", backdrop: "Parallax" })).toThrow(/approved edit session/i);

    const resultPromise = store.enqueue("https://portfolio.cargo.site", { operation: "set_backdrop", backdrop: "Parallax" });
    const command = await store.next(session.id, session.token);
    store.complete(session.id, session.token, command!.id, {
      verified: true,
      summary: "Backdrop clicked.",
      route: "https://cargo.site/another-page",
      completedAt: new Date().toISOString(),
      observedValue: "Parallax",
    });
    await expect(resultPromise).resolves.toMatchObject({ ok: false, data: { verified: true } });
  });

  it("expires the human-approved edit session after thirty minutes", () => {
    const store = new ActiveTabActionStore();
    store.requestPair("https://portfolio.cargo.site");
    store.enable({ gatewayOrigin: "https://portfolio.cargo.site", sourceUrl: "https://cargo.site/editor", title: "Cargo" });
    vi.advanceTimersByTime(30 * 60_000 + 1);
    expect(() => store.enqueue("https://portfolio.cargo.site", { operation: "set_backdrop", backdrop: "Parallax" })).toThrow(/live approved edit session/i);
  });
});
