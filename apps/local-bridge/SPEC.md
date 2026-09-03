# Cargo Agent Bridge

## Status

Implemented and validated locally against an authenticated Cargo 3 test site. The shared canvas supports serialized human and agent work with snapshot and focus leases. A capability is exposed only after its Cargo postcondition and recovery path are verified; uncalibrated mutations remain unavailable rather than returning optimistic success.

### Completion Architecture Decisions

- One controller-wide operation queue serializes every action that can read or change the mutable Cargo browser surface, including selection, inspection, preview, canvas input, mutation, and publication.
- A canvas snapshot is viewport-sized and carries a lease bound to site, page, viewport, draft version, actual editor route, and editable target regions. Pointer input must use that lease; typing and keys additionally require a current focus lease.
- Any navigation, preview, site/page selection, refresh, or external browser-state mismatch invalidates the focus lease. The bridge never types into ambient browser focus.
- Canvas success requires a postcondition: the actual route/page and focus target must still match, and state-changing input must produce an observed Cargo state or editable-content change.
- The companion and MCP surfaces share actor-aware activity, current revision data, and the same snapshots. Polling may refresh display state but may not navigate or steal editor focus.
- Browser-origin mutations are restricted to the companion origin. Publication is absent from MCP/WebMCP and requires a same-origin browser commit plus a second companion confirmation dialog. The threat model assumes other processes running as the same local OS user are trusted.
- Standard MCP and WebMCP expose the same calibrated tool set. Screenshots are returned as resolvable MCP image/resource content rather than bridge-relative paths alone.

### Live Editor Context

The bridge exposes one read-only context refresh for conversational references such as “change this” while the human is working in Cargo:

1. `get_cargo_editor_context` identifies the page already active in the controlled Cargo editor without navigating to another page.
2. It reads that page's current structured content and assets, captures only the live content region rather than the surrounding browser/editor chrome, and returns the image as MCP image content.
3. The result is bound to the selected site, active page, current state version, viewport dimensions, snapshot ID, and a new `refreshedAt` timestamp.
4. A `refreshStatus: "fresh"` indicator means the context and screenshot were captured in the same serialized controller operation. If Cargo has no recognizable active page or content region, the tool fails closed and tells the human to open the intended page.

This is observational only: it does not reload Cargo, change the active page, modify the draft, or publish.

### Session-Wide Screen Context

`get_cargo_screen_context` is the broader read-only context refresh for any authenticated Cargo screen in the bridge-controlled Cargo window: dashboard, site list, site settings, editor, or preview.

- It captures the current viewport without navigating, clicking, typing, reloading, or changing Cargo state.
- It returns a compact semantic outline of visible headings, buttons, links, and frame text together with a screenshot, sanitized route, recognized screen kind, active site/page when known, and state version.
- Every result includes a random `contextId`, `freshness.status: "fresh"`, `capturedAt`, and a short `expiresAt`. The context becomes untrusted for later actions after expiry or any state-version mismatch.
- Unknown or unstable screens are reported honestly. Raw DOM, selectors, cookies, tokens, query strings, and browser storage are never returned.
- Screen context is evidence for conversation only. Existing mutation tools keep their site/page/snapshot guards, and publication remains unavailable to MCP/WebMCP.

The local bridge can observe only the persistent Cargo browser profile it controls. Browser same-origin isolation prevents a Vercel companion page or local service from reading an unrelated Cargo tab inside ChatGPT's in-app browser or inheriting its cookies.

CargoPilot therefore supports an explicit **active-tab attach** flow for read-only context:

1. In a signed-in Chrome Cargo tab, the human opens the extension and clicks **Share with Codex**. No companion-page request or pairing step is required.
2. That click creates and consumes an internal short-lived request in one operation, relaying only a sanitized context envelope: Cargo URL without query/hash, title, recognized screen kind, visible semantic text, optional active site/page labels, viewport metadata, and a current screenshot. Cookies, tokens, storage, raw DOM, and selectors are forbidden.
3. The attached context expires after 15 seconds. A fresh **Share with Codex** click refreshes it.
4. After sharing, **Point to something** overlays a temporary crosshair. The next click is intercepted before Cargo receives it and adds viewport coordinates, an element rectangle, and bounded semantic role/label to a fresh screenshot. Escape cancels; no selector or raw markup is captured.
5. `get_cargo_screen_context` and `get_cargo_editor_context` prefer this attached context and mark expired context as stale.

