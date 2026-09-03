import { createHash, randomUUID } from "node:crypto";
import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "playwright";
import type {
  ApplyPageInput,
  AssetResult,
  CanvasInteractionInput,
  CanvasInteractionResult,
  CargoAsset,
  CargoEditorContext,
  CargoScreenContext,
  CargoPage,
  CargoSite,
  MutationResult,
  PageSnapshot,
  PreviewInput,
  PreviewResult,
  PublishResult,
  SessionStatus,
  SetCodeInput,
  SiteSnapshot,
  UploadAssetsInput,
  WorkspaceSnapshot,
} from "../../shared/types.js";
import { ArtifactStore } from "../artifact-store.js";
import { BridgeError } from "../errors.js";
import type { CargoAdapter } from "./adapter.js";
import { BrowserController } from "./browser-controller.js";
import { discoverPages, discoverSites, draftState, firstVisible, pageStateVersion } from "./dom-helpers.js";

const WAIT_MS = 1_000;

type CanvasFocus = {
  frameUrl: string;
  path: string;
  content: string;
  selection: string;
};

type CanvasSnapshot = {
  siteId: string;
  pageId: string;
  viewport: "desktop" | "mobile";
  route: string;
  stateVersion?: string;
};

function checkAbort(signal?: AbortSignal) {
  signal?.throwIfAborted();
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export function classifyCargoScreen(input: {
  route: string;
  origin: string;
  visibleText: string;
  headings: string[];
  actions: string[];
  hasActivePage: boolean;
}): CargoScreenContext["screenKind"] {
  const lowerText = input.visibleText.toLowerCase();
  const controls = `${input.route} ${input.headings.join(" ")} ${input.actions.join(" ")}`;
  if (/\/preview(?:\/|$)/i.test(input.route)) return "preview";
  if (/settings|site settings|seo|domain|custom code|design/i.test(controls)) return "settings";
  if (input.hasActivePage || /publish changes|page settings|edit page/i.test(lowerText)) return "editor";
  if (/your sites|all sites|new site|sites you manage/i.test(lowerText)) return "site_list";
  if (/cargo\.site/i.test(input.origin)) return "dashboard";
  return "unknown";
}

export class Cargo3Adapter implements CargoAdapter {
  private selectedSite?: CargoSite;
  private sites: CargoSite[] = [];
  private pages: CargoPage[] = [];
  private activeCanvas?: { pageId: string; viewport: "desktop" | "mobile"; snapshotId: string; focus?: CanvasFocus };
  private readonly canvasSnapshots = new Map<string, CanvasSnapshot>();

  constructor(
    private readonly browser: BrowserController,
    private readonly artifacts: ArtifactStore,
    private readonly allowedImportRoots: string[],
  ) {}

  async getSessionStatus(signal?: AbortSignal): Promise<SessionStatus> {
    checkAbort(signal);
    return this.browser.status();
  }

  async openSession(destination: "workspace" | "selected_site" = "workspace") {
    return this.browser.open(destination);
  }

  private async authenticatedPage(signal?: AbortSignal) {
    checkAbort(signal);
    const status = await this.browser.status();
    if (!status.connected) {
      throw new BridgeError(
        "CARGO_NOT_CONNECTED",
        "The dedicated Cargo browser is not running.",
        "Launch the Cargo session, then sign in directly in the opened browser.",
      );
    }
    if (!status.authenticated) {
      throw new BridgeError(
        "CARGO_AUTH_REQUIRED",
        "The Cargo session is not authenticated.",
        "Sign in directly in the visible Cargo browser, then refresh the workspace.",
        401,
      );
    }
    return this.browser.activePage();
  }

  async listSites(signal?: AbortSignal) {
    const page = await this.authenticatedPage(signal);
    if (!/cargo\.site\/?(?:$|#|\?)/.test(page.url())) {
      await page.goto("https://cargo.site", { waitUntil: "domcontentloaded" });
    }
    await page.waitForTimeout(500);
    const sites = await discoverSites(page);
    if (sites.length === 0) {
      await this.failUnrecognized(page, "sites", "Cargo sites could not be recognized in the current workspace.");
    }
    this.sites = sites;
    return sites;
  }

  async getWorkspace(refresh = false, signal?: AbortSignal): Promise<WorkspaceSnapshot> {
    const status = await this.browser.status();
    if (!status.connected || !status.authenticated) {
      return {
        ...status,
        sites: [],
        pages: [],
        draftState: "unknown",
      };
    }

    checkAbort(signal);
    const page = await this.browser.activePage();
    if (refresh && this.selectedSite) {
      this.activeCanvas = undefined;
      await page.reload({ waitUntil: "domcontentloaded" });
    }
    let sites: CargoSite[] = [];
    if (this.selectedSite) {
      sites = this.sites.length > 0 ? this.sites : [this.selectedSite];
      const pages = await this.readPages(page, refresh);
      if (pages.length > 0 || this.pages.length === 0) this.pages = pages;
    } else {
      sites = await this.listSites(signal);
    }
    return {
      ...status,
      sites,
      ...(this.selectedSite ? { selectedSite: this.selectedSite } : {}),
      pages: this.pages,
      ...(this.pages.find((candidate) => this.isPageEditorRoute(page, candidate.id))?.id
        ? { activePageId: this.pages.find((candidate) => this.isPageEditorRoute(page, candidate.id))!.id }
        : {}),
      draftState: this.selectedSite ? await draftState(page) : "unknown",
      stateVersion: await pageStateVersion(page),
    };
  }

  async selectSite(siteId: string, signal?: AbortSignal): Promise<SiteSnapshot> {
    checkAbort(signal);
    const page = await this.authenticatedPage(signal);
    const sites = await this.listSites(signal);
    const site = sites.find((candidate) => candidate.id === siteId);
    if (!site) {
      throw new BridgeError(
        "INVALID_INPUT",
        `Cargo site ${siteId} is not available in the current account.`,
        "Refresh the workspace and select one of the returned site IDs.",
        404,
      );
    }

    if (site.editorUrl) {
      await page.goto(site.editorUrl, { waitUntil: "domcontentloaded" });
    } else {
      const siteCard = await firstVisible([
        page.locator(`[data-site-id="${siteId}"]`),
        page.getByText(site.name, { exact: true }),
      ]);
      if (!siteCard) return this.failUnrecognized(page, "select-site", `The site card for ${site.name} was not found.`);
      await siteCard.click();
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    }
    await page.waitForTimeout(WAIT_MS);
    this.selectedSite = site;
    this.activeCanvas = undefined;
    this.pages = await this.readPages(page);
    const firstPage = this.pages.find((candidate) => candidate.type === "page");
    if (firstPage && site.editorUrl && !site.editorUrl.endsWith("/preview")) {
      const firstPageUrl = `${site.editorUrl.replace(/\/$/, "")}/${encodeURIComponent(firstPage.id)}`;
      if (page.url() !== firstPageUrl) {
        await page.goto(firstPageUrl, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(WAIT_MS);
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const hydratedPages = await this.readPages(page);
        if (hydratedPages.length > this.pages.length) this.pages = hydratedPages;
        if (attempt < 3) await page.waitForTimeout(WAIT_MS);
      }
    }
    return {
      site,
      pages: this.pages,
      draftState: await draftState(page),
      stateVersion: await pageStateVersion(page),
    };
  }

  private async readPages(page: Page, allowInteraction = true) {
    let pages = await discoverPages(page);
    if (pages.length > 0 || !allowInteraction) return pages;
    const pagesButton = await firstVisible([
      page.getByRole("button", { name: /^pages$/i }),
      page.getByText(/^pages$/i),
    ]);
    if (pagesButton) {
      await pagesButton.click().catch(() => undefined);
      await page.waitForTimeout(300);
      pages = await discoverPages(page);
    }
    return pages;
  }

  private requireSelectedSite() {
    if (!this.selectedSite) {
      throw new BridgeError(
        "SITE_NOT_SELECTED",
        "No Cargo site is selected.",
        "Refresh the workspace and select one site before editing.",
      );
    }
    return this.selectedSite;
  }

  private async selectPage(page: Page, pageId: string) {
    this.activeCanvas = undefined;
    if (this.pages.length === 0) this.pages = await this.readPages(page);
    const record = this.pages.find((candidate) => candidate.id === pageId);
    if (!record) {
      throw new BridgeError(
        "PAGE_NOT_FOUND",
        `Cargo page ${pageId} was not found in the selected site.`,
        "Refresh the workspace and use a page ID from the current page tree.",
        404,
      );
    }
    if (this.isPageEditorRoute(page, pageId)) {
      try {
        await this.verifyRenderedPage(page, pageId);
        return record;
      } catch {
        // Cargo can update its route before the inner canvas. Use the page item below.
      }
    }
    let item = await firstVisible([
      page.locator(`[data-page-id="${pageId}"]`),
      page.getByText(record.title, { exact: true }).last(),
    ]);
    if (!item) {
      const pagesButton = await firstVisible([
        page.getByRole("button", { name: /^pages$/i }),
        page.getByText(/^pages$/i),
      ]);
      if (pagesButton) {
        await pagesButton.click();
        await page.waitForTimeout(300);
        item = await firstVisible([
          page.locator(`[data-page-id="${pageId}"]`),
          page.getByText(record.title, { exact: true }).last(),
        ]);
      }
    }
    if (item) {
      await item.click();
      await page.waitForTimeout(750);
      try {
        await this.verifyRenderedPage(page, pageId);
        return record;
      } catch {
        // Fall through to a hard editor-route load if Cargo's SPA kept the old iframe.
      }
    }
    if (this.selectedSite?.editorUrl && record.type === "page") {
      const editorUrl = `${this.selectedSite.editorUrl.replace(/\/$/, "")}/${encodeURIComponent(pageId)}`;
      await page.goto(editorUrl, { waitUntil: "domcontentloaded" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(3_000);
    } else if (!item) {
      return this.failUnrecognized(page, "select-page", `The page item for ${record.title} was not found.`);
    }
    await this.verifyRenderedPage(page, pageId);
    return record;
  }

  private async verifyRenderedPage(page: Page, pageId: string) {
    if (!this.isPageEditorRoute(page, pageId)) {
      throw new BridgeError(
        "STATE_CHANGED",
        "Cargo did not navigate to the requested page.",
        "Refresh the page tree and retry the exact page ID.",
      );
    }
    const stored = await this.readStoredPage(page, pageId);
    const expected = typeof stored?.text === "string" ? stored.text.replace(/\s+/g, " ").trim() : "";
    if (!expected) return;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const frameTexts = await Promise.all(
        page.frames().map((frame) => frame.locator("body").innerText().catch(() => "")),
      );
      const editable = await this.editorSurface(page);
      const editableText = await editable?.innerText().catch(() => "");
      const actual = [...frameTexts, editableText ?? ""].join(" ").replace(/\s+/g, " ").trim();
      if (actual && (actual === expected || actual.includes(expected))) return;
      await page.waitForTimeout(300);
    }
    throw new BridgeError(
      "STATE_CHANGED",
      "Cargo's canvas did not finish rendering the requested page.",
      "Refresh the selected page and wait for its content before retrying the action.",
    );
  }

  private pageEditorUrl(pageId: string) {
    return this.selectedSite?.editorUrl
      ? `${this.selectedSite.editorUrl.replace(/\/$/, "")}/${encodeURIComponent(pageId)}`
      : undefined;
  }

  private isPageEditorRoute(page: Page, pageId: string) {
    const expected = this.pageEditorUrl(pageId);
    if (!expected) return false;
    try {
      return new URL(page.url()).pathname === new URL(expected).pathname;
    } catch {
      return page.url() === expected;
    }
  }

  private async editableFocus(page: Page): Promise<CanvasFocus | undefined> {
    for (const frame of page.frames()) {
      const focus = await frame
        .evaluate<{ path: string; content: string; selection: string } | null>(`(() => {
          const element = document.activeElement;
          if (!(element instanceof HTMLElement)) return null;
          const tag = element.tagName.toLowerCase();
          const editable = element.isContentEditable || tag === "textarea" || (tag === "input" && !["button", "checkbox", "radio", "submit"].includes(element.getAttribute("type") || "text"));
          if (!editable) return null;
          const parts = [];
          let current = element;
          while (current && current !== document.body) {
            const parent = current.parentElement;
            const index = parent ? Array.from(parent.children).indexOf(current) + 1 : 1;
            parts.unshift(current.tagName.toLowerCase() + ":nth-child(" + index + ")");
            current = parent;
          }
          const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
            ? element.value
            : element.innerHTML;
          const selection = window.getSelection();
          const selectionState = selection
            ? [selection.anchorOffset, selection.focusOffset, selection.toString()].join(":")
            : "";
          return { path: parts.join(" > "), content: value, selection: selectionState };
        })()`)
        .catch(() => null);
      if (focus) return { frameUrl: frame.url(), ...focus };
    }
    return undefined;
  }

  private sameFocus(left?: CanvasFocus, right?: CanvasFocus) {
    return Boolean(left && right && left.frameUrl === right.frameUrl && left.path === right.path);
  }

  private sameSnapshotRoute(page: Page, snapshot: CanvasSnapshot) {
    try {
      const actual = new URL(page.url());
      const expected = new URL(snapshot.route);
      return actual.origin === expected.origin && actual.pathname === expected.pathname && actual.search === expected.search;
    } catch {
      return page.url() === snapshot.route;
    }
  }

  private async contentBounds(page: Page) {
    const frameBounds = await page.locator("#client-frame").boundingBox().catch(() => null);
    if (frameBounds) return frameBounds;
    const editable = await this.editorSurface(page);
    return editable?.boundingBox().catch(() => null);
  }

  private rememberCanvasSnapshot(snapshotId: string, snapshot: CanvasSnapshot) {
    this.canvasSnapshots.set(snapshotId, snapshot);
    if (this.canvasSnapshots.size > 40) this.canvasSnapshots.delete(this.canvasSnapshots.keys().next().value!);
  }

  private async assertCanvasSnapshotVersion(page: Page, snapshot: CanvasSnapshot) {
    if (!snapshot.stateVersion) return;
    const currentVersion = await pageStateVersion(page);
    if (currentVersion !== snapshot.stateVersion) {
      this.activeCanvas = undefined;
      throw new BridgeError(
        "STATE_CHANGED",
        "Cargo changed after this shared canvas snapshot was captured.",
        "Refresh the selected page and retry using the new snapshotId.",
      );
    }
  }

  private async readStoredPage(page: Page, pageId: string) {
    const serializedPageId = JSON.stringify(pageId);
    const script = `(() => {
        const state = window.store && typeof window.store.getState === "function" ? window.store.getState() : null;
        const pageId = ${serializedPageId};
        const record = state && ((state.pages && state.pages.byId && state.pages.byId[pageId]) || (state.sets && state.sets.byId && state.sets.byId[pageId]));
        if (!record) return null;
        const html = typeof record.content === "string" ? record.content : "";
        const element = document.createElement("div");
        element.innerHTML = html;
        const mediaState = state.media && state.media.data ? state.media.data : {};
        const mediaById = Array.isArray(mediaState)
          ? Object.fromEntries(mediaState.filter(Boolean).map((item) => [String(item.id), item]))
          : mediaState;
        const mediaItems = Array.isArray(record.media) ? record.media : [];
        const assets = mediaItems.map((item, index) => {
          const id = String(typeof item === "object" && item ? item.id : item);
          const media = (typeof item === "object" && item ? item : mediaById[id]) || {};
          const mime = String(media.mime_type || media.file_type || "").toLowerCase();
          const kind = mime.includes("video") ? "video" : mime.includes("image") || !mime ? "image" : "file";
          return {
            id: id || "media-" + (index + 1),
            name: String(media.name || media.filename || media.title || "Media " + (index + 1)),
            kind,
            url: media.url || media.src || media.direct_link || undefined,
          };
        });
        return {
          text: element.innerText || element.textContent || "",
          html,
          localCss: typeof record.local_css === "string" ? record.local_css : undefined,
          assets,
        };
      })()`;
    type StoredPageSnapshot = {
      text: string;
      html: string;
      localCss?: string;
      assets: CargoAsset[];
    };

    const clientFrame = page.frames().find((frame) => frame.url().includes("client-side-rendering.html"));
    const fromClient = clientFrame
      ? await clientFrame.evaluate<StoredPageSnapshot>(script).catch(() => undefined)
      : undefined;
    if (fromClient) return fromClient;

    await page
      .waitForFunction(
        `Boolean(window.store && typeof window.store.getState === "function" && ((window.store.getState().pages && window.store.getState().pages.byId && window.store.getState().pages.byId[${serializedPageId}]) || (window.store.getState().sets && window.store.getState().sets.byId && window.store.getState().sets.byId[${serializedPageId}])))`,
        undefined,
        { timeout: 5_000 },
      )
      .catch(() => undefined);
    return page.evaluate<StoredPageSnapshot>(script).catch(() => undefined);
  }

  async getPage(pageId: string, signal?: AbortSignal): Promise<PageSnapshot> {
    this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    if (this.pages.length === 0) this.pages = await this.readPages(page);
    const record = this.pages.find((candidate) => candidate.id === pageId);
    if (!record) {
      throw new BridgeError(
        "PAGE_NOT_FOUND",
        `Cargo page ${pageId} was not found in the selected site.`,
        "Refresh the workspace and use a page ID from the current page tree.",
        404,
      );
    }
    checkAbort(signal);
    const stored = await this.readStoredPage(page, pageId);
    let content: PageSnapshot["content"] = stored
      ? { text: stored.text, html: stored.html }
      : {};
    let assets = stored?.assets ?? [];
    if (!stored) {
      await this.selectPage(page, pageId);
      if (!this.isPageEditorRoute(page, pageId)) {
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo did not open the requested page for inspection.",
          "Refresh the page tree and retry the exact page ID.",
        );
      }
      const editable = await this.editorSurface(page);
      content = editable
        ? await editable.evaluate((element) => ({
            text: element.textContent ?? "",
            html: element.innerHTML,
          }))
        : {};
      assets = await this.readAssets(page);
    }
    return {
      page: record,
      content,
      settings: stored?.localCss ? { localCss: stored.localCss } : {},
      assets,
      stateVersion: await pageStateVersion(page),
    };
  }

  async applyPage(input: ApplyPageInput, signal?: AbortSignal): Promise<MutationResult> {
    this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    checkAbort(signal);
    const changes: string[] = [];
    let target: CargoPage | undefined;

    if (input.operation === "create") {
      if (!input.title?.trim()) {
        throw new BridgeError("INVALID_INPUT", "A title is required to create a Cargo page.", "Provide a non-empty page title.");
      }
      target = await this.createPage(page, input.title.trim());
      changes.push(`Created page “${target.title}”.`);
      if (input.content?.text) {
        await this.replaceTextContent(page, input.content.text);
        changes.push("Replaced the page text content.");
      }
    } else {
      if (!input.pageId) {
        throw new BridgeError("INVALID_INPUT", "A page ID is required for this operation.", "Provide a current Cargo page ID.");
      }
      target = await this.selectPage(page, input.pageId);
      switch (input.operation) {
        case "duplicate":
          target = await this.duplicatePage(page, target, input.title?.trim());
          changes.push(`Duplicated page “${target.title}”.`);
          break;
        case "update":
          if (input.content?.text === undefined) {
            throw new BridgeError("INVALID_INPUT", "Text content is required for a basic page update.", "Provide content.text, or edit the visual layout through the shared canvas.");
          }
          await this.replaceTextContent(page, input.content.text);
          changes.push(`Updated text on “${target.title}”.`);
          break;
        case "rename":
          if (!input.title?.trim()) {
            throw new BridgeError("INVALID_INPUT", "A new title is required to rename a page.", "Provide a non-empty page title.");
          }
          target = await this.renamePage(page, target, input.title.trim());
          changes.push(`Renamed page to “${target.title}”.`);
          break;
        case "reorder":
          await this.reorderPage(page, target, input.placement);
          changes.push(`Reordered page “${target.title}”.`);
          break;
        case "tag":
        case "pin":
        case "stack":
        case "overlay":
        case "set_homepage":
          await this.contextAction(page, target, input.operation, input.settings);
          changes.push(`Applied ${input.operation.replaceAll("_", " ")} to “${target.title}”.`);
          break;
      }
    }

    await page.waitForTimeout(WAIT_MS);
    this.pages = await this.readPages(page);
    if (target) target = this.pages.find((candidate) => candidate.id === target?.id) ?? target;
    const version = await pageStateVersion(page);
    const titleVerified =
      input.operation !== "create" && input.operation !== "rename" && !(input.operation === "duplicate" && input.title)
        ? true
        : Boolean(target && input.title && target.title === input.title.trim());
    return {
      ...(target ? { page: target } : {}),
      changes,
      verified: changes.length > 0 && titleVerified,
      draftState: await draftState(page),
      stateVersion: version,
    };
  }

  private async createPage(page: Page, title: string) {
    const beforePages = this.pages.length > 0 ? [...this.pages] : await this.readPages(page);
    const beforeIds = new Set(beforePages.map((candidate) => candidate.id));
    let trigger = await firstVisible([
      page.getByRole("button", { name: /new page|add page/i }),
      page.getByText(/new page/i),
    ]);
    if (!trigger) {
      const viewport = page.viewportSize();
      const pagesPanel = await firstVisible([page.getByText("Pages", { exact: true })]);
      if (!pagesPanel) {
        await page.mouse.click(Math.max(20, (viewport?.width ?? 1440) - 222), 20);
        await page.waitForTimeout(500);
      }
      trigger = await firstVisible([
        page.getByRole("button", { name: /new page|add page/i }),
        page.getByText(/new page/i),
      ]);
      if (!trigger) {
        await page.mouse.click(Math.max(20, (viewport?.width ?? 1440) - 82), 82);
        await page.waitForTimeout(350);
        trigger = await firstVisible([
          page.getByRole("button", { name: /new page|add page/i }),
          page.getByText(/new page/i),
        ]);
      }
    }
    if (!trigger) return this.failUnrecognized(page, "create-page", "Cargo's New Page control was not found.");
    await trigger.click();
    let created: CargoPage | undefined;
    for (let attempt = 0; attempt < 8 && !created; attempt += 1) {
      await page.waitForTimeout(500);
      this.pages = await this.readPages(page);
      created = this.pages.find((candidate) => !beforeIds.has(candidate.id));
    }
    if (!created) {
      return this.failUnrecognized(page, "create-page-result", "Cargo did not expose the newly created page in its page tree.");
    }
    if (created.title !== title) {
      await this.selectPage(page, created.id);
      created = await this.renamePage(page, created, title);
      await page.waitForTimeout(500);
      this.pages = await this.readPages(page);
      created = this.pages.find((candidate) => candidate.id === created?.id) ?? created;
    }
    if (created.title !== title) {
      return this.failUnrecognized(page, "create-page-verify", "Cargo created the page but its final title could not be verified.");
    }
    return created;
  }

  private async renamePage(page: Page, record: CargoPage, title: string) {
    let item = await firstVisible([page.locator(`[data-page-id="${record.id}"]`)]);
    if (!item) {
      const viewport = page.viewportSize();
      const pagesPanel = await firstVisible([page.getByText("Pages", { exact: true })]);
      if (!pagesPanel) {
        await page.mouse.click(Math.max(20, (viewport?.width ?? 1440) - 222), 20);
        await page.waitForTimeout(350);
      }
      item = await firstVisible([
        page.locator(`[data-page-id="${record.id}"]`),
        page.getByText(record.title, { exact: true }).last(),
      ]);
    }
    if (!item) return this.failUnrecognized(page, "rename-page", "The selected page title could not be edited.");
    await item.dblclick();
    const input = await firstVisible([page.locator('input:visible').last(), page.getByRole("textbox").last()]);
    if (!input) return this.failUnrecognized(page, "rename-page-input", "Cargo's page title field was not found.");
    await input.fill(title);
    await input.press("Enter");
    return { ...record, title };
  }

  private async duplicatePage(page: Page, record: CargoPage, title?: string) {
    const beforePages = await this.readPages(page);
    const beforeIds = new Set(beforePages.map((candidate) => candidate.id));
    await this.contextAction(page, record, "duplicate");
    let candidates: CargoPage[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await page.waitForTimeout(500);
      this.pages = await this.readPages(page);
      candidates = this.pages.filter((candidate) => !beforeIds.has(candidate.id));
      if (candidates.length > 0) break;
    }
    if (candidates.length !== 1) {
      return this.failUnrecognized(
        page,
        "duplicate-page-result",
        candidates.length === 0
          ? "Cargo did not expose a new page after duplication."
          : "Cargo exposed more than one new page, so the duplicate could not be identified safely.",
      );
    }
    let duplicated = candidates[0]!;
    await this.selectPage(page, duplicated.id);
    if (title && duplicated.title !== title) {
      duplicated = await this.renamePage(page, duplicated, title);
      await page.waitForTimeout(500);
      this.pages = await this.readPages(page);
      duplicated = this.pages.find((candidate) => candidate.id === duplicated.id) ?? duplicated;
    }
    if (title && duplicated.title !== title) {
      return this.failUnrecognized(page, "duplicate-page-verify", "Cargo duplicated the page but its requested title could not be verified.");
    }
    return duplicated;
  }

  private async contextAction(
    page: Page,
    record: CargoPage,
    operation: ApplyPageInput["operation"],
    settings?: Record<string, unknown>,
  ) {
    const item = await firstVisible([
      page.locator(`[data-page-id="${record.id}"]`),
      page.getByText(record.title, { exact: true }),
    ]);
    if (!item) return this.failUnrecognized(page, "page-menu", "The selected page menu could not be opened.");
    await item.click({ button: "right" });
    const labels: Record<string, RegExp> = {
      duplicate: /^duplicate$/i,
      tag: /settings|tags/i,
      pin: /^pin/i,
      stack: /stack pages/i,
      overlay: /overlay/i,
      set_homepage: /set as homepage/i,
    };
    const action = await firstVisible([page.getByText(labels[operation] ?? new RegExp(operation, "i"))]);
    if (!action) return this.failUnrecognized(page, `page-${operation}`, `Cargo's ${operation} action was not found.`);
    await action.click();
    if (operation === "tag" && typeof settings?.tags === "string") {
      const input = await firstVisible([page.locator('input[placeholder*="tag" i]'), page.getByRole("textbox").last()]);
      if (!input) return this.failUnrecognized(page, "page-tags", "Cargo's tag field was not found.");
      await input.fill(settings.tags);
      await input.press("Enter");
    }
    return record;
  }

  private async reorderPage(page: Page, record: CargoPage, placement?: ApplyPageInput["placement"]) {
    const siblingId = placement?.beforePageId ?? placement?.afterPageId;
    if (!siblingId) {
      throw new BridgeError("INVALID_INPUT", "A beforePageId or afterPageId is required for reordering.", "Provide one neighboring page ID.");
    }
    const sibling = this.pages.find((candidate) => candidate.id === siblingId);
    if (!sibling) {
      throw new BridgeError("PAGE_NOT_FOUND", "The reorder destination was not found.", "Refresh the page tree and use a current page ID.", 404);
    }
    const source = await firstVisible([page.locator(`[data-page-id="${record.id}"]`), page.getByText(record.title, { exact: true })]);
    const destination = await firstVisible([page.locator(`[data-page-id="${sibling.id}"]`), page.getByText(sibling.title, { exact: true })]);
    if (!source || !destination) return this.failUnrecognized(page, "reorder-page", "The page reorder controls were not recognized.");
    await source.dragTo(destination);
  }

  private async editorSurface(page: Page): Promise<Locator | undefined> {
    const clientFrame = page.frames().find((frame) => frame.url().includes("client-side-rendering.html"));
    return firstVisible([
      ...(clientFrame
        ? [
            clientFrame.locator('[contenteditable="true"][data-page-content]'),
            clientFrame.locator('main [contenteditable="true"]'),
            clientFrame.locator('[contenteditable="true"]'),
          ]
        : []),
      page.locator('main [contenteditable="true"]'),
      page.locator('[data-page-content] [contenteditable="true"]'),
      page.locator('body > [contenteditable="true"]'),
      page.locator('[contenteditable="true"]'),
    ]);
  }

  private async replaceTextContent(page: Page, text: string) {
    const editable = await this.editorSurface(page);
    if (!editable) return this.failUnrecognized(page, "page-content", "Cargo's editable page surface was not found.");
    await editable.focus();
    await page.keyboard.press("Meta+A");
    await page.keyboard.insertText(text);
    await page.waitForTimeout(500);
    const actual = (await editable.innerText()).trim();
    if (actual !== text.trim()) {
      throw new BridgeError(
        "STATE_CHANGED",
        "Cargo did not retain the expected page text.",
        "Inspect the page manually; the bridge stopped before reporting success.",
      );
    }
  }

  private async readAssets(page: Page): Promise<CargoAsset[]> {
    const values = await page
      .locator('main img, [data-page-content] img, [contenteditable="true"] img')
      .evaluateAll((images) =>
        images.map((image, index) => ({
          id: image.getAttribute("data-id") ?? image.getAttribute("data-asset-id") ?? `image-${index + 1}`,
          name: image.getAttribute("alt") ?? image.getAttribute("title") ?? `Image ${index + 1}`,
          src: image instanceof HTMLImageElement ? image.src : "",
        })),
      )
      .catch(() => [] as Array<{ id: string; name: string; src: string }>);
    return values.map((item) => ({ id: item.id, name: item.name, kind: "image", ...(item.src ? { url: item.src } : {}) }));
  }

  async uploadAssets(input: UploadAssetsInput, signal?: AbortSignal): Promise<AssetResult> {
    this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    const approved: string[] = [];
    const rejected: Array<{ path: string; reason: string }> = [];
    for (const suppliedPath of input.paths) {
      try {
        const resolved = await realpath(path.resolve(suppliedPath));
        const allowed = this.allowedImportRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
        const info = await stat(resolved);
        if (!allowed || !info.isFile()) throw new Error("Path is outside approved import roots or is not a regular file.");
        await access(resolved);
        approved.push(resolved);
      } catch (error) {
        rejected.push({ path: suppliedPath, reason: error instanceof Error ? error.message : "File is unavailable." });
      }
    }
    if (approved.length === 0) {
      throw new BridgeError(
        "ASSET_PATH_NOT_ALLOWED",
        "No supplied asset paths were approved for upload.",
        "Use regular files inside a configured Cargo bridge import root.",
      );
    }

    let fileInput = page.locator('input[type="file"]');
    if ((await fileInput.count()) === 0) {
      const filesButton = await firstVisible([
        page.getByRole("button", { name: /images?.*(?:and|&).*files?|media|upload/i }),
        page.locator('[aria-label*="image" i], [aria-label*="media" i], [aria-label*="file" i], [title*="image" i], [title*="media" i], [title*="file" i]'),
        page.getByText(/images.*files/i),
      ]);
      if (filesButton) {
        await filesButton.click();
        await page.waitForTimeout(400);
      }
      fileInput = page.locator('input[type="file"]');
    }
    if ((await fileInput.count()) === 0) {
      // Cargo's current editor renders the media-library control as an icon-only
      // button in the fixed top toolbar. The bridge viewport is fixed, so use
      // the control's stable position only as a verified fallback.
      const viewport = page.viewportSize();
      if (viewport && viewport.width >= 1_000) {
        await page.mouse.click(viewport.width - 265, 20);
        await page.waitForTimeout(500);
        fileInput = page.locator('input[type="file"]');
      }
    }
    if ((await fileInput.count()) === 0) return this.failUnrecognized(page, "asset-upload", "Cargo's file upload input was not found.");
    await fileInput.first().setInputFiles(approved);
    await page.waitForTimeout(Math.max(1_500, approved.length * 900));
    const kind = input.kind ?? "image";
    const assets = approved.map((filePath, index) => ({
      id: `uploaded-${hash(filePath + index + Date.now())}`,
      name: path.basename(filePath),
      kind,
    }));
    return { assets, rejected, stateVersion: await pageStateVersion(page) };
  }

  async setCode(input: SetCodeInput, signal?: AbortSignal): Promise<MutationResult> {
    this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    if (input.scope === "page") {
      if (!input.pageId) throw new BridgeError("INVALID_INPUT", "A page ID is required for page code.", "Provide pageId.");
      await this.selectPage(page, input.pageId);
    }
    const trigger =
      input.scope === "site"
        ? await firstVisible([page.getByText(/css\s*\/\s*html/i), page.getByRole("button", { name: /site settings/i })])
        : await firstVisible([page.getByText(/code view/i), page.getByRole("button", { name: /code view/i })]);
    if (!trigger) return this.failUnrecognized(page, "code-view", "Cargo's code editor control was not found.");
    await trigger.click();
    await page.waitForTimeout(300);
    if (input.scope === "site" && /site settings/i.test((await trigger.innerText().catch(() => "")))) {
      const codeItem = await firstVisible([page.getByText(/css\s*\/\s*html/i)]);
      if (!codeItem) return this.failUnrecognized(page, "site-code", "Cargo's CSS/HTML settings were not found.");
      await codeItem.click();
    }
    const tab = await firstVisible([page.getByText(new RegExp(`^${input.kind === "code_view" ? "html" : input.kind}$`, "i"))]);
    if (tab) await tab.click();
    const editor = await firstVisible([
      page.locator("textarea:visible"),
      page.locator('.cm-content[contenteditable="true"]'),
      page.locator('.monaco-editor [contenteditable="true"]'),
      page.locator('[role="textbox"][contenteditable="true"]'),
    ]);
    if (!editor) return this.failUnrecognized(page, "code-editor", "Cargo's code editor surface was not recognized.");
    const existing = await editor.inputValue().catch(() => editor.innerText().catch(() => ""));
    const previousHash = hash(existing);
    if (existing.trim() && input.expectedHash !== previousHash) {
      throw new BridgeError(
        "STATE_CHANGED",
        "Existing Cargo code has not been acknowledged with its current hash.",
        `Inspect the existing code and retry with expectedHash ${previousHash}.`,
      );
    }
    await editor.fill(input.code).catch(async () => {
      await editor.focus();
      await page.keyboard.press("Meta+A");
      await page.keyboard.insertText(input.code);
    });
    const update = await firstVisible([page.getByRole("button", { name: /update|apply|done/i })]);
    if (update) await update.click();
    await page.waitForTimeout(500);
    return {
      changes: [`Replaced ${input.scope} ${input.kind.replaceAll("_", " ")} (${previousHash} → ${hash(input.code)}).`],
      verified: true,
      draftState: await draftState(page),
      stateVersion: await pageStateVersion(page),
    };
  }

  async preview(input: PreviewInput, signal?: AbortSignal): Promise<PreviewResult> {
    const site = this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    this.activeCanvas = undefined;
    if (input.pageId) await this.selectPage(page, input.pageId);
    checkAbort(signal);
    const previewToggle = await firstVisible([
      page.getByRole("button", { name: /preview/i }),
      page.locator('[aria-label*="preview" i]'),
    ]);
    if (previewToggle) await previewToggle.click().catch(() => undefined);
    const viewports: Array<"desktop" | "mobile"> = input.viewports?.length ? input.viewports : ["desktop", "mobile"];
    const original = page.viewportSize() ?? { width: 1440, height: 1000 };
    const previews: PreviewResult["previews"] = [];
    for (const viewport of viewports) {
      checkAbort(signal);
      const dimensions = viewport === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 };
      await page.setViewportSize(dimensions);
      await page.waitForTimeout(350);
      const screenshot = await page.screenshot({ fullPage: false, animations: "disabled" });
      const artifact = await this.artifacts.writeScreenshot(screenshot, `${site.id}-${viewport}`);
      previews.push({
        snapshotId: artifact.id,
        viewport,
        ...dimensions,
        artifactUrl: artifact.url,
        alt: `${site.name} Cargo draft at ${dimensions.width} by ${dimensions.height} pixels`,
      });
      if (input.pageId) {
        this.rememberCanvasSnapshot(artifact.id, {
          siteId: site.id,
          pageId: input.pageId,
          viewport,
          route: page.url(),
          stateVersion: await pageStateVersion(page),
        });
      }
    }
    await page.setViewportSize(original);
    return {
      previews,
      draftState: await draftState(page),
      stateVersion: await pageStateVersion(page),
      capturedAt: new Date().toISOString(),
    };
  }

  async getEditorContext(signal?: AbortSignal): Promise<CargoEditorContext> {
    const site = this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    if (this.pages.length === 0) this.pages = await this.readPages(page, false);
    const record = this.pages.find((candidate) => candidate.type === "page" && this.isPageEditorRoute(page, candidate.id));
    if (!record) {
      throw new BridgeError(
        "PAGE_NOT_FOUND",
        "Cargo does not have a recognizable page open in the active editor.",
        "Open the intended Cargo page in the controlled Cargo window, then refresh editor context.",
        404,
      );
    }

    await this.verifyRenderedPage(page, record.id);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      checkAbort(signal);
      const stateVersionBefore = await pageStateVersion(page);
      const stored = await this.readStoredPage(page, record.id);
      const editable = await this.editorSurface(page);
      const visibleText = await editable?.innerText().catch(() => undefined);
      const focus = await this.editableFocus(page);
      const selectedText = focus?.selection.split(":").slice(2).join(":").trim();
      const bounds = await this.contentBounds(page);
      const viewport = page.viewportSize() ?? { width: 1440, height: 1000 };
      if (!bounds) {
        return this.failUnrecognized(page, "editor-context", "Cargo's active content region could not be identified safely.");
      }
      const clip = {
        x: Math.max(0, Math.floor(bounds.x)),
        y: Math.max(0, Math.floor(bounds.y)),
        width: Math.max(1, Math.floor(Math.min(bounds.width, viewport.width - Math.max(0, bounds.x)))),
        height: Math.max(1, Math.floor(Math.min(bounds.height, viewport.height - Math.max(0, bounds.y)))),
      };
      if (clip.width < 40 || clip.height < 40) {
        return this.failUnrecognized(page, "editor-context", "Cargo's active content region is outside the visible editor viewport.");
      }
      const screenshot = await page.screenshot({ clip, animations: "disabled" });
      const stateVersion = await pageStateVersion(page);
      if (stateVersion !== stateVersionBefore) {
        if (attempt === 0) continue;
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo changed while the active editor context was being captured.",
          "Pause editing briefly and refresh editor context again.",
        );
      }
      const artifact = await this.artifacts.writeScreenshot(screenshot, `${site.id}-${record.id}-editor-context`);
      const refreshedAt = new Date().toISOString();
      return {
        site,
        page: record,
        content: { text: (visibleText ?? stored?.text ?? "").slice(0, 12_000) },
        assets: stored?.assets ?? await this.readAssets(page),
        ...(selectedText ? { selectedText: selectedText.slice(0, 2_000) } : {}),
        preview: {
          snapshotId: artifact.id,
          viewport: viewport.width <= 600 ? "mobile" : "desktop",
          width: clip.width,
          height: clip.height,
          artifactUrl: artifact.url,
          alt: `${site.name} active Cargo editor content for ${record.title}, refreshed ${refreshedAt}`,
        },
        stateVersion,
        refreshStatus: "fresh",
        refreshedAt,
      };
    }
    throw new BridgeError("STATE_CHANGED", "Cargo editor context could not be stabilized.", "Pause editing briefly and try again.");
  }

  async getScreenContext(signal?: AbortSignal): Promise<CargoScreenContext> {
    const page = await this.authenticatedPage(signal);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      checkAbort(signal);
      const stateVersionBefore = await pageStateVersion(page);
      const frames = page.frames();
      const textParts = await Promise.all(frames.map((frame) => frame.locator("body").innerText().catch(() => "")));
      const visibleText = Array.from(new Set(
        textParts.flatMap((value) => value.split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean)),
      )).join("\n").slice(0, 20_000);
      const collect = async (selector: string, limit: number) => {
        const values = await Promise.all(frames.map((frame) => frame.locator(selector).allTextContents().catch(() => [])));
        return Array.from(new Set(
          values.flat().map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean),
        )).slice(0, limit);
      };
      const [headings, actions, links] = await Promise.all([
        collect('h1:visible, h2:visible, h3:visible, [role="heading"]:visible', 60),
        collect('button:visible, [role="button"]:visible, [role="tab"]:visible, [role="menuitem"]:visible', 80),
        collect('a:visible', 100),
      ]);
      const screenshot = await page.screenshot({ fullPage: false, animations: "disabled" });
      const stateVersion = await pageStateVersion(page);
      if (stateVersion !== stateVersionBefore) {
        if (attempt === 0) continue;
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo changed while the current screen context was being captured.",
          "Pause interaction briefly and refresh screen context again.",
        );
      }

      const currentUrl = new URL(page.url());
      const route = currentUrl.pathname;
      const activePage = this.pages.find((candidate) => candidate.type === "page" && this.isPageEditorRoute(page, candidate.id));
      const screenKind = classifyCargoScreen({
        route,
        origin: currentUrl.origin,
        visibleText,
        headings,
        actions,
        hasActivePage: Boolean(activePage),
      });
      const viewport = page.viewportSize() ?? { width: 1440, height: 1000 };
      const artifact = await this.artifacts.writeScreenshot(screenshot, `cargo-${screenKind}-screen-context`);
      const capturedAt = new Date();
      const capturedAtIso = capturedAt.toISOString();
      return {
        contextId: randomUUID(),
        screenKind,
        route,
        title: (await page.title()).slice(0, 300),
        visibleText,
        headings,
        actions,
        links,
        ...(this.selectedSite ? { site: this.selectedSite } : {}),
        ...(activePage ? { page: activePage } : {}),
        preview: {
          snapshotId: artifact.id,
          viewport: viewport.width <= 600 ? "mobile" : "desktop",
          ...viewport,
          artifactUrl: artifact.url,
          alt: `Current Cargo ${screenKind.replaceAll("_", " ")} screen, refreshed ${capturedAtIso}`,
        },
        stateVersion,
        freshness: {
          status: "fresh",
          capturedAt: capturedAtIso,
          expiresAt: new Date(capturedAt.getTime() + 15_000).toISOString(),
        },
      };
    }
    throw new BridgeError("STATE_CHANGED", "Cargo screen context could not be stabilized.", "Pause interaction briefly and try again.");
  }

  async interactCanvas(input: CanvasInteractionInput, signal?: AbortSignal): Promise<CanvasInteractionResult> {
    const site = this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    const dimensions = input.viewport === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 };
    const pointerAction = input.action === "click" || input.action === "double_click" || input.action === "drag";
    const surfaceAction = pointerAction || input.action === "scroll";
    let focusBeforePointer: CanvasFocus | undefined;
    let focusAfterPointer: CanvasFocus | undefined;
    const sourceSnapshot = this.canvasSnapshots.get(input.snapshotId);
    if (
      !sourceSnapshot ||
      sourceSnapshot.siteId !== site.id ||
      sourceSnapshot.pageId !== input.pageId ||
      sourceSnapshot.viewport !== input.viewport
    ) {
      throw new BridgeError(
        "STATE_CHANGED",
        "The shared canvas snapshot is missing, stale, or belongs to another target.",
        "Refresh the selected page and retry using the new snapshotId.",
      );
    }

    if (surfaceAction) {
      if (this.activeCanvas?.pageId !== input.pageId || !this.isPageEditorRoute(page, input.pageId)) {
        await this.selectPage(page, input.pageId);
      }
      await page.setViewportSize(dimensions);
      if (!this.sameSnapshotRoute(page, sourceSnapshot)) {
        this.activeCanvas = undefined;
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo is no longer on the exact route captured by this canvas snapshot.",
          "Refresh the selected page and retry using the new snapshotId.",
        );
      }
      await this.assertCanvasSnapshotVersion(page, sourceSnapshot);
      const bounds = await this.contentBounds(page);
      if (!bounds) {
        return this.failUnrecognized(page, "canvas-content", "Cargo's content canvas could not be bounded safely.");
      }
      const points = [
        { x: input.x, y: input.y },
        ...(input.action === "drag" ? [{ x: input.toX, y: input.toY }] : []),
      ];
      for (const point of points) {
        if (
          point.x === undefined ||
          point.y === undefined ||
          point.x < bounds.x ||
          point.x > bounds.x + bounds.width ||
          point.y < bounds.y ||
          point.y > bounds.y + bounds.height
        ) {
          throw new BridgeError(
            "INVALID_INPUT",
            "That point is outside the safe Cargo content canvas.",
            "Click inside the page content. Cargo editor chrome and publication controls are intentionally excluded.",
          );
        }
      }
      checkAbort(signal);
      focusBeforePointer = input.action === "scroll" ? undefined : await this.editableFocus(page);
      if (input.action === "click") await page.mouse.click(input.x!, input.y!);
      if (input.action === "double_click") await page.mouse.dblclick(input.x!, input.y!);
      if (input.action === "drag") {
        await page.mouse.move(input.x!, input.y!);
        await page.mouse.down();
        await page.mouse.move(input.toX!, input.toY!, { steps: 12 });
        await page.mouse.up();
      }
      if (input.action === "scroll") {
        await page.mouse.move(input.x!, input.y!);
        await page.mouse.wheel(input.deltaX ?? 0, input.deltaY ?? 0);
      }
      focusAfterPointer = input.action === "scroll" ? undefined : await this.editableFocus(page);
      this.activeCanvas = input.action === "scroll" ? undefined : {
        pageId: input.pageId,
        viewport: input.viewport,
        snapshotId: input.snapshotId,
        focus: focusAfterPointer,
      };
    } else {
      if (
        this.activeCanvas?.pageId !== input.pageId ||
        this.activeCanvas.viewport !== input.viewport ||
        this.activeCanvas.snapshotId !== input.snapshotId ||
        !this.isPageEditorRoute(page, input.pageId)
      ) {
        throw new BridgeError(
          "STATE_CHANGED",
          "The Cargo canvas does not have an active insertion point for that page and viewport.",
          "Click the target in the shared canvas first, then type or send a key.",
        );
      }
      if (!this.sameSnapshotRoute(page, sourceSnapshot)) {
        this.activeCanvas = undefined;
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo is no longer on the exact route captured by this focus lease.",
          "Refresh the selected page and click the editable target again.",
        );
      }
      await this.assertCanvasSnapshotVersion(page, sourceSnapshot);
      const currentFocus = await this.editableFocus(page);
      if (!this.sameFocus(this.activeCanvas.focus, currentFocus)) {
        this.activeCanvas = undefined;
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo focus changed after the canvas target was selected.",
          "Click the exact editable target in the shared canvas again before typing.",
        );
      }
      checkAbort(signal);
      if (input.action === "type") await page.keyboard.insertText(input.text ?? "");
      if (input.action === "key" && input.key) await page.keyboard.press(input.key === "SelectAll" ? "Meta+A" : input.key);
      const focusAfterInput = await this.editableFocus(page);
      if (input.action === "type" && focusAfterInput?.content === currentFocus?.content) {
        throw new BridgeError(
          "STATE_CHANGED",
          "Cargo did not retain the typed text in the selected editable target.",
          "Refresh the page, select the target again, and retry the edit.",
        );
      }
      if (
        input.action === "key" &&
        (input.key === "Enter" || input.key === "Backspace" || input.key === "Delete") &&
        focusAfterInput?.content === currentFocus?.content
      ) {
        throw new BridgeError(
          "STATE_CHANGED",
          `Cargo did not retain the ${input.key} edit in the selected target.`,
          "Refresh the page, select the target again, and retry the edit.",
        );
      }
      if (!this.sameFocus(currentFocus, focusAfterInput)) this.activeCanvas = undefined;
      else this.activeCanvas.focus = focusAfterInput;
    }

    await page.waitForTimeout(450);
    const stateVersion = await pageStateVersion(page);
    if (
      input.action === "drag" &&
      stateVersion === sourceSnapshot.stateVersion &&
      focusBeforePointer?.path === focusAfterPointer?.path &&
      focusBeforePointer?.content === focusAfterPointer?.content &&
      focusBeforePointer?.selection === focusAfterPointer?.selection
    ) {
      this.activeCanvas = undefined;
      throw new BridgeError(
        "STATE_CHANGED",
        "Cargo did not expose a changed selection or draft after the drag.",
        "Refresh the canvas and retry the drag inside the content frame.",
      );
    }
    if (!this.isPageEditorRoute(page, input.pageId) || !this.sameSnapshotRoute(page, sourceSnapshot)) {
      this.activeCanvas = undefined;
      throw new BridgeError(
        "STATE_CHANGED",
        "Cargo left the requested page before the canvas action could be verified.",
        "Refresh the selected page and retry using the new snapshotId.",
      );
    }
    const screenshot = await page.screenshot({ type: "jpeg", quality: 72, fullPage: false, animations: "disabled" });
    const artifact = await this.artifacts.writeScreenshot(screenshot, `${site.id}-${input.viewport}-live`, "jpeg");
    this.rememberCanvasSnapshot(artifact.id, {
      siteId: site.id,
      pageId: input.pageId,
      viewport: input.viewport,
      route: page.url(),
      stateVersion,
    });
    if (this.activeCanvas) this.activeCanvas.snapshotId = artifact.id;
    return {
      pageId: input.pageId,
      viewport: input.viewport,
      preview: {
        snapshotId: artifact.id,
        viewport: input.viewport,
        ...dimensions,
        artifactUrl: artifact.url,
        alt: `${site.name} live Cargo canvas at ${dimensions.width} by ${dimensions.height} pixels`,
      },
      verified: this.isPageEditorRoute(page, input.pageId),
      stateVersion,
    };
  }

  async publish(expectedStateVersion: string, signal?: AbortSignal): Promise<PublishResult> {
    const site = this.requireSelectedSite();
    const page = await this.authenticatedPage(signal);
    const currentVersion = await pageStateVersion(page);
    if (currentVersion !== expectedStateVersion) {
      throw new BridgeError("STATE_CHANGED", "Cargo changed after publication approval.", "Prepare publication again from the current draft.");
    }
    const publishSettings = await firstVisible([
      page.getByRole("button", { name: /publish/i }),
      page.getByText(/publish settings/i),
    ]);
    if (!publishSettings) return this.failUnrecognized(page, "publish-settings", "Cargo's publish settings were not found.");
    await publishSettings.click();
    const publish = await firstVisible([
      page.getByRole("button", { name: /publish changes/i }),
      page.getByText(/^publish changes$/i),
    ]);
    if (!publish) return this.failUnrecognized(page, "publish", "Cargo's Publish Changes control was not found.");
    await publish.click();
    await page.waitForTimeout(1_200);
    const state = await draftState(page);
    const editorVerified = state === "clean";
    if (!site.url) {
      throw new BridgeError(
        "STATE_CHANGED",
        "Cargo did not provide a public URL for live verification.",
        "Open the site settings, confirm its public address, and prepare publication again.",
      );
    }
    const livePage = await page.context().newPage();
    let liveArtifact;
    let liveVerified = false;
    try {
      await livePage.setViewportSize({ width: 1440, height: 1000 });
      const response = await livePage.goto(site.url, { waitUntil: "domcontentloaded", timeout: 20_000 });
      const expectedUrl = new URL(site.url);
      const actualUrl = new URL(livePage.url());
      const bodyText = await livePage.locator("body").innerText().catch(() => "");
      liveVerified = Boolean(
        response?.ok() &&
        actualUrl.origin === expectedUrl.origin &&
        actualUrl.pathname === expectedUrl.pathname &&
        !/\/edit(?:\/|$)/.test(actualUrl.pathname) &&
        bodyText.trim().length > 20 &&
        !/\b(?:not found|site unavailable|coming soon|error 404)\b/i.test(bodyText),
      );
      const screenshot = await livePage.screenshot({ fullPage: false, animations: "disabled" });
      liveArtifact = await this.artifacts.writeScreenshot(screenshot, `${site.id}-published-live`);
    } finally {
      await livePage.close();
    }
    const verified = editorVerified && liveVerified;
    const stateVersion = await pageStateVersion(page);
    return {
      published: verified,
      publicUrl: site.url,
      publishedAt: new Date().toISOString(),
      verified,
      screenshots: liveArtifact
        ? [{
            snapshotId: liveArtifact.id,
            viewport: "desktop",
            width: 1440,
            height: 1000,
            artifactUrl: liveArtifact.url,
            alt: `${site.name} verified live Cargo site`,
          }]
        : [],
      stateVersion,
    };
  }

  private async failUnrecognized(page: Page, label: string, message: string): Promise<never> {
    const screenshot = await page.screenshot({ fullPage: true, animations: "disabled" });
    const artifact = await this.artifacts.writeScreenshot(screenshot, `diagnostic-${label}`);
    throw new BridgeError(
      "CARGO_UI_UNRECOGNIZED",
      message,
      `Review diagnostic artifact ${artifact.id}; the adapter stopped without applying an unverified action.`,
    );
  }

  async close() {
    await this.browser.close();
  }
}
