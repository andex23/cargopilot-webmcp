import { fetchBridgeJson, isTransientBridgeResponseError } from "./bridge-response.js";

const BRIDGE = "http://127.0.0.1:3210";
const ACTION_SESSION_KEY = "cargopilotActionSession";
const AUTO_CONTEXT_REFRESH_MS = 8_000;
let actionPoll;
let lastAutoContextRefresh = 0;

async function showBadge(text, color, title) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  await chrome.action.setTitle({ title });
  if (text) setTimeout(() => chrome.action.setBadgeText({ text: "" }), 5000);
}

function isCargoUrl(value) {
  try {
    const host = new URL(value || "").hostname.toLowerCase();
    return host === "cargo.site" || host.endsWith(".cargo.site");
  } catch {
    return false;
  }
}

function readVisibleCargoContext() {
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= innerHeight && style.visibility !== "hidden" && style.display !== "none";
  };
  const texts = (selector, limit = 40) => [...document.querySelectorAll(selector)]
    .filter(visible)
    .map((element) => (element.innerText || element.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, limit);
  const bodyText = (document.body?.innerText || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 12000);
  const lower = `${location.pathname} ${document.title} ${bodyText.slice(0, 2000)}`.toLowerCase();
  const screenKind = /settings|site settings/.test(lower)
    ? "settings"
    : /publish changes|contenteditable|page settings/.test(lower) || Boolean(document.querySelector('[contenteditable="true"]'))
      ? "editor"
      : /preview/.test(lower)
        ? "preview"
        : /your sites|all sites|new site/.test(lower)
          ? "site_list"
          : location.pathname === "/" ? "dashboard" : "unknown";
  const headings = texts('h1,h2,h3,[role="heading"]');
  return {
    sourceUrl: `${location.origin}${location.pathname}`,
    title: document.title.slice(0, 500),
    screenKind,
    visibleText: bodyText,
    headings,
    actions: texts('button,[role="button"]'),
    links: texts("a[href]"),
    pageTitle: screenKind === "editor" ? headings[0] || document.title : undefined,
    viewport: { width: innerWidth, height: innerHeight },
  };
}

async function readActionSession() {
  const stored = await chrome.storage.session.get(ACTION_SESSION_KEY);
  return stored[ACTION_SESSION_KEY];
}

async function writeActionSession(value) {
  if (value) await chrome.storage.session.set({ [ACTION_SESSION_KEY]: value });
  else await chrome.storage.session.remove(ACTION_SESSION_KEY);
}

async function getBridgeState() {
  return fetchBridgeJson(`${BRIDGE}/api/active-tab`, { cache: "no-store" }, "Checking the local bridge", { retryTransient: true });
}

