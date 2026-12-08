import { describe, expect, it } from "vitest";

import { fitZoom } from "./use-cell-viewport";
import type { WorldBounds } from "./use-cell-viewport";

function bounds(width: number, height: number): WorldBounds {
  return { x: 0, y: 0, width, height };
}

describe("fitZoom", () => {
  it("caps a small graph at the fit maximum", () => {
    expect(fitZoom(1469, 807, bounds(400, 300), 0.25, 0.88, 0.5)).toBe(0.88);
  });

  it("fits a graph the canvas can hold without reaching either bound", () => {
    expect(fitZoom(1400, 860, bounds(2000, 1200), 0.25, 0.88, 0.5)).toBe(
      Math.min((1400 * 0.75) / 2000, (860 * 0.75) / 1200),
    );
  });

  it("floors a tall chain of cards at the readable minimum", () => {
    // A chain of cards about 2905 x 3619 world units fits a 1469 x 807
    // canvas at roughly 0.16: below any zoom a card can be read at.
    expect(fitZoom(1469, 807, bounds(2905, 3619), 0.25, 0.88, 0.5)).toBe(0.5);
  });

  it("never floors above the fit maximum", () => {
    expect(fitZoom(1469, 807, bounds(2905, 3619), 0.25, 0.4, 0.5)).toBe(0.4);
    expect(fitZoom(1469, 807, bounds(400, 300), 0.25, 0.4, 0.5)).toBe(0.4);
  });

  it("matches the whole-graph fit when the floor is the canvas minimum", () => {
    const sizes: readonly (readonly [number, number, number, number])[] = [
      [1469, 807, 2905, 3619],
      [1400, 860, 100, 100],
      [800, 600, 4000, 300],
      [390, 844, 24000, 9000],
    ];
    for (const [width, height, boundsWidth, boundsHeight] of sizes) {
      const usable = 0.75;
      // Before the floor existed, `viewAt` clamped the raw fit to the canvas
      // minimum, so the floored value is what the canvas already showed.
      expect(
        fitZoom(
          width,
          height,
          bounds(boundsWidth, boundsHeight),
          0.25,
          0.92,
          0.15,
        ),
      ).toBeCloseTo(
        Math.max(
          0.15,
          Math.min(
            (width * usable) / Math.max(boundsWidth, 1),
            (height * usable) / Math.max(boundsHeight, 1),
            0.92,
          ),
        ),
        10,
      );
    }
  });

  it("clamps the padding ratio instead of overflowing it", () => {
    expect(fitZoom(1000, 800, bounds(1000, 800), -1, 0.92, 0.15)).toBe(0.92);
    // A padding of 1 clamps to 0.9, leaving a tenth usable.
    expect(fitZoom(1000, 800, bounds(100, 100), 1, 0.92, 0.15)).toBeCloseTo(
      0.8,
      10,
    );
  });
});
