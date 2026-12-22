import { parseVirtualRaster } from "./virtual-raster";
import { expect, it } from "vitest";
import {
  reduceArea,
  areaProblem,
  areaHit,
  stripPosition,
  type AreaDraft,
  type AreaAction,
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

const bounds = { page: 4, col: 300, row: 200, width: 600, height: 400 };
const frame = { page: 4, col: 500, row: 300, width: 200, height: 100 };
const box = { page: 4, col: 550, row: 325, width: 100, height: 50 };
const ready = { type: "ready", page: 4, bounds, frame } as const;
const initial: AreaDraft = { phase: "loading", page: 4, seed: null };
const whole = reduceArea(initial, ready);
const selected = reduceArea(whole, { type: "toggleWhole" });
const press = {
  type: "press",
  pointerId: 1,
  hit: "new",
  at: { x: 350, y: 230 },
} as const;
const release = { type: "release", pointerId: 1, at: { x: 0, y: 0 } } as const;
it("drops other pages, stale readiness, and gestures while loading", () => {
  const loading = reduceArea(selected, { type: "page", page: 5, seed: box });

  const stale = reduceArea(loading, ready);
  const pressed = reduceArea(stale, press);
  const loaded = reduceArea(pressed, { ...ready, page: 5 });

  expect(stale).toBe(loading);
  expect(pressed).toBe(loading);
  expect(loaded).toMatchObject({ window: null, kept: null });
});
it("centres a new area in the frame and remembers it across whole", () => {
  const moved = reduceArea(selected, {
    type: "set",
    field: "col",
    value: 500.6,
  });

  const reset = reduceArea(moved, { type: "toggleWhole" });
  const restored = reduceArea(reset, { type: "toggleWhole" });

  expect(selected).toMatchObject({ window: box });
  expect(reset).toMatchObject({ window: null, kept: null });
  expect(restored).toMatchObject({ window: { ...box, col: 501 } });
});
it("clamps drawing to the parent and preserves the kept rectangle until release", () => {
  const started = reduceArea(selected, press);
  const drag = reduceArea(started, { ...release, type: "drag" });

  const wrong = reduceArea(drag, { type: "interrupt", pointerId: 2 });
  const canceled = reduceArea(drag, { type: "interrupt" });
  const end = reduceArea(drag, release);

  expect(wrong).toBe(drag);
  expect(canceled).toEqual(selected);
  expect(end).toMatchObject({ kept: { ...bounds, width: 50, height: 30 } });
  expect(areaProblem(end)).toBe("outside-map");
});
it("keeps an invalid seed until the first adjustment", () => {
  const seed = { ...box, width: 2000, col: 0 };
  const invalid = reduceArea({ ...initial, seed }, ready);

  const moved = reduceArea(invalid, {
    type: "nudge",
    dx: 5,
    dy: 0,
    resize: false,
  });

  expect(invalid).toMatchObject({ window: seed });
  expect(areaProblem(invalid)).toBe("outside-page");
  expect(moved).toMatchObject({ window: { ...box, width: 600, col: 300 } });
});
it.each([
  ["nw", 560, 335, 90, 40],
  ["n", 550, 335, 100, 40],
  ["ne", 550, 335, 110, 40],
  ["e", 550, 325, 110, 50],
  ["se", 550, 325, 110, 60],
  ["s", 550, 325, 100, 60],
  ["sw", 560, 325, 90, 60],
  ["w", 560, 325, 90, 50],
  ["inside", 560, 335, 100, 50],
] as const)(
  "moves %s by delta without a jump",
  (hit, col, row, width, height) => {
    const at = {
      x: hit.includes("e") ? 654 : 546,
      y: hit.includes("s") ? 379 : 321,
    };
    const drag = reduceArea(selected, { ...press, hit, at });

    const end = reduceArea(drag, {
      ...release,
      at: { x: at.x + 10, y: at.y + 10 },
    });

    expect(end).toMatchObject({
      window: { col, row, width, height },
      drag: null,
    });
  },
);
it("never flips through the opposite corner", () => {
  const drag = reduceArea(selected, { ...press, hit: "se" });

  const end = reduceArea(drag, release);

  expect(end).toMatchObject({ window: { ...box, width: 1, height: 1 } });
});
it.each([
  [
    { type: "set", field: "width", value: 1e6 },
    { ...box, width: 350 },
  ],
  [
    { type: "set", field: "height", value: 0 },
    { ...box, height: 1 },
  ],
  [
    { type: "set", field: "row", value: 0 },
    { ...box, row: 200 },
  ],
  [{ type: "set", field: "width", value: NaN }, box],
  [
    { type: "nudge", dx: 10, dy: -10, resize: true },
    { ...box, width: 110, height: 40 },
  ],
] satisfies [AreaAction, typeof box][])("constrains %j", (action, expected) => {
  const result = reduceArea(selected, action);

  expect(result).toMatchObject({ kept: expected, window: expected });
});
it("creates the default on first nudge and ignores extra presses and resets during drag", () => {
  const first = reduceArea(whole, {
    type: "nudge",
    dx: 1,
    dy: 0,
    resize: false,
  });
  const drag = reduceArea(first, press);

  const extra = reduceArea(drag, { ...press, pointerId: 2 });
  const reset = reduceArea(drag, { type: "toggleWhole" });
  const refreshed = reduceArea(drag, ready);

  expect(first).toEqual(selected);
  expect(extra).toBe(drag);
  expect(reset).toBe(drag);
  expect(refreshed).toEqual(drag);
});
const camera = { width: 400, height: 300, x: 0, y: 0, scale: 1 };
it.each([1, 2, 5])("uses surface pixels at zoom %i", (scale) => {
  const c = {
    ...camera,
    x: 50 - box.col * scale,
    y: 50 - box.row * scale,
    scale,
  };

  const hits = [
    { x: 40, y: 40 },
    { x: 45, y: 75 },
    { x: 42, y: 75 },
    { x: 80, y: 75 },
  ].map((p) => areaHit(box, p, c, false));

  expect(hits).toEqual(["nw", "w", "new", "inside"]);
  expect(areaHit(box, { x: 42, y: 75 }, c, true)).toBe("w");
});
it.each([36, 40, 44])("moves a %i px box from its center by touch", (size) => {
  const area = { ...box, col: 0, row: 0, width: size, height: size };

  const hit = areaHit(area, { x: size / 2, y: size / 2 }, camera, true);

  expect(hit).toBe("inside");
});
it("resizes a large box from a corner by touch", () => {
  const area = { ...box, col: 0, row: 0, width: 100, height: 100 };

  const hit = areaHit(area, { x: 20, y: 20 }, camera, true);

  expect(hit).toBe("nw");
});
it("pans beyond all edges and moves tiny boxes", () => {
  const c = {
    ...camera,
    x: -box.col - 10,
    y: -box.row - 10,
    width: 60,
    height: 25,
  };

  const hit = areaHit(box, { x: 10, y: 10 }, c, false);
  const tiny = areaHit({ ...box, width: 5 }, { x: 552, y: 325 }, camera, true);

  expect(hit).toBe("pan");
  expect(tiny).toBe("inside");
});
it.each([
  [0, 0, 8, 58],
  [300, 250, 292, 212],
  [150, 10, 150, 262],
])("positions the action strip at %i,%i", (col, row, left, top) => {
  const area = { ...box, col, row, height: row === 10 ? 280 : 50 };

  const position = stripPosition(area, { width: 100, height: 30 }, camera);

  expect(position).toEqual({ left, top });
});
