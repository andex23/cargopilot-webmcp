# CargoPilot

<img src="public/cargopilot-thumbnail.png" alt="CargoPilot editorial project cover showing two cursors collaborating on a portfolio layout" width="640">

CargoPilot is an installable WebMCP and MCP companion for Cargo 3. It lets designers, artists, photographers, and studios use an AI agent to inspect, create, revise, preview, and prepare their own Cargo portfolio drafts while keeping authentication and final publication under human control.

## Live companion

[https://cargopilot-webmcp.vercel.app](https://cargopilot-webmcp.vercel.app)

The public companion is only an interface. Every user installs their own local CargoPilot connector and Chrome extension. The extension explicitly attaches one user-selected, already signed-in Cargo tab as short-lived read-only context. A different, visible 30-minute approval can enable two deterministic editor actions—exact text replacement and native Backdrop selection—with postcondition checks. It never launches another browser profile, reads Cargo cookies, stores draft content on Vercel, or publishes.

## How it works

```text
Cargo page with native WebMCP in ChatGPT's browser
                |
                | high-level action over localhost
                v
Your installed CargoPilot MCP + bridge
                ^
                | approved command + verified result
                |
CargoPilot Chrome extension
                |
                | selected signed-in Cargo tab
                v
          Your Cargo 3 workspace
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

### 4. Add native Site Tools to your Cargo page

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

Run the local Cargo bridge in development:

```bash
cd apps/local-bridge
npm install
npm run dev
```

## Safety model

- Each installation binds to `127.0.0.1`; the local service is never exposed as a public proxy.
- Only explicitly allowed companion origins can call the bridge from a browser.
- The user signs into Cargo directly; passwords, cookies, and tokens are never returned through MCP tools.
- Unknown Cargo editor states fail closed and produce a private diagnostic screenshot.
- Agents can prepare publication review but cannot perform the final human confirmation.

## License

[MIT](./LICENSE)