async function createBridgeRequest() {
  return fetchBridgeJson(`${BRIDGE}/api/active-tab/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cargo-Actor": "human" },
    body: "{}",
  }, "Preparing read-only sharing", { retryTransient: true });
}

async function attachVisibleTab(tab, target) {
  if (!tab?.id || !isCargoUrl(tab.url)) throw new Error("Open the Cargo tab you want to share, then try again.");
  const state = await getBridgeState();
  const request = state?.data?.request?.status === "awaiting"
    ? state.data.request
    : (await createBridgeRequest())?.data?.request;
  if (request?.status !== "awaiting") throw new Error("CargoPilot could not prepare this read-only attachment.");
  const [{ result: context }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readVisibleCargoContext });
  const screenshotDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 70 });
  const capturedAt = new Date().toISOString();
  let result;
  try {
    result = await fetchBridgeJson(`${BRIDGE}/api/active-tab/context`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cargo-Actor": "human" },
      body: JSON.stringify({ requestId: request.id, ...context, ...(target ? { target } : {}), screenshotDataUrl, capturedAt }),
    }, "Attaching the visible Cargo context");
  } catch (error) {
    if (!isTransientBridgeResponseError(error)) throw error;
    const recovered = await getBridgeState();
    const attached = recovered?.data?.context;
    if (attached?.freshness !== "fresh" || Date.parse(attached.capturedAt) < Date.parse(capturedAt) - 1000) throw error;
    result = recovered;
  }
  await showBadge("ON", "#1a7f5a", "Fresh read-only Cargo context attached.");
  return result;
}

async function refreshApprovedTabContext(session) {
  if (Date.now() - lastAutoContextRefresh < AUTO_CONTEXT_REFRESH_MS) return;
  const [activeTab] = await chrome.tabs.query({ active: true, windowId: session.windowId });
  if (!activeTab?.id || activeTab.id !== session.tabId || !isCargoUrl(activeTab.url)) return;
  await attachVisibleTab(activeTab);
  lastAutoContextRefresh = Date.now();
}

function selectVisibleCargoTarget() {
  return new Promise((resolve) => {
    document.querySelector("#__cargopilot-point-layer")?.remove();
    document.querySelector("#__cargopilot-point-highlight")?.remove();
    const layer = document.createElement("div");
    layer.id = "__cargopilot-point-layer";
    Object.assign(layer.style, { position: "fixed", inset: "0", zIndex: "2147483647", cursor: "crosshair", background: "transparent" });
    const banner = document.createElement("div");
    banner.textContent = "CargoPilot · Click what you mean · Esc to cancel";
    Object.assign(banner.style, { position: "fixed", top: "14px", left: "50%", transform: "translateX(-50%)", padding: "10px 14px", borderRadius: "999px", color: "white", background: "#171a1d", font: "600 12px -apple-system, BlinkMacSystemFont, sans-serif", boxShadow: "0 10px 30px rgba(0,0,0,.24)", pointerEvents: "none" });
    layer.append(banner);
    const highlight = document.createElement("div");
    highlight.id = "__cargopilot-point-highlight";
    Object.assign(highlight.style, { position: "fixed", zIndex: "2147483646", pointerEvents: "none", border: "2px solid #3868ef", borderRadius: "4px", background: "rgba(56,104,239,.08)", boxShadow: "0 0 0 2px rgba(255,255,255,.9)" });
    document.documentElement.append(highlight, layer);
    let timeout;
    const beneath = (x, y) => {
      layer.style.pointerEvents = "none";
      const element = document.elementFromPoint(x, y);
      layer.style.pointerEvents = "auto";
      return element;
    };
    const clean = (value, max) => String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
    const roleFor = (element) => clean(element?.getAttribute?.("role") || ({ A: "link", BUTTON: "button", IMG: "image", INPUT: "input", TEXTAREA: "textbox", IFRAME: "frame" }[element?.tagName] || "element"), 80);
    const finish = (result) => {
      clearTimeout(timeout);
      window.removeEventListener("keydown", onKey, true);
      layer.remove();
      highlight.remove();
      resolve(result);
    };
    const onKey = (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish({ cancelled: true }); } };
    layer.addEventListener("pointermove", (event) => {
      const element = beneath(event.clientX, event.clientY);
      const rect = element?.getBoundingClientRect?.();
      if (!rect) return;
      Object.assign(highlight.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    });
    layer.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const element = beneath(event.clientX, event.clientY);
      const rect = element?.getBoundingClientRect?.() || { left: event.clientX, top: event.clientY, width: 0, height: 0 };
      const label = clean(element?.getAttribute?.("aria-label") || element?.getAttribute?.("alt") || element?.getAttribute?.("title") || element?.innerText || element?.textContent || "Visible Cargo element", 300);
      const targetId = crypto.randomUUID();
      element?.setAttribute?.("data-cargopilot-target", targetId);
      finish({ target: {
        targetId,
        x: Math.round(event.clientX), y: Math.round(event.clientY),
        normalizedX: Math.max(0, Math.min(1, event.clientX / innerWidth)), normalizedY: Math.max(0, Math.min(1, event.clientY / innerHeight)),
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        role: roleFor(element), label,
      } });
    }, true);
    window.addEventListener("keydown", onKey, true);
    timeout = setTimeout(() => finish({ cancelled: true }), 30_000);
  });
}

function inspectCargoActionTarget(command) {
  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const visible = (element) => {
    const rect = element?.getBoundingClientRect?.();
    const style = element ? getComputedStyle(element) : undefined;
    return Boolean(rect && rect.width > 0 && rect.height > 0 && style?.display !== "none" && style?.visibility !== "hidden");
  };
  if (command.operation !== "replace_text") return { canHandle: true };
  const editables = [...document.querySelectorAll('[contenteditable="true"],textarea,input:not([type]),input[type="text"]')].filter(visible);
  const byTarget = command.targetId
    ? [...document.querySelectorAll("[data-cargopilot-target]")].find((element) => element.getAttribute("data-cargopilot-target") === command.targetId)
    : undefined;
  if (byTarget) {
    const editable = byTarget.matches?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]')
      ? byTarget
      : byTarget.closest?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]') || byTarget.querySelector?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]');
    return { canHandle: Boolean(editable), currentText: clean(byTarget.value ?? byTarget.innerText ?? byTarget.textContent) };
  }
  if (!command.expectedText) return { canHandle: false, currentText: "" };
  const expected = clean(command.expectedText);
  let matches = 0;
  let currentText = "";
  for (const editable of editables) {
    if ("value" in editable && clean(editable.value) === expected) {
      matches += 1;
      currentText = clean(editable.value);
      continue;
    }
    const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (clean(walker.currentNode.nodeValue) === expected) {
        matches += 1;
        currentText = expected;
      }
    }
  }
  return { canHandle: matches === 1, currentText, matches };
}

async function executeCargoAction(command, approvedRoute) {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const visible = (element) => {
    const rect = element?.getBoundingClientRect?.();
    const style = element ? getComputedStyle(element) : undefined;
    return Boolean(rect && rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= innerHeight && style?.display !== "none" && style?.visibility !== "hidden");
  };
  const route = approvedRoute;
  if (route !== command.route) return { verified: false, summary: "The approved Cargo tab navigated before the action ran.", route, completedAt: new Date().toISOString() };

  if (command.operation === "replace_text") {
    const byTarget = command.targetId
      ? [...document.querySelectorAll("[data-cargopilot-target]")].find((element) => element.getAttribute("data-cargopilot-target") === command.targetId)
      : undefined;
    const allEditables = [...document.querySelectorAll('[contenteditable="true"],textarea,input:not([type]),input[type="text"]')].filter(visible);
    const editable = byTarget?.matches?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]')
      ? byTarget
      : byTarget?.closest?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]') || byTarget?.querySelector?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]');
    const editables = editable ? [editable] : allEditables;
    let textNode;
    if (command.expectedText) {
      const expected = clean(command.expectedText);
      const matches = [];
      for (const candidate of editables) {
        if (!("value" in candidate)) {
          const root = byTarget && candidate.contains(byTarget) ? byTarget : candidate;
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) if (clean(walker.currentNode.nodeValue) === expected) matches.push(walker.currentNode);
        }
      }
      if (matches.length === 1) textNode = matches[0];
    }
    const target = byTarget || (textNode ? textNode.parentElement : editables.find((element) => "value" in element && clean(element.value) === clean(command.expectedText)));
    const targetEditable = target?.matches?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]')
      ? target
      : target?.closest?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]') || target?.querySelector?.('[contenteditable="true"],textarea,input:not([type]),input[type="text"]');
    if (!targetEditable) return { verified: false, summary: "The pointed Cargo text is no longer editable or visible.", route, completedAt: new Date().toISOString() };
    const before = textNode ? clean(textNode.nodeValue) : clean(target.value ?? target.innerText ?? target.textContent);
    if (command.expectedText && before !== clean(command.expectedText)) {
      return { verified: false, summary: "The Cargo text changed after it was pointed to, so CargoPilot did not overwrite it.", route, completedAt: new Date().toISOString(), observedValue: before };
    }
    targetEditable.focus();
    if (textNode) {
      textNode.nodeValue = command.text;
      targetEditable.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: command.text }));
    } else if ("value" in targetEditable) {
      const prototype = targetEditable.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      setter?.call(targetEditable, command.text);
      targetEditable.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: command.text }));
      targetEditable.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const selection = getSelection();
      const range = document.createRange();
      range.selectNodeContents(target);
      selection?.removeAllRanges();
      selection?.addRange(range);
      if (!document.execCommand("insertText", false, command.text)) target.textContent = command.text;
      targetEditable.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: command.text }));
    }
    await delay(350);
    const observedValue = textNode ? clean(textNode.nodeValue) : clean(target.value ?? target.innerText ?? target.textContent);
    return {
      verified: observedValue === clean(command.text),
      summary: observedValue === clean(command.text) ? "Replaced the pointed Cargo text and verified the visible value." : "Cargo did not retain the requested text.",
      route, completedAt: new Date().toISOString(), observedValue,
    };
  }

  if (command.operation === "set_backdrop") {
    const trigger = document.querySelector('button[name="backdrop"][tooltip="Backdrop"],button[name="backdrop"]');
    if (!trigger) return { verified: false, summary: "Cargo's visible Backdrop control was not found on this screen.", route, completedAt: new Date().toISOString() };
    trigger.click();
    await delay(450);
    const select = document.querySelector('select[name="backdrop"]');
    const option = select ? [...select.options].find((item) => clean(item.textContent).toLowerCase() === clean(command.backdrop).toLowerCase()) : undefined;
    if (!select || !option) return { verified: false, summary: `The visible Cargo backdrop option “${clean(command.backdrop)}” was not found.`, route, completedAt: new Date().toISOString() };
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(select, option.value);
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await delay(650);
    const selectedOption = select.selectedOptions?.[0];
    const stateText = clean(selectedOption?.textContent);
    const selected = select.value === option.value && stateText.toLowerCase() === clean(command.backdrop).toLowerCase();
    return {
      verified: selected,
      summary: selected ? `Set the Cargo backdrop to ${clean(command.backdrop)} and verified the selected control.` : `Cargo received the ${clean(command.backdrop)} backdrop click but did not expose a verified selected state.`,
      route, completedAt: new Date().toISOString(), observedValue: stateText,
    };
  }

  return { verified: false, summary: "CargoPilot received an unsupported selected-tab action.", route, completedAt: new Date().toISOString() };
}

async function runSelectedTabAction(tab, command) {
  if (!tab?.id || !isCargoUrl(tab.url)) throw new Error("The approved Cargo editor tab is no longer available.");
  const approvedUrl = new URL(tab.url);
  const approvedRoute = `${approvedUrl.origin}${approvedUrl.pathname}`;
  if (approvedRoute !== command.route) throw new Error("The approved Cargo editor tab navigated before the action ran.");
  let frameId = 0;
  if (command.operation === "replace_text") {
    const inspections = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: inspectCargoActionTarget, args: [command] });
    const candidates = inspections.filter((entry) => entry.result?.canHandle);
    if (candidates.length !== 1) throw new Error(candidates.length ? "More than one Cargo text target still matches; point to the exact caption again." : "The pointed Cargo text is no longer available.");
    frameId = candidates[0].frameId;
  }
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [frameId] }, func: executeCargoAction, args: [command, approvedRoute] });
  return result;
}

async function enableActionSession(tab) {
  if (!tab?.id || !isCargoUrl(tab.url)) throw new Error("Open the signed-in Cargo editor tab, then try again.");
  const state = await getBridgeState();
  const pair = state?.data?.pair;
  if (!pair?.origin) throw new Error("Open your Cargo site in ChatGPT's browser first so CargoPilot can show the exact pairing origin.");
  const result = await fetchBridgeJson(`${BRIDGE}/api/active-tab/actions/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cargo-Actor": "human" },
    body: JSON.stringify({ gatewayOrigin: pair.origin, sourceUrl: tab.url, title: tab.title || "Cargo editor" }),
  }, "Enabling verified Cargo edits");
  const session = result?.data?.session;
  if (!session?.id || !session?.token) throw new Error("CargoPilot did not return an edit session.");
  await writeActionSession({ ...session, tabId: tab.id, windowId: tab.windowId });
  ensureActionPolling();
  await showBadge("EDIT", "#7a3ff2", `Verified edits enabled for ${pair.origin}.`);
  return result;
}

