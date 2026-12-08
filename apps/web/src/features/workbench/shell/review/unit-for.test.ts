import { describe, expect, it } from "vitest";

import { unitFor, unitLabel } from "./unit-for";

describe("unitFor", () => {
  it("calls page images, scans and PDF pages pages", () => {
    expect(unitFor("image")).toBe("page");
    expect(unitFor("tiff")).toBe("page");
    expect(unitFor("pdf")).toBe("page");
  });

  it("calls everything else, and an unknown kind, items", () => {
    expect(unitFor("text")).toBe("item");
    expect(unitFor("table")).toBe("item");
    expect(unitFor("markdown")).toBe("item");
    expect(unitFor(null)).toBe("item");
    expect(unitFor(undefined)).toBe("item");
  });

  it("words the unit from the catalog", () => {
    expect(unitLabel("page")).toBe("Page");
    expect(unitLabel("item")).toBe("Item");
  });
});