This is a host-mediated handoff, not cross-origin cookie sharing. It works without a second Cargo login when the conversational host can inspect the active tab. A standalone website without that host capability still cannot read another browser tab. CargoPilot does not require or silently launch a separate browser profile.

The standard stdio MCP retains `request_cargo_context`, `attach_cargo_context`, and `get_cargo_attach_state` for browser hosts that cannot run the Chrome extension. This is a transport-level fallback, not a companion-page pairing UX. Inline screenshots are emitted as MCP image content rather than repeated inside structured JSON. The attach tools never create mutation authority.

For a normal signed-in desktop Chrome window, CargoPilot provides the same consent envelope through a minimal Manifest V3 helper extension. The extension has `activeTab`, `scripting`, and loopback-only host access. It runs only after the human clicks **Share with Codex** while a `cargo.site` tab is active; the extension creates its own internal request and attaches in that same action. It captures the visible viewport and a bounded semantic outline, posts them to the loopback bridge, and shows success/failure through its badge. It never reads or transmits cookies, storage, form values, raw DOM, or selectors.

Direct Chrome DevTools Protocol attachment is optional when `CARGO_CHROME_CDP_URL` points to an explicitly enabled debugging endpoint. It is not the default existing-Chrome path: modern Chrome does not expose a debugging endpoint for a normally launched profile, and Chrome 136+ refuses remote-debugging switches against the default data directory. CargoPilot must not copy, unlock, or relaunch the user's default profile to bypass that boundary.

The short-lived attach flow is observational only. Attached context cannot by itself authorize `select_cargo_site`, canvas actions, draft mutations, asset uploads, checkpoint restore, or publication.

### GPT-Browser WebMCP Gateway and Selected-Tab Actions

CargoPilot adds a separate, explicitly enabled selected-tab action session for the operations that have deterministic Cargo postconditions. This is the native WebMCP path for ChatGPT's built-in browser:

1. The human opens the signed-in Cargo editor in desktop Chrome and clicks **Enable verified edits** in the CargoPilot extension. The approval is bound to that exact Cargo tab, expires after 30 minutes, and can be stopped at any time.
2. A top-level Cargo page or CargoPilot companion in ChatGPT's built-in browser registers imperative tools with `document.modelContext`. Cargo's Custom HTML can load the standalone CargoPilot WebMCP module on a user-owned published site; iframe registration is not used.
3. One WebMCP tool call posts a narrow semantic action to the loopback bridge. The bridge accepts action creation only from configured companion or Cargo origins and will not execute it without a live extension-approved edit session.
4. The extension receives the action over a low-latency long poll, executes a deterministic recipe in the approved tab, and returns its observed postcondition. The bridge returns success only when the extension reports a matching route, target, and resulting value.
5. Commands are idempotent and serialized. A stale target, changed route, expired edit session, missing control, or unverifiable result fails closed with a recovery instruction.

The initial selected-tab action surface is deliberately narrow:

- `replace_text` changes the human-pointed editable text only when the current text still matches an optional expected value.
- `set_backdrop` opens Cargo's visible Backdrop control, chooses an exact visible option name, and verifies that Cargo exposes the selected option afterward.

No selected-tab action may upload files, run arbitrary JavaScript supplied by an agent, access cookies or storage, modify account/domain/collaborator settings, or publish. Publication remains available only through the existing companion review and second human confirmation.

The standalone WebMCP loader registers high-level tools rather than generic clicks. Pointing creates an opaque target reference stored in the page and extension session; selectors and raw DOM are never sent to the bridge or agent. Tool results include action ID, status, summary, observed value, route, completion time, and verification evidence.

### Collaborative Workflow Extension

The next release adds one continuous visual workflow rather than separate utility screens:

1. **Select a canvas target** — A pointer action records a page-, viewport-, and snapshot-bound target marker that both the human and agent can reference.
2. **Create and execute an agent task** — The human or agent creates a scoped instruction attached to that target and a pre-task checkpoint. Tasks move through queued, working, review, completed, or failed states and remain visible to both participants.
3. **Compare and accept or undo** — The workspace shows the checkpoint and current Cargo preview together. Accept completes the task; Undo restores a restorable page checkpoint and verifies the resulting draft.

