const BRIDGE = "http://127.0.0.1:3210";
const registrations = new AbortController();
let pointed;

const clean = (value, max = 500) => String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const schema = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });

async function bridge(path, options = {}) {
  const response = await fetch(`${BRIDGE}${path}`, {
    method: options.method || (options.body === undefined ? "GET" : "POST"),
    headers: options.body === undefined ? {} : { "Content-Type": "application/json", "X-Cargo-Actor": "agent" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    cache: "no-store",
  });
  const raw = await response.text();
  let result;
  try { result = raw ? JSON.parse(raw) : undefined; } catch { throw new Error("CargoPilot returned an unreadable local response."); }
  if (!response.ok || !result?.ok) throw new Error(result?.recovery ? `${result.summary} ${result.recovery}` : result?.summary || "CargoPilot request failed.");
  return result;
}

function installStatusPill() {
  if (document.querySelector("#__cargopilot-webmcp")) return;
  const button = document.createElement("button");
  button.id = "__cargopilot-webmcp";
  button.type = "button";
  button.textContent = "CargoPilot · Pair editor";
  button.setAttribute("aria-label", "Request CargoPilot editor pairing");
  Object.assign(button.style, {
    position: "fixed", right: "14px", bottom: "14px", zIndex: "2147483640", padding: "9px 12px",
    border: "1px solid rgba(255,255,255,.36)", borderRadius: "999px", color: "white", background: "#171a1d",
    boxShadow: "0 8px 28px rgba(0,0,0,.24)", font: "600 12px -apple-system,BlinkMacSystemFont,sans-serif", cursor: "pointer",
  });
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "CargoPilot · Requesting…";
    try {
      await requestPair();
      button.textContent = "CargoPilot · Approve in Chrome";
    } catch {
      button.textContent = "CargoPilot · Start local bridge";
    } finally {
      button.disabled = false;
    }
  });
  document.documentElement.append(button);
}

async function requestPair(signal) {
  return bridge("/api/webmcp/pair", { method: "POST", body: {}, signal });
}

function pageContext() {
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= innerHeight && style.display !== "none" && style.visibility !== "hidden";
  };
  const headings = [...document.querySelectorAll("h1,h2,h3,[role=heading]")].filter(visible).map((element) => clean(element.innerText || element.textContent, 200)).filter(Boolean).slice(0, 30);
  return {
    title: clean(document.title, 300),
    route: `${location.origin}${location.pathname}`,
    headings,
    selection: clean(getSelection()?.toString(), 1_000) || undefined,
    pointed,
  };
}

function pointAtVisibleContent() {
  return new Promise((resolve) => {
    document.querySelector("#__cargopilot-web-point")?.remove();
    const layer = document.createElement("div");
    layer.id = "__cargopilot-web-point";
    Object.assign(layer.style, { position: "fixed", inset: "0", zIndex: "2147483647", cursor: "crosshair", background: "rgba(20,20,20,.02)" });
    const banner = document.createElement("div");
    banner.textContent = "CargoPilot · Click the content you mean · Esc cancels";
    Object.assign(banner.style, { position: "fixed", top: "14px", left: "50%", transform: "translateX(-50%)", padding: "10px 14px", borderRadius: "999px", color: "white", background: "#171a1d", font: "600 12px -apple-system,BlinkMacSystemFont,sans-serif", pointerEvents: "none" });
    layer.append(banner);
    document.documentElement.append(layer);
    const finish = (value) => { window.removeEventListener("keydown", onKey, true); layer.remove(); resolve(value); };
    const onKey = (event) => { if (event.key === "Escape") finish({ cancelled: true }); };
    window.addEventListener("keydown", onKey, true);
    layer.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      layer.style.pointerEvents = "none";
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY) || document.caretPositionFromPoint?.(event.clientX, event.clientY);
      const textNode = caret?.startContainer || caret?.offsetNode;
      const rect = element?.getBoundingClientRect?.();
      const pointedText = textNode?.nodeType === Node.TEXT_NODE ? clean(textNode.nodeValue, 1_000) : "";
      const label = pointedText || clean(element?.getAttribute?.("aria-label") || element?.getAttribute?.("alt") || element?.innerText || element?.textContent, 1_000);
      pointed = {
        role: clean(element?.getAttribute?.("role") || element?.tagName?.toLowerCase() || "element", 80),
        label,
        rect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : undefined,
      };
      finish({ cancelled: false, pointed });
    }, true);
  });
}

function tools() {
  return [
    {
      name: "get_cargopilot_status",
      title: "Check CargoPilot editor connection",
      description: "Check whether this Cargo page has a live human-approved Chrome editor session. This is read-only.",
      inputSchema: schema(),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: async (_input, { signal }) => bridge("/api/webmcp/state", { signal }),
    },
    {
      name: "connect_cargo_editor",
      title: "Request Cargo editor pairing",
      description: "Request visible pairing between this Cargo page and the signed-in Chrome editor. The human must approve it in the CargoPilot extension before edits are possible.",
      inputSchema: schema(),
      annotations: { untrustedContentHint: true },
      execute: async (_input, { signal }) => requestPair(signal),
    },
    {
      name: "get_cargo_page_context",
      title: "Read this Cargo page",
      description: "Read the current Cargo page title, route, headings, selected text, and the last item the human pointed to. Does not return raw DOM or selectors.",
      inputSchema: schema(),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: async () => pageContext(),
    },
    {
      name: "point_at_cargo_content",
      title: "Let the human point to Cargo content",
      description: "Show a temporary pointer overlay on this Cargo page and wait for the human to click the content they mean. The click does not activate the page element.",
      inputSchema: schema(),
      annotations: { untrustedContentHint: true },
      execute: async () => pointAtVisibleContent(),
    },
    {
      name: "replace_cargo_text",
      title: "Replace Cargo text",
      description: "Replace the exact pointed or expected text in the approved signed-in Cargo editor and verify the visible result. Never publishes.",
      inputSchema: schema({
        text: { type: "string", description: "New text to place in Cargo." },
        expectedText: { type: "string", description: "Optional exact existing text. Defaults to the last pointed label." },
        idempotencyKey: { type: "string", description: "Stable unique key for this requested change." },
      }, ["text", "idempotencyKey"]),
      annotations: { untrustedContentHint: true },
      execute: async (input, { signal }) => bridge("/api/webmcp/action", { method: "POST", signal, body: {
        operation: "replace_text", text: input.text, idempotencyKey: input.idempotencyKey,
        ...(input.expectedText || pointed?.label ? { expectedText: input.expectedText || pointed.label } : {}),
      } }),
    },
    {
      name: "set_cargo_backdrop",
      title: "Set Cargo backdrop",
      description: "Choose an exact visible Cargo backdrop option in the approved signed-in editor and verify its selected state. Never publishes.",
      inputSchema: schema({
        backdrop: { type: "string", description: "Exact Cargo backdrop option label, such as Parallax." },
        idempotencyKey: { type: "string", description: "Stable unique key for this requested change." },
      }, ["backdrop", "idempotencyKey"]),
      annotations: { untrustedContentHint: true },
      execute: async (input, { signal }) => bridge("/api/webmcp/action", { method: "POST", signal, body: { operation: "set_backdrop", backdrop: input.backdrop, idempotencyKey: input.idempotencyKey } }),
    },
  ];
}

async function register() {
  installStatusPill();
  void requestPair().catch(() => undefined);
  if (typeof document.modelContext?.registerTool !== "function") return;
  for (const tool of tools()) await document.modelContext.registerTool(tool, { signal: registrations.signal });
  window.addEventListener("pagehide", () => registrations.abort(), { once: true });
}

void register();
