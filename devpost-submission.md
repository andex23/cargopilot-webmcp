# CargoPilot — Devpost submission draft

## Status

Not submitted. This file is the reviewed source for the final Devpost entry.

## Tagline

Share a live Cargo tab with an AI agent, point at what you mean, and make verified portfolio edits without surrendering login or publish control.

## Live app

https://cargopilot-webmcp.vercel.app

## Public repository

https://github.com/andex23/cargopilot-webmcp

## Demo video

Required: add a public YouTube URL under three minutes before submission.

## Built with

WebMCP, Model Context Protocol, TypeScript, Vite, Chrome Extensions (Manifest V3), Express, Playwright, Zod, Vitest, Vercel

## Inspiration

Portfolio builders are visual tools, but working with an AI inside them is still strangely indirect. A creator has to explain a layout from memory, send screenshots, or give an agent broad browser access. CargoPilot asks a narrower question: what if the creator and agent could share one explicitly selected Cargo tab, point at the same thing, and collaborate without handing over credentials or final publishing authority?

## What it does

CargoPilot adds a human-controlled collaboration layer to Cargo 3.

The creator opens an already signed-in Cargo dashboard or editor tab in Chrome and clicks **Share with Codex** in the CargoPilot extension. The bridge then exposes short-lived, read-only context: a current viewport image, route and page metadata, a bounded semantic outline, freshness information, and—when the creator uses **Point to something**—the selected viewport position and a small accessible label. The agent can understand whether the creator is looking at the dashboard, settings, preview, or editor without receiving cookies, passwords, authentication tokens, arbitrary selectors, or a raw DOM dump.

Read-only sharing is the default. A separate, visible 30-minute approval can enable only two deterministic Cargo editor recipes: replace one exact text value, or choose one native Backdrop option. Each action is route-scoped, checked against a fixed input schema, and reported as successful only after the expected result is visible in Cargo. The extension cannot upload files, change account settings, execute agent-supplied JavaScript, or publish a site. Broader changes are prepared as reviewable plans, tasks, or checkpoints for the creator.

CargoPilot also includes a public WebMCP companion and a standard stdio MCP server. That means a browser-native agent can discover tools through `document.modelContext.registerTool(...)`, while Codex and other MCP clients can use the same local safety boundary.

## How we built it

The system has three deliberately separated layers:

1. **Public WebMCP companion.** A Vite/TypeScript app hosted on Vercel registers high-level Cargo tools, shows connection/freshness state, and never stores the user's Cargo draft or credentials.
2. **Private loopback bridge.** An Express service bound to `127.0.0.1` validates requests with Zod, keeps short-lived context and audit state, exposes a standard MCP server, and fails closed when context is missing or stale.
3. **Explicit Chrome tab attachment.** A Manifest V3 extension uses `activeTab` only after the user clicks **Share with Codex**. It captures a bounded visual/semantic snapshot from that selected Cargo tab and refreshes it during the approved session. A separate confirmation is required before either supported edit recipe becomes available.

WebMCP is not a decorative wrapper here. It is the agent-facing contract: tool descriptions communicate safe intent, inputs are narrow and typed, stale context becomes an explicit tool result rather than guessed state, and high-impact actions are split from inspection. The same tools power the visible collaboration UI, so the product experience and protocol implementation stay aligned.

## Human-agent workflow

1. The creator selects the Cargo tab they want to share.
2. CargoPilot shows exactly what will be shared and the creator clicks **Share with Codex**.
3. The agent requests fresh screen or editor context and reports its capture time and freshness.
4. The creator can click **Point to something** and select an area in the current viewport.
5. The agent explains, plans, or prepares the requested change. Read-only work requires no edit approval.
6. For one of the two supported editor recipes, the creator explicitly enables a time-limited verified-edit session.
7. CargoPilot performs the fixed action and verifies the postcondition. Publishing always stays with the creator.

## Challenges

The hardest problem was browser-session isolation. A hosted app cannot safely borrow authentication from an unrelated signed-in Cargo tab, and requiring a hidden second browser profile defeats the shared-canvas experience. We replaced that design with explicit tab consent through `activeTab`, a local-only bridge, and short-lived sanitized context.

Freshness was another important problem. Old screenshots can be more dangerous than no screenshot because the agent may confidently reason about a screen that has changed. CargoPilot timestamps every capture, labels fresh, stale, and unavailable states, and refuses to treat an expired capture as current editor truth.

Finally, Cargo is a rich visual editor rather than a stable public automation API. Instead of pretending arbitrary editing is reliable, we constrained live mutation to two deterministic recipes with route and postcondition checks. Everything else remains a plan for human review.

## Accomplishments

- One-click attachment to the creator's existing signed-in Cargo tab; no second login or hidden profile.
- Current dashboard, settings, preview, and editor context with visible freshness and stale/unavailable behavior.
- A point-at-something interaction tied to the current viewport.
- Native WebMCP tools plus a standard MCP server over the same bridge.
- Explicitly separated inspection, planning, editing, and publishing authority.
- Sixty automated tests covering attachment consent, short-lived context, mutation confirmation, canvas safety, schemas, and security boundaries.
- A distributable Chrome extension whose package and response parsing are validated in CI-style local checks.

## What we learned

Good agent UX is mostly about boundaries. The useful unit is not “browser control”; it is a trustworthy shared reference, a narrow action, and evidence that the requested result actually happened. WebMCP made those boundaries legible at the tool layer and helped us design the interface around consent, freshness, and verification instead of an open-ended automation promise.

## What's next

- Add more Cargo actions only after each has a deterministic recipe and postcondition.
- Add richer asset staging without exposing local files before user approval.
- Package the bridge as a signed desktop installer.
- Explore a first-party in-app browser attachment capability when the host browser exposes an explicit consent API; today Chrome's extension model is the reliable path for sharing an authenticated editor tab.

## Judge setup

1. Open the live companion URL in a WebMCP-capable browser and inspect its registered tools and connection-state UI.
2. Clone the public repository and run `npm install && npm run build` at the root.
3. In `apps/local-bridge`, run `npm install && npm run build`, then start the bridge with `npm run dev`.
4. In Chrome, load `apps/local-bridge/chrome-extension` as an unpacked extension.
5. Open and sign into Cargo normally, select the Cargo tab, open CargoPilot, review the disclosure, and click **Share with Codex**.
6. Use **Point to something** to attach a visible target. Read-only context can now be inspected through the companion or MCP tools.
7. No Cargo credentials are supplied to CargoPilot. Do not enable verified edits unless you intentionally want to test one of the two narrowly supported edit recipes on a disposable draft. Publishing is not available to the agent.

## Demo shot list (target: 90–120 seconds)

1. **0:00–0:12:** Show the signed-in Cargo editor and immediately click CargoPilot → **Share with Codex**.
2. **0:12–0:28:** Show the agent retrieving a fresh editor context with the capture timestamp.
3. **0:28–0:42:** Click **Point to something**, select a visible caption or section, and ask the agent what should change.
4. **0:42–1:05:** Show the public companion's tool list and explain the WebMCP/local-bridge/extension architecture.
5. **1:05–1:25:** Show stale/unavailable state by stopping sharing, then reconnect.
6. **1:25–1:45:** Show the separate verified-edit approval and one postcondition-checked edit on a disposable draft, or explain the guardrail without mutating production content.
7. **1:45–1:55:** End on the safety boundary: no passwords, no cookies, no arbitrary scripts, and no agent publishing.