The companion owns the full-screen visual workflow. MCP/WebMCP tools expose the same task and checkpoint records so conversational agents can claim work, report progress, create review checkpoints, and restore only a verified restorable checkpoint. The UI never pretends to launch an LLM internally: Run task creates a durable queued task for the connected agent.

#### Collaborative API

- `list_cargo_tasks` — List selected-site tasks, optionally filtered by page or status.
- `create_cargo_task` — Create a target-bound task and optional pre-task checkpoint.
- `update_cargo_task` — Move a task through its allowed state transitions and attach a concise result.
- `list_cargo_checkpoints` — List checkpoint metadata and preview evidence for a page.
- `create_cargo_checkpoint` — Capture page content, state version, and a verified preview.
- `restore_cargo_checkpoint` — Restore title/text only when the checkpoint is marked restorable, then verify a new checkpoint.

Task and checkpoint state is stored locally with owner-only permissions. Checkpoints are scoped to site and page, retained within bounded limits, and never publish.

## Value Proposition

Cargo Agent Bridge lets a Cargo 3 site owner inspect, build, revise, preview, and publish a portfolio through natural-language instructions in ChatGPT or Codex.

The target user is a designer, artist, or studio already using Cargo who wants to delegate multi-step site work without losing Cargo's visual editor, draft workflow, or final approval control.

Today, accomplishing an outcome such as adding a new project requires navigating several editor panels, recreating existing visual patterns, uploading media, checking responsive layouts, and manually verifying the published result. The bridge turns those steps into a reviewable agent workflow.

### Core Actions

1. **Inspect a site** — Read the selected site's pages, assets, settings, visual patterns, and draft/live state.
2. **Build or revise pages** — Create and update page content, media, layout, styling, custom code, and mobile presentation while preserving the existing design system.
3. **Preview and publish** — Produce desktop and mobile previews, apply conversational revisions, and publish only after explicit approval.

The first release is deliberately outcome-oriented. It is not a clone of every Cargo control and does not automate billing or subscription management.

## Why an LLM?

### Conversational Win

A request such as "Add my newest project, follow the structure of the previous case study, use these images in the strongest order, fix the mobile layout, and leave it as a draft" can replace a long sequence of manual editor operations.

### What the LLM Contributes

- Interprets design and editorial intent.
- Chooses relevant existing page patterns instead of applying generic templates.
- Generates and revises copy while preserving the site's voice.
- Plans and sequences multi-step editor actions.
- Reviews desktop and mobile screenshots and proposes corrections.
- Summarizes changes in human-readable language.

### What the LLM Lacks Without the Bridge

- Access to the user's authenticated Cargo session.
- Structured knowledge of the current site's pages, assets, settings, and draft state.
- Reliable editor actions that do not depend on guessing from screenshots alone.
- Verified knowledge that an edit or publication actually succeeded.

## Product Shape

Cargo Agent Bridge is a local shared workspace backed by one Cargo controller. It exposes the same operations through two agent entry points:

- a standard local MCP server over stdio for MCP-capable hosts such as Codex;
- browser-native WebMCP site tools through `document.modelContext` where the host supports them.

Both entry points delegate to the same local bridge API and explicit selected-tab context contract. The companion UI is the human consent and shared-state surface; it is not a second copy of the document and does not inherit Cargo cookies.

### WebMCP Challenge Product Loop

The hackathon product is a conversational Cargo collaborator, not a screenshot viewer. ChatGPT or Codex is the conversation surface; Cargo Bridge is the shared, stateful web surface that exposes the active project's actions through WebMCP.

**Build a portfolio page:**

1. The human selects a Cargo site and either a blank start or an existing page to use as the visual reference.
2. The human stages images in the bridge or attaches local files that Codex can pass to the standard MCP tool.
3. The agent inspects the reference, duplicates it when requested, names the new draft, uploads the chosen media, and applies the requested content and layout operations.
4. The bridge updates the same visible workspace after every tool call so the human can edit the Cargo draft between agent turns.
5. The human and agent refine the result conversationally, compare checkpoints, and leave the result unpublished until explicit approval.

