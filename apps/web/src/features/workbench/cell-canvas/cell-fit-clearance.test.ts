import { describe, expect, it } from "vitest";

import { clipObstacles, fitAroundObstacles } from "./cell-fit-clearance";

/** A 390×844 phone held upright: header, switcher, zoom column, dock. */
const PORTRAIT = { width: 390, height: 844 };
const PORTRAIT_CHROME = [
  { left: 0, top: -10, right: 390, bottom: 56 },
  { left: 14, top: 68, right: 240, bottom: 108 },
  { left: 326, top: 560, right: 378, bottom: 768 },
  { left: 12, top: 778, right: 300, bottom: 832 },
];

function frameBox(
  frame: { zoom: number; screenX: number; screenY: number },
  bounds: { width: number; height: number },
) {
  const halfWidth = (bounds.width * frame.zoom) / 2;
  const halfHeight = (bounds.height * frame.zoom) / 2;
  return {
    left: frame.screenX - halfWidth,
    right: frame.screenX + halfWidth,
    top: frame.screenY - halfHeight,
    bottom: frame.screenY + halfHeight,
  };
}

function overlaps(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
) {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

describe("fitAroundObstacles", () => {
  it("keeps a wide graph clear of every piece of phone chrome", () => {
    const bounds = { width: 2400, height: 600 };
    const frame = fitAroundObstacles(
      PORTRAIT,
      PORTRAIT_CHROME,
      bounds,
      0.25,
      0.88,
    );
    expect(frame).not.toBeNull();
    const box = frameBox(frame!, bounds);
    for (const chrome of PORTRAIT_CHROME)
      expect(overlaps(box, chrome)).toBe(false);
    // Above the zoom column, not squeezed beside it: the full width is worth more.
    expect(box.right - box.left).toBeGreaterThan(330);
  });

  it("puts a tall graph beside the zoom column, using the height below the switcher", () => {
    const bounds = { width: 300, height: 2000 };
    const frame = fitAroundObstacles(
      PORTRAIT,
      PORTRAIT_CHROME,
      bounds,
      0.25,
      0.88,
    );
    const box = frameBox(frame!, bounds);
    for (const chrome of PORTRAIT_CHROME)
      expect(overlaps(box, chrome)).toBe(false);
    expect(box.bottom - box.top).toBeGreaterThan(600);
  });

  it("caps a sparse graph and keeps it at the canvas centre when that is clear", () => {
    const bounds = { width: 260, height: 180 };
    const frame = fitAroundObstacles(
      PORTRAIT,
      PORTRAIT_CHROME,
      bounds,
      0.25,
      0.88,
    );
    expect(frame).toEqual({ zoom: 0.88, screenX: 195, screenY: 422 });
  });

  it("slides a capped graph off the centre only as far as the chrome demands", () => {
    const container = { width: 400, height: 400 };
    const banner = [{ left: 0, top: 0, right: 400, bottom: 180 }];
    const frame = fitAroundObstacles(
      container,
      banner,
      { width: 100, height: 100 },
      0.25,
      1,
    );
    // Clear of the banner by the 24px gutter, and centred across.
    expect(frame).toEqual({ zoom: 1, screenX: 200, screenY: 254 });
  });

  it("fits a short landscape canvas between the switcher and the dock row", () => {
    const container = { width: 780, height: 390 };
    const chrome = [
      { left: 14, top: 14, right: 300, bottom: 50 },
      { left: 12, top: 328, right: 420, bottom: 382 },
      { left: 600, top: 328, right: 768, bottom: 382 },
    ];
    const bounds = { width: 1600, height: 500 };
    const frame = fitAroundObstacles(container, chrome, bounds, 0.25, 0.88);
    const box = frameBox(frame!, bounds);
    for (const piece of chrome) expect(overlaps(box, piece)).toBe(false);
    expect(box.right - box.left).toBeGreaterThan(700);
  });

  it("matches the plain fit when nothing is in the way", () => {
    const frame = fitAroundObstacles(
      { width: 400, height: 400 },
      [],
      { width: 1000, height: 1000 },
      0.1,
      2,
    );
    expect(frame).toEqual({ zoom: 0.36, screenX: 200, screenY: 200 });
  });

  it("gives up when no region is left or there are too many obstacles", () => {
    const container = { width: 100, height: 100 };
    expect(
      fitAroundObstacles(
        container,
        [{ left: -5, top: -5, right: 105, bottom: 105 }],
        { width: 10, height: 10 },
        0.1,
        1,
      ),
    ).toBeNull();
    const many = Array.from({ length: 7 }, (_, i) => ({
      left: i * 10,
      top: 0,
      right: i * 10 + 5,
      bottom: 5,
    }));
    expect(
      fitAroundObstacles(container, many, { width: 10, height: 10 }, 0.1, 1),
    ).toBeNull();
  });
});

describe("clipObstacles", () => {
  it("drops chrome outside the canvas and trims what overhangs it", () => {
    expect(
      clipObstacles({ width: 100, height: 100 }, [
        { left: -20, top: 90, right: 30, bottom: 130 },
        { left: 120, top: 0, right: 140, bottom: 20 },
      ]),
    ).toEqual([{ left: 0, top: 90, right: 30, bottom: 100 }]);
  });
});
