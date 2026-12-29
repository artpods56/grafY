import { describe, expect, it } from "vitest";

import { crossingPaths } from "./pipe-crossings";

describe("wire crossings", () => {
  const horizontal = [
    { x: 100, y: 40 },
    { x: 0, y: 40 },
  ];
  const vertical = [
    { x: 30, y: 90 },
    { x: 30, y: 0 },
  ];

  it("keeps the upper wire continuous across several adjacent tracks", () => {
    const neighbour = [
      { x: 44, y: 0 },
      { x: 44, y: 90 },
    ];

    const paths = crossingPaths([vertical, neighbour, horizontal], 24);

    expect([...paths]).toEqual([[2, "M24,40h12M38,40h12"]]);
  });

  it("follows the top wire when the paint order is reversed", () => {
    const paths = crossingPaths([horizontal, vertical], 24);

    expect([...paths]).toEqual([[1, "M30,34v12"]]);
  });

  it("keeps a crossing near the start of a rounded turn", () => {
    const bend = [
      { x: 0, y: 40 },
      { x: 48, y: 40 },
      { x: 48, y: 110 },
    ];

    const paths = crossingPaths([bend, vertical], 24);

    expect(paths.has(1)).toBe(true);
  });

  it("leaves a fork and its collinear continuations untouched", () => {
    const fork = { x: 30, y: 40 };
    const stem = [{ x: 0, y: 40 }, fork];
    const straight = [fork, { x: 100, y: 40 }];
    const branch = [fork, { x: 30, y: 120 }];

    const paths = crossingPaths([stem, straight, branch], 0);

    expect(paths.size).toBe(0);
  });

  it("does not cut the inside of a bend where the wire has turned away", () => {
    const bend = [
      { x: 0, y: 40 },
      { x: 33, y: 40 },
      { x: 33, y: 100 },
    ];

    const paths = crossingPaths([bend, vertical], 24);

    expect(paths.size).toBe(0);
  });

  it("leaves an edge crossing its own route intact", () => {
    const returning = [...horizontal, { x: 0, y: 90 }, ...vertical];

    const paths = crossingPaths([returning], 24);

    expect(paths.size).toBe(0);
  });
});
