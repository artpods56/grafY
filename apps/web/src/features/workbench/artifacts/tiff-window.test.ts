import { expect, it } from "vitest";
import {
  decodeTiffWindow,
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
it.each([null, undefined, raster])(
  "reads native geometry and the optional raster %j",
  (value) => {
    const decoded = decodeTiffWindow({ source, raster: value, window });
    expect(decoded).toEqual({ source, raster: value ?? null, window });
  },
);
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
  const result = decodeTiffWindow(value);
  expect(result).toBeNull();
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
