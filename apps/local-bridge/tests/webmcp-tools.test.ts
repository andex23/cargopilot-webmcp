import { describe, expect, it, vi } from "vitest";
import { registerWebMcpTools, toolDefinitions } from "../src/client/webmcp";

describe("WebMCP tools", () => {
  it("keeps tool metadata concise and unique", () => {
    const tools = toolDefinitions();
    expect(tools.map((tool) => tool.name)).toEqual([
      "request_cargo_context",
      "get_cargo_attach_state",
      "attach_cargo_context",
      "get_cargo_workspace",
      "select_cargo_site",
      "get_cargo_page",
      "apply_cargo_page",
      "duplicate_cargo_page",
      "list_staged_assets",
      "upload_cargo_assets",
      "compose_cargo_page",
      "preview_cargo",
      "get_cargo_editor_context",
      "get_cargo_screen_context",
      "interact_cargo_canvas",
      "list_cargo_tasks",
      "create_cargo_task",
      "update_cargo_task",
      "list_cargo_checkpoints",
      "create_cargo_checkpoint",
      "restore_cargo_checkpoint",
      "prepare_cargo_publish",
    ]);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.name.length).toBeLessThanOrEqual(30);
      expect(tool.description.length).toBeLessThanOrEqual(500);
    }
    expect(tools.find((tool) => tool.name === "get_cargo_workspace")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "get_cargo_attach_state")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "attach_cargo_context")?.annotations?.readOnlyHint).not.toBe(true);
    expect(tools.find((tool) => tool.name === "get_cargo_editor_context")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "get_cargo_screen_context")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "interact_cargo_canvas")?.annotations?.readOnlyHint).not.toBe(true);
    expect(tools.some((tool) => tool.name === "publish_cargo_site")).toBe(false);
  });

  it("registers every tool and aborts registrations on cleanup", async () => {
    const signals: AbortSignal[] = [];
    const registerTool = vi.fn(async (_tool: WebMcpTool, options?: { signal?: AbortSignal }) => {
      if (options?.signal) signals.push(options.signal);
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { modelContext: { registerTool } },
    });
    const registration = await registerWebMcpTools();
    expect(registration.supported).toBe(true);
    expect(registerTool).toHaveBeenCalledTimes(toolDefinitions().length);
    registration.cleanup();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});
