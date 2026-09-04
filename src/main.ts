import type {
  ActivityEntry,
  CanvasInteractionInput,
  CanvasInteractionResult,
  CanvasTarget,
  CargoCheckpoint,
  CargoPage,
  CargoTask,
  PageSnapshot,
  PreviewArtifact,
  StagedAsset,
  WorkspaceSnapshot,
} from "./types";
import { api, ApiError, bridgeFetch, requiresLocalBridgePermission } from "./api";
import { getCargoAttachState, type CargoAttachState } from "./attach";
import "./style.css";
import { registerWebMcpTools } from "./webmcp";

type InspectorTab = "edit" | "history" | "tasks" | "activity" | "publish";
type Viewport = "desktop" | "mobile";

type AppState = {
  workspace?: WorkspaceSnapshot;
  activity: ActivityEntry[];
  previews: PreviewArtifact[];
  tasks: CargoTask[];
  checkpoints: CargoCheckpoint[];
  pageSnapshot?: PageSnapshot;
  stagedAssets: StagedAsset[];
  selectedStagedIds: Set<string>;
  selectedPageId?: string;
  inspectorTab: InspectorTab;
  viewport: Viewport;
  busy?: string;
  error?: string;
  recovery?: string;
  createOpen: boolean;
  webmcp: { supported: boolean; registered: number };
  confirmation?: { id: string; expiresAt: string; changes: string[]; siteName: string };
  lastActivityId?: string;
  selectedTarget?: CanvasTarget;
  compareCheckpointId?: string;
  bridgeState: "waiting" | "connecting" | "connected" | "failed";
  attach: CargoAttachState;
  contextFreshness?: {
    screenKind: string;
    capturedAt: string;
    expiresAt: string;
  };
};

const state: AppState = {
  activity: [],
  previews: [],
  tasks: [],
  checkpoints: [],
  stagedAssets: [],
  selectedStagedIds: new Set(),
  inspectorTab: "edit",
  viewport: "desktop",
  createOpen: false,
  webmcp: { supported: false, registered: 0 },
  bridgeState: requiresLocalBridgePermission ? "waiting" : "connecting",
  attach: getCargoAttachState(),
};

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Cargo Agent Bridge could not mount.");

app.innerHTML = `
  <main class="app-shell" aria-labelledby="app-title">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"><i></i><b></b></span>
        <div><strong id="app-title">Cargo / Together</strong><span>One draft, two operators</span></div>
      </div>

      <div class="document-crumb" aria-label="Current Cargo document">
        <select id="site-select" aria-label="Selected site" disabled><option>No site selected</option></select>
        <span aria-hidden="true">/</span>
        <strong id="current-page-label">Select a page</strong>
      </div>

      <div class="presence" aria-label="Workspace participants">
        <span class="presence-chip"><i class="avatar you">Y</i><span><b>You</b><small>Viewing</small></span></span>
        <span class="presence-link" aria-hidden="true"></span>
        <span class="presence-chip"><i class="avatar agent">A</i><span><b>Agent</b><small id="agent-state">Bridge ready</small></span></span>
      </div>

      <div class="top-actions">
        <span id="save-state" class="save-state"><i></i>Reading Cargo</span>
        <button id="sync" class="quiet-button" type="button">Sync</button>
      </div>
    </header>

    <section id="notice" class="notice" hidden aria-live="polite"></section>

    <section class="install-strip" aria-label="CargoPilot connection instructions">
      <div><span>ACTIVE TAB CONNECTION</span><strong id="bridge-message">Use the Cargo tab where you are already signed in.</strong></div>
      <p>Sharing is explicit and short-lived. The agent receives the visible screen—not cookies, passwords, storage, raw DOM, or selectors.</p>
      <div class="install-actions">
        <button id="connect-local" type="button">Connect local bridge</button>
        <a href="/cargopilot-chrome-extension.zip" download>Download Chrome connector ↓</a>
      </div>
    </section>

    <div class="shared-workspace">
      <aside class="page-rail" aria-label="Cargo pages">
        <div class="rail-step"><b>01</b><span><strong>Choose the source</strong><small>Blank page or Cargo reference</small></span></div>
        <div class="rail-actions">
          <button id="new-page" class="new-page-button" type="button"><span aria-hidden="true">＋</span> New page</button>
          <button id="search-toggle" class="square-button" type="button" aria-label="Search pages">⌕</button>
        </div>
        <form id="create-form" class="create-form" hidden>
          <label for="new-page-title">Page title</label>
          <input id="new-page-title" name="title" autocomplete="off" maxlength="300" placeholder="Untitled project">
          <fieldset class="page-source-choice">
            <legend>Start from</legend>
            <label><input type="radio" name="page-source" value="blank" checked><span>Blank page</span></label>
            <label><input id="reference-source" type="radio" name="page-source" value="reference"><span>Selected Cargo page</span></label>
          </fieldset>
          <div><button type="submit">Create</button><button id="cancel-create" type="button">Cancel</button></div>
        </form>
        <div id="search-wrap" class="search-wrap" hidden>
          <input id="page-search" type="search" placeholder="Find a page…" aria-label="Find a page">
        </div>
        <div class="rail-heading"><span>Pages</span><b id="page-count">0</b></div>
        <nav aria-label="Page list"><ol id="page-list" class="page-list"></ol></nav>
        <p id="page-empty" class="empty-copy">Connect Cargo and select a site to see its pages.</p>
        <div class="rail-footer">
          <span id="connection-dot" class="connection-dot"></span>
          <div><strong id="connection-label">Cargo disconnected</strong><small id="tool-status">Agent tools offline</small></div>
        </div>
      </aside>

      <section class="canvas-column" aria-label="Shared Cargo draft canvas">
        <div class="canvas-toolbar">
          <div>
            <span class="canvas-kicker"><b>02</b> Work live</span>
            <strong id="canvas-title">Choose a page</strong>
            <span id="canvas-mode" class="canvas-mode"><i></i>Live canvas</span>
          </div>
          <div class="viewport-switch" role="group" aria-label="Preview viewport">
            <button id="desktop-view" type="button" class="active" aria-pressed="true">Desktop</button>
            <button id="mobile-view" type="button" aria-pressed="false">Mobile</button>
          </div>
          <button id="capture-preview" class="icon-text-button" type="button" disabled><span aria-hidden="true">↻</span> Refresh canvas</button>
        </div>

        <div id="canvas-stage" class="canvas-stage desktop" aria-label="Interactive Cargo canvas">
          <div id="canvas-empty" class="canvas-empty">
            <span class="empty-cursor" aria-hidden="true"></span>
            <strong>This is the shared surface.</strong>
            <p>Select a Cargo page. You and the agent will inspect, revise, and review the same draft here.</p>
          </div>
          <img id="canvas-image" hidden alt="" draggable="false">
          <span id="canvas-pointer" class="canvas-pointer" hidden aria-hidden="true"></span>
          <span id="target-marker" class="target-marker" hidden><i></i><b id="target-marker-label">Selected area</b></span>
          <textarea id="canvas-keyboard" class="canvas-keyboard" aria-label="Type into the selected Cargo canvas position" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
          <div id="canvas-live-hint" class="canvas-live-hint" hidden>Swipe or scroll to move through the page. Click text, then type normally.</div>
          <div id="canvas-loading" class="canvas-loading" hidden><span></span><p>Updating the shared canvas…</p></div>
        </div>

        <section id="comparison-view" class="comparison-view" hidden aria-label="Checkpoint comparison">
          <div class="comparison-heading"><div><span>Visual compare</span><strong id="comparison-title">Before and current</strong></div><button id="close-compare" type="button">Close</button></div>
          <div class="comparison-grid">
            <figure><figcaption>Checkpoint</figcaption><img id="comparison-before" alt="Checkpoint preview"></figure>
            <figure><figcaption>Current draft</figcaption><img id="comparison-current" alt="Current Cargo draft preview"></figure>
          </div>
        </section>

        <section class="checkpoint-strip" aria-label="Recent Cargo checkpoints">
          <div class="checkpoint-strip-heading"><span>Checkpoints</span><button id="save-checkpoint" type="button" disabled>＋ Save current</button></div>
          <div id="checkpoint-cards" class="checkpoint-cards"><p>No checkpoints yet.</p></div>
        </section>

        <footer class="canvas-footer">
          <div class="focus-state"><span class="focus-ring you"></span><span class="focus-ring agent"></span><strong>You + Agent</strong><span>on the same Cargo draft</span></div>
          <div><span id="draft-state">Draft state unknown</span><code id="state-version">—</code></div>
        </footer>
      </section>

      <aside class="inspector" aria-label="Shared page inspector">
        <div class="inspector-step"><b>03</b><span><strong>Shape and review</strong><small>Everything stays in draft</small></span></div>
        <div class="inspector-tabs" role="tablist" aria-label="Inspector views">
          <button class="active" data-tab="edit" role="tab" aria-selected="true">Edit</button>
          <button data-tab="history" role="tab" aria-selected="false">History <span id="history-count">0</span></button>
          <button data-tab="tasks" role="tab" aria-selected="false">Tasks <span id="task-count">0</span></button>
          <button data-tab="activity" role="tab" aria-selected="false">Activity <span id="activity-count">0</span></button>
          <button data-tab="publish" role="tab" aria-selected="false">Publish</button>
        </div>

        <section id="edit-panel" class="inspector-panel" role="tabpanel">
          <div class="panel-intro"><span>Selected page</span><strong id="inspector-page-title">No page selected</strong></div>
          <form id="edit-form">
            <label for="page-title-input">Title</label>
            <input id="page-title-input" maxlength="300" disabled>
            <div class="field-heading"><label for="page-body-input">Text content</label><small id="body-mode">Select a page</small></div>
            <textarea id="page-body-input" rows="12" disabled placeholder="Page text"></textarea>
            <p id="edit-guidance" class="field-note">Choose a page from the left to edit its Cargo draft.</p>
            <button id="save-page" class="primary-action" type="submit" disabled>Save to Cargo draft</button>
          </form>
          <div class="assets-section" data-llm="Shared asset tray. Images here are available to the human and agent for the active Cargo draft.">
            <div class="field-heading"><strong>Shared asset tray</strong><small id="staged-asset-count">0 ready</small></div>
            <label class="asset-dropzone" for="asset-file-input">
              <input id="asset-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" multiple>
              <span>＋</span><strong>Add portfolio images</strong><small>PNG, JPEG, WebP, GIF or AVIF · 15 MB max</small>
            </label>
            <ul id="staged-asset-list" class="staged-asset-list"></ul>
            <p id="staged-asset-empty" class="empty-copy">Add images here, then ask the agent to use them in the Cargo draft.</p>
            <button id="upload-staged-assets" class="secondary-action asset-upload-action" type="button" disabled>Upload selected to Cargo</button>
            <div class="attached-assets-heading field-heading"><strong>On this page</strong><small id="asset-count">0</small></div>
            <ul id="asset-list" class="asset-list"></ul>
            <p id="asset-empty" class="empty-copy">No attached assets on this page.</p>
          </div>
        </section>

        <section id="history-panel" class="inspector-panel" role="tabpanel" hidden>
          <div class="panel-intro"><span>Recoverable history</span><strong>Visual draft checkpoints</strong></div>
          <p class="panel-copy">Compare earlier drafts with the live canvas or restore safe text-only checkpoints.</p>
          <ol id="history-list" class="history-list"></ol>
          <p id="history-empty" class="empty-copy">Save a checkpoint before you or the agent starts a change.</p>
        </section>

        <section id="tasks-panel" class="inspector-panel" role="tabpanel" hidden>
          <div class="panel-intro"><span>Agent handoff</span><strong>Work on this exact canvas</strong></div>
          <div id="target-card" class="target-card empty"><span class="target-crosshair">＋</span><div><strong>Select an area</strong><p>Click the shared canvas to anchor a task.</p></div></div>
          <form id="task-form" class="task-form">
            <label for="task-instruction">What should the agent do?</label>
            <textarea id="task-instruction" rows="4" maxlength="10000" placeholder="e.g. Tighten this headline and preserve the current type scale." disabled></textarea>
            <button id="run-task" class="primary-action" type="submit" disabled>Save checkpoint & queue task</button>
            <p>A connected agent can claim this durable task. Nothing publishes automatically.</p>
          </form>
          <div class="task-list-heading"><strong>Shared task queue</strong><span id="open-task-count">0 open</span></div>
          <ol id="task-list" class="task-list"></ol>
          <p id="task-empty" class="empty-copy">No tasks for this page yet.</p>
        </section>

        <section id="activity-panel" class="inspector-panel" role="tabpanel" hidden>
          <div class="panel-intro"><span>Shared history</span><strong>Human and agent actions</strong></div>
          <ol id="activity-list" class="activity-list"></ol>
          <p id="activity-empty" class="empty-copy">Actions made through this workspace will appear here.</p>
        </section>

        <section id="publish-panel" class="inspector-panel" role="tabpanel" hidden>
          <div class="panel-intro"><span>Guarded handoff</span><strong>Publish this Cargo draft</strong></div>
          <div class="publish-warning"><b>Nothing publishes automatically.</b><p>Review the shared canvas first. Publication is bound to this exact draft state and needs a separate confirmation.</p></div>
          <p id="publish-copy" class="publish-copy">Prepare a review after the page looks right.</p>
          <ul id="publish-changes" class="change-list"></ul>
          <button id="prepare-publish" class="secondary-action" type="button" disabled>Prepare publication review</button>
          <button id="confirm-publish" class="danger-action" type="button" hidden>Confirm and publish</button>
        </section>
      </aside>
    </div>
  </main>
`;

