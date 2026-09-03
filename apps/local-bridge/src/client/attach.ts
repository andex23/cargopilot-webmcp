import type { CargoEditorContext, CargoScreenContext, CargoScreenKind, ToolResult } from "../shared/types";

const REQUEST_TTL_MS = 90_000;
const CONTEXT_TTL_MS = 15_000;
const MAX_SCREENSHOT_LENGTH = 6_000_000;

export type CargoAttachRequest = {
  id: string;
  requestedAt: string;
  expiresAt: string;
  status: "awaiting" | "attached" | "expired";
};

export type CargoAttachInput = {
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

export type CargoAttachState = {
  mode: "active_tab";
  request?: CargoAttachRequest;
  context?: {
    contextId: string;
    screenKind: CargoScreenKind;
    title: string;
    sourceUrl: string;
    capturedAt: string;
    expiresAt: string;
    freshness: "fresh" | "stale";
  };
};

type AttachedContext = CargoScreenContext & { source: "browser_host_attach" };

let request: CargoAttachRequest | undefined;
let attached: AttachedContext | undefined;

function iso(time: number) {
  return new Date(time).toISOString();
}

function cleanText(value: string, max: number) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}

function cleanList(values: string[]) {
  return values.slice(0, 40).map((value) => cleanText(value, 300)).filter(Boolean);
}

function safeCargoUrl(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (host !== "cargo.site" && !host.endsWith(".cargo.site")) {
    throw new Error("The attached tab must be on cargo.site.");
  }
  return `${url.origin}${url.pathname}`;
}

function refreshState() {
  const now = Date.now();
  if (request?.status === "awaiting" && now >= Date.parse(request.expiresAt)) request.status = "expired";
}

export function requestCargoTabAttachment(): CargoAttachRequest {
  const now = Date.now();
  request = {
    id: crypto.randomUUID(),
    requestedAt: iso(now),
    expiresAt: iso(now + REQUEST_TTL_MS),
    status: "awaiting",
  };
  return { ...request };
}

export function getCargoAttachState(): CargoAttachState {
  refreshState();
  const expiresAt = attached?.freshness.expiresAt;
  const freshness = expiresAt && Date.now() < Date.parse(expiresAt) ? "fresh" : "stale";
  return {
    mode: "active_tab",
    ...(request ? { request: { ...request } } : {}),
    ...(attached ? {
      context: {
        contextId: attached.contextId,
        screenKind: attached.screenKind,
        title: attached.title,
        sourceUrl: attached.route,
        capturedAt: attached.freshness.capturedAt,
        expiresAt: attached.freshness.expiresAt,
        freshness,
      },
    } : {}),
  };
}

export function attachCargoContext(input: CargoAttachInput): ToolResult<AttachedContext> {
  refreshState();
  if (!request || request.status !== "awaiting" || input.requestId !== request.id) {
    throw new Error("No matching internal share request. Click Share with Codex again.");
  }
  const capturedAt = Date.parse(input.capturedAt);
  if (!Number.isFinite(capturedAt) || Math.abs(Date.now() - capturedAt) > 30_000) {
    throw new Error("The browser snapshot is no longer current. Request a new active-tab share.");
  }
  if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(input.screenshotDataUrl) || input.screenshotDataUrl.length > MAX_SCREENSHOT_LENGTH) {
    throw new Error("The attach requires a current PNG, JPEG, or WebP screenshot under 6 MB.");
  }
  const route = safeCargoUrl(input.sourceUrl);
  const contextId = crypto.randomUUID();
  const expiresAt = iso(capturedAt + CONTEXT_TTL_MS);
  const width = Math.round(input.viewport.width);
  const height = Math.round(input.viewport.height);
  if (width < 200 || width > 5000 || height < 200 || height > 5000) {
    throw new Error("The attached viewport dimensions are invalid.");
  }
  attached = {
    source: "browser_host_attach",
    contextId,
    screenKind: input.screenKind,
    route,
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
    preview: {
      snapshotId: `attached:${contextId}`,
      viewport: width <= 700 ? "mobile" : "desktop",
      width,
      height,
      artifactUrl: input.screenshotDataUrl,
      alt: `Read-only snapshot of the active Cargo ${input.screenKind.replaceAll("_", " ")}`,
    },
    stateVersion: `attached:${contextId}`,
    freshness: { status: "fresh", capturedAt: iso(capturedAt), expiresAt },
  };
  request.status = "attached";
  return {
    ok: true,
    summary: `Attached fresh read-only context from the active Cargo ${input.screenKind.replaceAll("_", " ")}.`,
    data: attached,
    stateVersion: attached.stateVersion,
    artifactUrls: [attached.preview.artifactUrl],
  };
}

export function getAttachedScreenContext(): ToolResult<AttachedContext> | undefined {
  if (!attached) return undefined;
  if (Date.now() >= Date.parse(attached.freshness.expiresAt)) {
    return {
      ok: false,
      summary: "The attached Cargo tab context is stale.",
      data: { ...attached, freshness: { ...attached.freshness, status: "stale" } },
      recovery: "Keep the intended Cargo tab visible and click Share with Codex again.",
    };
  }
  return { ok: true, summary: `Fresh read-only context for the active Cargo ${attached.screenKind.replaceAll("_", " ")}.`, data: attached, stateVersion: attached.stateVersion, artifactUrls: [attached.preview.artifactUrl] };
}

export function getAttachedEditorContext(): ToolResult<CargoEditorContext> | undefined {
  const screen = getAttachedScreenContext();
  if (!screen) return undefined;
  if (!screen.ok || !screen.data) return screen as unknown as ToolResult<CargoEditorContext>;
  if (screen.data.screenKind !== "editor") {
    return { ok: false, summary: "The attached Cargo tab is not showing an editor.", recovery: "Open the intended Cargo editor page, then share the active Cargo tab again." };
  }
  const page = screen.data.page ?? { id: `attached:${screen.data.contextId}`, title: screen.data.title || "Active Cargo page", type: "page" as const, depth: 0 };
  const site = screen.data.site ?? { id: "attached:active-site", name: "Active Cargo site" };
  return {
    ok: true,
    summary: `Fresh read-only editor context for ${page.title}.`,
    data: {
      site,
      page,
      content: { text: screen.data.visibleText },
      assets: [],
      preview: screen.data.preview,
      stateVersion: screen.data.stateVersion,
      refreshStatus: "fresh",
      refreshedAt: screen.data.freshness.capturedAt,
    },
    stateVersion: screen.data.stateVersion,
    artifactUrls: [screen.data.preview.artifactUrl],
  };
}
