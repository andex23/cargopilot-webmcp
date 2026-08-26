import type { ToolResult } from "../shared/types";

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
  const response = await fetch(path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.humanApproval ? { "X-Cargo-Human-Approval": "confirmed-in-companion" } : {}),
      ...(options.actor ? { "X-Cargo-Actor": options.actor } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const result = (await response.json()) as ToolResult<T> & { code?: string };
  if (!response.ok || !result.ok) {
    throw new ApiError(result.summary || "Cargo bridge request failed.", result.code, result.recovery);
  }
  return result;
}
