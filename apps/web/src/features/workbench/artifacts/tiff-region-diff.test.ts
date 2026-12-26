import { describe, expect, it } from "vitest";

import type { TiffRegionDiff } from "@/lib/api/contract";

import {
  deletedRegionText,
  modifiedRegionText,
  tiffRegionChanges,
  type DeletedTiffRegion,
  type ModifiedTiffRegion,
} from "./tiff-region-diff";

const BOX = [
  [10, 10],
  [60, 10],
  [60, 40],
] as const;

const EMPTY: TiffRegionDiff = {
  base_artifact_id: "base-1",
  base_artifact_type: "ocr.tiff_text_regions",
  target_artifact_id: "derived-1",
  target_artifact_type: "ocr.tiff_recognized_text",
  method: "matched",
  summary: {
    added: 0,
    modified: 0,
    deleted: 0,
    unchanged: 0,
    base_total: 0,
    target_total: 0,
  },
  added: [],
  modified: [],
  deleted: [],
};

describe("tiffRegionChanges", () => {
  it("keys added and modified regions by their index in the result", () => {
    const diff: TiffRegionDiff = {
      ...EMPTY,
      added: [{ index: 3, polygon: BOX, text: "new", reading_text: null }],
      modified: [
        {
          base_index: 1,
          target_index: 0,
          geometry_changed: false,
          text_changed: true,
          base_polygon: BOX,
          target_polygon: BOX,
          base_text: "detected",
          base_reading_text: "Mahilow",
          target_text: "Mahiloŭ",
          target_reading_text: null,
        },
      ],
    };

    const changes = tiffRegionChanges(diff);

    expect([...changes.added]).toEqual([3]);
    expect(changes.modified.get(0)).toEqual({
      baseIndex: 1,
      geometryChanged: false,
      textChanged: true,
      previousText: "Mahilow",
      currentText: "Mahiloŭ",
      basePolygon: BOX,
    });
  });

  it("explains an axis-only edit when the outline is unchanged", () => {
    const changes = tiffRegionChanges({
      ...EMPTY,
      modified: [
        {
          base_index: 0,
          target_index: 0,
          geometry_changed: true,
          text_changed: false,
          base_polygon: BOX,
          target_polygon: BOX,
          base_text: null,
          target_text: null,
          base_reading_text: null,
          target_reading_text: null,
          base_centerline: [
            [20, 12],
            [50, 15],
          ],
          target_centerline: null,
        },
      ],
    });
    const change = changes.modified.get(0);
    expect(change && modifiedRegionText(change)).toBe("Reading axis changed");
  });

  it("shows a removed region by its reading over the detected text", () => {
    const diff: TiffRegionDiff = {
      ...EMPTY,
      deleted: [
        {
          index: 2,
          polygon: BOX,
          text: "0rsha",
          reading_text: "Orsha",
          reason: null,
          merged_into: 4,
        },
      ],
    };

    const changes = tiffRegionChanges(diff);

    expect(changes.deleted).toEqual([
      {
        baseIndex: 2,
        polygon: BOX,
        text: "Orsha",
        reason: null,
        mergedInto: 4,
      },
    ]);
  });

  it("finds nothing in an empty diff", () => {
    const changes = tiffRegionChanges(EMPTY);

    expect(changes.added.size).toBe(0);
    expect(changes.modified.size).toBe(0);
    expect(changes.deleted).toEqual([]);
    expect(changes.summary).toEqual(EMPTY.summary);
    expect(changes.method).toBe("matched");
  });
});

describe("modifiedRegionText", () => {
  const change: ModifiedTiffRegion = {
    baseIndex: 0,
    geometryChanged: false,
    textChanged: false,
    previousText: "Mahilow",
    currentText: null,
    basePolygon: BOX,
  };

  it.each([
    [{ textChanged: true }, "Was: Mahilow\nNow: (no text)"],
    [{ geometryChanged: true }, "Shape changed"],
    [
      { textChanged: true, geometryChanged: true },
      "Was: Mahilow\nNow: (no text)\nShape changed",
    ],
  ])("describes %o", (changed, expected) => {
    const text = modifiedRegionText({ ...change, ...changed });

    expect(text).toBe(expected);
  });
});

describe("deletedRegionText", () => {
  const region: DeletedTiffRegion = {
    baseIndex: 0,
    polygon: BOX,
    text: "Orsha",
    reason: null,
    mergedInto: null,
  };

  it.each([
    [{}, "Removed: Orsha"],
    [{ reason: "noise" }, "Removed: Orsha (noise)"],
    [{ text: null }, "Removed: (no text)"],
    [{ mergedInto: 0, reason: "duplicate" }, "Merged into #0"],
  ])("describes %o", (overrides, expected) => {
    const text = deletedRegionText({ ...region, ...overrides });

    expect(text).toBe(expected);
  });
});
