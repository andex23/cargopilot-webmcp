import type {
  ApplyPageInput,
  ComposePageInput,
  CanvasTarget,
  CanvasInteractionInput,
  CargoTaskStatus,
  PreviewInput,
  SetCodeInput,
  ToolResult,
  UploadAssetsInput,
  WorkspaceSnapshot,
} from "../shared/types.js";
import { AuditLog } from "./audit-log.js";
import type { CargoAdapter } from "./cargo/adapter.js";
import { ConfirmationStore } from "./confirmation-store.js";
import { BridgeError } from "./errors.js";
import { MutationQueue } from "./mutation-queue.js";
import { CheckpointStore, TaskStore } from "./collaboration-store.js";
import { ActiveTabContextStore, type ActiveTabAttachInput } from "./active-tab-store.js";
import {
  ActiveTabActionStore,
  type ActiveTabActionInput,
  type ActiveTabActionResult,
} from "./active-tab-action-store.js";

export class BridgeService {
  private readonly changesBySite = new Map<string, string[]>();
  private readonly controllerQueueKey = "cargo-controller";

  constructor(
    private readonly cargo: CargoAdapter,
    private readonly confirmations: ConfirmationStore,
    private readonly queue: MutationQueue,
    private readonly audit: AuditLog,
    private readonly tasks: TaskStore,
    private readonly checkpoints: CheckpointStore,
    private readonly activeTabs = new ActiveTabContextStore(),
    private readonly activeTabActions = new ActiveTabActionStore(),
  ) {}

  async requestActiveTab(actor: "human" | "agent" = "human") {
    const result = this.activeTabs.createRequest();
    await this.audit.record("request_active_cargo_tab", "succeeded", "Created a short-lived existing-Chrome share request.", { actor });
    return result;
  }

  activeTabState() {
    const context = this.activeTabs.state();
    return {
      ...context,
      data: { ...context.data, ...this.activeTabActions.state() },
    };
  }

  async attachActiveTab(input: ActiveTabAttachInput) {
    const result = this.activeTabs.attach(input);
    this.activeTabActions.setLastTarget(input.target?.targetId);
    await this.audit.record("attach_active_cargo_tab", "succeeded", result.summary, {
      actor: "human",
      siteId: result.data?.site?.id,
      pageId: result.data?.page?.id,
      viewport: result.data?.preview.viewport,
      snapshotId: result.data?.preview.snapshotId,
    });
    return result;
  }

  async requestWebMcpPair(origin: string) {
    const result = this.activeTabActions.requestPair(origin);
    await this.audit.record("request_webmcp_pair", "succeeded", result.summary, { actor: "human", origin });
    return result;
  }

  async enableActiveTabActions(input: { gatewayOrigin: string; sourceUrl: string; title: string }) {
    const result = this.activeTabActions.enable(input);
    await this.audit.record("enable_active_tab_actions", "succeeded", result.summary, { actor: "human", origin: input.gatewayOrigin });
    return result;
  }

  async stopActiveTabActions(sessionId: string, token: string) {
    const result = this.activeTabActions.stop(sessionId, token);
    await this.audit.record("stop_active_tab_actions", "succeeded", result.summary, { actor: "human" });
    return result;
  }

  nextActiveTabAction(sessionId: string, token: string, signal?: AbortSignal) {
    return this.activeTabActions.next(sessionId, token, signal);
  }

  async completeActiveTabAction(sessionId: string, token: string, commandId: string, result: ActiveTabActionResult) {
    const response = this.activeTabActions.complete(sessionId, token, commandId, result);
    await this.audit.record("complete_active_tab_action", result.verified ? "succeeded" : "failed", result.summary, {
      actor: "human", actionId: commandId, route: result.route,
    });
    return response;
  }

