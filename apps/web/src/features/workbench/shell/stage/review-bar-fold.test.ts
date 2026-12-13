import { describe, expect, it } from "vitest";

import { reviewBarFoldWidth } from "./review-bar-fold";

const reviewing = {
  compact: false,
  canEdit: true,
  openMapBeside: false,
  reviewComplete: false,
  candidates: false,
  liveTool: false,
};

/** One pane of a split 1920px window: the Stage less the 64px activity bar, halved. */
const HALF_SPLIT = Math.floor((1920 - 64) / 2) - 8;

describe("reviewBarFoldWidth", () => {
  it("never folds in the phone frame", () => {
    expect(reviewBarFoldWidth({ ...reviewing, compact: true })).toBeNull();
  });

  it("folds an active review into one header row on a half-screen split", () => {
    const width = reviewBarFoldWidth(reviewing) ?? Infinity;
    expect(width).toBeLessThanOrEqual(HALF_SPLIT);
    // A narrow split keeps the bar on a row of its own.
    expect(width).toBeGreaterThan(720);
  });

  it("folds an active review into a 920px pane, Save with its count and all", () => {
    expect(reviewBarFoldWidth(reviewing)).toBeLessThanOrEqual(920);
    expect(
      reviewBarFoldWidth({ ...reviewing, reviewComplete: true }),
    ).toBeLessThanOrEqual(920);
  });

  it("needs only the meter and Save once every row is decided", () => {
    const active = reviewBarFoldWidth(reviewing) ?? 0;
    const complete = reviewBarFoldWidth({ ...reviewing, reviewComplete: true });
    expect(complete).toBeLessThanOrEqual(620);
    expect(complete).toBeLessThan(active - 300);
  });

  it("makes room for the header's extra tools and the Candidates button", () => {
    const base = reviewBarFoldWidth(reviewing) ?? 0;
    expect(
      reviewBarFoldWidth({ ...reviewing, openMapBeside: true }),
    ).toBeGreaterThan(base);
    expect(
      reviewBarFoldWidth({ ...reviewing, liveTool: true }),
    ).toBeGreaterThan(base);
    expect(
      reviewBarFoldWidth({ ...reviewing, candidates: true }),
    ).toBeGreaterThan(base);
    // With a lookup step and the map button, a lone laptop pane still folds.
    expect(
      reviewBarFoldWidth({ ...reviewing, liveTool: true, openMapBeside: true }),
    ).toBeLessThanOrEqual(1440 - 64);
  });

  it("needs less without decision buttons", () => {
    expect(reviewBarFoldWidth({ ...reviewing, canEdit: false })).toBeLessThan(
      reviewBarFoldWidth(reviewing) ?? 0,
    );
  });
});
