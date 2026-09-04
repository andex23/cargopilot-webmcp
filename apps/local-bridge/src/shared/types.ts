export type DraftState = "clean" | "draft" | "unknown";

export type CargoSite = {
  id: string;
  name: string;
  url?: string;
  editorUrl?: string;
  role?: string;
};

export type CargoPage = {
  id: string;
  title: string;
  type: "page" | "set";
  depth: number;
  url?: string;
};

export type SessionStatus = {
  connected: boolean;
  authenticated: boolean;
  browserVisible: boolean;
  connectionMode?: "automation_profile" | "existing_chrome_cdp" | "active_tab";
  url?: string;
  recovery?: string;
};

export type SiteSnapshot = {
  site: CargoSite;
  pages: CargoPage[];
  draftState: DraftState;
  stateVersion: string;
};

export type WorkspaceSnapshot = SessionStatus & {
  readOnly?: boolean;
  sharedContext?: CargoScreenContext;
  sites: CargoSite[];
  selectedSite?: CargoSite;
  pages: CargoPage[];
  activePageId?: string;
  draftState: DraftState;
  stateVersion?: string;
};

export type CargoAsset = {
  id: string;
  name: string;
  kind: "image" | "video" | "file";
  url?: string;
};

export type StagedAsset = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image";
  previewUrl: string;
  createdAt: string;
};

export type PageSnapshot = {
  page: CargoPage;
  content: { text?: string; html?: string };
  settings: Record<string, unknown>;
  assets: CargoAsset[];
  stateVersion: string;
};

export type ApplyPageInput = {
  operation:
    | "create"
    | "duplicate"
    | "update"
    | "rename"
    | "reorder"
    | "tag"
    | "pin"
    | "stack"
    | "overlay"
    | "set_homepage";
  pageId?: string;
  title?: string;
  referencePageId?: string;
  content?: { text?: string; html?: string };
  settings?: Record<string, unknown>;
  placement?: { beforePageId?: string; afterPageId?: string };
};

export type MutationResult = {
  page?: CargoPage;
  changes: string[];
  verified: boolean;
  draftState: DraftState;
  stateVersion: string;
};

export type UploadAssetsInput = {
  paths: string[];
  kind?: "image" | "video" | "file";
};

export type ComposePageInput = {
  title: string;
  referencePageId?: string;
  text?: string;
  assetPaths?: string[];
};

export type AssetResult = {
  assets: CargoAsset[];
  rejected: Array<{ path: string; reason: string }>;
  stateVersion: string;
};

export type SetCodeInput = {
  scope: "site" | "page";
  pageId?: string;
  kind: "css" | "html" | "code_view";
  code: string;
  expectedHash?: string;
};

export type PreviewInput = {
  pageId?: string;
  viewports?: Array<"desktop" | "mobile">;
};

export type PreviewArtifact = {
  snapshotId: string;
  viewport: "desktop" | "mobile";
  width: number;
  height: number;
  artifactUrl: string;
  alt: string;
};

export type PreviewResult = {
  previews: PreviewArtifact[];
  draftState: DraftState;
  stateVersion: string;
  capturedAt: string;
};

export type CargoEditorContext = {
  site: CargoSite;
  page: CargoPage;
  content: { text?: string };
  assets: CargoAsset[];
  selectedText?: string;
  preview: PreviewArtifact;
  stateVersion: string;
  refreshStatus: "fresh";
  refreshedAt: string;
};

export type CargoScreenKind = "dashboard" | "site_list" | "settings" | "editor" | "preview" | "unknown";

export type CargoScreenContext = {
  contextId: string;
  screenKind: CargoScreenKind;
  route: string;
  title: string;
  visibleText: string;
  headings: string[];
  actions: string[];
  links: string[];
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
  site?: CargoSite;
  page?: CargoPage;
  preview: PreviewArtifact;
  stateVersion: string;
  freshness: {
    status: "fresh" | "stale";
    capturedAt: string;
    expiresAt: string;
  };
};

export type CanvasInteractionInput = {
  pageId: string;
  viewport: "desktop" | "mobile";
  snapshotId: string;
  actor?: "human" | "agent";
  action: "click" | "double_click" | "drag" | "scroll" | "type" | "key";
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  deltaX?: number;
  deltaY?: number;
  text?: string;
  key?: "Enter" | "Backspace" | "Delete" | "Escape" | "Tab" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "SelectAll";
};

export type CanvasInteractionResult = {
  pageId: string;
  viewport: "desktop" | "mobile";
  preview: PreviewArtifact;
  verified: boolean;
  stateVersion: string;
};

export type PublishResult = {
  published: boolean;
  publicUrl?: string;
  publishedAt: string;
  verified: boolean;
  screenshots: PreviewArtifact[];
  stateVersion: string;
};

export type ToolResult<T> = {
  ok: boolean;
  summary: string;
  data?: T;
  stateVersion?: string;
  artifactUrls?: string[];
  recovery?: string;
};

export type ActivityEntry = {
  id: string;
  at: string;
  action: string;
  summary: string;
  status: "started" | "succeeded" | "failed";
  actor?: "human" | "agent" | "system";
  siteId?: string;
  pageId?: string;
  viewport?: "desktop" | "mobile";
  snapshotId?: string;
  artifactIds?: string[];
};

export type CanvasTarget = {
  pageId: string;
  viewport: "desktop" | "mobile";
  snapshotId: string;
  x: number;
  y: number;
  label: string;
};

export type CargoTaskStatus = "queued" | "working" | "review" | "completed" | "failed";

export type CargoTask = {
  id: string;
  siteId: string;
  pageId: string;
  viewport: "desktop" | "mobile";
  instruction: string;
  status: CargoTaskStatus;
  actor: "human" | "agent";
  target?: CanvasTarget;
  checkpointId?: string;
  result?: string;
  createdAt: string;
  updatedAt: string;
};

export type CargoCheckpoint = {
  id: string;
  siteId: string;
  pageId: string;
  label: string;
  actor: "human" | "agent";
  createdAt: string;
  stateVersion: string;
  page: {
    title: string;
    content: { text?: string; html?: string };
  };
  preview: PreviewArtifact;
  restorable: boolean;
};
