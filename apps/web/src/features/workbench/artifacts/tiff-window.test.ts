import { parseVirtualRaster } from "./virtual-raster";
import { expect, it } from "vitest";
import {
  reduceDraft,
  startDraft,
  withinPage,
  exceedsSingleCropLimit,
  pixelCount,
} from "./tiff-window";
const source = {
  artifact_id: "00000000-0000-4000-8000-000000000001",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const raster = {
  ...source,
  artifact_id: "00000000-0000-4000-8000-000000000002",
  artifact_type: "image.virtual_raster",
};
const window = { page: 0, row: 1, col: 2, width: 1000, height: 1000 };
it("reads native geometry and accepts historical full pages", () => {
  const decoded = parseVirtualRaster({ source, window });
  expect(decoded).toEqual({ source, steps: [], masks: [], window });
  expect(parseVirtualRaster({ source }).window).toBeNull();
});
it.each([
  null,
  {},
  [],
  { source, raster: source, window },
  { source: raster, window },
  { source: { ...source, schema_version: 2 }, window },
  { source: { ...source, artifact_id: " " }, window },
  { source, window, regions: [] },
  { source, window: { ...window, page: 1.5 } },
  { source, window: { ...window, row: -1 } },
  { source, window: { ...window, width: 0 } },
  { source, window: { ...window, height: "1" } },
  { source, window: { ...window, col: 2 ** 53 } },
  { source, window: { ...window, x: 0 } },
])("rejects malformed descriptor %j", (value) => {
  expect(() => parseVirtualRaster(value)).toThrow();
});
it("permits touching either far edge but rejects crossing it", () => {
  const size = { width: 1002, height: 1001 };
  const outcomes = [window, { ...window, col: 3 }, { ...window, row: 2 }].map(
    (w) => withinPage(w, size),
  );
  expect(outcomes).toEqual([true, false, false]);
});
it.each([
  [1000, 1000, false],
  [101, 9901, true],
  [1, 1000001, true],
] as const)("checks %i × %i exactly", (width, height, expected) => {
  const over = exceedsSingleCropLimit({ width, height });
  expect(pixelCount({ width, height })).toBe(expected ? 1_000_001 : 1_000_000);
  expect(over).toBe(expected);
});

it("draws and moves inside a parent in page coordinates and restores the entire input", () => {
  const parent = { page: 4, col: 300, row: 200, width: 100, height: 80 };
  const start = startDraft(parent);
  const draw = reduceDraft(
    start,
    { type: "start", pointerId: 1, point: { x: 350, y: 230 } },
    parent,
  );
  const drawn = reduceDraft(
    draw,
    { type: "end", pointerId: 1, point: { x: 0, y: 0 } },
    parent,
  );
  expect(drawn.window).toEqual({ ...parent, width: 50, height: 30 });

  const move = reduceDraft(drawn, { type: "mode", mode: "Move" }, parent);
  const drag = reduceDraft(
    move,
    { type: "start", pointerId: 2, point: { x: 325, y: 215 } },
    parent,
  );
  const moved = reduceDraft(
    drag,
    { type: "end", pointerId: 2, point: { x: 900, y: 900 } },
    parent,
  );
  expect(moved.window).toEqual({
    ...parent,
    col: 350,
    row: 250,
    width: 50,
    height: 30,
  });

  const reset = reduceDraft(moved, { type: "whole" }, parent);
  expect(reset.window).toEqual(parent);
});
