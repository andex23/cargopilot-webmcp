/// <reference path="./webmcp.d.ts" />

import { api } from "./api";
import { attachCargoContext, getAttachedEditorContext, getAttachedScreenContext, getCargoAttachState, type CargoAttachInput } from "./attach";

const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const text = (description: string) => ({ type: "string", description });

export function toolDefinitions(): WebMcpTool[] {
  const tool = (
    definition: Omit<WebMcpTool, "execute"> & {
      endpoint?: string | ((input: Record<string, unknown>) => string);
      method?: "GET" | "POST" | ((input: Record<string, unknown>) => "GET" | "POST");
      body?: (input: Record<string, unknown>) => unknown;
      run?: (input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown> | unknown;
    },
  ): WebMcpTool => ({
    name: definition.name,
    title: definition.title,
    description: definition.description,
    inputSchema: definition.inputSchema,
    annotations: definition.annotations,
    async execute(input, options) {
      const result = definition.run
        ? await definition.run(input, options.signal)
        : await (async () => {
            const endpoint = typeof definition.endpoint === "function" ? definition.endpoint(input) : definition.endpoint;
            if (!endpoint) throw new Error(`Missing endpoint for ${definition.name}.`);
            const method = typeof definition.method === "function" ? definition.method(input) : definition.method;
            return api(endpoint, { method, ...(method === "POST" ? { body: definition.body?.(input) ?? input } : {}), signal: options.signal, actor: "agent" });
          })();
      window.dispatchEvent(new CustomEvent("cargo-bridge:result", { detail: { tool: definition.name, result } }));
      return result;
    },
  });

  return [
    tool({
      name: "request_cargo_context",
      title: "Share the current Cargo tab",
      description: "After the human asks to share their Cargo tab, create a single-use read-only capture request. The browser host then captures that tab and calls attach_cargo_context. No new login, edits, or publishing.",
      inputSchema: objectSchema({confirmed:{type:"boolean",const:true,description:"True only when the human has asked to share or inspect this Cargo tab."}}, ["confirmed"]),
      annotations: {untrustedContentHint:true},
      run: async (input, signal) => {
        if (input.confirmed !== true) throw new Error("Confirm that the human asked to share the current Cargo tab.");
        return api("/api/active-tab/request", {method:"POST",body:{},signal,actor:"agent"});
      },
    }),
    tool({
      name: "get_cargo_attach_state",
      title: "Check active Cargo tab sharing",
      description: "Read the current user-approved active-tab share request and attached-context freshness. Use before attaching a Cargo tab; this never reads cookies or changes Cargo.",
      inputSchema: objectSchema({}), annotations: { readOnlyHint: true, untrustedContentHint: true },
      run: async () => {
        const local = getCargoAttachState();
        try {
          const bridge = await api<{ request?: unknown; context?: unknown }>("/api/active-tab", { actor: "agent" });
          if (bridge.data?.request || bridge.data?.context) return bridge;
        } catch {
          // A deployed companion may not have loopback permission; host-mediated attach remains available.
        }
        return { ok: true, summary: "Active Cargo tab sharing state.", data: local };
      },
    }),
    tool({
      name: "attach_cargo_context", title: "Attach active Cargo tab context",
      description: "After the human clicks Share active Cargo tab, relay a sanitized current screenshot and semantic outline from the browser-host Cargo tab. Never include cookies, tokens, storage, raw DOM, or selectors.",
      inputSchema: objectSchema({
        requestId: text("Exact live consent request ID from get_cargo_attach_state."), sourceUrl: text("Current cargo.site URL. Query and hash are discarded."), title: text("Current Cargo tab title."),
        screenKind: { type: "string", enum: ["dashboard", "site_list", "settings", "editor", "preview", "unknown"], description: "Recognized visible Cargo screen." },
        visibleText: text("Sanitized visible text from the current viewport."), headings: { type: "array", items: { type: "string" }, maxItems: 40 }, actions: { type: "array", items: { type: "string" }, maxItems: 40 }, links: { type: "array", items: { type: "string" }, maxItems: 40 },
        screenshotDataUrl: text("Current PNG, JPEG, or WebP viewport screenshot as a data URL."), capturedAt: text("ISO timestamp created with this snapshot."),
        viewport: { type: "object", properties: { width: { type: "number", minimum: 200, maximum: 5000 }, height: { type: "number", minimum: 200, maximum: 5000 } }, required: ["width", "height"], additionalProperties: false },
        siteName: text("Optional visible Cargo site name."), pageTitle: text("Optional visible Cargo page title."),
      }, ["requestId", "sourceUrl", "title", "screenKind", "visibleText", "headings", "actions", "links", "screenshotDataUrl", "capturedAt", "viewport"]),
      annotations: { untrustedContentHint: true }, run: async (input, signal) => {
        try { return attachCargoContext(input as unknown as CargoAttachInput); }
        catch (error) {
          if (!(error instanceof Error) || !/matching live share request/i.test(error.message)) throw error;
          return api("/api/active-tab/context", { method: "POST", body: {...input, source:"browser_host_attach"}, signal, actor: "agent" });
        }
      },
    }),
    tool({
      name: "get_cargopilot_status",
      title: "Check verified Cargo editor connection",
      description: "Read whether this CargoPilot companion has a live human-approved selected-tab edit session. This does not change Cargo.",
      inputSchema: objectSchema({}),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: "/api/webmcp/state",
    }),
    tool({
      name: "connect_cargo_editor",
      title: "Request verified Cargo editor pairing",
      description: "Request pairing with the signed-in Cargo editor tab. The human must approve the exact CargoPilot origin in the Chrome extension before edits are enabled.",
      inputSchema: objectSchema({}),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/webmcp/pair",
      method: "POST",
      body: () => ({}),
    }),
    tool({
      name: "replace_cargo_text",
      title: "Replace exact Cargo text",
      description: "Replace one uniquely matched exact text value in the approved signed-in Cargo editor and verify the visible result. This never publishes.",
      inputSchema: objectSchema({
        text: text("New text to place in Cargo."),
        expectedText: text("Exact existing visible text that must still match."),
        idempotencyKey: text("Stable unique key for this requested change."),
      }, ["text", "expectedText", "idempotencyKey"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/webmcp/action",
      method: "POST",
      body: ({ text, expectedText, idempotencyKey }) => ({ operation: "replace_text", text, expectedText, idempotencyKey }),
    }),
    tool({
      name: "set_cargo_backdrop",
      title: "Set Cargo backdrop",
      description: "Select one exact native Cargo Backdrop option in the approved editor and verify Cargo's selected value. This never publishes.",
      inputSchema: objectSchema({
        backdrop: text("Exact Cargo backdrop option, such as Parallax or Gradient."),
        idempotencyKey: text("Stable unique key for this requested change."),
      }, ["backdrop", "idempotencyKey"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/webmcp/action",
      method: "POST",
      body: ({ backdrop, idempotencyKey }) => ({ operation: "set_backdrop", backdrop, idempotencyKey }),
    }),
    tool({
      name: "get_cargo_workspace",
      title: "Inspect Cargo workspace",
      description: "Get Cargo connection, authentication, sites, selected site, draft state, and page tree. Use first or after the user changes Cargo manually.",
      inputSchema: objectSchema({ refresh: { type: "boolean", description: "Reload Cargo before reading state." } }),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: (input) => input.refresh === true ? "/api/workspace/refresh" : "/api/workspace",
      method: (input) => input.refresh === true ? "POST" : "GET",
    }),
    tool({
      name: "select_cargo_site",
      title: "Select Cargo site",
      description: "Select one available Cargo site as the boundary for later reads and changes. Use a site ID returned by get_cargo_workspace.",
      inputSchema: objectSchema({ siteId: text("Exact Cargo site ID from the workspace.") }, ["siteId"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/sites/select",
      method: "POST",
    }),
    tool({
      name: "get_cargo_page",
      title: "Inspect Cargo page",
      description: "Inspect one page's content, settings, and referenced assets before changing it. Use a page ID from the selected site's page tree.",
      inputSchema: objectSchema({ pageId: text("Exact Cargo page ID from the page tree.") }, ["pageId"]),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: (input) => `/api/pages/${encodeURIComponent(String(input.pageId))}`,
    }),
    tool({
      name: "apply_cargo_page",
      title: "Change Cargo page",
      description: "Create, replace text on, rename, or duplicate a page in the selected site's unpublished draft.",
      inputSchema: objectSchema(
        {
          operation: { type: "string", enum: ["create", "duplicate", "update", "rename"], description: "Verified page operation to perform." },
          pageId: text("Required for update and rename."),
          title: text("Required for create and rename."),
          content: { type: "object", description: "For update, pass replacement text.", properties: { text: { type: "string" } }, additionalProperties: false },
        },
        ["operation"],
      ),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/pages/apply",
      method: "POST",
    }),
    tool({
      name: "duplicate_cargo_page",
      title: "Use Cargo page as template",
      description: "Duplicate a current Cargo page into a new unpublished draft. Use when the human chooses an existing page as the visual starting point.",
      inputSchema: objectSchema({ pageId: text("Exact reference page ID."), title: text("Optional final title for the new draft.") }, ["pageId"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/pages/apply",
      method: "POST",
      body: ({ pageId, title }) => ({ operation: "duplicate", pageId, ...(title === undefined ? {} : { title }) }),
    }),
    tool({
      name: "list_staged_assets",
      title: "List images ready for Cargo",
      description: "List images the human has placed in the shared asset tray. Use their IDs with upload_cargo_assets.",
      inputSchema: objectSchema({}),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: "/api/assets/staged",
    }),
    tool({
      name: "upload_cargo_assets",
      title: "Upload images to Cargo",
      description: "Upload selected images from the shared asset tray into the active Cargo site's asset library. This does not publish the site.",
      inputSchema: objectSchema({
        assetIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "Exact staged asset IDs from list_staged_assets." },
      }, ["assetIds"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/assets/upload",
      method: "POST",
    }),
    tool({
      name: "compose_cargo_page",
      title: "Start Cargo portfolio draft",
      description: "Create a blank page or duplicate a chosen Cargo reference, safely apply text, upload staged images, and open the new unpublished draft for shared review.",
      inputSchema: objectSchema({
        title: text("Final title for the new Cargo draft."),
        referencePageId: text("Optional existing Cargo page to duplicate as the visual starting point."),
        text: text("Optional initial copy. Complex reference layouts are preserved for targeted canvas editing."),
        assetIds: { type: "array", items: { type: "string" }, maxItems: 20, description: "Optional staged image IDs to upload for this draft." },
      }, ["title"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/pages/compose",
      method: "POST",
    }),
    tool({
      name: "preview_cargo",
      title: "Preview Cargo draft",
      description: "Capture verified desktop and mobile screenshots of the selected Cargo draft. Use before review and before preparing publication.",
      inputSchema: objectSchema({
        pageId: text("Optional page ID to preview."),
        viewports: { type: "array", items: { type: "string", enum: ["desktop", "mobile"] }, maxItems: 2, description: "Viewports to capture." },
      }),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: "/api/preview",
      method: "POST",
    }),
    tool({
      name: "get_cargo_editor_context",
      title: "Refresh active Cargo editor context",
      description: "Return fresh read-only context for the user-attached Cargo editor tab, falling back to the optional local automation browser. This never navigates or edits.",
      inputSchema: objectSchema({}),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      run: async (_input, signal) => getAttachedEditorContext() ?? api("/api/editor/context", { signal, actor: "agent" }),
    }),
    tool({
      name: "get_cargo_screen_context",
      title: "Refresh current Cargo screen",
      description: "Return the user-attached active Cargo tab snapshot and semantic outline, falling back to the optional local automation browser. Includes short-lived freshness and never navigates or edits.",
      inputSchema: objectSchema({}),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      run: async (_input, signal) => getAttachedScreenContext() ?? api("/api/screen/context", { signal, actor: "agent" }),
    }),
    tool({
      name: "interact_cargo_canvas",
      title: "Use shared Cargo canvas",
      description: "Click, double-click, drag, scroll, type, or press a supported key in the same live Cargo content canvas the user is viewing. Use coordinates from the latest preview. Editor chrome and publication controls are blocked.",
      inputSchema: objectSchema(
        {
          pageId: text("Exact selected Cargo page ID."),
          viewport: { type: "string", enum: ["desktop", "mobile"], description: "Viewport used by the visible canvas." },
          snapshotId: text("Exact snapshot ID returned by the latest preview or canvas action."),
          action: { type: "string", enum: ["click", "double_click", "drag", "scroll", "type", "key"], description: "Canvas interaction to perform." },
          x: { type: "number", minimum: 0, description: "Horizontal coordinate in the original preview." },
          y: { type: "number", minimum: 0, description: "Vertical coordinate in the original preview." },
          toX: { type: "number", minimum: 0, description: "Drag destination x coordinate." },
          toY: { type: "number", minimum: 0, description: "Drag destination y coordinate." },
          deltaX: { type: "number", minimum: -4000, maximum: 4000, description: "Horizontal wheel distance for a scroll action." },
          deltaY: { type: "number", minimum: -4000, maximum: 4000, description: "Vertical wheel distance for a scroll action." },
          text: text("Text to insert at the active Cargo insertion point."),
          key: { type: "string", enum: ["Enter", "Backspace", "Delete", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "SelectAll"], description: "Supported key to send." },
        },
        ["pageId", "viewport", "snapshotId", "action"],
      ),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/canvas/interact",
      method: "POST",
    }),
    tool({
      name: "list_cargo_tasks",
      title: "List Cargo collaboration tasks",
      description: "List durable tasks shared by the human and agent, optionally filtered by site, page, or status.",
      inputSchema: objectSchema({
        siteId: text("Optional Cargo site ID."), pageId: text("Optional Cargo page ID."),
        status: { type: "string", enum: ["queued", "working", "review", "completed", "failed"] },
      }),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: (input) => {
        const query = new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
        return `/api/tasks${query.size ? `?${query}` : ""}`;
      },
    }),
    tool({
      name: "create_cargo_task",
      title: "Create Cargo collaboration task",
      description: "Queue a durable task, optionally anchored to an exact point on the shared canvas and a recovery checkpoint.",
      inputSchema: objectSchema({
        pageId: text("Exact Cargo page ID."), viewport: { type: "string", enum: ["desktop", "mobile"] }, instruction: text("Work to perform."), checkpointId: text("Optional recovery checkpoint ID."),
        target: { type: "object", properties: { pageId: text("Target page ID."), viewport: { type: "string", enum: ["desktop", "mobile"] }, snapshotId: text("Target snapshot ID."), x: { type: "number", minimum: 0 }, y: { type: "number", minimum: 0 }, label: text("Short target label.") }, required: ["pageId", "viewport", "snapshotId", "x", "y", "label"], additionalProperties: false },
      }, ["pageId", "viewport", "instruction"]),
      annotations: { untrustedContentHint: true }, endpoint: "/api/tasks", method: "POST",
    }),
    tool({
      name: "update_cargo_task",
      title: "Update Cargo collaboration task",
      description: "Move a shared task through working, review, completed, or failed and attach a concise result.",
      inputSchema: objectSchema({ taskId: text("Task ID."), status: { type: "string", enum: ["working", "review", "completed", "failed"] }, result: text("Optional result note.") }, ["taskId", "status"]),
      annotations: { untrustedContentHint: true },
      endpoint: (input) => `/api/tasks/${encodeURIComponent(String(input.taskId))}/status`, method: "POST",
      body: ({ status, result }) => ({ status, ...(result === undefined ? {} : { result }) }),
    }),
    tool({
      name: "list_cargo_checkpoints",
      title: "List Cargo checkpoints",
      description: "List local visual checkpoints for a site or page, including whether each can be safely restored.",
      inputSchema: objectSchema({ siteId: text("Optional Cargo site ID."), pageId: text("Optional Cargo page ID.") }),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      endpoint: (input) => {
        const query = new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
        return `/api/checkpoints${query.size ? `?${query}` : ""}`;
      },
    }),
    tool({
      name: "create_cargo_checkpoint",
      title: "Create Cargo checkpoint",
      description: "Save current page content and a visual preview before a draft change. This does not publish.",
      inputSchema: objectSchema({ pageId: text("Exact Cargo page ID."), viewport: { type: "string", enum: ["desktop", "mobile"] }, label: text("Optional checkpoint label.") }, ["pageId", "viewport"]),
      annotations: { untrustedContentHint: true }, endpoint: "/api/checkpoints", method: "POST",
    }),
    tool({
      name: "restore_cargo_checkpoint",
      title: "Restore Cargo checkpoint",
      description: "Restore a safe text-only checkpoint to the unpublished Cargo draft and verify the result. This never publishes.",
      inputSchema: objectSchema({ checkpointId: text("Exact checkpoint ID.") }, ["checkpointId"]),
      annotations: { untrustedContentHint: true },
      endpoint: (input) => `/api/checkpoints/${encodeURIComponent(String(input.checkpointId))}/restore`, method: "POST", body: () => ({}),
    }),
    tool({
      name: "prepare_cargo_publish",
      title: "Prepare Cargo publication",
      description: "Capture the exact site, draft version, pending changes, and previews for review. This does not publish. Returns a short-lived confirmation ID.",
      inputSchema: objectSchema({ siteId: text("Exact selected Cargo site ID.") }, ["siteId"]),
      annotations: { untrustedContentHint: true },
      endpoint: "/api/publish/prepare",
      method: "POST",
    }),
  ];
}

export async function registerWebMcpTools() {
  if (!document.modelContext?.registerTool) {
    return { supported: false, registered: 0, cleanup: () => undefined };
  }
  const controller = new AbortController();
  const definitions = toolDefinitions();
  for (const definition of definitions) {
    await document.modelContext.registerTool(definition, { signal: controller.signal });
  }
  return { supported: true, registered: definitions.length, cleanup: () => controller.abort() };
}