The screenshot is evidence and visual context only. Tool calls must mutate or inspect the real Cargo project and return verified state.

#### Hackathon Tool Additions

- `list_staged_assets` — Return images the human staged in the current bridge session.
- `upload_cargo_assets` — Upload staged asset IDs from WebMCP or approved local paths from standard MCP into the selected Cargo site.
- `duplicate_cargo_page` — Clone an existing Cargo page as a visual template and optionally give the new draft a final title.
- `compose_cargo_page` — Outcome-oriented orchestration that creates or duplicates a page, applies supported text, uploads selected assets, and returns a fresh review preview. It reports any layout work that still requires calibrated canvas actions instead of pretending it was completed.

```text
MCP host ───────────────┐
                       │ stdio tools
WebMCP-capable browser ─┤ site tools
                       v
          Cargo Agent Bridge API
                       ^
                       │ shared canvas actions/state
                       │
              Companion workspace
                       │
                       v
              Cargo 3 editor profile
```

## User Journey

### First View

The companion page shows:

- WebMCP support and tool-registration status.
- Cargo browser connection and authentication status.
- The selected Cargo site.
- Draft/live state.
- Available pages.
- A current site screenshot or a clear empty/loading state.

### Connect

1. The user starts Cargo Agent Bridge locally.
2. The user opens the companion page in ChatGPT's built-in browser.
3. The bridge registers its WebMCP tools.
4. In Chrome, the user selects the already signed-in Cargo dashboard or editor tab, opens the CargoPilot extension, reviews the disclosure, and clicks **Share with Codex**.
5. In ChatGPT's in-app browser, where Chrome extensions cannot be installed, the host-mediated `request_cargo_context` / `attach_cargo_context` path is used only when that browser host exposes selected-tab context. Otherwise the UI reports the capability unavailable.

### Inspect and Edit

1. The user selects a Cargo 3 site or asks the agent to select it by name.
2. The bridge inspects the relevant site, page, settings, and preview state.
3. The user describes the desired outcome.
4. The bridge performs edits against Cargo's draft.
5. Each mutation is checked against the resulting Cargo UI state.
6. The bridge returns a concise change log and desktop/mobile previews.

### Work Together in the Canvas

1. The human keeps working in the real selected Cargo dashboard or editor tab.
2. The human explicitly attaches the visible tab through the Chrome extension; the agent receives a short-lived screenshot and semantic outline.
3. The agent can resolve conversational references such as “this image” or “the section here” and propose a narrowly scoped change.
4. The attached context never authorizes a pointer, keyboard, upload, draft, or publication action.
5. A future selected-tab mutation adapter must show the exact proposed action, require a separate human approval, and verify the Cargo postcondition before the corresponding write tool can be re-enabled.

### Revise and Publish

1. The user requests revisions or approves the result.
2. Revisions continue against the draft.
3. Publishing requires a separate, explicit confirmation at execution time.
4. The bridge verifies the live state after publication.
5. The final result includes the public URL, publication status, timestamp, and screenshots.

## Initial Tool Surface

Tool names are short, task-oriented, and designed for agent selection. Final names and schemas will be set during architecture.

### Read Tools

- `cargo_status` — Report browser, authentication, selected-site, and draft/live status.
- `list_sites` — List available Cargo 3 sites.
- `inspect_site` — Return site structure and key settings.
- `list_pages` — List pages and Sets in display order.
- `inspect_page` — Return page content, metadata, local settings, and relevant assets.
- `preview_site` — Render desktop and mobile previews and return screenshots.

### Calibrated Draft Mutation Tools

- `select_site` — Select a site for subsequent operations.
- `create_page` — Create a page from structured content and optional reference-page guidance.
- `update_page` — Update page content, metadata, layout, styling, and mobile presentation.
- `rename_page` — Rename an existing page.
- `interact_canvas` — Apply snapshot-bound pointer and keyboard input to the verified Cargo content canvas.

### Guarded Tools

- `publish_site` — Available only from the human companion after a prepared review and explicit confirmation.
- `upload_assets` and custom-code operations — Deferred until their Cargo postconditions are calibrated.
- `discard_draft` — Discard unpublished changes after explicit confirmation.
- `delete_page` — Delete a page after explicit confirmation.

