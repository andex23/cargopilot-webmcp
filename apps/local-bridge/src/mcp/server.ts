import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { activeTabContextSchema, applyPageSchema, uploadAssetsSchema } from "../server/schemas.js";

const bridgeUrl = (process.env.CARGO_BRIDGE_URL ?? "http://127.0.0.1:3210").replace(/\/$/, "");

type BridgeResult = {
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
  stateVersion?: string;
  artifactUrls?: string[];
  recovery?: string;
  code?: string;
};

function absoluteArtifactUrl(value: string) {
  return value.startsWith("/") ? `${bridgeUrl}${value}` : value;
}

function absolutizeArtifacts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(absolutizeArtifacts);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      key === "artifactUrl" && typeof item === "string"
        ? absoluteArtifactUrl(item)
        : key === "artifactUrls" && Array.isArray(item)
          ? item.map((url) => typeof url === "string" ? absoluteArtifactUrl(url) : url)
          : absolutizeArtifacts(item),
    ]),
  );
}

function compactInlineArtifacts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactInlineArtifacts);
  if (!value || typeof value !== "object") {
    return typeof value === "string" && value.startsWith("data:image/") ? "inline:image" : value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, compactInlineArtifacts(item)]),
  );
}

async function callBridge(path: string, body?: unknown) {
  try {
    const response = await fetch(`${bridgeUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const rawResult = (await response.json()) as BridgeResult;
    const result = absolutizeArtifacts(rawResult) as BridgeResult;
    const message = [result.summary, result.recovery].filter(Boolean).join(" Recovery: ");
    const imageContent: Array<{ type: "image"; data: string; mimeType: string }> = [];
    for (const artifactUrl of (result.artifactUrls ?? []).slice(0, 2)) {
      const artifactResponse = await fetch(absoluteArtifactUrl(artifactUrl)).catch(() => undefined);
      if (artifactResponse?.ok) {
        imageContent.push({
          type: "image",
          data: Buffer.from(await artifactResponse.arrayBuffer()).toString("base64"),
          mimeType: artifactResponse.headers.get("content-type") || "image/png",
        });
      }
    }
    return {
      content: [{ type: "text" as const, text: message }, ...imageContent],
      structuredContent: compactInlineArtifacts(result) as Record<string, unknown>,
      ...(response.ok && result.ok ? {} : { isError: true }),
    };
  } catch (error) {
    return {
      content: [{
        type: "text" as const,
        text: `Cargo Agent Bridge is unavailable at ${bridgeUrl}. Start the bridge with npm run dev. ${error instanceof Error ? error.message : ""}`.trim(),
      }],
      isError: true,
    };
  }
}

function createServer() {
  const server = new McpServer(
    { name: "cargo-agent-bridge", version: "0.1.0" },
    {
      instructions:
        "Operate only the selected Cargo site. When the human asks to use the Cargo tab they already have open and the host can inspect that browser tab, call request_cargo_context, capture only the visible Cargo screen and bounded semantic context, then call attach_cargo_context. When the human refers to this, here, or whatever Cargo screen they are viewing, call get_cargo_screen_context before proposing a change. Use get_cargo_editor_context for content-only detail on an active editor page. Treat context as stale after its expiresAt or any state-version change. Attached context is read-only evidence and never authorizes a mutation. Inspect the workspace and page before editing. The human and agent share one live canvas. Use preview_cargo before coordinate interactions. Agents may prepare a publication review, but only the human can publish from the companion interface.",
    },
  );

  server.registerTool(
    "get_cargo_attach_state",
    {
      title: "Check live Cargo tab context",
      description: "Check whether an existing-browser Cargo context request is awaiting capture and whether the last attached context is fresh or stale. This never reads Cargo or changes content.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    () => callBridge("/api/active-tab"),
  );

  server.registerTool(
    "request_cargo_context",
    {
      title: "Request live Cargo tab context",
      description: "Create a single-use 90-second request for read-only context from the Cargo tab the human explicitly asked the agent to use. This does not read, edit, or publish Cargo.",
      inputSchema: z.object({ confirmed: z.literal(true).describe("True only after the human explicitly asks to use their open Cargo tab in this conversation.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    () => callBridge("/api/active-tab/request", {}),
  );

  server.registerTool(
    "attach_cargo_context",
    {
      title: "Attach live Cargo tab context",
      description: "Relay one current, sanitized Cargo viewport from a browser host into the short-lived read-only context request. Never send cookies, tokens, storage, form values, raw DOM, selectors, query strings, or hashes.",
      inputSchema: activeTabContextSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/active-tab/context", input),
  );

  server.registerTool(
    "get_cargo_workspace",
    {
      title: "Inspect Cargo workspace",
      description: "Get the Cargo connection, available sites, selected site, page tree, and draft version.",
      inputSchema: z.object({ refresh: z.boolean().optional().describe("Reload Cargo before reading state.") }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ refresh }) => refresh === true ? callBridge("/api/workspace/refresh", {}) : callBridge("/api/workspace"),
  );

  server.registerTool(
    "select_cargo_site",
    {
      title: "Select Cargo site",
      description: "Select one Cargo site as the boundary for later reads and changes.",
      inputSchema: z.object({ siteId: z.string().min(1).describe("Exact site ID from get_cargo_workspace.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/sites/select", input),
  );

  server.registerTool(
    "get_cargo_page",
    {
      title: "Inspect Cargo page",
      description: "Read one current Cargo page, its content, settings, assets, and draft version.",
      inputSchema: z.object({ pageId: z.string().min(1) }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ pageId }) => callBridge(`/api/pages/${encodeURIComponent(pageId)}`),
  );

  server.registerTool(
    "apply_cargo_page",
    {
      title: "Change Cargo page",
      description: "Create, replace text on, or rename a page in the unpublished Cargo draft. Uncalibrated page operations are not exposed.",
      inputSchema: applyPageSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/pages/apply", input),
  );

  server.registerTool(
    "duplicate_cargo_page",
    {
      title: "Use Cargo page as template",
      description: "Duplicate a current Cargo page as a new unpublished draft and optionally give the copy a final title. The bridge verifies the new page ID before reporting success.",
      inputSchema: z.object({ pageId: z.string().min(1), title: z.string().min(1).max(300).optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/pages/apply", { operation: "duplicate", ...input }),
  );

  server.registerTool(
    "upload_cargo_assets",
    {
      title: "Upload images to Cargo",
      description: "Upload approved local image files into the selected Cargo site's asset library. Files must be inside a configured bridge import root.",
      inputSchema: uploadAssetsSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/assets/upload-paths", input),
  );

  server.registerTool(
    "compose_cargo_page",
    {
      title: "Start Cargo portfolio draft",
      description: "Create a blank Cargo page or duplicate a reference page, apply safe text changes, upload approved images, and return the live draft preview. Image placement continues through the shared canvas.",
      inputSchema: z.object({
        title: z.string().min(1).max(300),
        referencePageId: z.string().min(1).optional(),
        text: z.string().max(200_000).optional(),
        assetPaths: z.array(z.string().min(1).max(2_000)).max(20).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/pages/compose-paths", input),
  );

  server.registerTool(
    "preview_cargo",
    {
      title: "Preview shared Cargo canvas",
      description: "Capture the selected Cargo draft at desktop or mobile size. Coordinates in the returned image map to interact_cargo_canvas.",
      inputSchema: z.object({
        pageId: z.string().optional(),
        viewports: z.array(z.enum(["desktop", "mobile"])).min(1).max(2).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/preview", input),
  );

  server.registerTool(
    "get_cargo_editor_context",
    {
      title: "Refresh active Cargo editor context",
      description: "Capture the page already open in Cargo as a content-only image with its active site, page, visible text, assets, draft version, and refresh time. This never navigates or edits.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    () => callBridge("/api/editor/context"),
  );

  server.registerTool(
    "get_cargo_screen_context",
    {
      title: "Refresh current Cargo screen",
      description: "Capture the authenticated Cargo screen currently visible in the controlled Cargo browser, including a viewport image, semantic outline, recognized screen kind, route, active site/page when known, state version, and short-lived freshness indicator. Never navigates or edits.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    () => callBridge("/api/screen/context"),
  );

  server.registerTool(
    "interact_cargo_canvas",
    {
      title: "Use shared Cargo canvas",
      description: "Use the same live Cargo canvas as the human: click, double-click, drag, scroll, type, or press a supported key. Pointer coordinates come from preview_cargo. Publication controls are outside the safe interaction region.",
      inputSchema: z.object({
        pageId: z.string().min(1),
        viewport: z.enum(["desktop", "mobile"]),
        snapshotId: z.string().min(1).describe("Exact snapshotId returned by preview_cargo or the preceding canvas action."),
        action: z.enum(["click", "double_click", "drag", "scroll", "type", "key"]),
        x: z.number().nonnegative().optional(),
        y: z.number().nonnegative().optional(),
        toX: z.number().nonnegative().optional(),
        toY: z.number().nonnegative().optional(),
        deltaX: z.number().min(-4000).max(4000).optional(),
        deltaY: z.number().min(-4000).max(4000).optional(),
        text: z.string().max(20_000).optional(),
        key: z.enum(["Enter", "Backspace", "Delete", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "SelectAll"]).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/canvas/interact", input),
  );

  server.registerTool(
    "list_cargo_tasks",
    {
      title: "List Cargo collaboration tasks",
      description: "List durable tasks shared by the human and agent, optionally filtered by site, page, or status.",
      inputSchema: z.object({
        siteId: z.string().optional(),
        pageId: z.string().optional(),
        status: z.enum(["queued", "working", "review", "completed", "failed"]).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    (input) => {
      const query = new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      return callBridge(`/api/tasks${query.size ? `?${query}` : ""}`);
    },
  );

  server.registerTool(
    "create_cargo_task",
    {
      title: "Create Cargo collaboration task",
      description: "Queue a durable task for a connected agent, optionally anchored to an exact point on the shared canvas and a recovery checkpoint.",
      inputSchema: z.object({
        pageId: z.string().min(1),
        viewport: z.enum(["desktop", "mobile"]),
        instruction: z.string().min(1).max(10_000),
        checkpointId: z.string().uuid().optional(),
        target: z.object({
          pageId: z.string().min(1), viewport: z.enum(["desktop", "mobile"]), snapshotId: z.string().min(1),
          x: z.number().nonnegative(), y: z.number().nonnegative(), label: z.string().min(1).max(120),
        }).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/tasks", input),
  );

  server.registerTool(
    "update_cargo_task",
    {
      title: "Update Cargo collaboration task",
      description: "Move a shared task through working, review, completed, or failed and attach a concise result.",
      inputSchema: z.object({
        taskId: z.string().uuid(),
        status: z.enum(["working", "review", "completed", "failed"]),
        result: z.string().max(20_000).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ taskId, ...input }) => callBridge(`/api/tasks/${encodeURIComponent(taskId)}/status`, input),
  );

  server.registerTool(
    "list_cargo_checkpoints",
    {
      title: "List Cargo checkpoints",
      description: "List local visual checkpoints for a site or page, including whether each can be safely restored.",
      inputSchema: z.object({ siteId: z.string().optional(), pageId: z.string().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    (input) => {
      const query = new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      return callBridge(`/api/checkpoints${query.size ? `?${query}` : ""}`);
    },
  );

  server.registerTool(
    "create_cargo_checkpoint",
    {
      title: "Create Cargo checkpoint",
      description: "Save the current page content and visual preview before a draft change. This does not publish.",
      inputSchema: z.object({ pageId: z.string().min(1), viewport: z.enum(["desktop", "mobile"]), label: z.string().min(1).max(200).optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/checkpoints", input),
  );

  server.registerTool(
    "restore_cargo_checkpoint",
    {
      title: "Restore Cargo checkpoint",
      description: "Restore a safe text-only checkpoint to the unpublished Cargo draft and verify the result. This never publishes.",
      inputSchema: z.object({ checkpointId: z.string().uuid() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    ({ checkpointId }) => callBridge(`/api/checkpoints/${encodeURIComponent(checkpointId)}/restore`, {}),
  );

  server.registerTool(
    "prepare_cargo_publish",
    {
      title: "Prepare Cargo publication",
      description: "Capture the exact target, draft version, changes, and previews. This does not publish.",
      inputSchema: z.object({ siteId: z.string().min(1) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => callBridge("/api/publish/prepare", input),
  );

  return server;
}

const handle = serveStdio(createServer);
console.error(`Cargo Agent Bridge MCP is connected to ${bridgeUrl}`);

process.on("SIGINT", () => void handle.close());
process.on("SIGTERM", () => void handle.close());
