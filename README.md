# CargoPilot

<img src="public/cargopilot-thumbnail.png" alt="CargoPilot editorial project cover showing two cursors collaborating on a portfolio layout" width="640">

CargoPilot is an installable WebMCP and MCP companion for Cargo 3. It gives a creator and an agent an explicitly shared, short-lived reference to a signed-in Cargo page, with visible freshness and a separate confirmation boundary for supported Chrome editing recipes.

## Live companion

[https://cargopilot-webmcp.vercel.app](https://cargopilot-webmcp.vercel.app)

The public companion requires a local connector for private Cargo context. Chrome users can attach a selected signed-in Cargo tab through the extension. In Codex/ChatGPT's in-app browser, a browser-capable agent can instead relay an explicitly authorized screenshot and bounded visible context through the browser-host attachment tools. These are different paths: Chrome extensions do not run inside the in-app browser, and the companion cannot independently inspect another tab.

The shared canvas is a **read-only snapshot reference**, not an embedded Cargo editor. It expires after 15 seconds and requires a new capture after navigation or changes. No cookies, passwords, browser storage, or raw DOM are exposed through context tools. The Chrome extension separately implements two approved fixed editor recipes; they are not enabled by read-only sharing and were not exercised in the final read-only demonstration.

## Quick start for judges

1. Clone this public repository. Use Node.js 22 or later and an existing Cargo account of your own.
2. Run `npm ci` in `apps/local-bridge`, then `npm run dev:local`. Keep the terminal running; the API is on `127.0.0.1:3210` and the local UI on `127.0.0.1:3211`. On macOS this launcher uses an unsynced Application Support runtime to avoid iCloud-offloaded metadata.
3. Open the [hosted companion](https://cargopilot-webmcp.vercel.app/) in a WebMCP-enabled browser. Without a connection it must show unavailable state, not a demonstration image.
4. **Chrome:** load `apps/local-bridge/chrome-extension` as an unpacked extension. On your signed-in Cargo tab, click **Share with Codex** and keep the shared tab visible.
5. **Codex/ChatGPT in-app browser:** use a host with actual browser access. Ask the agent to call `request_cargo_context` with your consent, capture your selected Cargo tab, then send the current screenshot and bounded semantic context to `attach_cargo_context`. The input schema is exposed by the tool. Merely opening the companion does not grant access to other tabs.
6. Call `get_cargo_workspace`, `get_cargo_screen_context`, and, for an editor screen, `get_cargo_editor_context`. Verify the actual page, screenshot, capture time and `readOnly` status. Let the capture age past 15 seconds to verify explicit stale state. Refresh by making a new authorized capture.

No project account credentials are provided: each installation uses its owner's signed-in Cargo tab. This is a local-assisted prototype, not a cloud-only or mobile-only service.

## How it works

```text
Signed-in Cargo tab
   |                    |
   | Chrome extension   | browser-capable host agent
   | explicit consent   | explicit consent + fresh capture
   +----------+---------+
              v
     Private loopback bridge
        |             |
        v             v
   WebMCP companion   Standard stdio MCP
```

The same local bridge also exposes a standard stdio MCP server for Codex, Claude, and other compatible clients. Supported browsers discover its browser-native tools through `document.modelContext.registerTool(...)`.

## Install

### 1. Clone and build CargoPilot

```bash
git clone https://github.com/andex23/cargopilot-webmcp.git
cd cargopilot-webmcp/apps/local-bridge
npm install
npm run build
```

### 2. Add it to your MCP client

Use this configuration, replacing `/absolute/path` with the cloned repository path:

```json
{
  "mcpServers": {
    "cargo_bridge": {
      "command": "npm",
      "args": ["run", "mcp:standalone"],
      "cwd": "/absolute/path/cargopilot-webmcp/apps/local-bridge"
    }
  }
}
```

`mcp:standalone` starts the private loopback bridge automatically before connecting the MCP server.

### 3. Connect the signed-in Cargo editor

Load the unpacked extension from `apps/local-bridge/chrome-extension`. Select the intended signed-in Cargo dashboard or editor tab, open the extension, review the disclosure, and click **Share with Codex**. That single click attaches visible read-only context. Context expires after 15 seconds; **Point to something** adds viewport coordinates plus a bounded role/label without sending selectors or raw DOM.

### 4. Optional: add native Site Tools to your own Cargo page

This modifies your Cargo page and is **not required** for the read-only companion demonstration. Do it only if you choose the separate Chrome verified-edit path.

In Cargo Site Settings → CSS/HTML → HTML, add:

```html
<script type="module" src="https://cargopilot-webmcp.vercel.app/cargopilot-webmcp.js"></script>
```

Open that top-level Cargo page in ChatGPT's built-in browser and enable Site Tools. The page asks the local bridge to pair with its exact Cargo origin. Back in the signed-in Chrome editor tab, open CargoPilot and choose **Enable verified edits**. For 30 minutes, ChatGPT's WebMCP tools can request one exact caption replacement or one exact native Backdrop option; the extension executes the fixed recipe and success is returned only after the Cargo UI exposes the expected result. The session can be stopped at any time and never permits uploads, account changes, arbitrary scripts, or publishing.

## What users and agents can do together

- Inspect the selected live Cargo dashboard, editor, settings, or preview without another login.
- Refer conversationally to visible pages, controls, and content using a fresh screenshot and semantic outline.
- Create durable tasks and visual recovery checkpoints.
- Compare desktop and mobile previews before publication.
- Replace one exact caption or select one native Cargo Backdrop option during a separate approved edit session, with route and postcondition verification.
- Prepare broader draft revisions for review. The selected-tab executor cannot upload, change account settings, run agent-supplied scripts, or publish.

## Repository structure

```text
src/                         Public Vercel companion and WebMCP tools
apps/local-bridge/           Installable Cargo controller and stdio MCP server
apps/local-bridge/src/client Browser-native WebMCP workspace
apps/local-bridge/src/server Local Express and Playwright controller
apps/local-bridge/src/mcp    Standard MCP server and standalone launcher
```

## Development

Run the public companion:

```bash
npm install
npm run dev
```

## Verification and current limits

The 4 September 2026 read-only pass retrieved an actual signed-in Cargo dashboard and editor through deployed WebMCP and an actual stdio MCP client. Freshness expiry and unavailable state were exercised; no live Cargo mutation or publication tool was called. The local bridge has 64 passing automated tests, TypeScript checks pass, and extension 0.4.1 package/response checks pass.

The final live pass did **not** re-test the installed Chrome extension's attach or mutation flow. Host capture is explicit and short-lived, not a continuous video stream. Editor typing, scrolling and navigation happen in Cargo; refresh the shared reference afterward. Uploaded asset placement and arbitrary template editing are not part of the approved selected-tab executor.

Run the local Cargo bridge in development:

```bash
cd apps/local-bridge
npm install
npm run dev:local
```

## Safety model

- Each installation binds to `127.0.0.1`; the local service is never exposed as a public proxy.
- Only explicitly allowed companion origins can call the bridge from a browser.
- The user signs into Cargo directly; passwords, cookies, and tokens are never returned through MCP tools.
- Unknown Cargo editor states fail closed and produce a private diagnostic screenshot.
- Agents can prepare publication review but cannot perform the final human confirmation.

## License

[MIT](./LICENSE)
