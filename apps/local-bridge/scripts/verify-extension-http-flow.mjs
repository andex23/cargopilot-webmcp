import assert from "node:assert/strict";
import { fetchBridgeJson } from "../chrome-extension/bridge-response.js";

const bridge = process.env.CARGO_BRIDGE_URL || "http://127.0.0.1:3210";
const headers = { "Content-Type": "application/json", "X-Cargo-Actor": "human", Origin: "chrome-extension://cargopilot-verifier" };

const before = await fetchBridgeJson(`${bridge}/api/active-tab`, { cache: "no-store", headers: { Origin: headers.Origin } }, "Checking the live bridge", { retryTransient: true });
const requested = await fetchBridgeJson(`${bridge}/api/active-tab/request`, { method: "POST", headers, body: "{}" }, "Creating the one-step internal request", { retryTransient: true });
const requestId = requested?.data?.request?.id;
assert.match(requestId, /^[0-9a-f-]{36}$/i);

const capturedAt = new Date().toISOString();
const attached = await fetchBridgeJson(`${bridge}/api/active-tab/context`, {
  method: "POST",
  headers,
  body: JSON.stringify({
    requestId,
    sourceUrl: "https://cargo.site/",
    title: "CargoPilot read-only verifier",
    screenKind: "dashboard",
    visibleText: "Read-only verification; no Cargo interaction performed.",
    headings: ["Cargo"], actions: [], links: [],
    screenshotDataUrl: "data:image/jpeg;base64,AA==",
    capturedAt,
    viewport: { width: 1200, height: 800 },
    target: { x: 420, y: 260, normalizedX: 0.35, normalizedY: 0.325, rect: { x: 380, y: 220, width: 180, height: 120 }, role: "image", label: "Verification target" },
  }),
}, "Attaching read-only verification context");
assert.equal(attached.ok, true);
assert.equal(attached.data?.target?.label, "Verification target");

const after = await fetchBridgeJson(`${bridge}/api/active-tab`, { cache: "no-store", headers: { Origin: headers.Origin } }, "Confirming fresh attached state", { retryTransient: true });
assert.equal(after.data?.request?.status, "attached");
assert.equal(after.data?.context?.freshness, "fresh");

console.log(JSON.stringify({
  ok: true,
  bridge,
  before: before.summary,
  request: requested.data.request.status,
  attached: attached.summary,
  target: attached.data.target,
  finalFreshness: after.data.context.freshness,
  cargoContentChanged: false,
}, null, 2));