The first release excludes billing, subscriptions, payment methods, permanent account deletion, and silent changes to domains or collaborator permissions.

## UX Flows

### Inspect Cargo

1. Start the local CargoPilot bridge.
2. Select an already signed-in Cargo dashboard or editor tab in Chrome.
3. Create a short-lived request in CargoPilot and approve the selected tab in the extension popup.
4. Inspect the fresh visible context; repeat the explicit attach when it expires or the user changes screens.

This flow needs UI because site selection, hierarchy, status, and screenshots are easier to understand visually. The companion workspace renders the current connection, selected site, page tree, and latest preview while returning a compact structured result to the agent.

### Build or Revise a Page

1. Inspect the target page and any reference page.
2. Create, rename, or replace text on the target page, or work directly through the shared canvas.
3. Apply snapshot-bound canvas actions against the verified page and viewport.
4. Verify the resulting content and settings.
5. Render desktop and mobile previews.

This flow needs UI for the before/after preview, operation progress, and failure recovery. Content and design intent remain conversational; the companion view shows execution state and evidence rather than reproducing Cargo's editor controls.

### Review and Publish

1. Generate a current desktop/mobile preview.
2. Review the pending-change summary and target site.
3. Prepare a short-lived confirmation bound to the exact draft state.
4. Explicitly approve publication.
5. Publish and verify the public URL.

This flow needs UI because publication is consequential and visual comparison materially improves the approval decision.

## Architecture

### Components

1. **Companion web client** — A single accessible workspace for human canvas interaction, connection, site, page, activity, preview, and confirmation state. It also registers WebMCP tools when supported.
2. **Local MCP server** — Exposes the bridge tools over stdio to MCP hosts and forwards validated calls to the local bridge API.
3. **Local bridge server** — Serves the companion client and JSON API, validates inputs, serializes mutations, manages confirmations, writes a sanitized audit log, and exposes generated screenshots.
4. **Chrome selected-tab connector** — Uses Manifest V3 `activeTab` and `scripting` only after a user click; captures the visible viewport without reading browser credentials or storage.
5. **Cargo 3 context adapter** — Recognizes dashboard, editor, settings, and preview context from a bounded semantic envelope. Legacy Playwright write code is not part of the default active-tab connection.
6. **Artifact store** — Stores screenshots, non-secret action metadata, and short-lived confirmation records under local application data.

### Browser Sessions

Chrome and ChatGPT's in-app browser are separate capabilities:

- Chrome uses the Manifest V3 CargoPilot extension with `activeTab`, `scripting`, and loopback-only host access. The user explicitly selects and attaches one already signed-in Cargo tab.
- ChatGPT's in-app browser cannot install Chrome extensions. It may use the browser-host handoff only if the host can inspect the selected tab; lack of that capability is shown as unavailable, not emulated.
- The companion client communicates with the loopback bridge but cannot read Cargo cross-origin or inherit its cookies.
- The server never returns cookies, tokens, passwords, form values, raw DOM, selectors, query strings, or browser storage.
- No separate or hidden Cargo browser profile is required by the active-tab product flow.

### Companion Workspace

The application uses one shared workspace with three responsive regions:

- **Page rail** — The selected site, page tree, page creation, search, and connection state.
- **Shared canvas** — A verified desktop or mobile view of the exact Cargo draft currently selected by the human and agent. In Live mode it accepts safe pointer and keyboard input and forwards it to Cargo; Review mode remains non-interactive.
- **Inspector** — Human draft editing, attached assets, agent activity, and guarded publication controls for that same page.

The UI follows the active Cargo operation automatically. Human selections and Site Tool results converge on the same selected page, preview, and audit stream, so the user does not need to repeat selections already made conversationally. On narrow screens the page tree becomes a horizontal strip to keep the shared artifact in view.

### Shared Canvas API

#### `interact_cargo_canvas`

