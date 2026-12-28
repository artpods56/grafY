import { describe, expect, it } from "vitest";

import { reduceLayerDrag, type LayerDrag } from "./layer-order";

describe("layer insertion marker", () => {
  const dragging: LayerDrag = {
    kind: "dragging",
    from: 1,
    target: { index: 2, side: "above" },
  };

  it.each([
    [0, "above"],
    [1, "below"],
    [1, "above"],
    [2, "below"],
  ] as const)("hides at the original position %s %s", (index, side) => {
    const next = reduceLayerDrag(dragging, { type: "over", index, side });

    expect(next).toEqual({ kind: "dragging", from: 1, target: null });
  });

  it("keeps the new marker when the previous row receives dragleave", () => {
    const next = reduceLayerDrag(dragging, { type: "leave", index: 0 });

    expect(next).toEqual(dragging);
  });

  it("clears the marker when leaving the list without ending the drag", () => {
    const next = reduceLayerDrag(dragging, { type: "leave", index: 2 });

    expect(next).toEqual({ kind: "dragging", from: 1, target: null });
  });
});