  async runActiveTabAction(origin: string, input: ActiveTabActionInput, signal?: AbortSignal) {
    await this.audit.record("run_active_tab_action", "started", `Starting ${input.operation} in the approved Cargo tab.`, { actor: "agent", origin });
    const result = await this.activeTabActions.enqueue(origin, input, signal);
    await this.audit.record("run_active_tab_action", result.ok ? "succeeded" : "failed", result.summary, { actor: "agent", origin });
    return result;
  }

  async getWorkspace(refresh = false, signal?: AbortSignal): Promise<ToolResult<WorkspaceSnapshot>> {
    const attached = this.activeTabs.screen();
    if (attached?.data) {
      const screen = attached.data;
      const fresh = attached.ok;
      return this.result(
        fresh ? `Shared Cargo ${screen.screenKind.replaceAll("_", " ")} is connected read-only.` : "Shared Cargo context is stale; capture the current tab again.",
        {
          connected: fresh,
          authenticated: fresh && ["dashboard", "site_list", "settings", "editor"].includes(screen.screenKind),
          browserVisible: fresh,
          connectionMode: "active_tab",
          readOnly: true,
          sharedContext: screen,
          url: screen.route,
          sites: screen.site ? [screen.site] : [],
          ...(screen.site ? { selectedSite: screen.site } : {}),
          pages: screen.page ? [screen.page] : [],
          ...(screen.page ? { activePageId: screen.page.id } : {}),
          draftState: "unknown",
          stateVersion: screen.stateVersion,
        },
        screen.stateVersion,
        fresh ? undefined : "Refresh the shared Cargo tab. No other browser is used as a fallback.",
      );
    }
    return this.controller(async () => {
      const data = await this.cargo.getWorkspace(refresh, signal);
      return this.result(
        data.connected
          ? data.authenticated
            ? data.selectedSite
              ? `Cargo is connected to ${data.selectedSite.name}.`
              : `Cargo is connected. ${data.sites.length} site${data.sites.length === 1 ? "" : "s"} available.`
            : "Cargo is open and waiting for sign-in."
          : "Cargo is not connected.",
        data,
        data.stateVersion,
        data.recovery,
      );
    });
  }

  async openSession(destination?: "workspace" | "selected_site", actor: "human" | "agent" = "agent") {
    return this.controller(async () => {
      await this.audit.record("open_cargo_session", "started", "Opening the dedicated Cargo browser.", { actor });
      const data = await this.cargo.openSession(destination);
      await this.audit.record("open_cargo_session", "succeeded", data.authenticated ? "Cargo browser opened and is authenticated." : "Cargo browser opened for sign-in.", { actor });
      return this.result(data.authenticated ? "Cargo browser is ready." : "Cargo browser opened. Sign in directly there.", data, undefined, data.recovery);
    });
  }

  async selectSite(siteId: string, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    return this.queue.run(this.controllerQueueKey, async () => {
      await this.audit.record("select_cargo_site", "started", "Selecting a Cargo site.", { siteId, actor });
      const data = await this.cargo.selectSite(siteId, signal);
      await this.audit.record("select_cargo_site", "succeeded", `Selected ${data.site.name}.`, { siteId, actor });
      return this.result(`Selected ${data.site.name}.`, data, data.stateVersion);
    });
  }

  async getPage(pageId: string, signal?: AbortSignal) {
    return this.controller(async () => {
      const data = await this.cargo.getPage(pageId, signal);
      return this.result(`Inspected ${data.page.title}.`, data, data.stateVersion);
    });
  }

