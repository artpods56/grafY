import { describe, expect, it } from "vitest";

import { parseLosslessJson } from "@/lib/lossless-json";

import { coordinateCell, pointFromCells, snapPoint } from "./coordinate-cells";

describe("snapPoint", () => {
  it("rounds only the coordinates of integer columns", () => {
    const point = { lon: 12.6, lat: 34.4 };

    const snapped = snapPoint(point, {
      lon: { type: "integer" },
      lat: { type: "number" },
    });

    expect(snapped).toEqual({ lon: 13, lat: 34.4 });
  });

  it("writes zero rather than negative zero", () => {
    const point = { lon: -0.4, lat: -0 };

    const snapped = snapPoint(point, {
      lon: { type: "integer" },
      lat: { type: "integer" },
    });

    expect(Object.is(snapped.lon, 0)).toBe(true);
    expect(Object.is(snapped.lat, 0)).toBe(true);
  });
});

describe("coordinateCell", () => {
  it.each([
    { type: "integer", value: 5.6, expected: 6 },
    { type: "number", value: 5.6, expected: 5.6 },
    { type: "unknown", value: 5.6, expected: 5.6 },
    { type: "decimal", value: 5.6, expected: "5.6" },
    { type: "text", value: -5.6, expected: "-5.6" },
  ])("writes $value in a $type column", ({ type, value, expected }) => {
    const cell = coordinateCell(value, type);

    expect(cell).toBe(expected);
  });

  it.each(["decimal", "text"])(
    "keeps the scale of a %s cell holding the same value",
    (type) => {
      const cell = coordinateCell(5, type, "5.00");

      expect(cell).toBe("5.00");
    },
  );

  it("replaces a decimal cell holding another value", () => {
    const cell = coordinateCell(6, "decimal", "5.00");

    expect(cell).toBe("6");
  });

  it("keeps a stored number token holding the same value", () => {
    const stored = parseLosslessJson("9007199254740993");

    const cell = coordinateCell(Number("9007199254740993"), "text", stored);

    expect(cell).toBe(stored);
  });

  it.each([
    { value: 1e-7, expected: "0.0000001" },
    { value: -1.25e-7, expected: "-0.000000125" },
    { value: 1.5e21, expected: "1500000000000000000000" },
    { value: -0, expected: "0" },
  ])("writes $value without an exponent", ({ value, expected }) => {
    const cell = coordinateCell(value, "decimal");

    expect(cell).toBe(expected);
  });

  it.each([null, Number.NaN, Number.POSITIVE_INFINITY])(
    "writes an empty cell for %s",
    (value) => {
      const cell = coordinateCell(value, "number", 5);

      expect(cell).toBeNull();
    },
  );
});

describe("pointFromCells", () => {
  it("reads numbers and decimal strings", () => {
    const point = pointFromCells("19.50", 50);

    expect(point).toEqual({ lon: 19.5, lat: 50 });
  });

  it.each([
    { lon: 19, lat: null },
    { lon: undefined, lat: 50 },
    { lon: "", lat: 50 },
    { lon: "  ", lat: 50 },
    { lon: "east", lat: 50 },
    { lon: true, lat: 50 },
    { lon: 181, lat: 50 },
    { lon: 19, lat: -91 },
  ])("names no point for $lon, $lat", ({ lon, lat }) => {
    const point = pointFromCells(lon, lat);

    expect(point).toBeNull();
  });
});
