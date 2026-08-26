# CargoPilot

<img src="public/cargopilot-thumbnail.png" alt="CargoPilot editorial project cover showing two cursors collaborating on a portfolio layout" width="640">

CargoPilot is an installable WebMCP and MCP companion for Cargo 3. It lets designers, artists, photographers, and studios use an AI agent to inspect, create, revise, preview, and prepare their own Cargo portfolio drafts while keeping authentication and final publication under human control.

## Live companion

[https://cargopilot-webmcp.vercel.app](https://cargopilot-webmcp.vercel.app)

The public companion is only an interface. Every user installs their own local CargoPilot connector, signs into Cargo in their own dedicated Chrome profile, and works only with their own sites. Cargo credentials and draft content are not stored on Vercel.

## How it works

```text
Public CargoPilot companion on Vercel
                |
                | secure localhost connection
                v
Your installed CargoPilot MCP + bridge
                |
                | your authenticated Chrome profile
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

### 3. Connect Cargo

Open the live Vercel companion or ask your MCP client to call `open_cargo_session`. Sign into Cargo directly in the dedicated Chrome window. CargoPilot never asks the agent for your password.

## What users and agents can do together

- Inspect available Cargo sites, pages, Sets, draft state, and current page content.
- Create a blank portfolio page or duplicate an existing page as a visual starting point.
- Replace page text, rename pages, and upload approved images.
- Work through the same responsive Cargo canvas using verified snapshots.
- Create durable tasks and visual recovery checkpoints.
- Compare desktop and mobile previews before publication.
- Prepare an exact draft revision for review; only the person can complete publication.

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
