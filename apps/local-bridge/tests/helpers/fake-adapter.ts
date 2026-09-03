import type {
  ApplyPageInput,
  AssetResult,
  CanvasInteractionInput,
  CanvasInteractionResult,
  CargoEditorContext,
  CargoScreenContext,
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
} from "../../src/shared/types";
import type { CargoAdapter } from "../../src/server/cargo/adapter";
import path from "node:path";

export class FakeCargoAdapter implements CargoAdapter {
  readonly site: CargoSite = { id: "site-1", name: "Test Portfolio", url: "https://test.cargo.site" };
  stateVersion = "version-1";
  publishCalls = 0;
  pageTitle = "Home";
  pageText = "Hello";
  pageId = "page-1";

  async getSessionStatus(): Promise<SessionStatus> {
    return { connected: true, authenticated: true, browserVisible: true, url: "https://cargo.site" };
  }

  async openSession() {
    return this.getSessionStatus();
  }

  async getWorkspace(): Promise<WorkspaceSnapshot> {
    return {
      connected: true,
      authenticated: true,
      browserVisible: true,
      sites: [this.site],
      selectedSite: this.site,
      pages: [{ id: this.pageId, title: this.pageTitle, type: "page", depth: 0 }],
      draftState: "draft",
      stateVersion: this.stateVersion,
    };
  }

  async listSites() {
    return [this.site];
  }

  async selectSite(): Promise<SiteSnapshot> {
    return {
      site: this.site,
      pages: [{ id: "page-1", title: "Home", type: "page", depth: 0 }],
      draftState: "draft",
      stateVersion: this.stateVersion,
    };
  }

  async getPage(): Promise<PageSnapshot> {
    return {
      page: { id: this.pageId, title: this.pageTitle, type: "page", depth: 0 },
      content: { text: this.pageText },
      settings: {},
      assets: [],
      stateVersion: this.stateVersion,
    };
  }

  async applyPage(input: ApplyPageInput): Promise<MutationResult> {
    if (input.operation === "create" || input.operation === "duplicate") {
      this.pageId = "page-2";
      if (input.title) this.pageTitle = input.title;
    }
    if (input.operation === "rename" && input.title) this.pageTitle = input.title;
    if (input.operation === "update") this.pageText = input.content?.text ?? "";
    this.stateVersion = "version-2";
    return {
      page: { id: this.pageId, title: this.pageTitle, type: "page", depth: 0 },
      changes: ["Updated Home."],
      verified: true,
      draftState: "draft",
      stateVersion: this.stateVersion,
    };
  }

  async uploadAssets(input: UploadAssetsInput): Promise<AssetResult> {
    return {
      assets: input.paths.map((assetPath, index) => ({ id: `asset-${index + 1}`, name: path.basename(assetPath), kind: input.kind ?? "image" })),
      rejected: [],
      stateVersion: this.stateVersion,
    };
  }

  async setCode(_input: SetCodeInput): Promise<MutationResult> {
    return { changes: ["Updated CSS."], verified: true, draftState: "draft", stateVersion: this.stateVersion };
  }

  async preview(_input: PreviewInput): Promise<PreviewResult> {
    return {
      previews: [
        { snapshotId: "desktop.png", viewport: "desktop", width: 1440, height: 1000, artifactUrl: "/artifacts/desktop.png", alt: "Desktop preview" },
        { snapshotId: "mobile.png", viewport: "mobile", width: 390, height: 844, artifactUrl: "/artifacts/mobile.png", alt: "Mobile preview" },
      ],
      draftState: "draft",
      stateVersion: this.stateVersion,
      capturedAt: new Date().toISOString(),
    };
  }

  async getEditorContext(): Promise<CargoEditorContext> {
    const refreshedAt = new Date().toISOString();
    return {
      site: this.site,
      page: { id: this.pageId, title: this.pageTitle, type: "page", depth: 0 },
      content: { text: this.pageText },
      assets: [],
      preview: {
        snapshotId: "editor-context.png",
        viewport: "desktop",
        width: 1100,
        height: 820,
        artifactUrl: "/artifacts/editor-context.png",
        alt: "Active Cargo editor content",
      },
      stateVersion: this.stateVersion,
      refreshStatus: "fresh",
      refreshedAt,
    };
  }

  async getScreenContext(): Promise<CargoScreenContext> {
    const capturedAt = new Date();
    return {
      contextId: "00000000-0000-4000-8000-000000000001",
      screenKind: "site_list",
      route: "/",
      title: "Cargo",
      visibleText: "Your sites\nTest Portfolio",
      headings: ["Your sites"],
      actions: ["New site"],
      links: ["Test Portfolio"],
      site: this.site,
      preview: {
        snapshotId: "screen-context.png",
        viewport: "desktop",
        width: 1440,
        height: 1000,
        artifactUrl: "/artifacts/screen-context.png",
        alt: "Current Cargo site list",
      },
      stateVersion: this.stateVersion,
      freshness: {
        status: "fresh",
        capturedAt: capturedAt.toISOString(),
        expiresAt: new Date(capturedAt.getTime() + 15_000).toISOString(),
      },
    };
  }

  async interactCanvas(input: CanvasInteractionInput): Promise<CanvasInteractionResult> {
    this.stateVersion = "canvas-version-2";
    return {
      pageId: input.pageId,
      viewport: input.viewport,
      preview: {
        snapshotId: "live.png",
        viewport: input.viewport,
        width: input.viewport === "desktop" ? 1440 : 390,
        height: input.viewport === "desktop" ? 1000 : 844,
        artifactUrl: "/artifacts/live.png",
        alt: "Live canvas",
      },
      verified: true,
      stateVersion: this.stateVersion,
    };
  }

  async publish(expectedStateVersion: string): Promise<PublishResult> {
    if (expectedStateVersion !== this.stateVersion) throw new Error("unexpected version");
    this.publishCalls += 1;
    this.stateVersion = "published-1";
    return {
      published: true,
      publicUrl: this.site.url,
      publishedAt: new Date().toISOString(),
      verified: true,
      screenshots: [],
      stateVersion: this.stateVersion,
    };
  }

  async close() {}
}