  async applyPage(input: ApplyPageInput, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(false, signal);
      const siteId = workspace.selectedSite?.id;
      if (!siteId) throw new BridgeError("SITE_NOT_SELECTED", "No Cargo site is selected.", "Select a Cargo site before editing.");
      await this.audit.record("apply_cargo_page", "started", `Starting ${input.operation} page operation.`, { siteId, operation: input.operation, pageId: input.pageId, actor });
      let data;
      try {
        data = await this.cargo.applyPage(input, signal);
        if (!data.verified) {
          throw new BridgeError(
            "STATE_CHANGED",
            "Cargo did not verify the requested page change.",
            "Inspect the selected page and retry from its current draft state.",
          );
        }
      } catch (error) {
        await this.audit.record(
          "apply_cargo_page",
          "failed",
          error instanceof Error ? error.message : "The Cargo page change failed.",
          { siteId, operation: input.operation, pageId: input.pageId, actor },
        );
        throw error;
      }
      this.appendChanges(siteId, data.changes);
      await this.audit.record("apply_cargo_page", "succeeded", data.changes.join(" "), { siteId, pageId: data.page?.id, actor });
      return this.result(data.changes.join(" "), data, data.stateVersion);
    });
  }

  async uploadAssets(input: UploadAssetsInput, signal?: AbortSignal) {
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(false, signal);
      const siteId = workspace.selectedSite?.id;
      if (!siteId) throw new BridgeError("SITE_NOT_SELECTED", "No Cargo site is selected.", "Select a Cargo site before uploading assets.");
      await this.audit.record("upload_cargo_assets", "started", `Uploading ${input.paths.length} asset path(s).`, { siteId, count: input.paths.length });
      const data = await this.cargo.uploadAssets(input, signal);
      const summary = `Uploaded ${data.assets.length} asset${data.assets.length === 1 ? "" : "s"}${data.rejected.length ? `; rejected ${data.rejected.length}` : ""}.`;
      this.appendChanges(siteId, [summary]);
      await this.audit.record("upload_cargo_assets", "succeeded", summary, { siteId, count: data.assets.length });
      return this.result(summary, data, data.stateVersion);
    });
  }

  async composePage(input: ComposePageInput, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    const completedSteps: string[] = [];
    const base = await this.applyPage(
      input.referencePageId
        ? { operation: "duplicate", pageId: input.referencePageId, title: input.title }
        : { operation: "create", title: input.title },
      signal,
      actor,
    );
    const baseData = base.data as { page?: { id: string; title: string }; stateVersion: string } | undefined;
    const page = baseData?.page;
    if (!page) throw new BridgeError("STATE_CHANGED", "Cargo created the draft but did not return its page identity.", "Refresh the page tree and inspect the newest draft.");
    completedSteps.push(input.referencePageId ? "Duplicated and verified the reference page." : "Created and verified a blank Cargo page.");

    let textStatus: "applied" | "preserved_template" | "not_requested" = "not_requested";
    if (input.text !== undefined) {
      const snapshot = await this.getPage(page.id, signal);
      const snapshotData = snapshot.data as { content?: { html?: string } } | undefined;
      const complexTemplate = Boolean(input.referencePageId && /<(?:gallery-|media-item|video|iframe|script|style|img)\b/i.test(snapshotData?.content?.html ?? ""));
      if (complexTemplate) {
        textStatus = "preserved_template";
        completedSteps.push("Preserved the reference layout; text remains ready for targeted canvas editing.");
      } else {
        await this.applyPage({ operation: "update", pageId: page.id, content: { text: input.text } }, signal, actor);
        textStatus = "applied";
        completedSteps.push("Applied the requested page text.");
      }
    }

    let uploadedAssets: unknown[] = [];
    if (input.assetPaths?.length) {
      const uploaded = await this.uploadAssets({ paths: input.assetPaths, kind: "image" }, signal);
      const uploadedData = uploaded.data as { assets?: unknown[] } | undefined;
      uploadedAssets = uploadedData?.assets ?? [];
      completedSteps.push(`Uploaded ${uploadedAssets.length} image${uploadedAssets.length === 1 ? "" : "s"} to the Cargo asset library.`);
    }

    const preview = await this.preview({ pageId: page.id, viewports: ["desktop"] }, signal, actor);
    const previewData = preview.data as { previews?: unknown[]; stateVersion?: string } | undefined;
    completedSteps.push("Opened the new draft on the shared review canvas.");
    const layoutStatus = uploadedAssets.length > 0 ? "needs_canvas_arrangement" : "ready_for_review";
    const summary = layoutStatus === "needs_canvas_arrangement"
      ? `Prepared “${page.title}” from the selected Cargo starting point and uploaded its images. The agent should now place and arrange them through the live canvas before review.`
      : `Prepared “${page.title}” and opened it on the shared canvas for review.`;
    return {
      ok: true,
      summary,
      data: {
        page,
        completedSteps,
        uploadedAssets,
        textStatus,
        layoutStatus,
        previews: previewData?.previews ?? [],
        nextAction: layoutStatus === "needs_canvas_arrangement"
          ? "Use preview_cargo and interact_cargo_canvas to place and arrange the uploaded images."
          : "Review the draft with the human and refine it before preparing publication.",
      },
      stateVersion: previewData?.stateVersion ?? base.stateVersion,
      artifactUrls: preview.artifactUrls,
    };
  }

  async setCode(input: SetCodeInput, signal?: AbortSignal) {
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(false, signal);
      const siteId = workspace.selectedSite?.id;
      if (!siteId) throw new BridgeError("SITE_NOT_SELECTED", "No Cargo site is selected.", "Select a Cargo site before editing code.");
      await this.audit.record("set_cargo_code", "started", `Replacing ${input.scope} ${input.kind}.`, { siteId, scope: input.scope, kind: input.kind });
      const data = await this.cargo.setCode(input, signal);
      this.appendChanges(siteId, data.changes);
      await this.audit.record("set_cargo_code", "succeeded", data.changes.join(" "), { siteId });
      return this.result(data.changes.join(" "), data, data.stateVersion);
    });
  }

  async preview(input: PreviewInput, signal?: AbortSignal, actor: "human" | "agent" | "system" = "agent") {
    return this.controller(async () => {
      const data = await this.cargo.preview(input, signal);
      const primary = data.previews[0];
      await this.audit.record(
        "preview_cargo",
        "succeeded",
        `Captured ${data.previews.length} Cargo draft preview${data.previews.length === 1 ? "" : "s"}.`,
        {
          actor,
          pageId: input.pageId,
          viewport: primary?.viewport,
          snapshotId: primary?.snapshotId,
          artifactIds: data.previews.map((preview) => preview.artifactUrl),
        },
      );
      return this.result(
        `Captured ${data.previews.length} Cargo draft preview${data.previews.length === 1 ? "" : "s"}.`,
        data,
        data.stateVersion,
        undefined,
        data.previews.map((preview) => preview.artifactUrl),
      );
    });
  }

  async getEditorContext(signal?: AbortSignal, actor: "human" | "agent" | "system" = "agent") {
    const attached = this.activeTabs.editor();
    if (attached) return attached;
    return this.controller(async () => {
      const data = await this.cargo.getEditorContext(signal);
      await this.audit.record(
        "get_cargo_editor_context",
        "succeeded",
        `Refreshed active editor context for ${data.page.title}.`,
        {
          actor,
          siteId: data.site.id,
          pageId: data.page.id,
          viewport: data.preview.viewport,
          snapshotId: data.preview.snapshotId,
          artifactIds: [data.preview.artifactUrl],
        },
      );
      return this.result(
        `Fresh Cargo editor context captured for ${data.page.title} at ${data.refreshedAt}.`,
        data,
        data.stateVersion,
        undefined,
        [data.preview.artifactUrl],
      );
    });
  }

  async getScreenContext(signal?: AbortSignal, actor: "human" | "agent" | "system" = "agent") {
    const attached = this.activeTabs.screen();
    if (attached) return attached;
    return this.controller(async () => {
      const data = await this.cargo.getScreenContext(signal);
      await this.audit.record(
        "get_cargo_screen_context",
        "succeeded",
        `Refreshed Cargo ${data.screenKind.replaceAll("_", " ")} context.`,
        {
          actor,
          siteId: data.site?.id,
          pageId: data.page?.id,
          viewport: data.preview.viewport,
          snapshotId: data.preview.snapshotId,
          artifactIds: [data.preview.artifactUrl],
        },
      );
      return this.result(
        `Fresh Cargo ${data.screenKind.replaceAll("_", " ")} context captured at ${data.freshness.capturedAt}; it expires at ${data.freshness.expiresAt}.`,
        data,
        data.stateVersion,
        undefined,
        [data.preview.artifactUrl],
      );
    });
  }

  async interactCanvas(input: CanvasInteractionInput, signal?: AbortSignal) {
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(false, signal);
      const siteId = workspace.selectedSite?.id;
      if (!siteId) throw new BridgeError("SITE_NOT_SELECTED", "No Cargo site is selected.", "Select a Cargo site before using the shared canvas.");
      await this.audit.record("interact_cargo_canvas", "started", `Starting ${input.action} on the shared Cargo canvas.`, { siteId, pageId: input.pageId, action: input.action, actor: input.actor ?? "agent" });
      let data;
      try {
        data = await this.cargo.interactCanvas(input, signal);
        if (!data.verified) {
          throw new BridgeError(
            "STATE_CHANGED",
            "Cargo did not verify the shared canvas action on the requested page.",
            "Refresh the selected page and retry using the new snapshotId.",
          );
        }
      } catch (error) {
        await this.audit.record(
          "interact_cargo_canvas",
          "failed",
          error instanceof Error ? error.message : "The shared Cargo canvas action failed.",
          { siteId, pageId: input.pageId, viewport: input.viewport, actor: input.actor ?? "agent" },
        );
        throw error;
      }
      const summary = `${input.action.replaceAll("_", " ")} applied to the shared Cargo canvas.`;
      if (input.action === "type" || input.action === "key" || input.action === "drag") this.appendChanges(siteId, [summary]);
      await this.audit.record("interact_cargo_canvas", "succeeded", summary, {
        siteId,
        pageId: input.pageId,
        viewport: input.viewport,
        snapshotId: data.preview.snapshotId,
        actor: input.actor ?? "agent",
        artifactIds: [data.preview.artifactUrl],
      });
      return this.result(summary, data, data.stateVersion, undefined, [data.preview.artifactUrl]);
    });
  }

  async listTasks(filter: { siteId?: string; pageId?: string; status?: CargoTaskStatus } = {}) {
    const data = await this.tasks.list(filter);
    return this.result(`${data.length} collaboration task${data.length === 1 ? "" : "s"}.`, data);
  }

  async createTask(input: {
    pageId: string;
    viewport: "desktop" | "mobile";
    instruction: string;
    target?: CanvasTarget;
    checkpointId?: string;
  }, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(false, signal);
      const siteId = workspace.selectedSite?.id;
      if (!siteId) throw new BridgeError("SITE_NOT_SELECTED", "No Cargo site is selected.", "Select a Cargo site before creating a task.");
      if (!workspace.pages.some((page) => page.id === input.pageId)) {
        throw new BridgeError("INVALID_INPUT", "The task page is not in the selected Cargo site.", "Refresh the workspace and choose a current page ID.");
      }
      if (input.target && (input.target.pageId !== input.pageId || input.target.viewport !== input.viewport)) {
        throw new BridgeError("INVALID_INPUT", "The visual target does not match the task page and viewport.", "Select the target again on the active canvas.");
      }
      if (input.checkpointId) {
        const checkpoint = await this.checkpoints.get(input.checkpointId);
        if (!checkpoint || checkpoint.siteId !== siteId || checkpoint.pageId !== input.pageId) {
          throw new BridgeError("INVALID_INPUT", "The checkpoint does not belong to this task target.", "Create a fresh checkpoint for the active page.");
        }
      }
      const data = await this.tasks.create({ siteId, actor, ...input });
      await this.audit.record("create_cargo_task", "succeeded", `Queued collaboration task: ${input.instruction}`, {
        siteId,
        pageId: input.pageId,
        viewport: input.viewport,
        snapshotId: input.target?.snapshotId,
        actor,
      });
      return this.result("Queued the task for a connected agent.", data, workspace.stateVersion);
    });
  }

  async updateTask(taskId: string, status: CargoTaskStatus, result?: string, actor: "human" | "agent" = "agent") {
    const data = await this.tasks.updateStatus(taskId, status, result);
    await this.audit.record("update_cargo_task", "succeeded", `Task moved to ${status}.`, {
      siteId: data.siteId,
      pageId: data.pageId,
      viewport: data.viewport,
      actor,
    });
    return this.result(`Task moved to ${status}.`, data);
  }

  async listCheckpoints(filter: { siteId?: string; pageId?: string } = {}) {
    const data = await this.checkpoints.list(filter);
    return this.result(`${data.length} checkpoint${data.length === 1 ? "" : "s"}.`, data, undefined, undefined, data.map((item) => item.preview.artifactUrl));
  }

  async createCheckpoint(input: { pageId: string; viewport: "desktop" | "mobile"; label?: string }, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    return this.controller(async () => this.createCheckpointInsideController(input, signal, actor));
  }

  async restoreCheckpoint(checkpointId: string, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    return this.controller(async () => {
      const checkpoint = await this.checkpoints.get(checkpointId);
      if (!checkpoint) throw new BridgeError("INVALID_INPUT", "The Cargo checkpoint was not found.", "Refresh history and choose a current checkpoint.", 404);
      if (!checkpoint.restorable) {
        throw new BridgeError("INVALID_INPUT", "This checkpoint contains page structures that cannot be safely restored yet.", "Use Compare to review it and restore a text-only checkpoint.");
      }
      const workspace = await this.cargo.getWorkspace(false, signal);
      if (workspace.selectedSite?.id !== checkpoint.siteId) {
        throw new BridgeError("SITE_NOT_SELECTED", "The checkpoint belongs to another Cargo site.", "Select its site before restoring it.");
      }
      await this.audit.record("restore_cargo_checkpoint", "started", `Restoring ${checkpoint.label}.`, { siteId: checkpoint.siteId, pageId: checkpoint.pageId, actor });
      try {
        const current = await this.cargo.getPage(checkpoint.pageId, signal);
        if (current.page.title !== checkpoint.page.title) {
          const renamed = await this.cargo.applyPage({ operation: "rename", pageId: checkpoint.pageId, title: checkpoint.page.title }, signal);
          if (!renamed.verified) throw new BridgeError("STATE_CHANGED", "Cargo did not verify the restored page title.", "Inspect the page before retrying.");
        }
        const checkpointText = checkpoint.page.content.text ?? "";
        if ((current.content.text ?? "") !== checkpointText) {
          const updated = await this.cargo.applyPage({ operation: "update", pageId: checkpoint.pageId, content: { text: checkpointText } }, signal);
          if (!updated.verified) throw new BridgeError("STATE_CHANGED", "Cargo did not verify the restored page text.", "Inspect the page before retrying.");
        }
        const verifiedPage = await this.cargo.getPage(checkpoint.pageId, signal);
        if (verifiedPage.page.title !== checkpoint.page.title || (verifiedPage.content.text ?? "") !== checkpointText) {
          throw new BridgeError("STATE_CHANGED", "The restored Cargo page did not match the checkpoint.", "Inspect the current draft before retrying.");
        }
        const preview = await this.cargo.preview({ pageId: checkpoint.pageId, viewports: [checkpoint.preview.viewport] }, signal);
        const currentPreview = preview.previews.find((item) => item.viewport === checkpoint.preview.viewport) ?? preview.previews[0];
        if (!currentPreview) throw new BridgeError("STATE_CHANGED", "Cargo did not return a restored preview.", "Refresh the page and inspect its draft state.");
        const restored = await this.checkpoints.create({
          siteId: checkpoint.siteId,
          pageId: checkpoint.pageId,
          label: `Restored ${checkpoint.label}`,
          actor,
          stateVersion: preview.stateVersion,
          page: { title: verifiedPage.page.title, content: verifiedPage.content },
          preview: currentPreview,
          restorable: true,
        });
        this.appendChanges(checkpoint.siteId, [`Restored ${checkpoint.page.title} from checkpoint.`]);
        await this.audit.record("restore_cargo_checkpoint", "succeeded", `Restored ${checkpoint.label}.`, {
          siteId: checkpoint.siteId,
          pageId: checkpoint.pageId,
          viewport: currentPreview.viewport,
          snapshotId: currentPreview.snapshotId,
          artifactIds: [currentPreview.artifactUrl],
          actor,
        });
        return this.result(`Restored ${checkpoint.label} and verified the draft.`, restored, preview.stateVersion, undefined, [currentPreview.artifactUrl]);
      } catch (error) {
        await this.audit.record("restore_cargo_checkpoint", "failed", error instanceof Error ? error.message : "Checkpoint restore failed.", {
          siteId: checkpoint.siteId,
          pageId: checkpoint.pageId,
          actor,
        });
        throw error;
      }
    });
  }

  private async createCheckpointInsideController(input: { pageId: string; viewport: "desktop" | "mobile"; label?: string }, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    const workspace = await this.cargo.getWorkspace(false, signal);
    const siteId = workspace.selectedSite?.id;
    if (!siteId) throw new BridgeError("SITE_NOT_SELECTED", "No Cargo site is selected.", "Select a Cargo site before creating a checkpoint.");
    const page = await this.cargo.getPage(input.pageId, signal);
    const preview = await this.cargo.preview({ pageId: input.pageId, viewports: [input.viewport] }, signal);
    const primary = preview.previews.find((item) => item.viewport === input.viewport) ?? preview.previews[0];
    if (!primary) throw new BridgeError("STATE_CHANGED", "Cargo did not return a checkpoint preview.", "Refresh the page and retry.");
    const unsupportedMarkup = /<(?:gallery-|media-item|video|iframe|script|style|img)\b/i.test(page.content.html ?? "");
    const restorable = typeof page.content.text === "string" && !unsupportedMarkup;
    const data = await this.checkpoints.create({
      siteId,
      pageId: input.pageId,
      label: input.label?.trim() || `${page.page.title} checkpoint`,
      actor,
      stateVersion: preview.stateVersion,
      page: { title: page.page.title, content: page.content },
      preview: primary,
      restorable,
    });
    await this.audit.record("create_cargo_checkpoint", "succeeded", `Saved ${data.label}.`, {
      siteId,
      pageId: input.pageId,
      viewport: primary.viewport,
      snapshotId: primary.snapshotId,
      artifactIds: [primary.artifactUrl],
      actor,
    });
    return this.result(`Saved ${data.label}.`, data, preview.stateVersion, restorable ? undefined : "This checkpoint can be compared but not automatically restored.", [primary.artifactUrl]);
  }

  async preparePublish(siteId: string, signal?: AbortSignal, actor: "human" | "agent" = "agent") {
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(true, signal);
      if (!workspace.selectedSite || workspace.selectedSite.id !== siteId) {
        throw new BridgeError(
          "SITE_NOT_SELECTED",
          "The requested publication target is not the selected Cargo site.",
          "Select the exact site, preview it, and prepare publication again.",
        );
      }
      const preview = await this.cargo.preview({ viewports: ["desktop", "mobile"] }, signal);
      const confirmation = this.confirmations.create({
        site: workspace.selectedSite,
        stateVersion: preview.stateVersion,
        changes: this.changesBySite.get(siteId) ?? ["Cargo reports unpublished draft changes."],
        previews: preview.previews,
      });
      await this.audit.record("prepare_cargo_publish", "succeeded", `Prepared publication review for ${workspace.selectedSite.name}.`, { siteId, actor, artifactIds: preview.previews.map((item) => item.artifactUrl) });
      const data = {
        confirmationId: confirmation.id,
        expiresAt: confirmation.expiresAt,
        site: confirmation.site,
        stateVersion: confirmation.stateVersion,
        changes: confirmation.changes,
        previews: confirmation.previews,
      };
      return this.result(
        `Publication is prepared for ${workspace.selectedSite.name}; it has not been published.`,
        data,
        confirmation.stateVersion,
        "Review the target, changes, and previews. Publish only with the confirmation ID and confirm: true.",
        preview.previews.map((item) => item.artifactUrl),
      );
    });
  }

  async publish(confirmationId: string, confirm: true, signal?: AbortSignal, actor: "human" | "agent" = "human") {
    if (confirm !== true) {
      throw new BridgeError("CONFIRMATION_REQUIRED", "Explicit publication confirmation is required.", "Call publish with confirm: true and a fresh confirmation ID.");
    }
    return this.controller(async () => {
      const workspace = await this.cargo.getWorkspace(false, signal);
      if (!workspace.selectedSite || !workspace.stateVersion) {
        throw new BridgeError("SITE_NOT_SELECTED", "No publishable Cargo site is selected.", "Select the site and prepare publication again.");
      }
      const confirmation = this.confirmations.consume(confirmationId, workspace.selectedSite.id, workspace.stateVersion);
      const siteId = workspace.selectedSite.id;
      await this.audit.record("publish_cargo_site", "started", `Publishing ${workspace.selectedSite?.name}.`, { siteId, actor });
      const data = await this.cargo.publish(confirmation.stateVersion, signal);
      if (!data.verified) {
        await this.audit.record("publish_cargo_site", "failed", "Cargo publication could not be verified.", { siteId, actor });
        throw new BridgeError("STATE_CHANGED", "Cargo publication could not be verified.", "Inspect Cargo and the live URL before retrying.");
      }
      this.changesBySite.delete(siteId);
      await this.audit.record("publish_cargo_site", "succeeded", `Published ${workspace.selectedSite?.name}.`, { siteId, actor, artifactIds: data.screenshots.map((item) => item.artifactUrl) });
      return this.result(
        `Published ${workspace.selectedSite?.name} and verified the resulting state.`,
        data,
        data.stateVersion,
        undefined,
        data.screenshots.map((item) => item.artifactUrl),
      );
    });
  }

  recentActivity(limit?: number) {
    return this.audit.recent(limit);
  }

  private appendChanges(siteId: string, changes: string[]) {
    const current = this.changesBySite.get(siteId) ?? [];
    this.changesBySite.set(siteId, [...current, ...changes].slice(-30));
  }

  private controller<T>(operation: () => Promise<T>) {
    return this.queue.run(this.controllerQueueKey, async () => {
      if (this.activeTabs.screen()) {
        throw new BridgeError("CONFIRMATION_REQUIRED", "The attached Cargo tab is read-only. Legacy browser actions are blocked.", "Use a separately approved selected-tab edit session for verified edits. Sharing a screen never authorizes editing or publishing.", 403);
      }
      return operation();
    });
  }

  private result<T>(
    summary: string,
    data: T,
    stateVersion?: string,
    recovery?: string,
    artifactUrls?: string[],
  ): ToolResult<T> {
    return {
      ok: true,
      summary,
      data,
      ...(stateVersion ? { stateVersion } : {}),
      ...(recovery ? { recovery } : {}),
      ...(artifactUrls?.length ? { artifactUrls } : {}),
    };
  }

  async close() {
    await this.cargo.close();
  }
}
