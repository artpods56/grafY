import { expect, it } from "vitest";
import { visibleExtent, visibleFrame, paddedArea } from "./image-frame";
const info = {
  width: 800,
  height: 600,
  page_count: 2,
  min_level: 0,
  max_level: 10,
  tile_size: 256,
  tile_format: "jpg",
  has_alpha: false,
  georeferenced: false,
  frame: null,
  extent: null,
} as const;
const area = { page: 1, col: 120, row: 80, width: 200, height: 100 };
it("uses the frame first and falls back only to a valid same-page window", () => {
  const frame = { col: 130, row: 90, width: 100, height: 50 };
  const full = { col: 0, row: 0, width: 800, height: 600 };

  const framed = visibleFrame({ ...info, frame }, 1, area);
  const fallback = visibleFrame(info, 1, area);

  expect(visibleExtent(info, 1)).toEqual({ ...full, page: 1 });
  expect(visibleExtent({ ...info, extent: frame }, 1)).toEqual({
    ...frame,
    page: 1,
  });
  expect(framed).toEqual({ ...frame, page: 1 });
  expect(fallback).toEqual(area);
  expect(visibleFrame(info, 0, area)).toEqual({ ...full, page: 0 });
  expect(visibleFrame(info, 1, { ...area, width: 1000 })).toEqual({
    ...full,
    page: 1,
  });
});
it("leaves a fixed screen gap on the limiting axis", () => {
  const padded = paddedArea(area, { width: 440, height: 300 }, 20);

  expect(padded).toEqual({ x: 110, y: 70, width: 220, height: 120 });
});
