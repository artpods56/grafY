import { describe, expect, it } from "vitest";

import {
  defaultPanelWidth,
  dockedPanelWidth,
  fitLeftClearance,
  frameTier,
  panelPresentation,
} from "./frame-layout";

describe("frameTier", () => {
  it.each([
    [1440, 900, "wide"],
    [1024, 768, "wide"],
    [861, 900, "wide"],
    [860, 900, "medium"],
    [768, 1024, "medium"],
    [720, 900, "compact"],
    [700, 900, "compact"],
    [390, 844, "compact"],
    [844, 390, "compact"],
  ] as const)("reads %i×%i as %s", (width, height, tier) => {
    expect(frameTier(width, height)).toBe(tier);
  });

  it("docks only on the wide tier", () => {
    expect(panelPresentation("wide")).toBe("docked");
    expect(panelPresentation("medium")).toBe("overlay");
    expect(panelPresentation("compact")).toBe("overlay");
  });
});

describe("panel width", () => {
  it("defaults to 320 below 1280 and 360 at or above", () => {
    expect(defaultPanelWidth(1279)).toBe(320);
    expect(defaultPanelWidth(1280)).toBe(360);
    expect(dockedPanelWidth(null, 1440)).toBe(360);
    expect(dockedPanelWidth(null, 1024)).toBe(320);
  });

  it("keeps a stored width inside 240–420", () => {
    expect(dockedPanelWidth(100, 1440)).toBe(240);
    expect(dockedPanelWidth(4000, 1440)).toBe(420);
    expect(dockedPanelWidth(300, 1440)).toBe(300);
  });

  it("narrows the panel so the canvas keeps 480 at 861–1023", () => {
    // 861 − 64 − 480 = 317
    expect(dockedPanelWidth(420, 861)).toBe(317);
    expect(dockedPanelWidth(null, 900)).toBe(320);
    expect(dockedPanelWidth(420, 900)).toBe(356);
    // never below the minimum
    expect(dockedPanelWidth(420, 700)).toBe(240);
  });

  it("reads an unusable stored width as the default", () => {
    expect(dockedPanelWidth(Number.NaN, 1440)).toBe(360);
    expect(dockedPanelWidth(0, 1024)).toBe(320);
  });
});

describe("fitLeftClearance", () => {
  it("counts only an open overlay", () => {
    expect(
      fitLeftClearance({ presentation: "overlay", open: true, width: 320 }),
    ).toBe(320);
    expect(
      fitLeftClearance({ presentation: "overlay", open: false, width: 320 }),
    ).toBe(0);
    expect(
      fitLeftClearance({ presentation: "docked", open: true, width: 360 }),
    ).toBe(0);
  });
});
