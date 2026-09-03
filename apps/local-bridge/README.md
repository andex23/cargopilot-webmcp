# Cargo Agent Bridge

Cargo Agent Bridge is a local MCP and WebMCP companion for Cargo 3. Its Chrome extension explicitly attaches one user-selected, already signed-in Cargo tab as short-lived read-only context. A separate 30-minute **verified edits** approval can enable two deterministic, postcondition-checked editor actions: exact text replacement and Cargo's native Backdrop selection. It never launches or requires another browser profile, and it never publishes.

This repository is a local-first implementation. Authenticated discovery, page inspection, responsive previews, page creation, verified reference-page duplication, page text replacement, page renaming, shared image staging/upload, and shared-canvas pointer/keyboard input are calibrated against Cargo 3. Other draft writes remain unavailable until live-calibrated; an unrecognized editor state fails closed instead of guessing.

## Requirements

- macOS
- Node.js 20+
- Google Chrome
- A Cargo 3 account
- ChatGPT desktop access to Site Tools for native WebMCP discovery

## Start locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:3211` in ChatGPT's built-in browser. If ChatGPT or Codex already has its supported Chrome connection enabled, keep the signed-in Cargo tab open and ask the agent to use that tab. The standard MCP creates a single-use request with `request_cargo_context`, the browser host captures the visible Cargo screen, and `attach_cargo_context` relays it as 15-second read-only context. No second Cargo login or CargoPilot extension is needed.

For a host without an existing browser connection, the optional helper remains available: open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select this repository's `chrome-extension` folder. The helper has only `activeTab`, `scripting`, session storage, and loopback bridge access; it runs on a user click and never reads cookies, Cargo storage, passwords, or form values.

**Share with Codex** remains read-only. **Enable verified edits** is a different visible approval, bound to the exact signed-in editor tab and exact Cargo WebMCP origin for 30 minutes. The initial action set is intentionally atomic: replace one exact text node or choose one exact native Backdrop option, then report success only after Cargo exposes the resulting value. Uploads, account settings, arbitrary scripts, and publishing stay locked.

## Native WebMCP in ChatGPT's browser

Add the following in Cargo's Site Settings → CSS/HTML → HTML so your own top-level Cargo page registers CargoPilot Site Tools in ChatGPT's built-in browser:

```html
<script type="module" src="https://cargopilot-webmcp.vercel.app/cargopilot-webmcp.js"></script>
```

Open that Cargo page in ChatGPT's browser and enable Site Tools. The page requests pairing from the loopback bridge. Then open the CargoPilot extension on the matching signed-in Chrome editor tab and choose **Enable verified edits**. ChatGPT can now call high-level `replace_cargo_text` and `set_cargo_backdrop` tools; the extension executes the fixed Cargo recipe and the bridge waits for a verified result. The loader must run in the top-level Cargo page, not an iframe.

## MCP server

Run the bridge UI/API first, then expose its tools to any stdio MCP host with:

```bash
npm run mcp
```

The local Codex configuration on this machine includes a `cargo_bridge` MCP server entry pointing at this checkout. A new Codex session registers the active-tab tools `request_cargo_context`, `attach_cargo_context`, and `get_cargo_attach_state`. Existing write tools remain fail-closed unless a separately confirmed mutation-capable connector is present; the Chrome attachment itself never supplies that authority. Browser-native WebMCP registration remains available where `document.modelContext` is supported; it is not required for the standard MCP connection.

The bridge never asks for or stores your Cargo password. The persistent Cargo profile, screenshots, and sanitized audit log live under `.data/`, which is excluded from version control.

## Configuration

```bash
# API port (default 3210)
PORT=3210

# Local state directory (default .data; includes private staged imports)
CARGO_BRIDGE_DATA_DIR=/absolute/private/path

# Optional path-delimited roots for stdio MCP asset imports
CARGO_BRIDGE_IMPORT_ROOTS=/approved/images:/another/approved/root

# Optional expert-only CDP endpoint. Normal Chrome profiles do not expose one.
CARGO_CHROME_CDP_URL=http://127.0.0.1:9222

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
- Existing-Chrome context needs a single-use 90-second consent request and expires after 15 seconds; it never authorizes mutations.
- Selected-tab edits need a separate 30-minute approval tied to one Cargo editor route and one Cargo WebMCP origin; stopping, expiry, navigation, ambiguity, or a missing postcondition fails closed.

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
