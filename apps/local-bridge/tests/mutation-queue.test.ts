import { describe, expect, it } from "vitest";
import { MutationQueue } from "../src/server/mutation-queue";

describe("MutationQueue", () => {
  it("serializes mutations for the same Cargo site", async () => {
    const queue = new MutationQueue();
    const order: string[] = [];
    const first = queue.run("site-1", async () => {
      order.push("first-start");
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push("first-end");
    });
    const second = queue.run("site-1", async () => {
      order.push("second-start");
      order.push("second-end");
    });
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "first-end", "second-start", "second-end"]);
  });
});
