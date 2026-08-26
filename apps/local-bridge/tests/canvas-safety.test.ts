import { describe, expect, it } from "vitest";
import { Cargo3Adapter } from "../src/server/cargo/cargo3-adapter";
import type { CargoSite } from "../src/shared/types";

const site: CargoSite = {
  id: "site-1",
  name: "Test Site",
  editorUrl: "https://example.cargo.site/edit",
};

function harness(
  startUrl = "https://example.cargo.site/edit/header-page",
  editableFocus = false,
  persistTypedText = true,
) {
  let currentUrl = startUrl;
  const clickUrls: string[] = [];
  const insertedText: string[] = [];
  const wheelCalls: Array<[number, number]> = [];
  const screenshotOptions: Array<{ fullPage?: boolean }> = [];
  let focusContent = "before";
  const focus = { frameUrl: "https://example.cargo.site/client-side-rendering.html", path: "div:nth-child(1)", content: focusContent };
  const focusFrame = {
    url: () => focus.frameUrl,
    evaluate: async (script: string) =>
      script.includes("document.activeElement") ? { path: focus.path, content: focusContent } : "",
  };
  const emptyLocator: any = {
    count: async () => 0,
    nth: () => emptyLocator,
    last: () => emptyLocator,
    isVisible: async () => false,
    innerText: async () => "",
  };
  const clientFrameLocator: any = {
    count: async () => 1,
    nth: () => clientFrameLocator,
    isVisible: async () => true,
    boundingBox: async () => ({ x: 40, y: 60, width: 800, height: 600 }),
  };
  const page = {
    url: () => currentUrl,
    goto: async (url: string) => {
      currentUrl = url;
    },
    reload: async () => undefined,
    waitForFunction: async () => undefined,
    waitForTimeout: async () => undefined,
    viewportSize: () => ({ width: 1440, height: 1000 }),
    setViewportSize: async () => undefined,
    frames: () => (editableFocus ? [focusFrame] : []),
    screenshot: async (options: { fullPage?: boolean }) => {
      screenshotOptions.push(options);
      return Buffer.from("png");
    },
    evaluate: async () => ({ url: currentUrl, title: "Cargo", text: "", editorState: "" }),
    getByRole: () => emptyLocator,
    getByText: () => emptyLocator,
    locator: (selector: string) => (selector === "#client-frame" ? clientFrameLocator : emptyLocator),
    mouse: {
      click: async () => clickUrls.push(currentUrl),
      dblclick: async () => clickUrls.push(currentUrl),
      move: async () => undefined,
      down: async () => undefined,
      up: async () => undefined,
      wheel: async (deltaX: number, deltaY: number) => wheelCalls.push([deltaX, deltaY]),
    },
    keyboard: {
      insertText: async (text: string) => {
        insertedText.push(text);
        if (persistTypedText) focusContent += text;
      },
      press: async () => undefined,
    },
  };
  const browser = {
    status: async () => ({ connected: true, authenticated: true, browserVisible: true, url: currentUrl }),
    activePage: async () => page,
  };
  const artifacts = {
    writeScreenshot: async () => ({ id: "canvas.png", url: "/artifacts/canvas.png" }),
  };
  const adapter = new Cargo3Adapter(browser as never, artifacts as never, []);
  Object.assign(adapter as object, {
    selectedSite: site,
    pages: [{ id: "target-page", title: "Target", type: "page", depth: 0 }],
    activeCanvas: {
      pageId: "target-page",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      ...(editableFocus ? { focus } : {}),
    },
    canvasSnapshots: new Map([
      ["snapshot-1", { siteId: "site-1", pageId: "target-page", viewport: "desktop", route: "https://example.cargo.site/edit/target-page" }],
    ]),
  });
  return { adapter, clickUrls, insertedText, screenshotOptions, wheelCalls };
}

describe("Cargo canvas target safety", () => {
  it("reselects the requested page when Cargo navigated after an earlier canvas action", async () => {
    const { adapter, clickUrls } = harness();

    await adapter.interactCanvas({
      pageId: "target-page",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "click",
      x: 240,
      y: 180,
    });

    expect(clickUrls).toEqual(["https://example.cargo.site/edit/target-page"]);
  });

  it("rejects typing when the actual Cargo route no longer matches the focus lease", async () => {
    const { adapter, insertedText } = harness();

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "snapshot-1", action: "type", text: "wrong target" }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(insertedText).toEqual([]);
  });

  it("rejects typing when no editable Cargo element owns the focus lease", async () => {
    const { adapter, insertedText } = harness("https://example.cargo.site/edit/target-page");

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "snapshot-1", action: "type", text: "unsafe" }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(insertedText).toEqual([]);
  });

  it("captures preview and interaction images in the same viewport coordinate space", async () => {
    const { adapter, screenshotOptions } = harness("https://example.cargo.site/edit/target-page");

    await adapter.preview({ pageId: "target-page", viewports: ["desktop"] });

    expect(screenshotOptions).toEqual([{ fullPage: false, animations: "disabled" }]);
  });

  it("scrolls the real Cargo content surface and returns a fresh canvas snapshot", async () => {
    const { adapter, wheelCalls } = harness("https://example.cargo.site/edit/target-page");

    const result = await adapter.interactCanvas({
      pageId: "target-page",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "scroll",
      x: 240,
      y: 180,
      deltaY: 620,
    });

    expect(wheelCalls).toEqual([[0, 620]]);
    expect(result.preview.snapshotId).toBe("canvas.png");
    expect(result.verified).toBe(true);
  });

  it("rejects pointer input outside the actual Cargo content frame", async () => {
    const { adapter, clickUrls } = harness("https://example.cargo.site/edit/target-page");

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "snapshot-1", action: "click", x: 900, y: 180 }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(clickUrls).toEqual([]);
  });

  it("rejects coordinates from an unknown canvas snapshot", async () => {
    const { adapter, clickUrls } = harness("https://example.cargo.site/edit/target-page");

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "missing", action: "click", x: 240, y: 180 }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(clickUrls).toEqual([]);
  });

  it("rejects a canvas snapshot after the Cargo draft version changed", async () => {
    const { adapter, clickUrls } = harness("https://example.cargo.site/edit/target-page");
    (adapter as any).canvasSnapshots.set("stale", {
      siteId: "site-1",
      pageId: "target-page",
      viewport: "desktop",
      route: "https://example.cargo.site/edit/target-page",
      stateVersion: "old-version",
    });

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "stale", action: "click", x: 240, y: 180 }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(clickUrls).toEqual([]);
  });

  it("does not report typed text as verified when Cargo did not retain it", async () => {
    const { adapter } = harness("https://example.cargo.site/edit/target-page", true, false);

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "snapshot-1", action: "type", text: "not saved" }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });
  });

  it("requires typing to use the snapshot returned by the preceding pointer action", async () => {
    const { adapter, insertedText } = harness("https://example.cargo.site/edit/target-page", true, true);
    await adapter.interactCanvas({
      pageId: "target-page",
      viewport: "desktop",
      snapshotId: "snapshot-1",
      action: "click",
      x: 240,
      y: 180,
    });

    await expect(
      adapter.interactCanvas({ pageId: "target-page", viewport: "desktop", snapshotId: "snapshot-1", action: "type", text: "old lease" }),
    ).rejects.toMatchObject({ code: "STATE_CHANGED" });
    expect(insertedText).toEqual([]);
  });
});
