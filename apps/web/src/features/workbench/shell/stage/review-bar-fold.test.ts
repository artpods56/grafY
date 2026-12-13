import { describe, expect, it } from "vitest";

import { reviewBarFoldWidth } from "./review-bar-fold";

const editing = { compact: false, canEdit: true, openMapBeside: false };

describe("reviewBarFoldWidth", () => {
  it("never folds in the phone frame", () => {
    expect(reviewBarFoldWidth({ ...editing, compact: true })).toBeNull();
  });

  it("folds a lone pane on a laptop Stage and keeps a split pane's bar on its own row", () => {
    const width = reviewBarFoldWidth(editing) ?? Infinity;
    // A 1440px window less the 64px activity bar: one pane, the whole Stage.
    expect(1376).toBeGreaterThanOrEqual(width);
    // Half of a 1920px Stage, the widest common split.
    expect((1920 - 64) / 2).toBeLessThan(width);
  });

  it("needs more room for Open map beside and less without decision buttons", () => {
    const base = reviewBarFoldWidth(editing) ?? 0;
    expect(
      reviewBarFoldWidth({ ...editing, openMapBeside: true }),
    ).toBeGreaterThan(base);
    expect(reviewBarFoldWidth({ ...editing, canEdit: false })).toBeLessThan(
      base,
    );
  });
});
