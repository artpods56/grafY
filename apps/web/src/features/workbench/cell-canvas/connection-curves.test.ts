import { describe, expect, it } from "vitest";

import {
  CELL_PIPE_STUB_MIN,
  PUNCHED_PORT_INSET,
  TRACK_MARGIN,
} from "./cell-model";
import { curveConnection } from "./connection-curves";

const start = { x: 228, y: 112.5 };
const end = { x: 422, y: 212.5 };
const route = [
  start,
  { x: 275, y: start.y },
  { x: 275, y: 75 },
  { x: 375, y: 75 },
  { x: 375, y: end.y },
  end,
];
const cards = [
  { x: 0, y: 0, width: 250, height: 250 },
  { x: 400, y: 100, width: 250, height: 250 },
];

describe("curved connections", () => {
  it("meets punched ports horizontally and stays in the open gutter", () => {
    const points = curveConnection(route, cards, true);
    const stub = PUNCHED_PORT_INSET + TRACK_MARGIN;
    expect(points[0]).toBe(start);
    expect(points[1]).toEqual({ x: start.x + stub, y: start.y });
    expect(points.at(-2)).toEqual({ x: end.x - stub, y: end.y });
    expect(points.at(-1)).toBe(end);
    expect(points.length).toBeGreaterThan(route.length);
    points.slice(1).forEach((point, index) => {
      expect(point.x).toBeGreaterThan(points[index]!.x);
      expect(point.y).toBeGreaterThanOrEqual(points[index]!.y);
    });
  });

  it("traces the same path when wiring from the input port", () => {
    const points = curveConnection(route, cards, true);
    const reversed = curveConnection(route.toReversed(), cards, true, true);
    expect(reversed).toHaveLength(points.length);
    points.forEach((point, index) => {
      expect(reversed.at(-index - 1)?.x).toBeCloseTo(point.x);
      expect(reversed.at(-index - 1)?.y).toBeCloseTo(point.y);
    });
  });

  it("keeps the router's detour around a card from either side", () => {
    const obstacle = { x: 300, y: 100, width: 50, height: 125 };
    const obstacles = [...cards, obstacle];
    expect(curveConnection(route, obstacles, true)).toBe(route);
    const reversed = route.toReversed();
    expect(curveConnection(reversed, obstacles, true, true)).toBe(reversed);
  });

  it("still bends past a card that is inside the bounds but clear of the curve", () => {
    const corner = { x: 275, y: 187.5, width: 25, height: 25 };
    expect(curveConnection(route, [...cards, corner], true)).not.toBe(route);
  });

  it("respects shorter gutter stubs and the direction of vertical exits", () => {
    const points = curveConnection(route, [], false);
    expect(points[1]).toEqual({ x: start.x + CELL_PIPE_STUB_MIN, y: start.y });
    const vertical = [start, { x: start.x, y: end.y }, end];
    expect(curveConnection(vertical, [], false)).toBe(vertical);
    const verticalEnd = [start, { x: end.x, y: start.y }, end];
    expect(curveConnection(verticalEnd, [], false)).toBe(verticalEnd);
  });

  it("leaves straight, short and backward routes untouched", () => {
    for (const original of [
      [],
      [start],
      [start, { x: end.x, y: start.y }],
      [start, { x: start.x + 60, y: end.y }],
      route.toReversed(),
    ]) {
      expect(curveConnection(original, [], true)).toBe(original);
    }
  });
});