- **Purpose:** Let a human or agent operate the currently selected Cargo content surface using the coordinates of the latest verified preview.
- **Input:** `{ pageId, viewport, snapshotId, action, x?, y?, toX?, toY?, text?, key? }`
- **Actions:** `click`, `double_click`, `drag`, `type`, `key`.
- **Output:** `{ pageId, viewport, preview, stateVersion, verified }`.
- **Local API:** `POST /api/canvas/interact`.
- **Constraint:** Coordinate actions are limited to the Cargo content region. The snapshot lease is bound to page, viewport, route, and draft version; typing additionally requires the focus acquired by the preceding pointer action. Editor chrome, settings, and publication controls are not addressable.

### WebMCP Registration

- Register tools against the current `document.modelContext` surface.
- Feature-detect the API; do not load a production polyfill that could falsely imply native Site Tools support.
- Use an `AbortController` for registration lifecycle cleanup.
- Pass the execution `AbortSignal` through fetch calls to the local API.
- Keep tool names below 30 characters, descriptions below 500 characters, parameter descriptions below 150 characters, and normal results below 1,500 characters.
- Mark Cargo-derived content with `untrustedContentHint: true`.
- Mark only genuinely read-only tools with `readOnlyHint: true`.

### Tool Result Envelope

Each tool returns a small JSON-serializable object:

```ts
type ToolResult<T> = {
  ok: boolean;
  summary: string;
  data?: T;
  stateVersion?: string;
  artifactUrls?: string[];
  recovery?: string;
};
```

Raw DOM, selectors, internal Cargo routes, authentication data, and stack traces never appear in tool results.

## WebMCP Tools and Local API

### `get_cargo_workspace`

- **Purpose:** Return bridge status, authentication state, available sites, selected site, draft state, and selected-site pages.
- **Input:** `{ refresh?: boolean }`
- **Output:** `{ connected, authenticated, sites[], selectedSite?, pages[], draftState? }`
- **Annotations:** `readOnlyHint: true`, `untrustedContentHint: true`
- **Local API:** observational reads use `GET /api/workspace`; explicit browser reload uses origin-protected `POST /api/workspace/refresh`.
- **View behavior:** Refreshes the site rail with the complete small workspace snapshot.

### `select_cargo_site`

- **Purpose:** Select one Cargo site as the mutation boundary.
- **Input:** `{ siteId: string }`
- **Output:** `{ selectedSite, pages[], draftState }`
- **Annotations:** `untrustedContentHint: true`
- **Local API:** `POST /api/sites/select`

### `get_cargo_page`

- **Purpose:** Inspect a page's content, metadata, settings, and assets before editing it.
- **Input:** `{ pageId: string }`
- **Output:** `{ page, content, settings, assets[] }`
- **Annotations:** `readOnlyHint: true`, `untrustedContentHint: true`
- **Local API:** `GET /api/pages/:pageId`

### `apply_cargo_page`

- **Purpose:** Create a page, replace page text, or rename a page in the current draft.
- **Input:** discriminated create `{ operation: "create", title, content?: { text? } }`, update `{ operation: "update", pageId, content: { text } }`, or rename `{ operation: "rename", pageId, title }`.
- **Output:** `{ page, changes[], verified, draftState }`
- **Annotations:** `untrustedContentHint: true`
- **Local API:** `POST /api/pages/apply`
- **Constraint:** Deletion is excluded from this tool.

### `preview_cargo`

- **Purpose:** Render current draft previews at desktop and mobile sizes.
- **Input:** `{ pageId?, viewports?: ("desktop" | "mobile")[] }`
- **Output:** `{ previews[], draftState, capturedAt }`
- **Annotations:** `readOnlyHint: true`, `untrustedContentHint: true`
- **Local API:** `POST /api/preview`
- **View behavior:** Updates the review area with labeled screenshots.

### `get_cargo_editor_context`

- **Purpose:** Return the current active Cargo page, visible editor content, assets, and a fresh content-region screenshot so the agent can resolve “this” and similar references.
- **Input:** `{}`
- **Output:** `{ site, page, content, assets[], preview, stateVersion, refreshStatus: "fresh", refreshedAt }`
- **Annotations:** `readOnlyHint: true`, `untrustedContentHint: true`
- **Local API:** `GET /api/editor/context`
- **Constraint:** Captures only the page already active in Cargo; it never navigates or changes the draft.

### `get_cargo_screen_context`