const element = <T extends HTMLElement>(selector: string) => {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing UI element ${selector}`);
  return found;
};

const ui = {
  notice: element<HTMLElement>("#notice"),
  siteSelect: element<HTMLSelectElement>("#site-select"),
  currentPageLabel: element<HTMLElement>("#current-page-label"),
  agentState: element<HTMLElement>("#agent-state"),
  saveState: element<HTMLElement>("#save-state"),
  sync: element<HTMLButtonElement>("#sync"),
  connectLocal: element<HTMLButtonElement>("#connect-local"),
  bridgeMessage: element<HTMLElement>("#bridge-message"),
  newPage: element<HTMLButtonElement>("#new-page"),
  createForm: element<HTMLFormElement>("#create-form"),
  newPageTitle: element<HTMLInputElement>("#new-page-title"),
  referenceSource: element<HTMLInputElement>("#reference-source"),
  cancelCreate: element<HTMLButtonElement>("#cancel-create"),
  searchToggle: element<HTMLButtonElement>("#search-toggle"),
  searchWrap: element<HTMLElement>("#search-wrap"),
  pageSearch: element<HTMLInputElement>("#page-search"),
  pageCount: element<HTMLElement>("#page-count"),
  pageList: element<HTMLOListElement>("#page-list"),
  pageEmpty: element<HTMLElement>("#page-empty"),
  connectionDot: element<HTMLElement>("#connection-dot"),
  connectionLabel: element<HTMLElement>("#connection-label"),
  toolStatus: element<HTMLElement>("#tool-status"),
  canvasTitle: element<HTMLElement>("#canvas-title"),
  canvasMode: element<HTMLElement>("#canvas-mode"),
  canvasStage: element<HTMLElement>("#canvas-stage"),
  canvasEmpty: element<HTMLElement>("#canvas-empty"),
  canvasImage: element<HTMLImageElement>("#canvas-image"),
  canvasPointer: element<HTMLElement>("#canvas-pointer"),
  targetMarker: element<HTMLElement>("#target-marker"),
  targetMarkerLabel: element<HTMLElement>("#target-marker-label"),
  canvasKeyboard: element<HTMLTextAreaElement>("#canvas-keyboard"),
  canvasLiveHint: element<HTMLElement>("#canvas-live-hint"),
  canvasLoading: element<HTMLElement>("#canvas-loading"),
  desktopView: element<HTMLButtonElement>("#desktop-view"),
  mobileView: element<HTMLButtonElement>("#mobile-view"),
  capturePreview: element<HTMLButtonElement>("#capture-preview"),
  draftState: element<HTMLElement>("#draft-state"),
  stateVersion: element<HTMLElement>("#state-version"),
  inspectorTabs: document.querySelectorAll<HTMLButtonElement>("[data-tab]"),
  editPanel: element<HTMLElement>("#edit-panel"),
  historyPanel: element<HTMLElement>("#history-panel"),
  tasksPanel: element<HTMLElement>("#tasks-panel"),
  activityPanel: element<HTMLElement>("#activity-panel"),
  publishPanel: element<HTMLElement>("#publish-panel"),
  activityCount: element<HTMLElement>("#activity-count"),
  historyCount: element<HTMLElement>("#history-count"),
  taskCount: element<HTMLElement>("#task-count"),
  inspectorPageTitle: element<HTMLElement>("#inspector-page-title"),
  editForm: element<HTMLFormElement>("#edit-form"),
  pageTitleInput: element<HTMLInputElement>("#page-title-input"),
  pageBodyInput: element<HTMLTextAreaElement>("#page-body-input"),
  bodyMode: element<HTMLElement>("#body-mode"),
  editGuidance: element<HTMLElement>("#edit-guidance"),
  savePage: element<HTMLButtonElement>("#save-page"),
  assetCount: element<HTMLElement>("#asset-count"),
  stagedAssetCount: element<HTMLElement>("#staged-asset-count"),
  assetFileInput: element<HTMLInputElement>("#asset-file-input"),
  stagedAssetList: element<HTMLUListElement>("#staged-asset-list"),
  stagedAssetEmpty: element<HTMLElement>("#staged-asset-empty"),
  uploadStagedAssets: element<HTMLButtonElement>("#upload-staged-assets"),
  assetList: element<HTMLUListElement>("#asset-list"),
  assetEmpty: element<HTMLElement>("#asset-empty"),
  activityList: element<HTMLOListElement>("#activity-list"),
  activityEmpty: element<HTMLElement>("#activity-empty"),
  comparisonView: element<HTMLElement>("#comparison-view"),
  comparisonTitle: element<HTMLElement>("#comparison-title"),
  comparisonBefore: element<HTMLImageElement>("#comparison-before"),
  comparisonCurrent: element<HTMLImageElement>("#comparison-current"),
  closeCompare: element<HTMLButtonElement>("#close-compare"),
  saveCheckpoint: element<HTMLButtonElement>("#save-checkpoint"),
  checkpointCards: element<HTMLElement>("#checkpoint-cards"),
  historyList: element<HTMLOListElement>("#history-list"),
  historyEmpty: element<HTMLElement>("#history-empty"),
  targetCard: element<HTMLElement>("#target-card"),
  taskForm: element<HTMLFormElement>("#task-form"),
  taskInstruction: element<HTMLTextAreaElement>("#task-instruction"),
  runTask: element<HTMLButtonElement>("#run-task"),
  openTaskCount: element<HTMLElement>("#open-task-count"),
  taskList: element<HTMLOListElement>("#task-list"),
  taskEmpty: element<HTMLElement>("#task-empty"),
  preparePublish: element<HTMLButtonElement>("#prepare-publish"),
  confirmPublish: element<HTMLButtonElement>("#confirm-publish"),
  publishCopy: element<HTMLElement>("#publish-copy"),
  publishChanges: element<HTMLUListElement>("#publish-changes"),
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] ?? character);
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }).format(new Date(value));
}

function isSimpleTextPage(snapshot?: PageSnapshot) {
  const html = snapshot?.content.html?.trim() ?? "";
  return html === "" || !/<(?:gallery-|media-item|video|iframe|script|style|img)\b/i.test(html);
}

function setBusy(label?: string) {
  state.busy = label;
  ui.canvasLoading.hidden = !label;
  ui.saveState.className = `save-state ${label ? "working" : ""}`;
  const shared = state.workspace?.sharedContext;
  const attached = shared ? {screenKind:shared.screenKind,freshness:Date.now()<Date.parse(shared.freshness.expiresAt)?"fresh":"stale"} : getCargoAttachState().context;
  const idle = attached?.freshness === "fresh"
    ? `Active ${attached.screenKind.replaceAll("_", " ")} attached read-only`
    : attached ? "Attached context stale — share again" : state.workspace?.authenticated ? "Synced with Cargo automation" : "Cargo context unavailable";
  ui.saveState.innerHTML = `<i></i>${escapeHtml(label ?? idle)}`;
}

function renderContextFreshness() {
  if (state.busy) return;
  const context = state.workspace?.sharedContext ? {...state.workspace.sharedContext.freshness, screenKind:state.workspace.sharedContext.screenKind} : state.contextFreshness;
  if (!context) {
    if (state.bridgeState === "failed") {
      ui.saveState.className = "save-state unavailable";
      ui.saveState.innerHTML = "<i></i>Context unavailable";
    }
    return;
  }
  const screen = context.screenKind.replaceAll("_", " ");
  if (Date.now() >= Date.parse(context.expiresAt)) {
    ui.saveState.className = "save-state stale";
    ui.saveState.innerHTML = `<i></i>${escapeHtml(screen)} context stale — refresh`;
    return;
  }
  ui.saveState.className = "save-state";
  ui.saveState.innerHTML = `<i></i>${escapeHtml(screen)} context fresh · ${escapeHtml(formatTime(context.capturedAt))}`;
}

function showError(error: unknown) {
  const apiError = error instanceof ApiError ? error : undefined;
  state.error = error instanceof Error ? error.message : "Cargo bridge operation failed.";
  state.recovery = apiError?.recovery;
  ui.notice.hidden = false;
  ui.notice.className = "notice error";
  ui.notice.textContent = [state.error, state.recovery].filter(Boolean).join(" ");
}

function showSuccess(message: string) {
  ui.notice.hidden = false;
  ui.notice.className = "notice success";
  ui.notice.textContent = message;
}

function clearNotice() {
  state.error = undefined;
  state.recovery = undefined;
  ui.notice.hidden = true;
}

function activePreview() {
  return state.previews.find((preview) => preview.viewport === state.viewport);
}

function positionTargetMarker() {
  const target = state.selectedTarget;
  const preview = activePreview();
  if (!target || !preview || target.snapshotId !== preview.snapshotId || ui.canvasImage.hidden) {
    ui.targetMarker.hidden = true;
    return;
  }
  const image = ui.canvasImage.getBoundingClientRect();
  const stage = ui.canvasStage.getBoundingClientRect();
  ui.targetMarker.style.left = `${image.left - stage.left + (target.x / preview.width) * image.width}px`;
  ui.targetMarker.style.top = `${image.top - stage.top + (target.y / preview.height) * image.height}px`;
  ui.targetMarkerLabel.textContent = target.label;
  ui.targetMarker.hidden = false;
}

function render() {
  state.attach = getCargoAttachState();
  const workspace = state.workspace;
  const shared = workspace?.sharedContext;
  const readOnly = workspace?.readOnly === true;
  const attached = shared ? { title: shared.title, screenKind: shared.screenKind, freshness: Date.now() < Date.parse(shared.freshness.expiresAt) ? "fresh" : "stale" } : state.attach.context;
  const connected = workspace?.connected === true;
  const authenticated = workspace?.authenticated === true;
  const sites = workspace?.sites ?? [];
  const selectedSiteId = workspace?.selectedSite?.id ?? "";
  const pages = workspace?.pages ?? [];
  const snapshot = state.pageSnapshot;
  const selectedPage = pages.find((page) => page.id === state.selectedPageId) ?? snapshot?.page;
  const bridgeConnected = state.bridgeState === "connected";

  ui.connectLocal.disabled = state.bridgeState === "connecting";
  ui.connectLocal.textContent = state.bridgeState === "connected"
    ? "Local MCP connected"
    : state.bridgeState === "connecting"
      ? "Connecting…"
      : state.bridgeState === "failed"
        ? "Try local MCP again"
        : "Connect local MCP";
  ui.connectLocal.classList.toggle("connected", bridgeConnected);
  ui.bridgeMessage.textContent = bridgeConnected
    ? attached ? "The agent and this canvas read the same Cargo snapshot. Ask the agent to refresh after navigating." : "Local bridge connected. Ask Codex to share your open Cargo tab, or use Share with Codex in the Chrome extension."
    : attached?.freshness === "fresh"
      ? `Active Cargo ${attached.screenKind.replaceAll("_", " ")} attached read-only.`
      : "Use the Cargo tab where you are already signed in.";

  ui.siteSelect.innerHTML = `<option value="">${sites.length ? "Select a site" : "No sites available"}</option>${sites
    .map((site) => `<option value="${escapeHtml(site.id)}" ${site.id === selectedSiteId ? "selected" : ""}>${escapeHtml(site.name)}</option>`)
    .join("")}`;
  ui.siteSelect.disabled = readOnly || !authenticated || sites.length === 0 || Boolean(state.busy);
  ui.currentPageLabel.textContent = selectedPage?.title ?? attached?.title ?? "Select a page";
  ui.agentState.textContent = bridgeConnected
    ? state.webmcp.supported ? `${state.webmcp.registered} tools live` : "Bridge connected"
    : "Waiting for local MCP";
  ui.connectionDot.className = `connection-dot ${authenticated ? "online" : connected ? "waiting" : ""}`;
  ui.connectionLabel.textContent = attached ? attached.freshness === "fresh" ? "Cargo tab shared · read-only" : "Shared Cargo context stale · refresh" : authenticated ? "Legacy controller connected" : "Cargo tab not shared";
  ui.toolStatus.textContent = bridgeConnected
    ? state.webmcp.supported ? `${state.webmcp.registered} agent tools available` : "Local bridge available"
    : "Connect the local MCP above";
  ui.sync.disabled = !bridgeConnected || Boolean(state.busy);

  const query = ui.pageSearch.value.trim().toLowerCase();
  const visiblePages = query ? pages.filter((page) => page.title.toLowerCase().includes(query)) : pages;
  ui.pageCount.textContent = String(pages.length);
  ui.pageList.innerHTML = visiblePages
    .map(
      (page) => `<li style="--depth:${Math.min(page.depth, 5)}"><button class="${page.id === state.selectedPageId ? "active" : ""}" type="button" data-page-id="${escapeHtml(page.id)}"><span class="page-symbol">${page.type === "set" ? "▱" : ""}</span><span><strong>${escapeHtml(page.title)}</strong><small>${page.type === "set" ? "Set" : "Page"}</small></span></button></li>`,
    )
    .join("");
  ui.pageEmpty.hidden = pages.length > 0;
  ui.newPage.disabled = readOnly || !workspace?.selectedSite || Boolean(state.busy);
  ui.referenceSource.disabled = !state.selectedPageId;
  const referenceLabel = ui.referenceSource.nextElementSibling;
  if (referenceLabel) referenceLabel.textContent = selectedPage ? `Use “${selectedPage.title}”` : "Select a Cargo page first";

  ui.canvasTitle.textContent = selectedPage?.title ?? shared?.title ?? "Choose a page";
  ui.canvasMode.textContent = readOnly ? attached?.freshness === "fresh" ? "Read-only snapshot" : "Stale snapshot · refresh" : state.previews.length ? "Live canvas" : "No Cargo context";
  ui.canvasStage.className = `canvas-stage ${state.viewport}`;
  ui.desktopView.className = state.viewport === "desktop" ? "active" : "";
  ui.mobileView.className = state.viewport === "mobile" ? "active" : "";
  ui.desktopView.setAttribute("aria-pressed", String(state.viewport === "desktop"));
  ui.mobileView.setAttribute("aria-pressed", String(state.viewport === "mobile"));
  const preview = activePreview();
  ui.canvasImage.hidden = !preview;
  ui.canvasEmpty.hidden = Boolean(preview) || Boolean(state.busy);
  ui.canvasLiveHint.hidden = !preview;
  ui.canvasLiveHint.textContent = readOnly ? "Read-only shared viewport. Scroll and edit in Cargo, then ask the agent to refresh the view." : "Swipe or scroll to move through the page. Click text, then type normally.";
  ui.canvasStage.classList.toggle("interactive", Boolean(preview) && !readOnly);
  ui.canvasStage.setAttribute("aria-label", readOnly ? "Read-only shared Cargo viewport" : "Interactive Cargo canvas");
  ui.canvasKeyboard.disabled = readOnly || !preview;
  if (preview) {
    ui.canvasImage.src = preview.artifactUrl;
    ui.canvasImage.alt = preview.alt;
  } else {
    ui.canvasImage.removeAttribute("src");
    ui.canvasImage.alt = "";
  }
  window.requestAnimationFrame(positionTargetMarker);
  ui.capturePreview.disabled = readOnly || !state.selectedPageId || Boolean(state.busy);
  ui.draftState.textContent = workspace?.draftState === "draft"
    ? "Unpublished Cargo draft"
    : workspace?.draftState === "clean"
      ? "Cargo reports no draft changes"
      : "Cargo draft status unavailable";
  ui.stateVersion.textContent = workspace?.stateVersion?.slice(0, 8) ?? "—";

  ui.inspectorTabs.forEach((button) => {
    const active = button.dataset.tab === state.inspectorTab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  ui.editPanel.hidden = state.inspectorTab !== "edit";
  ui.historyPanel.hidden = state.inspectorTab !== "history";
  ui.tasksPanel.hidden = state.inspectorTab !== "tasks";
  ui.activityPanel.hidden = state.inspectorTab !== "activity";
  ui.publishPanel.hidden = state.inspectorTab !== "publish";
  ui.activityCount.textContent = String(state.activity.length);
  ui.historyCount.textContent = String(state.checkpoints.length);
  ui.taskCount.textContent = String(state.tasks.filter((task) => !["completed", "failed"].includes(task.status)).length);

  ui.inspectorPageTitle.textContent = selectedPage?.title ?? "No page selected";
  const inputsFocused = document.activeElement === ui.pageTitleInput || document.activeElement === ui.pageBodyInput;
  if (!inputsFocused) {
    ui.pageTitleInput.value = snapshot?.page.title ?? "";
    ui.pageBodyInput.value = snapshot?.content.text ?? "";
  }
  const simpleText = isSimpleTextPage(snapshot);
  ui.pageTitleInput.disabled = !snapshot || Boolean(state.busy);
  ui.pageBodyInput.disabled = !snapshot || !simpleText || Boolean(state.busy);
  ui.savePage.disabled = !snapshot || Boolean(state.busy);
  ui.bodyMode.textContent = !snapshot ? "Select a page" : simpleText ? "Shared text" : "Complex Cargo layout";
  ui.editGuidance.textContent = !snapshot
    ? "Choose a page from the left to edit its Cargo draft."
    : simpleText
      ? "You and the agent edit this same Cargo page. Saving updates the unpublished draft."
      : "This page contains a visual Cargo layout. Rename it here; edit layout and media through Cargo while the shared canvas stays in sync.";

  const assets = snapshot?.assets ?? [];
  ui.stagedAssetCount.textContent = `${state.stagedAssets.length} ready`;
  ui.stagedAssetList.innerHTML = state.stagedAssets.map((asset) => `
    <li>
      <label>
        <input type="checkbox" data-staged-asset-id="${escapeHtml(asset.id)}" ${state.selectedStagedIds.has(asset.id) ? "checked" : ""}>
        <img src="${escapeHtml(asset.previewUrl)}" alt="">
        <span><strong>${escapeHtml(asset.name)}</strong><small>${Math.max(1, Math.round(asset.size / 1024))} KB</small></span>
      </label>
    </li>`).join("");
  ui.stagedAssetEmpty.hidden = state.stagedAssets.length > 0;
  ui.uploadStagedAssets.disabled = readOnly || state.selectedStagedIds.size === 0 || !workspace?.selectedSite || Boolean(state.busy);
  ui.assetCount.textContent = String(assets.length);
  ui.assetList.innerHTML = assets.slice(0, 8).map((asset) => `<li><span>${asset.kind === "video" ? "▶" : asset.kind === "image" ? "▧" : "□"}</span><strong>${escapeHtml(asset.name)}</strong></li>`).join("");
  ui.assetEmpty.hidden = assets.length > 0;

  ui.activityList.innerHTML = state.activity
    .map((entry) => {
      const actor = entry.actor === "human" ? "You" : entry.actor === "system" ? "Bridge" : "Agent";
      return `<li><span class="activity-avatar ${entry.status}">${actor.charAt(0)}</span><div><strong>${escapeHtml(entry.summary)}</strong><small>${actor} · ${formatTime(entry.at)}</small></div></li>`;
    })
    .join("");
  ui.activityEmpty.hidden = state.activity.length > 0;

  ui.saveCheckpoint.disabled = readOnly || !state.selectedPageId || !preview || Boolean(state.busy);
  ui.checkpointCards.innerHTML = state.checkpoints.length
    ? state.checkpoints.slice(0, 6).map((checkpoint) => `
      <button type="button" data-checkpoint-action="compare" data-checkpoint-id="${escapeHtml(checkpoint.id)}" class="checkpoint-card ${checkpoint.id === state.compareCheckpointId ? "active" : ""}">
        <img src="${escapeHtml(checkpoint.preview.artifactUrl)}" alt=""><span><strong>${escapeHtml(checkpoint.label)}</strong><small>${formatTime(checkpoint.createdAt)}</small></span>
      </button>`).join("")
    : "<p>No checkpoints yet.</p>";

  ui.historyList.innerHTML = state.checkpoints.map((checkpoint) => `
    <li><img src="${escapeHtml(checkpoint.preview.artifactUrl)}" alt=""><div><strong>${escapeHtml(checkpoint.label)}</strong><small>${checkpoint.actor === "human" ? "You" : "Agent"} · ${formatTime(checkpoint.createdAt)}</small><span>${checkpoint.restorable ? "Restorable" : "Compare only"}</span></div>
      <div class="row-actions"><button type="button" data-checkpoint-action="compare" data-checkpoint-id="${escapeHtml(checkpoint.id)}">Compare</button>${checkpoint.restorable ? `<button type="button" data-checkpoint-action="restore" data-checkpoint-id="${escapeHtml(checkpoint.id)}">Restore</button>` : ""}</div>
    </li>`).join("");
  ui.historyEmpty.hidden = state.checkpoints.length > 0;

  const target = state.selectedTarget;
  ui.targetCard.className = `target-card ${target ? "" : "empty"}`;
  ui.targetCard.innerHTML = target
    ? `<span class="target-crosshair active">＋</span><div><strong>${escapeHtml(target.label)}</strong><p>${Math.round(target.x)}, ${Math.round(target.y)} · ${target.viewport}</p></div><button type="button" id="clear-target" aria-label="Clear selected target">×</button>`
    : `<span class="target-crosshair">＋</span><div><strong>Select an area</strong><p>Click the shared canvas to anchor a task.</p></div>`;
  ui.taskInstruction.disabled = !target || Boolean(state.busy);
  ui.runTask.disabled = !target || !ui.taskInstruction.value.trim() || Boolean(state.busy);
  const openTasks = state.tasks.filter((task) => !["completed", "failed"].includes(task.status));
  ui.openTaskCount.textContent = `${openTasks.length} open`;
  ui.taskList.innerHTML = state.tasks.map((task) => {
    const statusLabel = task.status === "queued" ? "Queued" : task.status === "working" ? "Agent working" : task.status === "review" ? "Ready for review" : task.status === "completed" ? "Accepted" : "Failed";
    const controls = task.status === "review"
      ? `<button type="button" data-task-action="compare" data-task-id="${escapeHtml(task.id)}">Compare</button><button type="button" data-task-action="accept" data-task-id="${escapeHtml(task.id)}" class="accept">Accept</button>${task.checkpointId ? `<button type="button" data-task-action="undo" data-task-id="${escapeHtml(task.id)}">Undo</button>` : ""}`
      : task.status === "queued" ? `<span>Waiting for agent</span>` : task.status === "working" ? `<span>In progress</span>` : "";
    return `<li><div class="task-topline"><span class="task-status ${task.status}">${statusLabel}</span><small>${formatTime(task.updatedAt)}</small></div><strong>${escapeHtml(task.instruction)}</strong>${task.result ? `<p>${escapeHtml(task.result)}</p>` : ""}<div class="task-actions">${controls}</div></li>`;
  }).join("");
  ui.taskEmpty.hidden = state.tasks.length > 0;

  const compared = state.checkpoints.find((checkpoint) => checkpoint.id === state.compareCheckpointId);
  ui.comparisonView.hidden = !compared || !preview;
  if (compared && preview) {
    ui.comparisonTitle.textContent = compared.label;
    ui.comparisonBefore.src = compared.preview.artifactUrl;
    ui.comparisonCurrent.src = preview.artifactUrl;
  }

  ui.preparePublish.disabled = readOnly || !workspace?.selectedSite || Boolean(state.busy);
  if (state.confirmation) {
    ui.publishCopy.textContent = `Prepared for ${state.confirmation.siteName}. Expires ${formatTime(state.confirmation.expiresAt)}.`;
    ui.publishChanges.innerHTML = state.confirmation.changes.map((change) => `<li>${escapeHtml(change)}</li>`).join("");
    ui.confirmPublish.hidden = false;
    ui.preparePublish.textContent = "Refresh publication review";
  } else {
    ui.publishCopy.textContent = "Prepare a review after the page looks right.";
    ui.publishChanges.innerHTML = "";
    ui.confirmPublish.hidden = true;
    ui.preparePublish.textContent = "Prepare publication review";
  }

  if (!state.busy) setBusy();
}

async function refreshCollaboration(pageId = state.selectedPageId) {
  if (!pageId) {
    state.tasks = [];
    state.checkpoints = [];
    return;
  }
  const query = `?pageId=${encodeURIComponent(pageId)}`;
  const [tasks, checkpoints] = await Promise.all([
    api<CargoTask[]>(`/api/tasks${query}`),
    api<CargoCheckpoint[]>(`/api/checkpoints${query}`),
  ]);
  state.tasks = tasks.data ?? [];
  state.checkpoints = checkpoints.data ?? [];
}

async function connectLocalBridge() {
  if (state.bridgeState === "connecting" || state.bridgeState === "connected") return;
  clearNotice();
  state.bridgeState = "connecting";
  render();
  try {
    const response = await bridgeFetch("/api/health", { method: "GET" });
    if (!response.ok) throw new Error(`Local connector returned HTTP ${response.status}.`);
    const health = await response.json() as { ok?: boolean };
    if (health.ok !== true) throw new Error("Local connector health check failed.");
    state.bridgeState = "connected";
    showSuccess("Your local CargoPilot MCP is connected. Your Cargo data remains on this computer.");
    await refresh();
    const initialPage = state.workspace?.pages.find((page) => page.type === "page");
    if (initialPage) await loadPage(initialPage.id, true);
  } catch {
    state.bridgeState = "failed";
    showError(new ApiError(
      "CargoPilot could not reach the local MCP.",
      "LOCAL_BRIDGE_UNAVAILABLE",
      "Install and start the connector, click Connect again, and allow Chrome's local network prompt.",
    ));
  } finally {
    render();
  }
}

async function refresh(refreshCargo = false, quiet = false) {
  let externalMutation = false;
  let externalCanvas: ActivityEntry | undefined;
  let externalSiteSelection = false;
  if (!quiet) {
    clearNotice();
    setBusy("Syncing shared draft…");
  }
  try {
    const [workspace, activity, stagedAssets] = await Promise.all([
      refreshCargo
        ? api<WorkspaceSnapshot>("/api/workspace/refresh", { method: "POST", body: {}, actor: "human" })
        : api<WorkspaceSnapshot>("/api/workspace"),
      api<ActivityEntry[]>("/api/activity"),
      api<StagedAsset[]>("/api/assets/staged"),
    ]);
    if (!workspace.data?.sharedContext && (state.workspace?.sharedContext || !workspace.data?.connected)) {
      state.previews = [];
      state.selectedPageId = undefined;
      state.pageSnapshot = undefined;
      state.confirmation = undefined;
      state.contextFreshness = undefined;
    }
    state.workspace = workspace.data;
    if (state.workspace?.sharedContext) {
      const context = state.workspace.sharedContext;
      state.previews = [context.preview];
      state.viewport = context.preview.viewport;
      state.selectedPageId = context.page?.id;
      state.pageSnapshot = undefined;
      state.confirmation = undefined;
    }
    state.stagedAssets = stagedAssets.data ?? [];
    const availableIds = new Set(state.stagedAssets.map((asset) => asset.id));
    state.selectedStagedIds = new Set([...state.selectedStagedIds].filter((id) => availableIds.has(id)));
    const nextActivity = activity.data ?? [];
    if (quiet && state.lastActivityId && nextActivity[0]?.id !== state.lastActivityId) {
      const previousIndex = nextActivity.findIndex((entry) => entry.id === state.lastActivityId);
      const unseen = nextActivity.slice(0, previousIndex < 0 ? nextActivity.length : previousIndex);
      externalMutation = unseen.some(
        (entry) =>
          entry.status === "succeeded" &&
          ["apply_cargo_page", "interact_cargo_canvas", "upload_cargo_assets", "set_cargo_code"].includes(entry.action),
      );
      externalSiteSelection = unseen.some(
        (entry) => entry.status === "succeeded" && entry.action === "select_cargo_site",
      );
      externalCanvas = unseen.find(
        (entry) =>
          entry.status === "succeeded" &&
          (entry.action === "interact_cargo_canvas" || entry.action === "preview_cargo") &&
          Boolean(entry.pageId && entry.viewport && entry.snapshotId && entry.artifactIds?.[0]),
      );
    }
    state.activity = nextActivity;
    state.lastActivityId = nextActivity[0]?.id;
    if (state.selectedPageId) await refreshCollaboration(state.selectedPageId);
  } catch (error) {
    if (!quiet) showError(error);
  } finally {
    if (!quiet) setBusy();
    render();
  }
  if (externalSiteSelection) {
    state.selectedPageId = undefined;
    state.pageSnapshot = undefined;
    state.previews = [];
    state.confirmation = undefined;
    const firstPage = state.workspace?.pages.find((page) => page.type === "page");
    if (firstPage) await loadPage(firstPage.id, true);
    return;
  }
  if (externalCanvas?.pageId && externalCanvas.viewport && externalCanvas.snapshotId && externalCanvas.artifactIds?.[0]) {
    state.selectedPageId = externalCanvas.pageId;
    if (state.pageSnapshot?.page.id !== externalCanvas.pageId) state.pageSnapshot = undefined;
    const sharedPreview: PreviewArtifact = {
      snapshotId: externalCanvas.snapshotId,
      viewport: externalCanvas.viewport,
      width: externalCanvas.viewport === "desktop" ? 1440 : 390,
      height: externalCanvas.viewport === "desktop" ? 1000 : 844,
      artifactUrl: externalCanvas.artifactIds[0],
      alt: `${externalCanvas.actor === "human" ? "Human" : "Agent"} shared Cargo canvas update`,
    };
    state.previews = [
      ...state.previews.filter((preview) => preview.viewport !== sharedPreview.viewport),
      sharedPreview,
    ];
    render();
    try {
      const snapshot = await api<PageSnapshot>(`/api/pages/${encodeURIComponent(externalCanvas.pageId)}`);
      if (state.selectedPageId === externalCanvas.pageId && snapshot.data) state.pageSnapshot = snapshot.data;
    } catch {
      // Keep the verified shared canvas visible even if inspector hydration fails.
    }
    render();
    return;
  }
  if (externalMutation && state.selectedPageId && !state.busy) await loadPage(state.selectedPageId, true);
}

async function loadPage(pageId: string, capture = true) {
  if (state.workspace?.readOnly) { render(); return; }
  clearNotice();
  const switchingPage = state.selectedPageId !== pageId;
  state.selectedPageId = pageId;
  if (switchingPage) {
    state.pageSnapshot = undefined;
    state.previews = [];
    state.selectedTarget = undefined;
    state.compareCheckpointId = undefined;
  }
  setBusy(capture ? "Opening the shared page…" : "Reading Cargo page…");
  render();
  try {
    const snapshot = await api<PageSnapshot>(`/api/pages/${encodeURIComponent(pageId)}`);
    if (snapshot.data) {
      state.pageSnapshot = snapshot.data;
      render();
    }
    if (capture) {
      const preview = await api<{ previews: PreviewArtifact[] }>("/api/preview", {
        method: "POST",
        body: { pageId, viewports: [state.viewport] },
        actor: "human",
      });
      const incoming = preview.data?.previews ?? [];
      state.previews = [...state.previews.filter((item) => !incoming.some((next) => next.viewport === item.viewport)), ...incoming];
    }
    const activity = await api<ActivityEntry[]>("/api/activity");
    state.activity = activity.data ?? state.activity;
    state.lastActivityId = state.activity[0]?.id;
    await refreshCollaboration(pageId);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
}

let canvasQueue: Promise<void> = Promise.resolve();
let pointerStart: { x: number; y: number; sourceX: number; sourceY: number; pointerType: string; pointerId: number } | undefined;
let pendingCanvasText = "";
let textTimer: number | undefined;
let pendingCanvasScroll: { deltaX: number; deltaY: number; x: number; y: number } | undefined;
let scrollTimer: number | undefined;

function canvasPoint(event: PointerEvent | MouseEvent, clampToImage = false) {
  const preview = activePreview();
  const rect = ui.canvasImage.getBoundingClientRect();
  if (!preview || rect.width === 0 || rect.height === 0) return undefined;
  if (
    !clampToImage &&
    (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
  ) return undefined;
  const clientX = clampToImage ? Math.max(rect.left, Math.min(rect.right, event.clientX)) : event.clientX;
  const clientY = clampToImage ? Math.max(rect.top, Math.min(rect.bottom, event.clientY)) : event.clientY;
  return {
    x: Math.round(((clientX - rect.left) / rect.width) * preview.width),
    y: Math.round(((clientY - rect.top) / rect.height) * preview.height),
    localX: clientX - ui.canvasStage.getBoundingClientRect().left,
    localY: clientY - ui.canvasStage.getBoundingClientRect().top,
  };
}

function focusCanvasKeyboard(point?: { localX: number; localY: number }) {
  if (point) {
    ui.canvasPointer.style.left = `${point.localX}px`;
    ui.canvasPointer.style.top = `${point.localY}px`;
    ui.canvasPointer.hidden = false;
  }
  ui.canvasKeyboard.focus({ preventScroll: true });
}

function queueCanvasInteraction(
  interaction: Omit<CanvasInteractionInput, "pageId" | "viewport" | "snapshotId">,
) {
  if (state.workspace?.readOnly) return Promise.resolve();
  const pageId = state.selectedPageId;
  const viewport = state.viewport;
  if (!pageId || !activePreview()) return Promise.resolve();
  const task = canvasQueue.then(async () => {
    const sourcePreview = state.previews.find((preview) => preview.viewport === viewport);
    if (!sourcePreview) throw new Error("The shared canvas snapshot changed. Refresh the page and try again.");
    ui.canvasStage.classList.add("interacting");
    ui.saveState.className = "save-state working";
    ui.saveState.innerHTML = "<i></i>Working in Cargo canvas";
    try {
      const result = await api<CanvasInteractionResult>("/api/canvas/interact", {
        method: "POST",
        body: { pageId, viewport, snapshotId: sourcePreview.snapshotId, actor: "human", ...interaction },
      });
      if (result.data) {
        state.previews = [
          ...state.previews.filter((preview) => preview.viewport !== result.data?.preview.viewport),
          result.data.preview,
        ];
        if (state.workspace) state.workspace.stateVersion = result.data.stateVersion;
      }
      const activity = await api<ActivityEntry[]>("/api/activity");
      state.activity = activity.data ?? state.activity;
      state.lastActivityId = state.activity[0]?.id;
      render();
    } catch (error) {
      showError(error);
    } finally {
      ui.canvasStage.classList.remove("interacting");
      if (!state.busy) setBusy();
    }
  });
  canvasQueue = task.catch(() => undefined);
  return task;
}

function flushCanvasText() {
  if (textTimer !== undefined) window.clearTimeout(textTimer);
  textTimer = undefined;
  const text = pendingCanvasText;
  pendingCanvasText = "";
  if (text) void queueCanvasInteraction({ action: "type", text });
}

ui.canvasStage.addEventListener("pointerdown", (event) => {
  const point = canvasPoint(event);
  if (!point || state.busy || (event.pointerType === "mouse" && event.button !== 0)) return;
  pointerStart = {
    x: event.clientX,
    y: event.clientY,
    sourceX: point.x,
    sourceY: point.y,
    pointerType: event.pointerType,
    pointerId: event.pointerId,
  };
  try {
    ui.canvasStage.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture can be unavailable for synthetic events, but real input can continue.
  }
  event.preventDefault();
});

ui.canvasStage.addEventListener("pointermove", (event) => {
  if (pointerStart?.pointerId === event.pointerId && pointerStart.pointerType === "touch") event.preventDefault();
});

ui.canvasStage.addEventListener("wheel", (event) => {
  const point = canvasPoint(event);
  if (!point || state.busy) return;
  event.preventDefault();
  pendingCanvasScroll = {
    x: point.x,
    y: point.y,
    deltaX: Math.max(-4000, Math.min(4000, (pendingCanvasScroll?.deltaX ?? 0) + event.deltaX)),
    deltaY: Math.max(-4000, Math.min(4000, (pendingCanvasScroll?.deltaY ?? 0) + event.deltaY)),
  };
  if (scrollTimer !== undefined) window.clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => {
    const scroll = pendingCanvasScroll;
    pendingCanvasScroll = undefined;
    scrollTimer = undefined;
    if (scroll) void queueCanvasInteraction({ action: "scroll", ...scroll });
  }, 90);
}, { passive: false });

ui.canvasStage.addEventListener("pointerup", (event) => {
  const start = pointerStart;
  if (!start || start.pointerId !== event.pointerId) return;
  const point = canvasPoint(event, true);
  pointerStart = undefined;
  if (ui.canvasStage.hasPointerCapture(event.pointerId)) ui.canvasStage.releasePointerCapture(event.pointerId);
  if (!point || state.busy) return;
  const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
  const touchScroll = start.pointerType === "touch" && distance > 8 && Math.abs(point.y - start.sourceY) > Math.abs(point.x - start.sourceX);
  if (touchScroll) {
    event.preventDefault();
    void queueCanvasInteraction({
      action: "scroll",
      x: start.sourceX,
      y: start.sourceY,
      deltaX: start.sourceX - point.x,
      deltaY: start.sourceY - point.y,
    });
    return;
  }
  const interaction = distance > 8
    ? queueCanvasInteraction({ action: "drag", x: start.sourceX, y: start.sourceY, toX: point.x, toY: point.y })
    : queueCanvasInteraction({ action: "click", x: point.x, y: point.y });
  if (distance <= 8) {
    // Reserve the controller queue before keyboard focus can produce input.
    // This guarantees rapid click-then-type targets the new Cargo focus lease.
    focusCanvasKeyboard(point);
  }
  void interaction.then(() => {
    const preview = activePreview();
    const pageId = state.selectedPageId;
    if (!preview || !pageId) return;
    state.selectedTarget = { pageId, viewport: state.viewport, snapshotId: preview.snapshotId, x: point.x, y: point.y, label: distance > 8 ? "Dragged area" : "Selected area" };
    state.inspectorTab = "tasks";
    render();
  });
});

ui.canvasStage.addEventListener("pointercancel", (event) => {
  if (pointerStart?.pointerId !== event.pointerId) return;
  pointerStart = undefined;
  if (ui.canvasStage.hasPointerCapture(event.pointerId)) ui.canvasStage.releasePointerCapture(event.pointerId);
});

ui.canvasKeyboard.addEventListener("input", () => {
  pendingCanvasText += ui.canvasKeyboard.value;
  ui.canvasKeyboard.value = "";
  if (textTimer !== undefined) window.clearTimeout(textTimer);
  textTimer = window.setTimeout(flushCanvasText, 160);
});

ui.canvasKeyboard.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    flushCanvasText();
    void queueCanvasInteraction({ action: "key", key: "SelectAll" });
    return;
  }
  const supported = ["Enter", "Backspace", "Delete", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
  if (!supported.includes(event.key as (typeof supported)[number])) return;
  event.preventDefault();
  flushCanvasText();
  void queueCanvasInteraction({ action: "key", key: event.key as (typeof supported)[number] });
});

ui.connectLocal.addEventListener("click", () => void connectLocalBridge());

ui.sync.addEventListener("click", async () => {
  await refresh(true);
  if (state.selectedPageId) await loadPage(state.selectedPageId, true);
});

ui.siteSelect.addEventListener("change", async () => {
  if (!ui.siteSelect.value) return;
  clearNotice();
  setBusy("Opening Cargo site…");
  try {
    const result = await api<{ pages: CargoPage[] }>("/api/sites/select", { method: "POST", body: { siteId: ui.siteSelect.value }, actor: "human" });
    state.selectedPageId = undefined;
    state.pageSnapshot = undefined;
    state.previews = [];
    state.confirmation = undefined;
    await refresh();
    const firstPage = result.data?.pages.find((page) => page.type === "page");
    if (firstPage) await loadPage(firstPage.id, true);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

ui.pageList.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-page-id]");
  if (button?.dataset.pageId) void loadPage(button.dataset.pageId, true);
});

ui.newPage.addEventListener("click", () => {
  state.createOpen = true;
  ui.createForm.hidden = false;
  ui.newPageTitle.value = "";
  ui.newPageTitle.focus();
});

ui.cancelCreate.addEventListener("click", () => {
  state.createOpen = false;
  ui.createForm.hidden = true;
});

ui.createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = ui.newPageTitle.value.trim();
  if (!title) return;
  clearNotice();
  setBusy("Creating Cargo page…");
  try {
    const source = new FormData(ui.createForm).get("page-source");
    const useReference = source === "reference" && Boolean(state.selectedPageId);
    const result = await api<{ page?: CargoPage }>("/api/pages/apply", {
      method: "POST",
      body: useReference
        ? { operation: "duplicate", pageId: state.selectedPageId, title }
        : { operation: "create", title },
      actor: "human",
    });
    state.createOpen = false;
    ui.createForm.hidden = true;
    await refresh();
    if (result.data?.page?.id) await loadPage(result.data.page.id, true);
    showSuccess(useReference ? `Created “${title}” from the selected Cargo page.` : `Created “${title}” in the Cargo draft.`);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

ui.searchToggle.addEventListener("click", () => {
  ui.searchWrap.hidden = !ui.searchWrap.hidden;
  if (!ui.searchWrap.hidden) ui.pageSearch.focus();
});
ui.pageSearch.addEventListener("input", render);

ui.assetFileInput.addEventListener("change", async () => {
  const files = [...(ui.assetFileInput.files ?? [])];
  if (files.length === 0) return;
  clearNotice();
  setBusy(`Staging ${files.length} image${files.length === 1 ? "" : "s"}…`);
  render();
  try {
    for (const file of files) {
      const response = await bridgeFetch(`/api/assets/stage?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": file.type, "X-Cargo-Actor": "human" },
        body: file,
      });
      const result = await response.json() as { ok: boolean; summary: string; recovery?: string; data?: StagedAsset };
      if (!response.ok || !result.ok || !result.data) throw new ApiError(result.summary, undefined, result.recovery);
      state.stagedAssets = [result.data, ...state.stagedAssets.filter((asset) => asset.id !== result.data?.id)];
      state.selectedStagedIds.add(result.data.id);
    }
    ui.assetFileInput.value = "";
    showSuccess(`${files.length} image${files.length === 1 ? " is" : "s are"} ready for you and the agent.`);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

