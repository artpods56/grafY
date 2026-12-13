/**
 * A `geo.place_candidates@1` answer read as a table, plus the numbered map pins
 * its rows stand for.
 *
 * The payload is fixed by the gis plugin
 * (`plugins/gis/src/grafy_plugin_gis/place_contracts.py`):
 * `{source, query, near, candidates: [{id, label, lon, lat, distance_km,
 * matched_by, detail, attributes}]}`. Every field is taken by that schema name —
 * this module never looks for a plausible column holding a coordinate or a name.
 * A candidate without a usable id, label, or WGS84 point cannot be drawn or
 * chosen, so it is dropped; a payload that is not that shape at all answers with
 * no rows rather than with a guess.
 *
 * Row order is the payload's order, which is how the lookup ranked them (both
 * matches first, then by name, then by pin). `index` is 1-based and is the
 * number the map draws on the pin, so a table row and its pin always name the
 * same place.
 *
 * No React, no DOM, and no fetch.
 */

import type { GeoMapCandidatePin } from "../geo-map/edit-overlay";

/** How a candidate was matched. The wire carries a list; both is the pair. */
export type PlaceMatchKind = "name" | "near" | "both";

/** One table row, and the candidate a `Choose` on that row sends. */
export interface PlaceCandidateRow {
  /** 1-based position in the table, equal to the number on this row's pin. */
  readonly index: number;
  readonly id: string;
  readonly label: string;
  /** The source that named the place, for example `GeoNames`. */
  readonly source: string;
  readonly lon: number;
  readonly lat: number;
  readonly distanceKm: number | null;
  /** `null` when the payload named no match this module understands. */
  readonly matchedBy: PlaceMatchKind | null;
  readonly detail: string | null;
  /** Source fields shown as they are; a payload with none gives `{}`. */
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** The whole answer: what was asked, where it was asked from, and what came back. */
export interface ParsedPlaceCandidates {
  readonly source: string;
  readonly query: string | null;
  readonly near: { readonly lon: number; readonly lat: number } | null;
  readonly rows: readonly PlaceCandidateRow[];
}

/** An answer with nothing in it: what a malformed payload parses to. */
export const EMPTY_PLACE_CANDIDATES: ParsedPlaceCandidates = {
  source: "",
  query: null,
  near: null,
  rows: [],
};

/**
 * A candidate pin carrying the number the table shows beside it.
 *
 * `GeoMapPreview` draws `number` inside the pin marker; `index` is the same
 * value as a number so a hover can compare it with a row without parsing.
 */
export interface NumberedPlaceCandidatePin extends GeoMapCandidatePin {
  readonly index: number;
  readonly number: string;
}

const MAX_LON = 180;
const MAX_LAT = 90;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A readable line: trimmed, and `null` when the payload had nothing to say. */
function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** The source label, or `""` when the payload carries none. */
function sourceOf(value: unknown): string {
  return textOrNull(value) ?? "";
}

function coordinateInRange(value: unknown, limit: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -limit &&
    value <= limit
  );
}

/** A WGS84 point, or `null` unless both coordinates are inside their range. */
function geoPointOf(
  value: unknown,
): { readonly lon: number; readonly lat: number } | null {
  if (!isRecord(value)) return null;
  if (!coordinateInRange(value.lon, MAX_LON)) return null;
  if (!coordinateInRange(value.lat, MAX_LAT)) return null;
  return { lon: value.lon, lat: value.lat };
}

/** A distance from the pin; the schema refuses a negative one. */
function distanceKmOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

/**
 * `matched_by` as one word. Unknown entries are ignored — a source that adds a
 * third way to match does not make the `name` it also reported untrue — and a
 * list with nothing recognised gives `null` rather than a wrong label.
 */
function matchedByOf(value: unknown): PlaceMatchKind | null {
  if (!Array.isArray(value)) return null;
  let matchedName = false;
  let matchedNear = false;
  for (const entry of value) {
    if (entry === "name") matchedName = true;
    else if (entry === "near") matchedNear = true;
  }
  if (matchedName && matchedNear) return "both";
  if (matchedName) return "name";
  if (matchedNear) return "near";
  return null;
}

function attributesOf(value: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return {};
  return { ...value };
}