async function stopActionSession() {
  const session = await readActionSession();
  if (session?.id && session?.token) {
    await fetchBridgeJson(`${BRIDGE}/api/active-tab/actions/session/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cargo-Actor": "human", "X-Cargo-Edit-Token": session.token },
      body: JSON.stringify({ sessionId: session.id }),
    }, "Stopping verified Cargo edits");
  }
  await writeActionSession(undefined);
  return { ok: true, summary: "Verified Cargo edits stopped." };
}

function ensureActionPolling() {
  if (actionPoll) return actionPoll;
  actionPoll = (async () => {
    while (true) {
      const session = await readActionSession();
      if (!session?.id || !session?.token || Date.now() >= Date.parse(session.expiresAt)) break;
      try {
        await refreshApprovedTabContext(session);
        const response = await fetchBridgeJson(`${BRIDGE}/api/active-tab/actions/next?sessionId=${encodeURIComponent(session.id)}`, {
          cache: "no-store",
          headers: { "X-Cargo-Edit-Token": session.token },
        }, "Waiting for a verified Cargo action");
        const command = response?.data;
        if (!command?.id) continue;
        let result;
        try {
          const tab = await chrome.tabs.get(session.tabId);
          result = await runSelectedTabAction(tab, command);
          if (result?.verified) {
            const attached = await attachVisibleTab(tab);
            result.contextId = attached?.data?.contextId || attached?.data?.context?.contextId;
          }
        } catch (error) {
          const tab = await chrome.tabs.get(session.tabId).catch(() => undefined);
          result = {
            verified: false,
            summary: error instanceof Error ? error.message : "The selected Cargo action failed.",
            route: tab?.url ? new URL(tab.url).origin + new URL(tab.url).pathname : session.route,
            completedAt: new Date().toISOString(),
          };
        }
        await fetchBridgeJson(`${BRIDGE}/api/active-tab/actions/${encodeURIComponent(command.id)}/result`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Cargo-Edit-Token": session.token },
          body: JSON.stringify({ sessionId: session.id, result }),
        }, "Reporting the verified Cargo result");
      } catch (error) {
        if (!isTransientBridgeResponseError(error)) {
          await writeActionSession(undefined);
          break;
        }
      }
    }
  })().finally(() => { actionPoll = undefined; });
  return actionPoll;
}

async function pointAtVisibleTab(tab) {
  if (!tab?.id || !isCargoUrl(tab.url)) throw new Error("Open the Cargo tab you want to point at, then try again.");
  await showBadge("PTR", "#3868ef", "Point mode: click one visible Cargo element; Esc cancels.");
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: selectVisibleCargoTarget });
  if (!result?.target) throw new Error("Pointing cancelled. No Cargo context was changed.");
  return attachVisibleTab(tab, result.target);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !["get-state", "attach-active-tab", "point-active-tab", "enable-edit-session", "stop-edit-session"].includes(message.type)) return false;
  (async () => {
    if (message.type === "get-state") return getBridgeState();
    if (message.type === "stop-edit-session") return stopActionSession();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (message.type === "enable-edit-session") return enableActionSession(tab);
    return message.type === "point-active-tab" ? pointAtVisibleTab(tab) : attachVisibleTab(tab);
  })().then(
    (result) => sendResponse({ ok: true, result }),
    async (error) => {
      await showBadge("!", "#b42318", error instanceof Error ? error.message : "Could not attach this Cargo tab.");
      sendResponse({ ok: false, error: error instanceof Error ? error.message : "Could not attach this Cargo tab." });
    },
  );
  return true;
});

chrome.runtime.onStartup.addListener(() => { void ensureActionPolling(); });
chrome.runtime.onInstalled.addListener(() => { void ensureActionPolling(); });
void ensureActionPolling();
