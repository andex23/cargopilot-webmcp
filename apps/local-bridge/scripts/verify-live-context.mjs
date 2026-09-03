import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const contextPath = process.env.CARGO_CONTEXT_JSON ?? "/tmp/cargopilot-live-dashboard.json";
const screenshotPath = process.env.CARGO_CONTEXT_SCREENSHOT ?? "/tmp/cargopilot-live-dashboard.png";
const waitForStale = process.argv.includes("--wait-for-stale");

const [context, screenshot] = await Promise.all([
  readFile(contextPath, "utf8").then(JSON.parse),
  readFile(screenshotPath),
]);

const client = new Client({ name: "cargo-live-context-verifier", version: "0.1.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/server/mcp/server.js"],
  env: { ...process.env, CARGO_BRIDGE_URL: process.env.CARGO_BRIDGE_URL ?? "http://127.0.0.1:3210" },
  stderr: "pipe",
});

await client.connect(transport);
try {
  const tools = await client.listTools();
  const required = ["request_cargo_context", "attach_cargo_context", "get_cargo_attach_state", "get_cargo_screen_context"];
  const missing = required.filter((name) => !tools.tools.some((tool) => tool.name === name));
  if (missing.length) throw new Error(`Missing MCP tools: ${missing.join(", ")}`);

  const request = await client.callTool({ name: "request_cargo_context", arguments: { confirmed: true } });
  const requestId = request.structuredContent?.data?.request?.id;
  if (typeof requestId !== "string") throw new Error("The bridge did not return an active context request ID.");

  const attached = await client.callTool({
    name: "attach_cargo_context",
    arguments: {
      ...context,
      requestId,
      capturedAt: new Date().toISOString(),
      screenshotDataUrl: `data:image/png;base64,${screenshot.toString("base64")}`,
    },
  });
  const screen = await client.callTool({ name: "get_cargo_screen_context", arguments: {} });
  const proof = {
    registeredTools: tools.tools.length,
    requiredToolsAvailable: true,
    requestStatus: request.structuredContent?.data?.request?.status,
    attached: attached.structuredContent?.ok,
    attachedRoute: attached.structuredContent?.data?.route,
    screenOk: screen.structuredContent?.ok,
    screenKind: screen.structuredContent?.data?.screenKind,
    freshness: screen.structuredContent?.data?.freshness?.status,
    structuredImageReference: screen.structuredContent?.data?.preview?.artifactUrl,
    returnedImageBlocks: screen.content?.filter((item) => item.type === "image").length ?? 0,
  };
  console.log(JSON.stringify(proof, null, 2));

  if (waitForStale) {
    await new Promise((resolve) => setTimeout(resolve, 15_500));
    const stale = await client.callTool({ name: "get_cargo_screen_context", arguments: {} });
    console.log(JSON.stringify({
      staleOk: stale.structuredContent?.ok,
      staleStatus: stale.structuredContent?.data?.freshness?.status,
      recovery: stale.structuredContent?.recovery,
    }, null, 2));
  }
} finally {
  await client.close();
}