function candidateRow(
  value: unknown,
  source: string,
  index: number,
): PlaceCandidateRow | null {
  if (!isRecord(value)) return null;
  const id = textOrNull(value.id);
  const label = textOrNull(value.label);
  if (id === null || label === null) return null;
  if (!coordinateInRange(value.lon, MAX_LON)) return null;
  if (!coordinateInRange(value.lat, MAX_LAT)) return null;
  return {
    index,
    id,
    label,
    source,
    lon: value.lon,
    lat: value.lat,
    distanceKm: distanceKmOf(value.distance_km),
    matchedBy: matchedByOf(value.matched_by),
    detail: textOrNull(value.detail),
    attributes: attributesOf(value.attributes),
  };
}

/**
 * The rows of a `geo.place_candidates@1` payload, numbered from 1 in payload
 * order. Anything that is not that shape answers with `EMPTY_PLACE_CANDIDATES`.
 */
export function parsePlaceCandidates(payload: unknown): ParsedPlaceCandidates {
  if (!isRecord(payload) || !Array.isArray(payload.candidates)) {
    return EMPTY_PLACE_CANDIDATES;
  }
  const source = sourceOf(payload.source);
  const rows: PlaceCandidateRow[] = [];
  for (const candidate of payload.candidates) {
    const row = candidateRow(candidate, source, rows.length + 1);
    if (row) rows.push(row);
  }
  return {
    source,
    query: textOrNull(payload.query),
    near: geoPointOf(payload.near),
    rows,
  };
}

/**
 * Rows renumbered from 1 in the order given.
 *
 * A pane that filters or re-sorts rows calls this so a row's `index` stays the
 * number on its pin. Rows already numbered 1..n come back unchanged.
 */
export function numberPlaceCandidateRows(
  rows: readonly PlaceCandidateRow[],
): PlaceCandidateRow[] {
  const numbered: PlaceCandidateRow[] = [];
  for (const [position, row] of rows.entries()) {
    const index = position + 1;
    numbered.push(row.index === index ? row : { ...row, index });
  }
  return numbered;
}

/**
 * The lookup pins for `GeoMapPreview`'s edit overlay, one per row, in the same
 * order and with the same 1-based number, so row 3 and pin 3 are the same place.
 */
export function placeCandidateRowsToPins(
  rows: readonly PlaceCandidateRow[],
): NumberedPlaceCandidatePin[] {
  const pins: NumberedPlaceCandidatePin[] = [];
  for (const row of rows) {
    pins.push({
      id: row.id,
      label: row.label,
      source: row.source,
      lon: row.lon,
      lat: row.lat,
      distanceKm: row.distanceKm,
      index: row.index,
      number: String(row.index),
    });
  }
  return pins;
}

/** The row for a candidate id, for a pin click that must land on a table row. */
export function findPlaceCandidateRow(
  rows: readonly PlaceCandidateRow[],
  candidateId: string,
): PlaceCandidateRow | null {
  for (const row of rows) {
    if (row.id === candidateId) return row;
  }
  return null;
}

/**
 * Failure codes that mean "the source stopped answering because it was asked
 * too much". A provider's own 429 arrives as a code, and a node that only has a
 * sentence arrives as `step_reported`, so the message is read too.
 */
const RATE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "429",
  "credit_limit",
  "daily_limit",
  "hourly_limit",
  "quota_exceeded",
  "rate_limit",
  "rate_limited",
  "too_many_requests",
  "weekly_limit",
]);

/**
 * The sentences a credit limit answers with. GeoNames says "GeoNames hourly
 * credit limit reached for this account. Try again later."; an HTTP refusal
 * says "Too Many Requests".
 */
const RATE_LIMIT_MESSAGE =
  /rate[\s_-]?limit|credit[\s_-]?limit|limit (?:reached|exceeded)|quota[\s_-]?(?:exceeded|reached)|too many requests|http 429|\b429\b/i;

function normalizedCode(errorCode: string): string | null {
  const trimmed = errorCode
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return trimmed === "" ? null : trimmed;
}

/**
 * Whether a live-tool failure is the source's request limit rather than
 * something about this record. The pane phrases the two differently: a limit is
 * waited out, a failure is fixed.
 */
export function isRateLimitError(
  errorCode: string | null,
  message: string | null,
): boolean {
  if (errorCode !== null) {
    const code = normalizedCode(errorCode);
    if (code !== null && RATE_LIMIT_CODES.has(code)) return true;
  }
  if (message === null) return false;
  return RATE_LIMIT_MESSAGE.test(message);
}