ui.stagedAssetList.addEventListener("change", (event) => {
  const input = (event.target as HTMLElement).closest<HTMLInputElement>("input[data-staged-asset-id]");
  const id = input?.dataset.stagedAssetId;
  if (!input || !id) return;
  if (input.checked) state.selectedStagedIds.add(id);
  else state.selectedStagedIds.delete(id);
  render();
});

ui.uploadStagedAssets.addEventListener("click", async () => {
  const assetIds = [...state.selectedStagedIds];
  if (assetIds.length === 0) return;
  clearNotice();
  setBusy(`Uploading ${assetIds.length} image${assetIds.length === 1 ? "" : "s"} to Cargo…`);
  render();
  try {
    const result = await api<{ assets: Array<{ name: string }> }>("/api/assets/upload", {
      method: "POST",
      body: { assetIds },
      actor: "human",
    });
    showSuccess(result.summary);
    await refresh(false, true);
    if (state.selectedPageId) await loadPage(state.selectedPageId, true);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

function chooseViewport(viewport: "desktop" | "mobile") {
  state.viewport = viewport;
  render();
  if (!activePreview() && state.selectedPageId) void loadPage(state.selectedPageId, true);
}

ui.desktopView.addEventListener("click", () => chooseViewport("desktop"));
ui.mobileView.addEventListener("click", () => chooseViewport("mobile"));
ui.capturePreview.addEventListener("click", () => state.selectedPageId && void loadPage(state.selectedPageId, true));

ui.inspectorTabs.forEach((button) => {
  button.addEventListener("click", () => {
    state.inspectorTab = button.dataset.tab as InspectorTab;
    render();
  });
});

ui.taskInstruction.addEventListener("input", () => {
  ui.runTask.disabled = !state.selectedTarget || !ui.taskInstruction.value.trim() || Boolean(state.busy);
});

ui.targetCard.addEventListener("click", (event) => {
  if (!(event.target as HTMLElement).closest("#clear-target")) return;
  state.selectedTarget = undefined;
  render();
});

async function saveCheckpoint(label?: string) {
  const pageId = state.selectedPageId;
  if (!pageId) throw new Error("Select a Cargo page before saving a checkpoint.");
  const result = await api<CargoCheckpoint>("/api/checkpoints", {
    method: "POST",
    body: { pageId, viewport: state.viewport, ...(label ? { label } : {}) },
    actor: "human",
  });
  await refreshCollaboration(pageId);
  return result.data;
}

ui.saveCheckpoint.addEventListener("click", async () => {
  clearNotice();
  setBusy("Saving visual checkpoint…");
  try {
    const checkpoint = await saveCheckpoint();
    showSuccess(checkpoint ? `Saved “${checkpoint.label}”.` : "Saved the current Cargo draft checkpoint.");
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

ui.taskForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const target = state.selectedTarget;
  const instruction = ui.taskInstruction.value.trim();
  if (!target || !instruction) return;
  clearNotice();
  setBusy("Saving checkpoint and queuing task…");
  try {
    const checkpoint = await saveCheckpoint(`Before: ${instruction.slice(0, 72)}`);
    if (!checkpoint) throw new Error("Cargo did not return the recovery checkpoint.");
    await api<CargoTask>("/api/tasks", {
      method: "POST",
      body: { pageId: target.pageId, viewport: target.viewport, instruction, target, checkpointId: checkpoint.id },
      actor: "human",
    });
    ui.taskInstruction.value = "";
    await refreshCollaboration(target.pageId);
    showSuccess("Task queued with a visual target and recovery checkpoint. A connected agent can claim it.");
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

function compareCheckpoint(checkpointId?: string) {
  if (!checkpointId) return;
  state.compareCheckpointId = checkpointId;
  render();
  ui.comparisonView.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function restoreCheckpoint(checkpointId: string, taskId?: string) {
  const checkpoint = state.checkpoints.find((item) => item.id === checkpointId);
  if (!checkpoint) return;
  const approved = window.confirm(`Restore “${checkpoint.label}” to the unpublished Cargo draft?`);
  if (!approved) return;
  clearNotice();
  setBusy("Restoring and verifying checkpoint…");
  try {
    const restored = await api<CargoCheckpoint>(`/api/checkpoints/${encodeURIComponent(checkpointId)}/restore`, { method: "POST", body: {}, actor: "human" });
    if (taskId) {
      await api(`/api/tasks/${encodeURIComponent(taskId)}/status`, { method: "POST", body: { status: "failed", result: `Undone by restoring ${checkpoint.label}.` }, actor: "human" });
    }
    if (restored.data) {
      state.previews = [...state.previews.filter((item) => item.viewport !== restored.data?.preview.viewport), restored.data.preview];
      state.viewport = restored.data.preview.viewport;
    }
    await refresh(false, true);
    if (state.selectedPageId) await loadPage(state.selectedPageId, false);
    state.compareCheckpointId = undefined;
    showSuccess(`Restored “${checkpoint.label}” and verified the Cargo draft. Nothing was published.`);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
}

function checkpointAction(event: Event) {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-checkpoint-action]");
  if (!button?.dataset.checkpointId) return;
  if (button.dataset.checkpointAction === "compare") compareCheckpoint(button.dataset.checkpointId);
  if (button.dataset.checkpointAction === "restore") void restoreCheckpoint(button.dataset.checkpointId);
}

ui.checkpointCards.addEventListener("click", checkpointAction);
ui.historyList.addEventListener("click", checkpointAction);
ui.closeCompare.addEventListener("click", () => {
  state.compareCheckpointId = undefined;
  render();
});

ui.taskList.addEventListener("click", async (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-task-action]");
  const task = state.tasks.find((item) => item.id === button?.dataset.taskId);
  if (!button || !task) return;
  if (button.dataset.taskAction === "compare") {
    compareCheckpoint(task.checkpointId);
    return;
  }
  if (button.dataset.taskAction === "undo" && task.checkpointId) {
    await restoreCheckpoint(task.checkpointId, task.id);
    return;
  }
  if (button.dataset.taskAction === "accept") {
    clearNotice();
    setBusy("Accepting agent work…");
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}/status`, { method: "POST", body: { status: "completed", result: task.result ?? "Accepted by the human." }, actor: "human" });
      await refreshCollaboration(task.pageId);
      showSuccess("Agent work accepted in the shared draft. Nothing was published.");
    } catch (error) {
      showError(error);
    } finally {
      setBusy();
      render();
    }
  }
});

ui.editForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const snapshot = state.pageSnapshot;
  if (!snapshot) return;
  const title = ui.pageTitleInput.value.trim();
  const body = ui.pageBodyInput.value;
  const titleChanged = title && title !== snapshot.page.title;
  const bodyChanged = !ui.pageBodyInput.disabled && body !== (snapshot.content.text ?? "");
  if (!titleChanged && !bodyChanged) {
    showSuccess("This Cargo draft already matches the inspector.");
    return;
  }
  clearNotice();
  setBusy("Saving to Cargo draft…");
  try {
    if (titleChanged) {
      await api("/api/pages/apply", { method: "POST", body: { operation: "rename", pageId: snapshot.page.id, title }, actor: "human" });
    }
    if (bodyChanged) {
      await api("/api/pages/apply", { method: "POST", body: { operation: "update", pageId: snapshot.page.id, content: { text: body } }, actor: "human" });
    }
    await refresh();
    await loadPage(snapshot.page.id, true);
    showSuccess("Saved and verified in the Cargo draft. Nothing was published.");
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

ui.preparePublish.addEventListener("click", async () => {
  const site = state.workspace?.selectedSite;
  if (!site) return;
  clearNotice();
  setBusy("Preparing publication review…");
  try {
    const result = await api<{
      confirmationId: string;
      expiresAt: string;
      site: { name: string };
      changes: string[];
      previews: PreviewArtifact[];
    }>("/api/publish/prepare", { method: "POST", body: { siteId: site.id }, actor: "human" });
    if (result.data) {
      state.confirmation = {
        id: result.data.confirmationId,
        expiresAt: result.data.expiresAt,
        changes: result.data.changes,
        siteName: result.data.site.name,
      };
      state.previews = result.data.previews;
    }
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

ui.confirmPublish.addEventListener("click", async () => {
  if (!state.confirmation) return;
  const approved = window.confirm(
    `Publish ${state.confirmation.siteName} now? This will make the prepared Cargo draft live.`,
  );
  if (!approved) return;
  clearNotice();
  setBusy("Publishing Cargo site…");
  try {
    await api("/api/publish/commit", {
      method: "POST",
      body: { confirmationId: state.confirmation.id, confirm: true },
      humanApproval: true,
      actor: "human",
    });
    state.confirmation = undefined;
    showSuccess("Published and verified in Cargo.");
    await refresh(true);
  } catch (error) {
    showError(error);
  } finally {
    setBusy();
    render();
  }
});

window.addEventListener("cargo-bridge:result", async (event) => {
  const detail = (event as CustomEvent).detail as {
    tool?: string;
    result?: { data?: { page?: CargoPage; pageId?: string; preview?: PreviewArtifact; previews?: PreviewArtifact[]; refreshStatus?: string; refreshedAt?: string; screenKind?: string; freshness?: { status?: string; capturedAt?: string; expiresAt?: string } } };
  };
  if (detail.result?.data?.previews) state.previews = detail.result.data.previews;
  if (detail.result?.data?.preview) {
    const preview = detail.result.data.preview;
    state.previews = [...state.previews.filter((item) => item.viewport !== preview.viewport), preview];
    state.viewport = preview.viewport;
    if (detail.result.data.pageId) state.selectedPageId = detail.result.data.pageId;
    render();
  }
  if (detail.tool === "attach_cargo_context") {
    state.attach = getCargoAttachState();
    const capturedAt = detail.result?.data?.freshness?.capturedAt;
    const expiresAt = detail.result?.data?.freshness?.expiresAt;
    const screenKind = detail.result?.data?.screenKind ?? "screen";
    if (capturedAt && expiresAt) {
      state.contextFreshness = { screenKind, capturedAt, expiresAt };
    }
    showSuccess("The agent attached fresh read-only context from your active Cargo tab. No second Cargo login was used.");
    render();
    renderContextFreshness();
    return;
  }
  if (
    detail.tool === "get_cargo_editor_context" &&
    detail.result?.data?.refreshStatus === "fresh" &&
    detail.result.data.refreshedAt
  ) {
    const capturedAt = detail.result.data.refreshedAt;
    state.contextFreshness = {
      screenKind: "editor",
      capturedAt,
      expiresAt: new Date(Date.parse(capturedAt) + 15_000).toISOString(),
    };
    renderContextFreshness();
    showSuccess("The agent received a fresh read-only snapshot of the active Cargo page.");
  }
  if (
    detail.tool === "get_cargo_screen_context" &&
    detail.result?.data?.freshness?.status === "fresh" &&
    detail.result.data.freshness.capturedAt &&
    detail.result.data.freshness.expiresAt
  ) {
    const screen = detail.result.data.screenKind?.replaceAll("_", " ") ?? "screen";
    state.contextFreshness = {
      screenKind: detail.result.data.screenKind ?? "screen",
      capturedAt: detail.result.data.freshness.capturedAt,
      expiresAt: detail.result.data.freshness.expiresAt,
    };
    renderContextFreshness();
    showSuccess(`The agent received fresh read-only context for the current Cargo ${screen}.`);
  }
  await refresh(false, true);
  if (["interact_cargo_canvas", "preview_cargo", "get_cargo_editor_context", "get_cargo_screen_context"].includes(detail.tool ?? "")) return;
  if (["list_cargo_tasks", "create_cargo_task", "update_cargo_task", "list_cargo_checkpoints", "create_cargo_checkpoint"].includes(detail.tool ?? "")) {
    await refreshCollaboration();
    render();
    return;
  }
  const pageId = detail.result?.data?.page?.id ?? state.selectedPageId;
  if (pageId) await loadPage(pageId, true);
});

ui.canvasImage.addEventListener("load", positionTargetMarker);
window.addEventListener("resize", positionTargetMarker);

const registration = await registerWebMcpTools().catch((error) => {
  showError(error);
  return { supported: false, registered: 0, cleanup: () => undefined };
});
state.webmcp = registration;
window.addEventListener("pagehide", registration.cleanup, { once: true });

render();
if (!requiresLocalBridgePermission) {
  state.bridgeState = "waiting";
  await connectLocalBridge();
}

window.setInterval(() => {
  state.attach = getCargoAttachState();
  renderContextFreshness();
  if (state.bridgeState === "connected" && !state.busy && !document.hidden) void refresh(false, true);
}, 5_000);
