import { describe, expect, it } from "vitest";

import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel } from "./cell-model";
import { withSectionFrames } from "./section-frames";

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

const surfaces = {
  section: {
    kind: "annotation",
    variant: "section",
    color: "slate",
    title: "",
    bodyText: "",
    layer: "under-cards",
  },
  node: { kind: "operator", configFields: [] },
} satisfies Record<string, CellCardSurfaceData>;

describe("section frames", () => {
  it("follows a member across both edges of an old frame and ignores cards inside", () => {
    const frame = card("section", 0, 0, 40, 30, {
      resizable: true,
      resizeBounds: bounds,
    });
    const unassigned = card("other", 3, 3, 10, 10);
    const named = {
      ...surfaces,
      section: { ...surfaces.section, memberIds: ["node"] },
    };
    const [before] = withSectionFrames(
      [frame, card("node", -16, -6, 10, 6), unassigned],
      named,
    );
    const [after] = withSectionFrames(
      [frame, card("node", 45, 70, 18, 12), unassigned],
      named,
    );
    expect(before).toMatchObject({
      col: -18,
      row: -8,
      widthCells: 14,
      heightCells: 10,
      resizable: false,
    });
    expect(after).toMatchObject({
      col: 43,
      row: 68,
      widthCells: 22,
      heightCells: 16,
      resizable: false,
    });
    expect(after?.resizeBounds).toBeUndefined();
    expect(frame).toMatchObject({
      col: 0,
      row: 0,
      resizable: true,
      resizeBounds: bounds,
    });
  });

  it("allows resizing an explicitly empty frame even when an unrelated card is inside", () => {
    const frame = card("section", 0, 0, 40, 30, {
      resizable: true,
      resizeBounds: bounds,
    });
    const named = {
      ...surfaces,
      section: { ...surfaces.section, memberIds: [] },
    };
    expect(
      withSectionFrames([frame, card("node", 2, 2, 15, 7)], named)[0],
    ).toBe(frame);
  });

  it("stops a section at the cards it holds, so a resize cannot cut one", () => {
    const cards = [
      card("section", 0, 0, 40, 30, { resizeBounds: bounds }),
      card("node", 4, 4, 10, 6),
    ];
    const [section] = withSectionFrames(cards, surfaces);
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
    const [section, node] = withSectionFrames(cards, surfaces);
    expect(section?.resizeBounds).toEqual(bounds);
    expect(node).toBe(cards[1]);
  });
});
