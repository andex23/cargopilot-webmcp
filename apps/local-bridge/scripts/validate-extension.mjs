import { access, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.cwd(), "chrome-extension");
const requiredFiles = ["manifest.json", "service-worker.js", "bridge-response.js", "popup.html", "popup.css", "popup.js", "README.md"];
await Promise.all(requiredFiles.map((file) => access(path.join(root, file))));

const [manifestText, worker, responseParser, popupHtml, popupJs] = await Promise.all([
  readFile(path.join(root, "manifest.json"), "utf8"),
  readFile(path.join(root, "service-worker.js"), "utf8"),
  readFile(path.join(root, "bridge-response.js"), "utf8"),
  readFile(path.join(root, "popup.html"), "utf8"),
  readFile(path.join(root, "popup.js"), "utf8"),
]);
const manifest = JSON.parse(manifestText);

const assert = (condition, message) => { if (!condition) throw new Error(message); };
assert(manifest.manifest_version === 3, "The CargoPilot extension must use Manifest V3.");
assert(manifest.action?.default_popup === "popup.html", "The explicit consent popup is not wired in the manifest.");
assert(JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(["activeTab", "scripting", "storage"].sort()), "Extension permissions must remain limited to activeTab, scripting, and session-only extension state.");
assert(JSON.stringify(manifest.host_permissions) === JSON.stringify(["http://127.0.0.1:3210/*"]), "Extension host access must remain loopback-only.");
assert(!manifest.permissions.some((permission) => ["cookies", "debugger", "tabs", "webRequest"].includes(permission)), "A forbidden broad permission was added.");
assert(worker.includes("chrome.runtime.onMessage"), "The popup-to-worker attach contract is missing.");
assert(worker.includes("fetchBridgeJson") && !worker.includes("response.json()"), "Service-worker responses must use the resilient JSON parser.");
assert(responseParser.includes("EMPTY_RESPONSE") && responseParser.includes("INVALID_JSON"), "Empty and non-JSON bridge responses are not handled explicitly.");
assert(worker.includes("chrome.scripting.executeScript") && worker.includes("chrome.tabs.captureVisibleTab"), "The visible-tab context capture path is incomplete.");
assert(worker.includes("/api/active-tab/request") && worker.includes("createBridgeRequest"), "The explicit attach click must be able to create its own short-lived bridge request.");
assert(worker.includes("point-active-tab") && worker.includes("selectVisibleCargoTarget"), "The visible point-target flow is missing.");
assert(worker.includes("normalizedX") && worker.includes("stopImmediatePropagation"), "Point mode must bind coordinates to the viewport and intercept the click before Cargo receives it.");
assert(worker.includes("enable-edit-session") && worker.includes("X-Cargo-Edit-Token"), "The visible selected-tab edit approval and authenticated executor loop are missing.");
assert(worker.includes("replace_text") && worker.includes("set_backdrop"), "The calibrated caption and backdrop action recipes are missing.");
assert(worker.includes('button[name="backdrop"]') && worker.includes('select[name="backdrop"]'), "Backdrop changes must use Cargo's native trigger and select control.");
assert(worker.includes("NodeFilter.SHOW_TEXT") && worker.includes("approvedRoute"), "Text replacement must target an exact text node and stay bound to the approved editor route.");
assert(worker.includes("`${location.origin}${location.pathname}`"), "The context URL must discard query strings and hashes.");
for (const forbidden of ["chrome.cookies", "localStorage", "sessionStorage", "outerHTML", "document.cookie"]) {
  assert(!worker.includes(forbidden), `Forbidden browser data access detected: ${forbidden}`);
}
assert(popupHtml.includes("Share with Codex"), "The one-step explicit share action is missing from the popup.");
assert(popupHtml.includes("Point to something"), "The explicit point-target action is missing from the popup.");
assert(popupHtml.includes("No cookies, passwords, form values, raw DOM, or selectors"), "The popup does not disclose the excluded data boundary.");
assert(popupHtml.includes("Enable verified edits") && popupHtml.includes("Publishing stays locked"), "The separate edit approval and publication boundary are missing.");
assert(popupJs.includes("freshness") && popupJs.includes("expiresAt"), "Fresh/stale state is not visible in the popup.");
assert(popupJs.includes("elements.attach.disabled = false"), "Attach must be enabled when a Cargo tab and local bridge are ready.");

console.log(JSON.stringify({
  valid: true,
  version: manifest.version,
  files: requiredFiles,
  permissions: manifest.permissions,
  hostPermissions: manifest.host_permissions,
  popup: manifest.action.default_popup,
}, null, 2));
