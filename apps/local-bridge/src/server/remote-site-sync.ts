import { readFile } from "node:fs/promises";

type RemoteConfig = {
  url: string;
  dispatchToken: string;
  bridgeToken: string;
};

type LocalResult<T> = { ok: boolean; data?: T };
type RemoteTask = { id: string; instruction: string; status: string; viewport: "desktop" | "mobile"; target_x?: number; target_y?: number; target_label?: string };
type RemoteAsset = { id: string; name: string; mime_type: string; status: string };
type RemoteInteraction = { id: string; action: "scroll"; status: string; viewport: "desktop" | "mobile"; x: number; y: number; delta_x: number; delta_y: number };
type LocalPreview = { snapshotId: string; artifactUrl: string; width: number; height: number };
type Viewport = "desktop" | "mobile";

export class RemoteSiteSync {
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastSnapshotKey?: string;
  private cachedPageId?: string;
  private readonly previewCache = new Map<Viewport, LocalPreview>();

  constructor(
    private readonly configPath: string,
    private readonly localUrl: string,
    private readonly intervalMs = 750,
  ) {}

  async start() {
    const enabled = Boolean(await this.readConfig());
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    void this.tick();
    return enabled;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const config = await this.readConfig();
      if (!config) return;
      const workspaceResponse = await fetch(`${this.localUrl}/api/workspace`);
      if (!workspaceResponse.ok) return;
      const workspaceResult = await workspaceResponse.json() as LocalResult<{
        authenticated: boolean;
        selectedSite?: { name: string };
        pages: Array<{ id: string; title: string; type: string }>;
        activePageId?: string;
        stateVersion?: string;
      }>;
      const workspace = workspaceResult.data;
      if (!workspace?.authenticated || !workspace.selectedSite) return;
      const page = workspace.pages.find((item) => item.id === workspace.activePageId && item.type === "page")
        ?? workspace.pages.find((item) => item.type === "page");
      if (!page) return;
      if (this.cachedPageId !== page.id) {
        this.cachedPageId = page.id;
        this.previewCache.clear();
        this.lastSnapshotKey = undefined;
      }
      const snapshotKey = `${page.id}:${workspace.stateVersion ?? "unknown"}`;
      let previewResult: LocalResult<{
        previews: LocalPreview[];
        stateVersion: string;
      }> | undefined;

      const remoteResponse = await fetch(`${config.url}/api/collaboration`, { headers: this.remoteHeaders(config) });
      if (!remoteResponse.ok) return;
      const remote = await remoteResponse.json() as { tasks?: RemoteTask[]; assets?: RemoteAsset[]; interactions?: RemoteInteraction[] };
      const queuedInteractions = (remote.interactions ?? []).filter((item) => item.status === "queued").slice(0, 3).reverse();

      for (const interaction of queuedInteractions) {
        try {
          let preview = this.previewCache.get(interaction.viewport);
          if (!preview) {
            previewResult = await this.localPreview(page.id, [interaction.viewport]);
            preview = previewResult?.data?.previews[0];
            if (preview) this.previewCache.set(interaction.viewport, preview);
          }
          if (!preview) throw new Error("The local Cargo canvas is unavailable.");
          let result = await this.interact(page.id, interaction, preview);
          if (!result) {
            previewResult = await this.localPreview(page.id, [interaction.viewport]);
            preview = previewResult?.data?.previews[0];
            if (!preview) throw new Error("The local Cargo canvas could not be refreshed.");
            this.previewCache.set(interaction.viewport, preview);
            result = await this.interact(page.id, interaction, preview);
          }
          if (!result) throw new Error("Cargo rejected the remote canvas scroll.");
          this.previewCache.set(interaction.viewport, result.preview);
          const uploaded = await this.uploadPreview(config, result.preview, workspace.selectedSite.name, page.title, result.stateVersion, interaction.id);
          if (!uploaded) throw new Error("The scrolled Cargo preview could not be returned to the hosted canvas.");
          this.lastSnapshotKey = snapshotKey;
        } catch (error) {
          await this.updateRemote(config, { action: "update_interaction", id: interaction.id, status: "failed", error: error instanceof Error ? error.message : "Remote canvas scroll failed." });
        }
      }

      if (queuedInteractions.length === 0 && snapshotKey !== this.lastSnapshotKey) {
        previewResult = await this.localPreview(page.id);
        for (const preview of previewResult?.data?.previews ?? []) {
          this.previewCache.set(this.viewportForPreview(preview), preview);
        }
        const preview = previewResult?.data?.previews[0];
        if (preview) {
          if (await this.uploadPreview(config, preview, workspace.selectedSite.name, page.title, previewResult?.data?.stateVersion ?? workspace.stateVersion ?? "unknown")) this.lastSnapshotKey = snapshotKey;
        }
      }

      for (const asset of (remote.assets ?? []).filter((item) => item.status === "ready").slice(0, 5)) {
        await this.deliverAsset(config, asset);
      }

      for (const task of (remote.tasks ?? []).filter((item) => item.status === "queued").slice(0, 5)) {
        let preview = this.previewCache.get(task.viewport);
        if (!preview) {
          previewResult = await this.localPreview(page.id, [task.viewport]);
          preview = previewResult?.data?.previews[0];
          if (preview) this.previewCache.set(task.viewport, preview);
        }
        const target = preview && typeof task.target_x === "number" && typeof task.target_y === "number"
          ? { pageId: page.id, viewport: task.viewport, snapshotId: preview.snapshotId, x: task.target_x, y: task.target_y, label: task.target_label ?? "Remote canvas point" }
          : undefined;
        const queued = await fetch(`${this.localUrl}/api/tasks`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Cargo-Actor": "human" },
          body: JSON.stringify({ pageId: page.id, viewport: task.viewport, instruction: task.instruction, ...(target ? { target } : {}) }),
        });
        await this.updateRemote(config, { action: "update_task", id: task.id, status: queued.ok ? "working" : "failed", result: queued.ok ? "Delivered to the connected Cargo work queue." : "The local Cargo bridge could not accept this task." });
      }
    } catch {
      // The local editor remains authoritative; the next interval retries the remote mirror.
    } finally {
      this.running = false;
    }
  }

  private async localPreview(pageId: string, viewports: Viewport[] = ["desktop", "mobile"]) {
    const response = await fetch(`${this.localUrl}/api/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cargo-Actor": "agent", "X-Cargo-Remote-Sync": "1" },
      body: JSON.stringify({ pageId, viewports }),
    });
    if (!response.ok) return undefined;
    return response.json() as Promise<LocalResult<{ previews: Array<{ snapshotId: string; artifactUrl: string; width: number; height: number }>; stateVersion: string }>>;
  }

  private viewportForPreview(preview: LocalPreview): Viewport {
    return preview.width <= 500 ? "mobile" : "desktop";
  }

  private async interact(pageId: string, interaction: RemoteInteraction, preview: LocalPreview) {
    const response = await fetch(`${this.localUrl}/api/canvas/interact`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cargo-Actor": "human" },
      body: JSON.stringify({
        pageId,
        viewport: interaction.viewport,
        snapshotId: preview.snapshotId,
        action: "scroll",
        x: interaction.x,
        y: interaction.y,
        deltaX: interaction.delta_x,
        deltaY: interaction.delta_y,
      }),
    });
    const result = await response.json() as LocalResult<{ preview: LocalPreview; stateVersion: string }>;
    if (!response.ok || !result.data?.preview) return undefined;
    return result.data;
  }

  private async uploadPreview(config: RemoteConfig, preview: LocalPreview, siteName: string, pageTitle: string, stateVersion: string, interactionId?: string) {
    const imageResponse = await fetch(new URL(preview.artifactUrl, this.localUrl));
    if (!imageResponse.ok) return false;
    const upload = await fetch(`${config.url}/api/preview`, {
      method: "POST",
      headers: {
        ...this.remoteHeaders(config),
        "Content-Type": imageResponse.headers.get("content-type") ?? "image/png",
        "X-Cargo-Site": siteName,
        "X-Cargo-Page": pageTitle,
        "X-Cargo-Version": stateVersion,
        "X-Preview-Width": String(preview.width),
        "X-Preview-Height": String(preview.height),
        ...(interactionId ? { "X-Cargo-Interaction-Id": interactionId } : {}),
      },
      body: await imageResponse.arrayBuffer(),
    });
    return upload.ok;
  }

  private async deliverAsset(config: RemoteConfig, asset: RemoteAsset) {
    await this.updateRemote(config, { action: "update_asset", id: asset.id, name: asset.name, status: "uploading" });
    try {
      const source = await fetch(`${config.url}/api/assets?id=${encodeURIComponent(asset.id)}`, { headers: this.remoteHeaders(config) });
      if (!source.ok) throw new Error("The hosted image could not be downloaded.");
      const staged = await fetch(`${this.localUrl}/api/assets/stage?name=${encodeURIComponent(asset.name)}`, {
        method: "POST",
        headers: { "Content-Type": asset.mime_type, "X-Cargo-Actor": "agent" },
        body: await source.arrayBuffer(),
      });
      const stagedResult = await staged.json() as LocalResult<{ id: string }>;
      if (!staged.ok || !stagedResult.data?.id) throw new Error("The local bridge could not stage the image.");
      const uploaded = await fetch(`${this.localUrl}/api/assets/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Cargo-Actor": "agent" },
        body: JSON.stringify({ assetIds: [stagedResult.data.id] }),
      });
      if (!uploaded.ok) throw new Error("Cargo did not accept the image upload.");
      await this.updateRemote(config, { action: "update_asset", id: asset.id, name: asset.name, status: "uploaded" });
    } catch (error) {
      await this.updateRemote(config, { action: "update_asset", id: asset.id, name: asset.name, status: "failed", error: error instanceof Error ? error.message : "Image delivery failed." });
    }
  }

  private remoteHeaders(config: RemoteConfig) {
    return {
      "OAI-Sites-Authorization": `Bearer ${config.dispatchToken}`,
      "X-Cargo-Bridge-Token": config.bridgeToken,
    };
  }

  private async updateRemote(config: RemoteConfig, body: Record<string, unknown>) {
    return fetch(`${config.url}/api/collaboration`, {
      method: "POST",
      headers: { ...this.remoteHeaders(config), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  private async readConfig(): Promise<RemoteConfig | undefined> {
    try {
      const input = JSON.parse(await readFile(this.configPath, "utf8")) as Partial<RemoteConfig>;
      if (!input.url || !input.dispatchToken || !input.bridgeToken) return undefined;
      return {
        url: input.url.replace(/\/$/, ""),
        dispatchToken: input.dispatchToken,
        bridgeToken: input.bridgeToken,
      };
    } catch {
      return undefined;
    }
  }
}
