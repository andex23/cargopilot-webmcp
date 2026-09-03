# CargoPilot Chrome connection

This Manifest V3 extension explicitly attaches one user-selected, already signed-in `cargo.site` tab to the local CargoPilot bridge. It does not create, copy, or reuse a separate Chrome profile.

## Attach flow

1. Select the intended Cargo dashboard or editor tab in Chrome.
2. Open the CargoPilot extension. Its popup names the selected tab and shows the exact data boundary.
3. Click **Share with Codex**. That single explicit click creates the bridge's internal short-lived request, captures the visible viewport and a bounded semantic outline, then posts them to `http://127.0.0.1:3210`. There is no companion-page request step.
4. The initial attachment expires after 15 seconds. Once **Enable verified edits** is approved, CargoPilot automatically refreshes read-only context about every eight seconds while that exact Cargo tab remains active. Switching tabs pauses capture; returning to the approved Cargo tab resumes it without another share click.

After sharing, **Point to something** arms a temporary crosshair over Cargo. The next click is intercepted before Cargo receives it, then CargoPilot attaches a fresh screenshot with viewport-relative coordinates, the element rectangle, a bounded semantic role, and a bounded visible or accessible label. Escape cancels. No DOM selector or raw markup is captured.

The extension sends a compressed screenshot, visible text, headings, buttons, links, the URL without query/hash, and viewport dimensions. It never reads or sends cookies, storage, passwords, form values, raw DOM, or selectors.

The attachment is read-only evidence. It cannot authorize a Cargo mutation, asset upload, checkpoint restore, or publication.

## Verified edit session

When a top-level Cargo page in ChatGPT's browser has requested pairing, the popup shows its exact origin. **Enable verified edits** creates a separate 30-minute session bound to that origin, this selected signed-in Cargo editor tab, and its current editor route. It currently permits only:

- replacing one uniquely matched exact text node inside Cargo's `client-frame`, followed by a visible-value check;
- selecting one exact option from Cargo's native `select[name="backdrop"]`, followed by a selected-option check.

Commands are serialized and idempotent. A changed route, stale or ambiguous target, missing native control, expired session, or unverified result fails closed. **Stop verified edits** revokes the session immediately. The extension never accepts agent-supplied JavaScript and still cannot upload, change account settings, or publish.

## Browser boundary

Chrome extensions cannot be installed in ChatGPT's in-app browser. Instead, a user-owned Cargo page can load `https://cargopilot-webmcp.vercel.app/cargopilot-webmcp.js` through Cargo Custom HTML. That top-level script registers native Site Tools with `document.modelContext`; narrow action calls cross the loopback bridge to this already installed Chrome extension. Chrome remains the signed-in executor, while ChatGPT's browser remains the conversational WebMCP surface.

To load this extension locally, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select this `chrome-extension` folder. Chrome requires the user to perform installation.
