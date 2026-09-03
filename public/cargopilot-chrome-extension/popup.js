const BRIDGE_UI = "http://127.0.0.1:3211";
const elements = { bridge: document.querySelector("#bridge-pill"), heading: document.querySelector("#tab-heading"), url: document.querySelector("#tab-url"), freshness: document.querySelector("#freshness"), message: document.querySelector("#message"), attach: document.querySelector("#attach"), point: document.querySelector("#point"), edit: document.querySelector("#edit"), editState: document.querySelector("#edit-state"), pairOrigin: document.querySelector("#pair-origin"), openBridge: document.querySelector("#open-bridge") };
let activeTab;
let actionSession;
let pair;
let expiresAt;
let timer;
function isCargoUrl(value) { try { const host = new URL(value || "").hostname.toLowerCase(); return host === "cargo.site" || host.endsWith(".cargo.site"); } catch { return false; } }
function setMessage(text, kind = "") { elements.message.textContent = text; elements.message.className = `message ${kind}`.trim(); }
function setBridge(status, label) { elements.bridge.textContent = label; elements.bridge.className = `pill ${status}`; }
function updateFreshness() {
  if (!expiresAt) return;
  const remaining = Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
  elements.freshness.textContent = remaining ? `Fresh · ${remaining}s` : "Stale";
  elements.freshness.className = remaining ? "fresh" : "";
  if (!remaining) { clearInterval(timer); setMessage("Context expired. Create a new sharing request to refresh it."); }
}
async function send(type) { return chrome.runtime.sendMessage({ type }); }
async function load() {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  elements.heading.textContent = activeTab?.title || "No active tab";
  elements.url.textContent = activeTab?.url || "Open a Cargo tab in this window.";
  if (!isCargoUrl(activeTab?.url)) { setBridge("waiting", "Wrong tab"); setMessage("Select the signed-in cargo.site tab you want the agent to see."); elements.attach.disabled = true; elements.point.disabled = true; elements.edit.disabled = true; return; }
  const response = await send("get-state");
  if (!response?.ok) throw new Error(response?.error || "CargoPilot local bridge is unavailable.");
  const state = response.result?.data;
  setBridge("online", "Bridge ready");
  const context = state?.context;
  actionSession = state?.actionSession;
  pair = state?.pair;
  if (context?.freshness === "fresh") { expiresAt = context.expiresAt; updateFreshness(); timer = setInterval(updateFreshness, 1000); setMessage(`The agent has fresh read-only ${context.screenKind.replaceAll("_", " ")} context.`, "success"); }
  elements.attach.disabled = false;
  elements.point.disabled = !context;
  elements.attach.textContent = context?.freshness === "fresh" ? "Refresh shared view" : "Share with Codex";
  const editEnabled = actionSession?.status === "enabled" && Date.now() < Date.parse(actionSession.expiresAt);
  elements.edit.disabled = !editEnabled && !pair?.origin;
  elements.edit.textContent = editEnabled ? "Stop verified edits" : "Enable verified edits";
  elements.edit.className = editEnabled ? "edit stop" : "edit";
  elements.editState.textContent = editEnabled ? "Enabled" : pair?.origin ? "Approval ready" : "Disabled";
  elements.pairOrigin.textContent = editEnabled
    ? `Approved gateway: ${actionSession.gatewayOrigin}`
    : pair?.origin ? `Requesting gateway: ${pair.origin}` : "Open your Cargo site in ChatGPT's browser to request pairing.";
  if (context?.freshness !== "fresh") setMessage("Review the scope above, then attach this visible Cargo tab.");
}
elements.attach.addEventListener("click", async () => {
  elements.attach.disabled = true;
  elements.attach.textContent = "Attaching visible context…";
  setMessage("Capturing only the visible Cargo viewport and bounded semantic text.");
  const response = await send("attach-active-tab");
  if (!response?.ok) { elements.attach.textContent = "Try again"; elements.attach.disabled = false; setMessage(response?.error || "Could not attach this Cargo tab.", "error"); return; }
  setMessage("Attached. The agent can now read this screen for 15 seconds.", "success");
  await load();
});
elements.point.addEventListener("click", async () => {
  elements.attach.disabled = true;
  elements.point.disabled = true;
  setMessage("Point mode is armed. Click one visible thing in Cargo; Esc cancels.");
  const response = await send("point-active-tab");
  if (!response?.ok) { elements.attach.disabled = false; elements.point.disabled = false; setMessage(response?.error || "Could not capture that target.", "error"); return; }
  setMessage("Point captured with fresh read-only context.", "success");
  await load();
});
elements.edit.addEventListener("click", async () => {
  elements.edit.disabled = true;
  const editEnabled = actionSession?.status === "enabled" && Date.now() < Date.parse(actionSession.expiresAt);
  setMessage(editEnabled ? "Stopping selected-tab edits…" : `Approving narrow verified edits from ${pair?.origin || "the requested Cargo site"}…`);
  const response = await send(editEnabled ? "stop-edit-session" : "enable-edit-session");
  if (!response?.ok) { elements.edit.disabled = false; setMessage(response?.error || "Could not update the verified edit session.", "error"); return; }
  setMessage(editEnabled ? "Verified edits stopped." : "Verified caption and backdrop edits are enabled for 30 minutes.", "success");
  await load();
});
elements.openBridge.addEventListener("click", () => chrome.tabs.create({ url: BRIDGE_UI }));
load().catch((error) => { setBridge("offline", "Bridge offline"); setMessage(error instanceof Error ? error.message : "Start the CargoPilot local bridge, then reopen this panel.", "error"); elements.attach.disabled = true; elements.point.disabled = true; elements.edit.disabled = true; });
