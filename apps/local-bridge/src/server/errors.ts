export type BridgeErrorCode =
  | "CARGO_NOT_CONNECTED"
  | "CARGO_AUTH_REQUIRED"
  | "SITE_NOT_SELECTED"
  | "PAGE_NOT_FOUND"
  | "STATE_CHANGED"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_EXPIRED"
  | "CARGO_UI_UNRECOGNIZED"
  | "OPERATION_TIMEOUT"
  | "INVALID_INPUT"
  | "ASSET_PATH_NOT_ALLOWED"
  | "INTERNAL_ERROR";

export class BridgeError extends Error {
  constructor(
    public readonly code: BridgeErrorCode,
    message: string,
    public readonly recovery: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

export function publicError(error: unknown) {
  if (error instanceof BridgeError) {
    return {
      status: error.status,
      body: {
        ok: false,
        summary: error.message,
        code: error.code,
        recovery: error.recovery,
      },
    };
  }

  return {
    status: 500,
    body: {
      ok: false,
      summary: "The Cargo bridge encountered an unexpected error.",
      code: "INTERNAL_ERROR" satisfies BridgeErrorCode,
      recovery: "Review the local diagnostic log, then retry the operation.",
    },
  };
}
