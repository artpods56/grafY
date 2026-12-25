/**
 * How one reviewed point and its two table cells are written (#600).
 *
 * The map pin, the table cells and the saved decision all read these rules, so
 * they cannot disagree. No React, no DOM, and no fetch.
 */

import { isStoredNumber } from "@/lib/lossless-json";

/** An item column configured to hold a longitude or a latitude. */
export interface CoordinateColumn {
  readonly id: string;
  /** The column's `value_type`. */
  readonly type: string;
}

export interface CoordinatePoint {
  readonly lon: number;
  readonly lat: number;
}

/** A coordinate cell's number, or null when it holds none. */
export function coordinateNumber(value: unknown): number | null {
  const source = isStoredNumber(value) ? value.source : value;
  if (typeof source === "string" && source.trim() === "") return null;
  if (typeof source !== "string" && typeof source !== "number") return null;
  const parsed = Number(source);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The point two cells name: both WGS84 numbers, or no point at all. */
export function pointFromCells(
  lonCell: unknown,
  latCell: unknown,
): CoordinatePoint | null {
  const lon = coordinateNumber(lonCell);
  const lat = coordinateNumber(latCell);
  if (lon === null || lat === null) return null;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
  return { lon, lat };
}

function snapped(value: number, type: string): number {
  if (type !== "integer") return value;
  const rounded = Math.round(value);
  // `Math.round(-0.4)` is -0.
  return rounded === 0 ? 0 : rounded;
}

/** Where a pin lands: whole degrees in an `integer` column, else as dropped. */
export function snapPoint(
  point: CoordinatePoint,
  columns: {
    readonly lon: Pick<CoordinateColumn, "type">;
    readonly lat: Pick<CoordinateColumn, "type">;
  },
): CoordinatePoint {
  return {
    lon: snapped(point.lon, columns.lon.type),
    lat: snapped(point.lat, columns.lat.type),
  };
}

/** `String(number)` without scientific notation. */
function plainDecimal(value: number): string {
  const text = String(value);
  const scientific = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!scientific) return text;
  const [, sign, head, tail = "", exponent] = scientific;
  const digits = `${head}${tail}`;
  const point = 1 + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  return `${sign}${digits.padEnd(point, "0")}`;
}

/**
 * A coordinate as its column stores it. `shown` is the cell already there: a
 * `decimal` or `text` cell of the same value is kept, so `5.00` keeps its scale.
 */
export function coordinateCell(
  value: number | null,
  type: string,
  shown?: unknown,
): unknown {
  if (value === null || !Number.isFinite(value)) return null;
  if (type !== "decimal" && type !== "text") return snapped(value, type);
  const written = typeof shown === "string" || isStoredNumber(shown);
  if (written && coordinateNumber(shown) === value) return shown;
  return plainDecimal(value);
}
