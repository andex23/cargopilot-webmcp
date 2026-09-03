import { describe, expect, it } from "vitest";
import { classifyCargoScreen } from "../src/server/cargo/cargo3-adapter";

const classify = (overrides: Partial<Parameters<typeof classifyCargoScreen>[0]>) => classifyCargoScreen({
  route: "/",
  origin: "https://cargo.site",
  visibleText: "",
  headings: [],
  actions: [],
  hasActivePage: false,
  ...overrides,
});

describe("Cargo screen context classification", () => {
  it("recognizes preview, settings, editor, site list, dashboard, and unknown screens", () => {
    expect(classify({ route: "/preview/2207014" })).toBe("preview");
    expect(classify({ route: "/site/settings", headings: ["Site settings"] })).toBe("settings");
    expect(classify({ route: "/site/page", hasActivePage: true })).toBe("editor");
    expect(classify({ visibleText: "Your sites\nNew site" })).toBe("site_list");
    expect(classify({ visibleText: "Welcome back" })).toBe("dashboard");
    expect(classify({ origin: "https://example.com", visibleText: "Unknown" })).toBe("unknown");
  });

  it("prioritizes the explicit preview route over controls rendered behind it", () => {
    expect(classify({
      route: "/preview/2207014",
      visibleText: "Your sites New site Publish changes",
      headings: ["Site settings"],
      hasActivePage: true,
    })).toBe("preview");
  });
});
