import { randomUUID } from "node:crypto";
import type { CargoEditorContext, CargoScreenContext, CargoScreenKind, ToolResult } from "../shared/types.js";

const REQUEST_TTL_MS = 90_000;
const CONTEXT_TTL_MS = 15_000;

export type ActiveTabAttachInput = {
  source?: "chrome_extension" | "browser_host_attach";
  requestId: string;
  sourceUrl: string;
  title: string;
  screenKind: CargoScreenKind;
  visibleText: string;
  headings: string[];
  actions: string[];
  links: string[];
  screenshotDataUrl: string;
  capturedAt: string;
  viewport: { width: number; height: number };
  siteName?: string;
  pageTitle?: string;
  target?: {
    targetId?: string;
    x: number;
    y: number;
    normalizedX: number;
    normalizedY: number;
    rect: { x: number; y: number; width: number; height: number };
    role: string;
    label: string;
  };
};

type ShareRequest = {
  id: string;
  requestedAt: string;
  expiresAt: string;
  status: "awaiting" | "attached" | "expired";
};

type AttachedContext = CargoScreenContext & { source: "chrome_extension" | "browser_host_attach" };

const iso = (time: number) => new Date(time).toISOString();
const cleanText = (value: string, max: number) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
const cleanList = (values: string[]) => values.slice(0, 40).map((value) => cleanText(value, 300)).filter(Boolean);

function safeCargoUrl(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (host !== "cargo.site" && !host.endsWith(".cargo.site")) throw new Error("The shared tab must be on cargo.site.");
  return `${url.origin}${url.pathname}`;
}

export class ActiveTabContextStore {
  private request?: ShareRequest;
  private attached?: AttachedContext;

  createRequest(): ToolResult<{ mode: "existing_chrome"; request: ShareRequest }> {
    const now = Date.now();
    this.request = { id: randomUUID(), requestedAt: iso(now), expiresAt: iso(now + REQUEST_TTL_MS), status: "awaiting" };
    return { ok: true, summary: "Ready to share the visible Cargo tab from Chrome.", data: { mode: "existing_chrome", request: { ...this.request } } };
  }

  state(): ToolResult<{
    mode: "existing_chrome";
    request?: ShareRequest;
    context?: { contextId: string; screenKind: CargoScreenKind; title: string; capturedAt: string; expiresAt: string; freshness: "fresh" | "stale" };
  }> {
    this.refreshRequest();
    const freshness = this.attached && Date.now() < Date.parse(this.attached.freshness.expiresAt) ? "fresh" : "stale";
    return {
      ok: true,
      summary: this.attached ? `Existing Chrome context is ${freshness}.` : this.request?.status === "awaiting" ? "Waiting for the Chrome helper action." : "No Chrome tab is attached.",
      data: {
        mode: "existing_chrome",
        ...(this.request ? { request: { ...this.request } } : {}),
        ...(this.attached ? { context: { contextId: this.attached.contextId, screenKind: this.attached.screenKind, title: this.attached.title, capturedAt: this.attached.freshness.capturedAt, expiresAt: this.attached.freshness.expiresAt, freshness } } : {}),
      },
    };
  }