- **Purpose:** Capture trustworthy current context for whatever authenticated Cargo screen is visible in the bridge-controlled browser.
- **Input:** `{}`
- **Output:** `{ contextId, screenKind, route, title, visibleText, headings[], actions[], links[], site?, page?, preview, stateVersion, freshness: { status: "fresh", capturedAt, expiresAt } }`
- **Annotations:** `readOnlyHint: true`, `untrustedContentHint: true`
- **Local API:** `GET /api/screen/context`
- **Constraint:** Never navigates or mutates. Results expire quickly and cannot authorize a write.

### `prepare_cargo_publish`

- **Purpose:** Return the exact selected site, draft version, pending-change summary, and a short-lived confirmation ID.
- **Input:** `{ siteId: string }`
- **Output:** `{ confirmationId, expiresAt, site, stateVersion, changes[], previews[] }`
- **Annotations:** `untrustedContentHint: true`
- **Local API:** `POST /api/publish/prepare`
- **View behavior:** Opens the publication review state. Preparing does not publish.

### Human publication commit

- **Purpose:** Publish only the draft that was previously prepared and explicitly approved.
- **Input:** `{ confirmationId: string, confirm: true }`, submitted by the companion with its human-approval header.
- **Output:** `{ published, publicUrl, publishedAt, verified, screenshots[] }`
- **Local API:** `POST /api/publish/commit`
- **Constraint:** This endpoint is not registered as an MCP/WebMCP tool. The confirmation is single-use, expires quickly, and is rejected if the selected site or draft version changed.

### Deferred Guarded Tools

`discard_cargo_draft` and `delete_cargo_page` use the same prepare/commit confirmation pattern but are deferred until the non-destructive Cargo adapter is proven against a real authenticated account.

## Internal Cargo Adapter Contract

```ts
interface CargoAdapter {
  getSessionStatus(signal?: AbortSignal): Promise<SessionStatus>;
  openSession(destination?: string): Promise<SessionStatus>;
  listSites(signal?: AbortSignal): Promise<CargoSite[]>;
  selectSite(siteId: string, signal?: AbortSignal): Promise<SiteSnapshot>;
  getPage(pageId: string, signal?: AbortSignal): Promise<PageSnapshot>;
  applyPage(input: ApplyPageInput, signal?: AbortSignal): Promise<MutationResult>;
  uploadAssets(input: UploadAssetsInput, signal?: AbortSignal): Promise<AssetResult>;
  setCode(input: SetCodeInput, signal?: AbortSignal): Promise<MutationResult>;
  preview(input: PreviewInput, signal?: AbortSignal): Promise<PreviewResult>;
  publish(expectedStateVersion: string, signal?: AbortSignal): Promise<PublishResult>;
}
```

All Cargo controller operations execute through one queue because reads, previews, navigation, and mutations share one browser page. The adapter must return a fresh state version after verification.

## Confirmation Protocol

1. `prepare_cargo_publish` refreshes Cargo state and captures preview evidence.
2. The server creates a random, single-use confirmation record bound to user session, site ID, state version, and expiry.
3. The companion UI displays the exact target and pending changes.
4. The companion commit requires the confirmation ID, literal `confirm: true`, and the human-approval header; MCP surfaces do not expose it.
5. The server rechecks the site and state version immediately before clicking Publish.
6. Any mismatch invalidates the confirmation and fails closed.
7. Successful publication consumes the confirmation and triggers live-URL verification.

## Error Model

