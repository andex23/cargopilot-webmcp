import { randomUUID } from "node:crypto";
import type { ToolResult } from "../shared/types.js";
import { BridgeError } from "./errors.js";

const PAIR_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30 * 60_000;
const COMMAND_TTL_MS = 45_000;
// Keep the extension awake often enough to refresh the 15-second active-tab
// context while the human-approved edit session remains enabled.
const POLL_TTL_MS = 8_000;
const PUBLIC_COMPANION_ORIGIN = process.env.CARGO_BRIDGE_PUBLIC_ORIGIN ?? "https://cargopilot-webmcp.vercel.app";

export type ActiveTabActionInput =
  | { operation: "replace_text"; text: string; expectedText?: string; targetId?: string; idempotencyKey?: string }
  | { operation: "set_backdrop"; backdrop: string; idempotencyKey?: string };

export type ActiveTabActionCommand = ActiveTabActionInput & {
  id: string;
  route: string;
  createdAt: string;
  expiresAt: string;
};

export type ActiveTabActionResult = {
  verified: boolean;
  summary: string;
  route: string;
  completedAt: string;
  observedValue?: string;
  contextId?: string;
};

type PairRequest = { origin: string; requestedAt: string; expiresAt: string };
type EditSession = {
  id: string;
  token: string;
  gatewayOrigin: string;
  route: string;
  title: string;
  createdAt: string;
  expiresAt: string;
  status: "enabled" | "stopped" | "expired";
};
type PendingCommand = {
  command: ActiveTabActionCommand;
  resolve: (result: ToolResult<ActiveTabActionResult>) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

const iso = (value: number) => new Date(value).toISOString();
const clean = (value: string, max: number) => value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function safeGatewayOrigin(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  const cargoGateway = host === "cargo.site" || host.endsWith(".cargo.site");
  const companionGateway = url.origin === PUBLIC_COMPANION_ORIGIN;
  if (url.protocol !== "https:" || (!cargoGateway && !companionGateway)) {
    throw new BridgeError("CONFIRMATION_REQUIRED", "CargoPilot only pairs with a secure Cargo page or the configured CargoPilot companion.", "Open CargoPilot in ChatGPT's browser and retry.", 403);
  }
  return url.origin;
}

function isSecureCargoOrigin(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  return url.protocol === "https:" && (host === "cargo.site" || host.endsWith(".cargo.site"));
}

function safeCargoRoute(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (host !== "cargo.site" && !host.endsWith(".cargo.site")) throw new Error("The approved editor tab must be on cargo.site.");
  return `${url.origin}${url.pathname}`;
}

export class ActiveTabActionStore {
  private pair?: PairRequest;
  private session?: EditSession;
  private queue: ActiveTabActionCommand[] = [];
  private pending = new Map<string, PendingCommand>();
  private idempotent = new Map<string, Promise<ToolResult<ActiveTabActionResult>>>();
  private pollWaiters = new Set<(command?: ActiveTabActionCommand) => void>();

  requestPair(origin: string): ToolResult<{ pair: PairRequest; actionSession?: Omit<EditSession, "token"> }> {
    const now = Date.now();
    const normalized = safeGatewayOrigin(origin);
    this.pair = { origin: normalized, requestedAt: iso(now), expiresAt: iso(now + PAIR_TTL_MS) };
    return {
      ok: true,
      summary: `CargoPilot is waiting for visible approval of ${normalized}.`,
      data: { pair: { ...this.pair }, ...(this.publicSession() ? { actionSession: this.publicSession()! } : {}) },
      recovery: "Open the CargoPilot extension on the signed-in Cargo editor tab and choose Enable verified edits.",
    };
  }

  state() {
    this.refresh();
    return {
      pair: this.pair ? { ...this.pair } : undefined,
      actionSession: this.publicSession(),
    };
  }

  enable(input: { gatewayOrigin: string; sourceUrl: string; title: string }) {
    this.refresh();
    const gatewayOrigin = safeGatewayOrigin(input.gatewayOrigin);
    if (!this.pair || this.pair.origin !== gatewayOrigin || Date.now() >= Date.parse(this.pair.expiresAt)) {
      throw new BridgeError("CONFIRMATION_REQUIRED", "There is no current WebMCP pairing request for this Cargo site.", "Open the Cargo site in ChatGPT's browser once, then reopen the extension.", 403);
    }
    this.stopCurrent("A newer edit session replaced this one.");
    const now = Date.now();
    this.session = {
      id: randomUUID(), token: randomUUID(), gatewayOrigin, route: safeCargoRoute(input.sourceUrl),
      title: clean(input.title, 500), createdAt: iso(now), expiresAt: iso(now + SESSION_TTL_MS), status: "enabled",
    };
    this.pair = undefined;
    return {
      ok: true,
      summary: `Verified edits are enabled for ${gatewayOrigin} on this Cargo tab for 30 minutes.`,
      data: { session: { ...this.session } },
    } satisfies ToolResult<{ session: EditSession }>;
  }

  stop(sessionId: string, token: string) {
    this.authorize(sessionId, token);
    this.stopCurrent("The human stopped the selected-tab edit session.");
    return { ok: true, summary: "Verified Cargo edits are stopped.", data: { stopped: true } } satisfies ToolResult<{ stopped: true }>;
  }

  enqueue(origin: string, input: ActiveTabActionInput, signal?: AbortSignal): Promise<ToolResult<ActiveTabActionResult>> {
    this.refresh();
    const gatewayOrigin = safeGatewayOrigin(origin);
    const session = this.session;
    const trustedCompanionDelegation = gatewayOrigin === PUBLIC_COMPANION_ORIGIN && Boolean(session && isSecureCargoOrigin(session.gatewayOrigin));
    if (!session || session.status !== "enabled" || (session.gatewayOrigin !== gatewayOrigin && !trustedCompanionDelegation)) {
      throw new BridgeError("CONFIRMATION_REQUIRED", "This Cargo page does not have a live approved edit session.", "Open the CargoPilot extension on the signed-in editor tab and enable verified edits.", 403);
    }
    const key = input.idempotencyKey ? `${gatewayOrigin}:${clean(input.idempotencyKey, 160)}` : undefined;
    if (key && this.idempotent.has(key)) return this.idempotent.get(key)!;
    const now = Date.now();
    const command: ActiveTabActionCommand = {
      ...input,
      ...(input.operation === "replace_text" && !input.targetId ? this.lastTarget() : {}),
      id: randomUUID(), route: session.route, createdAt: iso(now), expiresAt: iso(now + COMMAND_TTL_MS),
    };
    if (command.operation === "replace_text" && !command.targetId && !command.expectedText) {
      throw new BridgeError("INVALID_INPUT", "Replacing text needs the current pointed target or exact existing text.", "Point to the caption in Chrome, or provide expectedText.", 400);
    }
    const promise = new Promise<ToolResult<ActiveTabActionResult>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(command.id);
        this.queue = this.queue.filter((item) => item.id !== command.id);
        reject(new BridgeError("STATE_CHANGED", "The approved Cargo tab did not complete the action in time.", "Keep Chrome and the signed-in Cargo editor open, then retry.", 504));
      }, COMMAND_TTL_MS);
      this.pending.set(command.id, { command, resolve, reject, timeout });
      this.queue.push(command);
      this.wakePoller();
      if (signal) signal.addEventListener("abort", () => {
        clearTimeout(timeout);
        this.pending.delete(command.id);
        this.queue = this.queue.filter((item) => item.id !== command.id);
        reject(signal.reason instanceof Error ? signal.reason : new Error("Cargo action cancelled."));
      }, { once: true });
    });
    if (key) {
      this.idempotent.set(key, promise);
      void promise.catch(() => this.idempotent.delete(key));
    }
    return promise;
  }

  async next(sessionId: string, token: string, signal?: AbortSignal): Promise<ActiveTabActionCommand | undefined> {
    this.authorize(sessionId, token);
    const immediate = this.queue.shift();
    if (immediate) return immediate;
    return new Promise((resolve) => {
      let timeout: ReturnType<typeof setTimeout>;
      const done = (command?: ActiveTabActionCommand) => {
        clearTimeout(timeout);
        this.pollWaiters.delete(done);
        resolve(command);
      };
      this.pollWaiters.add(done);
      timeout = setTimeout(() => done(), POLL_TTL_MS);
      signal?.addEventListener("abort", () => done(), { once: true });
    });
  }

  complete(sessionId: string, token: string, commandId: string, result: ActiveTabActionResult) {
    this.authorize(sessionId, token);
    const pending = this.pending.get(commandId);
    if (!pending) throw new BridgeError("STATE_CHANGED", "The Cargo action is no longer pending.", "Refresh CargoPilot state before retrying.", 409);
    clearTimeout(pending.timeout);
    this.pending.delete(commandId);
    const normalized: ActiveTabActionResult = {
      verified: result.verified === true,
      summary: clean(result.summary, 1_000),
      route: safeCargoRoute(result.route),
      completedAt: result.completedAt,
      ...(result.observedValue ? { observedValue: clean(result.observedValue, 2_000) } : {}),
      ...(result.contextId ? { contextId: clean(result.contextId, 160) } : {}),
    };
    const response: ToolResult<ActiveTabActionResult> = normalized.verified && normalized.route === pending.command.route
      ? { ok: true, summary: normalized.summary, data: normalized, stateVersion: `chrome-action:${commandId}` }
      : { ok: false, summary: normalized.summary || "Cargo did not verify the requested change.", data: normalized, recovery: "Inspect the current Cargo screen, point to the intended target again, and retry." };
    pending.resolve(response);
    return { ok: true, summary: "Cargo action result accepted by the bridge.", data: { commandId } } satisfies ToolResult<{ commandId: string }>;
  }

  setLastTarget(targetId?: string) {
    this.lastTargetId = targetId ? clean(targetId, 160) : undefined;
  }

  private lastTargetId?: string;
  private lastTarget() { return this.lastTargetId ? { targetId: this.lastTargetId } : {}; }

  private authorize(sessionId: string, token: string) {
    this.refresh();
    if (!this.session || this.session.status !== "enabled" || this.session.id !== sessionId || this.session.token !== token) {
      throw new BridgeError("CONFIRMATION_REQUIRED", "The selected-tab edit session is not authorized or has expired.", "Open the CargoPilot extension and enable verified edits again.", 403);
    }
  }

  private publicSession(): Omit<EditSession, "token"> | undefined {
    if (!this.session) return undefined;
    const { token: _token, ...session } = this.session;
    return { ...session };
  }

  private refresh() {
    if (this.pair && Date.now() >= Date.parse(this.pair.expiresAt)) this.pair = undefined;
    if (this.session?.status === "enabled" && Date.now() >= Date.parse(this.session.expiresAt)) this.stopCurrent("The selected-tab edit session expired.", "expired");
  }

  private wakePoller() {
    const command = this.queue.shift();
    const waiter = this.pollWaiters.values().next().value as ((command?: ActiveTabActionCommand) => void) | undefined;
    if (command && waiter) waiter(command);
    else if (command) this.queue.unshift(command);
  }

  private stopCurrent(reason: string, status: "stopped" | "expired" = "stopped") {
    if (this.session) this.session.status = status;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new BridgeError("CONFIRMATION_REQUIRED", reason, "Enable verified edits again before retrying.", 403));
    }
    this.pending.clear();
    this.queue = [];
    this.pollWaiters.forEach((resolve) => resolve());
    this.pollWaiters.clear();
  }
}