  attach(input: ActiveTabAttachInput): ToolResult<AttachedContext> {
    this.refreshRequest();
    if (!this.request || this.request.status !== "awaiting" || input.requestId !== this.request.id) {
      throw new Error("No matching internal Chrome share request. Click Share with Codex again.");
    }
    const capturedAt = Date.parse(input.capturedAt);
    if (!Number.isFinite(capturedAt) || Math.abs(Date.now() - capturedAt) > 30_000) throw new Error("The Chrome snapshot is no longer current.");
    if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(input.screenshotDataUrl) || input.screenshotDataUrl.length > 6_000_000) throw new Error("A current screenshot under 6 MB is required.");
    const width = Math.round(input.viewport.width);
    const height = Math.round(input.viewport.height);
    if (width < 200 || width > 5000 || height < 200 || height > 5000) throw new Error("The shared viewport dimensions are invalid.");
    const contextId = randomUUID();
    const expiresAt = iso(capturedAt + CONTEXT_TTL_MS);
    this.attached = {
      source: input.source ?? "chrome_extension",
      contextId,
      screenKind: input.screenKind,
      route: safeCargoUrl(input.sourceUrl),
      title: cleanText(input.title, 500),
      visibleText: cleanText(input.visibleText, 12_000),
      headings: cleanList(input.headings),
      actions: cleanList(input.actions),
      links: cleanList(input.links),
      ...(input.target ? { target: {
        ...(input.target.targetId ? { targetId: cleanText(input.target.targetId, 160) } : {}),
        x: Math.round(input.target.x),
        y: Math.round(input.target.y),
        normalizedX: Math.min(1, Math.max(0, input.target.normalizedX)),
        normalizedY: Math.min(1, Math.max(0, input.target.normalizedY)),
        rect: {
          x: Math.round(input.target.rect.x),
          y: Math.round(input.target.rect.y),
          width: Math.round(input.target.rect.width),
          height: Math.round(input.target.rect.height),
        },
        role: cleanText(input.target.role, 80),
        label: cleanText(input.target.label, 300),
      } } : {}),
      ...(input.siteName ? { site: { id: `attached:${cleanText(input.siteName, 160)}`, name: cleanText(input.siteName, 300) } } : {}),
      ...(input.pageTitle ? { page: { id: `attached:${cleanText(input.pageTitle, 160)}`, title: cleanText(input.pageTitle, 300), type: "page", depth: 0 } } : {}),
      preview: { snapshotId: `chrome:${contextId}`, viewport: width <= 700 ? "mobile" : "desktop", width, height, artifactUrl: input.screenshotDataUrl, alt: `Read-only snapshot of the visible Cargo ${input.screenKind.replaceAll("_", " ")}` },
      stateVersion: `chrome:${contextId}`,
      freshness: { status: "fresh", capturedAt: iso(capturedAt), expiresAt },
    };
    this.request.status = "attached";
    return { ok: true, summary: `Attached fresh read-only context from the visible Cargo ${input.screenKind.replaceAll("_", " ")} in Chrome.`, data: this.attached, stateVersion: this.attached.stateVersion, artifactUrls: [this.attached.preview.artifactUrl] };
  }

  screen(): ToolResult<AttachedContext> | undefined {
    if (!this.attached) return undefined;
    if (Date.now() >= Date.parse(this.attached.freshness.expiresAt)) {
      return { ok: false, summary: "The attached Chrome Cargo context is stale.", data: { ...this.attached, freshness: { ...this.attached.freshness, status: "stale" } }, recovery: "Keep the intended Cargo tab visible and click Share with Codex again." };
    }
    return { ok: true, summary: `Fresh read-only context from the visible Cargo ${this.attached.screenKind.replaceAll("_", " ")} in Chrome.`, data: this.attached, stateVersion: this.attached.stateVersion, artifactUrls: [this.attached.preview.artifactUrl] };
  }

  editor(): ToolResult<CargoEditorContext> | undefined {
    const screen = this.screen();
    if (!screen) return undefined;
    if (!screen.ok || !screen.data) return screen as unknown as ToolResult<CargoEditorContext>;
    if (screen.data.screenKind !== "editor") return { ok: false, summary: "The attached Chrome tab is not showing a Cargo editor.", recovery: "Open the intended Cargo editor and click Share with Codex again." };
    const page = screen.data.page ?? { id: `attached:${screen.data.contextId}`, title: screen.data.title || "Active Cargo page", type: "page" as const, depth: 0 };
    const site = screen.data.site ?? { id: "attached:active-site", name: "Active Cargo site" };
    return { ok: true, summary: `Fresh read-only Chrome editor context for ${page.title}.`, data: { site, page, content: { text: screen.data.visibleText }, assets: [], preview: screen.data.preview, stateVersion: screen.data.stateVersion, refreshStatus: "fresh", refreshedAt: screen.data.freshness.capturedAt }, stateVersion: screen.data.stateVersion, artifactUrls: [screen.data.preview.artifactUrl] };
  }

  private refreshRequest() {
    if (this.request?.status === "awaiting" && Date.now() >= Date.parse(this.request.expiresAt)) this.request.status = "expired";
  }
}
