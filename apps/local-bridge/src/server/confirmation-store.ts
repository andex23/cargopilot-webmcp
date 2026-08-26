import { randomUUID } from "node:crypto";
import type { CargoSite, PreviewArtifact } from "../shared/types.js";
import { BridgeError } from "./errors.js";

export type PublishConfirmation = {
  id: string;
  site: CargoSite;
  stateVersion: string;
  changes: string[];
  previews: PreviewArtifact[];
  expiresAt: string;
  used: boolean;
};

export class ConfirmationStore {
  private readonly confirmations = new Map<string, PublishConfirmation>();

  constructor(private readonly ttlMs = 5 * 60 * 1000) {}

  create(input: Omit<PublishConfirmation, "id" | "expiresAt" | "used">) {
    const record: PublishConfirmation = {
      ...input,
      id: randomUUID(),
      expiresAt: new Date(Date.now() + this.ttlMs).toISOString(),
      used: false,
    };
    this.confirmations.set(record.id, record);
    return record;
  }

  consume(id: string, siteId: string, stateVersion: string) {
    const record = this.confirmations.get(id);
    if (!record || record.used) {
      throw new BridgeError(
        "CONFIRMATION_REQUIRED",
        "A fresh publication confirmation is required.",
        "Prepare publication again and review the exact draft before approving it.",
      );
    }
    if (Date.parse(record.expiresAt) <= Date.now()) {
      this.confirmations.delete(id);
      throw new BridgeError(
        "CONFIRMATION_EXPIRED",
        "The publication confirmation expired.",
        "Prepare publication again to capture the current draft and previews.",
      );
    }
    if (record.site.id !== siteId || record.stateVersion !== stateVersion) {
      record.used = true;
      throw new BridgeError(
        "STATE_CHANGED",
        "The Cargo site or draft changed after publication was prepared.",
        "Generate new previews and prepare publication again.",
      );
    }
    record.used = true;
    return record;
  }
}
