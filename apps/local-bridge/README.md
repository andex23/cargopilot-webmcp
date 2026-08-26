# Cargo Agent Bridge

Cargo Agent Bridge is a local MCP and WebMCP companion for operating Cargo 3. A standard stdio MCP server lets MCP-capable agents use the bridge, while supported in-app browsers can discover the same tools through WebMCP. Both operate the same dedicated, visible Cargo browser profile and shared canvas.

This repository is a local-first implementation. Authenticated discovery, page inspection, responsive previews, page creation, verified reference-page duplication, page text replacement, page renaming, shared image staging/upload, and shared-canvas pointer/keyboard input are calibrated against Cargo 3. Other draft writes remain unavailable until live-calibrated; an unrecognized editor state fails closed instead of guessing.

## Requirements

- macOS
- Node.js 20+
- Google Chrome
- A Cargo 3 account
- ChatGPT desktop access to Site Tools for native WebMCP discovery

## Install for any MCP user

After cloning the public CargoPilot repository, build this connector once:

```bash
npm install
npm run build
```

Configure your MCP client to run `npm run mcp:standalone` from this directory. The standalone launcher starts the private loopback bridge automatically, then exposes the Cargo tools over stdio.

## Start locally for development

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:3211` in ChatGPT's built-in browser. Select **Open Cargo session**, then sign in directly in the visible Cargo browser.

The center canvas is live: scroll through the real Cargo page, click or drag inside its content area, then type normally. Each interaction updates Cargo's unpublished draft or viewport and returns a fresh shared snapshot. Cargo editor chrome and publication controls are deliberately outside the interactive coordinate boundary.

## MCP server

Run the bridge UI/API first, then expose its tools to any stdio MCP host with:

```bash
npm run mcp
```

The local Codex configuration on this machine includes a `cargo_bridge` MCP server entry pointing at this checkout. A new Codex session can call the same safe workflow exposed through WebMCP: inspect Cargo, choose a reference page, stage and upload images, start a portfolio draft, work on the shared canvas, create checkpoints, and prepare a publication review. Previews include real MCP image content and snapshot IDs; every canvas action must use the latest matching snapshot. Browser-native WebMCP registration remains available where `document.modelContext` is supported; it is not required for the standard MCP connection.

The bridge never asks for or stores your Cargo password. The persistent Cargo profile, screenshots, and sanitized audit log live under `.data/`, which is excluded from version control.

## Configuration

```bash
# API port (default 3210)
PORT=3210

# Local state directory (default .data; includes private staged imports)
CARGO_BRIDGE_DATA_DIR=/absolute/private/path

# Optional path-delimited roots for stdio MCP asset imports
CARGO_BRIDGE_IMPORT_ROOTS=/approved/images:/another/approved/root

```

## Safety model

- Draft edits never publish automatically.
- Agents can prepare a publication review but cannot call the publication commit endpoint as a tool.
- Publication requires an unchanged state version, a short-lived single-use confirmation ID, `confirm: true`, a same-origin browser request, and a second confirmation dialog in the companion Publish panel.
- The local browser profile and retained screenshots use owner-only filesystem permissions; old screenshots are pruned.
- Browser uploads accept only staged image IDs; stdio uploads accept only regular files inside configured import roots.
- Uploaded images enter Cargo's asset library, while placement and arrangement continue through the visible shared canvas.
- Custom-code replacement is not exposed until its Cargo postconditions are calibrated.
- Unknown Cargo UI states fail closed and produce a local diagnostic screenshot.
- Cookies, passwords, tokens, raw DOM, selectors, and stack traces are excluded from Site Tool results.

The bridge is a trusted-local-machine tool: keep ports 3210/3211 on loopback and do not expose them through a proxy. The browser gate separates the registered MCP tools from publication; it is not a security boundary against a malicious process already running as your macOS user.

## Commands

```bash
npm run typecheck
npm test
npm run build
npm run mcp
npm start
```

The companion development URL is `http://127.0.0.1:3211`. A production build serves from `http://127.0.0.1:3210` when run with `NODE_ENV=production npm start`.
