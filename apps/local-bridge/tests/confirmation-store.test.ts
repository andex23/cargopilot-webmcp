import { describe, expect, it } from "vitest";
import { ConfirmationStore } from "../src/server/confirmation-store";
import { BridgeError } from "../src/server/errors";

describe("ConfirmationStore", () => {
  it("binds a confirmation to one site and draft version", () => {
    const store = new ConfirmationStore();
    const confirmation = store.create({
      site: { id: "site-1", name: "Portfolio" },
      stateVersion: "version-1",
      changes: ["Updated Home"],
      previews: [],
    });

    expect(store.consume(confirmation.id, "site-1", "version-1")).toEqual(confirmation);
    expect(() => store.consume(confirmation.id, "site-1", "version-1")).toThrowError(BridgeError);
  });

  it("fails closed when the draft version changes", () => {
    const store = new ConfirmationStore();
    const confirmation = store.create({
      site: { id: "site-1", name: "Portfolio" },
      stateVersion: "version-1",
      changes: [],
      previews: [],
    });

    expect(() => store.consume(confirmation.id, "site-1", "version-2")).toThrowError(
      expect.objectContaining({ code: "STATE_CHANGED" }),
    );
  });

  it("rejects expired confirmations", async () => {
    const store = new ConfirmationStore(1);
    const confirmation = store.create({
      site: { id: "site-1", name: "Portfolio" },
      stateVersion: "version-1",
      changes: [],
      previews: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(() => store.consume(confirmation.id, "site-1", "version-1")).toThrowError(
      expect.objectContaining({ code: "CONFIRMATION_EXPIRED" }),
    );
  });
});
