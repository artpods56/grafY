import { describe, expect, it } from "vitest";

import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";
import { withSectionResizeFloors } from "./section-resize-floors";

function card(
  id: string,
  col: number,
  row: number,
  widthCells: number,
  heightCells: number,
  patch: Partial<CellCardModel> = {},
): CellCardModel {
  return {
    id,
    title: id,
    subtitle: "",
    col,
    row,
    widthCells,
    heightCells,
    ports: [],
    ...patch,
  };
}

const bounds = {
  minWidthCells: 6,
  maxWidthCells: 655,
  minHeightCells: 4,
  maxHeightCells: 655,
};

const surfaces: Record<string, CellCardSurfaceData> = {
  section: {
    kind: "annotation",
    variant: "section",
    color: "slate",
    title: "",
    bodyText: "",
    layer: "under-cards",
  },
  node: { kind: "operator" } as unknown as CellCardSurfaceData,
};

describe("section resize floors", () => {
  it("stops a section at the cards it holds, so a resize cannot cut one", () => {
    const cards = [
      card("section", 0, 0, 40, 30, { resizeBounds: bounds }),
      card("node", 4, 4, 10, 6),
    ];
    const [section] = withSectionResizeFloors(cards, surfaces);
    expect(section?.resizeBounds).toEqual({
      ...bounds,
      minWidthCells: 15,
      minHeightCells: 11,
    });
  });

  it("keeps the usual floor for an empty section and leaves other cards alone", () => {
    const cards = [
      card("section", 0, 0, 40, 30, { resizeBounds: bounds }),
      card("node", 60, 4, 10, 6, { resizeBounds: bounds }),
    ];
    const [section, node] = withSectionResizeFloors(cards, surfaces);
    expect(section?.resizeBounds).toEqual(bounds);
    expect(node).toBe(cards[1]);
  });
});