Errors use stable public codes such as `CARGO_NOT_CONNECTED`, `CARGO_AUTH_REQUIRED`, `SITE_NOT_SELECTED`, `STATE_CHANGED`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_EXPIRED`, `CARGO_UI_UNRECOGNIZED`, and `OPERATION_TIMEOUT`.

Every recoverable error includes one actionable recovery instruction. Diagnostic screenshots and detailed traces remain local and are referenced by opaque artifact IDs.

## Product Context

### Existing Product

- Cargo 3 is the target editor.
- Cargo 2 support is outside the first release and may be added as a separate adapter.
- The bridge discovers the user's available Cargo 3 sites after authentication.

### Integration Surface

- WebMCP site tools run on the local companion page.
- Cargo editing is performed through its browser UI because no documented public Cargo editing API is available.
- Private or undocumented Cargo network endpoints are not treated as a stable public contract.

### Authentication

- Authentication happens directly in the user's selected Cargo tab before attachment.
- Passwords are never requested, logged, transmitted, copied, or stored by the bridge or extension.
- Session cookies remain in the user's browser and are never read by CargoPilot.
- The extension shares only explicit, short-lived visible context after a user click.

### Runtime

- Local-first macOS application/service.
- TypeScript implementation plus a Manifest V3 Chrome extension.
- The default context connector is an explicit user-selected Chrome tab; Playwright's persistent profile is legacy implementation code, not a required product dependency.
- Companion UI served locally and optionally opened in ChatGPT's built-in browser.
- WebMCP feature detection with an honest unavailable state when the host cannot supply selected-tab context.

## Safety and Permissions

- Read-only tools must be annotated as read-only.
- Tool results containing page content or other external data must be marked untrusted where supported.
- Publishing and destructive actions must declare accurate annotations and require explicit confirmation.
- A tool invocation may affect only the currently selected site unless the site identifier is supplied and verified.
- Before publishing, the bridge must show the target site, pending draft summary, and preview evidence.
- The bridge must not publish automatically as part of a broader edit instruction.
- The bridge must maintain a local action log without secrets.
- Tool descriptions and outputs must remain concise enough for reliable agent selection.

## Reliability Requirements

- Prefer accessible roles, labels, stable attributes, and observed application state over screen coordinates.
- Encapsulate Cargo-specific selectors behind a versioned adapter.
- Verify every state-changing operation using resulting UI or draft state.
- Fail closed when the selected site, editor state, or confirmation is ambiguous.
- Capture a diagnostic screenshot and sanitized error context when an operation fails.
- Detect session expiry and ask the user to sign in again instead of retrying credentials.
- Avoid concurrent mutations against the same Cargo site.
- Support cancellation and practical operation timeouts.

## Accessibility and UX

- The companion interface must be keyboard accessible.
- Status must not rely on color alone.
- Screenshots require descriptive labels and clear desktop/mobile dimensions.
- Loading, success, empty, disconnected, and error states must be explicit.
- The primary interface should remain understandable without exposing raw selectors, cookies, internal routes, or automation traces.

## Verification Strategy

### Automated

- Unit tests for tool schemas, confirmation gates, action logging, and adapter contracts.
- WebMCP registration and execution tests using a mock `document.modelContext`.
- Browser tests for the companion interface.
- Cargo adapter tests against local fixtures for selector and state parsing.

### Authenticated Smoke Test

- Use a normal Chrome tab where the user is already signed in to Cargo.
- Select the Cargo dashboard and attach it through the extension popup.
- Verify a fresh screenshot, recognized screen kind, semantic outline, sanitized route, and 15-second expiry.
- Repeat against an editor tab without clicking, typing, uploading, or publishing.
- Verify stale/unavailable states fail closed and name the recovery action.
- Do not make or publish Cargo changes during connector smoke testing.

## Constraints and Risks

- Cargo UI changes may require adapter maintenance.
- The WebMCP specification and ChatGPT Site Tools are experimental and may change.
- Site tools are available only while the companion page is open in a supporting browser.
- The bridge cannot become native to the Cargo editor without Cargo's cooperation.
- Visual free-form editing may require iterative screenshot review rather than a single deterministic action.
- Real-time edits by other collaborators can conflict with automated actions; the bridge must detect unexpected state changes where possible.

## Success Criteria

The initial release is successful when:

1. ChatGPT's built-in browser discovers the companion page's WebMCP tools.
2. The extension attaches one user-selected, already authenticated Cargo 3 tab without handling credentials or another profile.
3. It can list sites and pages and reports draft/live state only when Cargo exposes a verified signal; otherwise it says the status is unavailable.
4. It returns fresh read-only dashboard/editor context and clearly reports stale or unavailable state.
5. It cannot mutate, upload, restore, or publish from attached context.
6. Any future mutation capability remains disabled until it has a separate visible approval and verified postcondition.

## Deferred Work

- Cargo 2 adapter.
- Billing and subscription management.
- Domain purchasing or DNS management.
- Unattended cloud-hosted Cargo sessions.
- Multi-user queueing and organization administration.
- Native integration maintained by Cargo.
