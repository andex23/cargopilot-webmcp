import type { ToolResult } from "./types";

const sameOriginBridge = ["3210", "3211"].includes(window.location.port)
  && ["127.0.0.1", "localhost"].includes(window.location.hostname);
const configuredBridge = new URLSearchParams(window.location.search).get("bridge");
export const BRIDGE_BASE = sameOriginBridge
  ? ""
  : (configuredBridge?.replace(/\/$/, "") ?? "http://127.0.0.1:3210");

const bridgeHost = BRIDGE_BASE ? new URL(BRIDGE_BASE).hostname : window.location.hostname;
const bridgeAddressSpace: RequestInit["targetAddressSpace"] | undefined = BRIDGE_BASE
  ? (["127.0.0.1", "localhost", "::1", "[::1]"].includes(bridgeHost) ? "loopback" : "local")
  : undefined;

export const requiresLocalBridgePermission = bridgeAddressSpace !== undefined;

export function bridgeUrl(path: string) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${BRIDGE_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

export function bridgeFetch(path: string, init: RequestInit = {}) {
  const request = new Request(bridgeUrl(path), {
    ...init,
    mode: BRIDGE_BASE ? "cors" : init.mode,
    ...(bridgeAddressSpace ? { targetAddressSpace: bridgeAddressSpace } : {}),
  });
  return fetch(request);
}

function normalizeBridgeUrls<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => normalizeBridgeUrls(item)) as T;
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => {
    if ((key === "artifactUrl" || key === "previewUrl") && typeof item === "string" && item.startsWith("/")) {
      return [key, bridgeUrl(item)];
    }
    return [key, normalizeBridgeUrls(item)];
  });
  return Object.fromEntries(entries) as T;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly recovery?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function api<T>(
  path: string,
  options: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal; humanApproval?: boolean; actor?: "human" | "agent" } = {},
) {
  const response = await bridgeFetch(path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.humanApproval ? { "X-Cargo-Human-Approval": "confirmed-in-companion" } : {}),
      ...(options.actor ? { "X-Cargo-Actor": options.actor } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const result = normalizeBridgeUrls((await response.json()) as ToolResult<T> & { code?: string });
  if (!response.ok || !result.ok) {
    throw new ApiError(result.summary || "Cargo bridge request failed.", result.code, result.recovery);
  }
  return result;
}
