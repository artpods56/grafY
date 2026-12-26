// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  readingLabel,
  type PixelPoint,
  type PixelPolygon,
} from "./tiff-reading-label";

function curvedArch(
  radius = 100,
  thickness = 24,
  steps = 16,
): { polygon: PixelPolygon; centerline: PixelPoint[] } {
  const cx = 300;
  const cy = 300;
  const outer: PixelPoint[] = [];
  const inner: PixelPoint[] = [];
  const centerline: PixelPoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = (Math.PI * (steps - i)) / steps;
    outer.push([
      cx + (radius + thickness / 2) * Math.cos(a),
      cy - (radius + thickness / 2) * Math.sin(a),
    ]);
    inner.unshift([
      cx + (radius - thickness / 2) * Math.cos(a),
      cy - (radius - thickness / 2) * Math.sin(a),
    ]);
    centerline.push([cx + radius * Math.cos(a), cy - radius * Math.sin(a)]);
  }
  return { polygon: [...outer, ...inner], centerline };
}

describe("readingLabel", () => {
  it("returns null for empty or blank text", () => {
    const box: PixelPolygon = [
      [10, 10],
      [110, 10],
      [110, 35],
      [10, 35],
    ];
    expect(readingLabel(box, null)).toBeNull();
    expect(readingLabel(box, "   ")).toBeNull();
  });

  it("places a straight rectangle reading along its top edge", () => {
    const box: PixelPolygon = [
      [100, 50],
      [300, 50],
      [300, 80],
      [100, 80],
    ];
    const label = readingLabel(box, "Minsk");
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe("Minsk");
    expect(Number(label?.getAttribute("x"))).toBeCloseTo(100, 5);
    expect(Number(label?.getAttribute("y"))).toBeCloseTo(50, 5);
    expect(Number(label?.getAttribute("font-size"))).toBeCloseTo(12, 5);
    expect(label?.getAttribute("transform")).toBeNull();
    expect(label?.getAttribute("text-anchor")).toBeNull();
  });

  it("rotates tilted rectangles along their reading angle", () => {
    const rad = (30 * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const local: readonly PixelPoint[] = [
      [-100, -15],
      [100, -15],
      [100, 15],
      [-100, 15],
    ];
    const corners: PixelPoint[] = local.map(([u, v]) => [
      200 + u * c - v * s,
      200 + u * s + v * c,
    ]);

    const label = readingLabel(corners, "Wola");
    expect(label).not.toBeNull();
    expect(Number(label?.getAttribute("font-size"))).toBeCloseTo(12, 4);
    expect(label?.getAttribute("transform")).toMatch(/^rotate\(30 /);
  });

  it("sizes and aligns a multi-vertex curved arch by ribbon thickness rather than OBB depth", () => {
    const { polygon } = curvedArch(100, 24, 16);
    const label = readingLabel(polygon, "Волга");
    expect(label).not.toBeNull();
    // OBB height is ~112px (which gave font-size ~45px before); true thickness is 24px -> ~9.6px.
    const fontSize = Number(label?.getAttribute("font-size"));
    expect(fontSize).toBeGreaterThan(8);
    expect(fontSize).toBeLessThan(12);
    expect(label?.getAttribute("text-anchor")).toBe("middle");
    // Symmetric arch has ~0 degree horizontal reading angle, not a random segment angle.
    expect(label?.getAttribute("transform")).toBeNull();
    expect(Number(label?.getAttribute("x"))).toBeCloseTo(300, 1);
    expect(Number(label?.getAttribute("y"))).toBeCloseTo(188, 1);
  });

  it("uses an explicit centerline when provided", () => {
    const { polygon, centerline } = curvedArch(100, 24, 16);
    const label = readingLabel(polygon, "Днепр", centerline);
    expect(label).not.toBeNull();
    const fontSize = Number(label?.getAttribute("font-size"));
    expect(fontSize).toBeGreaterThan(8);
    expect(fontSize).toBeLessThan(12);
    expect(label?.getAttribute("text-anchor")).toBe("middle");
    // Midpoint of the top arch is (300, 200), lifted above the stroke (~187).
    expect(Number(label?.getAttribute("x"))).toBeCloseTo(300, 1);
    expect(Number(label?.getAttribute("y"))).toBeLessThan(200);
  });
});
