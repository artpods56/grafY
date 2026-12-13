/**
 * A place lookup's answer read as a table, plus the numbered map pins its rows
 * stand for.
 *
 * Two wire shapes arrive here:
 *
 * - `table.data@1`, what a lookup emits today (ADR 0032): `columns` and `rows`
 *   of cell values. The role a column plays — the id, the label, the point — is
 *   read from the column names, or from the overrides a saved View carries.
 * - `geo.place_candidates@1`, the stored answer of an older lookup
 *   (`plugins/gis/src/grafy_plugin_gis/place_contracts.py`): a fixed
 *   `{source, query, near, candidates: [...]}` object. It stays readable.
 *
 * A row is a row whether or not it has a point: an SGKP headword with no map
 * coordinates keeps its place in the table with `lon`/`lat` null and `pinIndex`
 * null, because dropping it would make row 7 sit under pin 5. Only rows that
 * carry a WGS84 point get a pin, and `pinIndex` numbers those consecutively, so
 * a table row and the pin of the same number name the same place.
 *
 * `index` is the 1-based row position; `parsePlaceCandidates` never reorders, so
 * both shapes keep the lookup's own ranking (both matches first, then by name,
 * then by distance).
 *
 * No React, no DOM, and no fetch.
 */

import type { GeoMapCandidatePin } from "../geo-map/edit-overlay";

/** How a candidate was matched. */
export type PlaceMatchKind = "name" | "near" | "both";

/** One table row, and the candidate a `Choose` on that row sends. */
export interface PlaceCandidateRow {
  /** 1-based position in the table, whatever the row's coordinates are. */
  readonly index: number;
  readonly id: string;
  readonly label: string;
  /** The source that named the place, for example `GeoNames`. */
  readonly source: string;
  /** `null` for a place the source has no point for. */
  readonly lon: number | null;
  readonly lat: number | null;
  /**
   * The 1-based number of this row's pin, or `null` when it has none. Consecutive
   * over the rows that carry a point, so a filtered table never numbers a pin out
   * of order.
   */
  readonly pinIndex: number | null;
  readonly distanceKm: number | null;
  /** `null` when the payload named no match this module understands. */
  readonly matchedBy: PlaceMatchKind | null;
  readonly detail: string | null;
  /** A scan the source points at, https or http only; else `null`. */
  readonly scanUrl?: string | null;
  /** Source fields shown as they are; a payload with none gives `{}`. */
  readonly attributes: Readonly<Record<string, unknown>>;
  /** Every cell of the row, when it came from a `table.data@1` page. */
  readonly cells?: Readonly<Record<string, unknown>>;
}

/** A column of the table a lookup answered with. */
export interface PlaceTableColumn {
  readonly id: string;
  readonly title: string;
  /** The table value type (`text`, `number`, …) when the page names one. */
  readonly valueType?: string;
}

/** Which column plays each role, for a table that names them differently. */
export interface TablePlaceColumnOverrides {
  readonly idColumn?: string | null;
  readonly labelColumn?: string | null;
  readonly lonColumn?: string | null;
  readonly latColumn?: string | null;
}

/** Every role, resolved against the columns a page actually has. */
export interface ResolvedTablePlaceColumns {
  readonly idColumn: string | null;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  readonly distanceColumn: string | null;
  readonly matchedByColumn: string | null;
  readonly detailColumn: string | null;
  readonly sourceColumn: string | null;
  readonly scanUrlColumn: string | null;
}

/** The whole answer: what was asked, where it was asked from, and what came back. */
export interface ParsedPlaceCandidates {
  readonly source: string;
  readonly query: string | null;
  readonly near: { readonly lon: number; readonly lat: number } | null;
  readonly rows: readonly PlaceCandidateRow[];
  /** The table's schema, when the answer was a `table.data@1`. */
  readonly columns?: readonly PlaceTableColumn[];
  /** Which of those columns were read as `id`, `label`, `lon`, `lat`. */
  readonly detectedColumns?: ResolvedTablePlaceColumns;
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

/** A column as a `table.data@1` page describes it. */
export interface TablePageColumnLike {
  readonly id: string;
  readonly title?: string | null;
  readonly value_type?: string | null;
  readonly valueType?: string | null;
}

/** The part of a `TablePage` this module reads. */
export interface TablePageLike {
  readonly columns: readonly TablePageColumnLike[];
  readonly rows: readonly Record<string, unknown>[];
}

export interface TablePlaceCandidatesOptions {
  /** The source name for rows whose table carries no `source` column. */
  readonly sourceFallback?: string;
  readonly query?: string | null;
  readonly near?: { readonly lon: number; readonly lat: number } | null;
  readonly overrides?: TablePlaceColumnOverrides;
}

const MAX_LON = 180;
const MAX_LAT = 90;

/** Column names that mean each role, best first. Lower-case for the match. */
const ID_COLUMN_NAMES = ["id", "fid", "geoname_id", "sgkp_id", "key"] as const;
const LABEL_COLUMN_NAMES = [
  "label",
  "name",
  "nazwa",
  "place",
  "title",
  "haslo",
  "toponym",
] as const;
const LON_COLUMN_NAMES = ["lon", "lng", "longitude", "x", "dlugosc"] as const;
const LAT_COLUMN_NAMES = ["lat", "latitude", "y", "szerokosc"] as const;
const DISTANCE_COLUMN_NAMES = ["distance_km", "distance"] as const;
const MATCHED_BY_COLUMN_NAMES = ["matched_by"] as const;
const DETAIL_COLUMN_NAMES = ["detail", "description", "powiat"] as const;
const SOURCE_COLUMN_NAMES = ["source"] as const;
const SCAN_URL_COLUMN_NAMES = ["scan_url", "scan", "url"] as const;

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

function finiteInRange(value: unknown, limit: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -limit &&
    value <= limit
  );
}

/** A number a cell holds, whether the table wrote it as a number or as text. */
function numberFromCell(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = textOrNull(value);
  if (text === null) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A coordinate from a cell. A table holds text cells as easily as numbers, so a
 * `"24.93"` counts when it reads as one finite number; `"24.93 m"` does not.
 */
function coordinateFromCell(value: unknown, limit: number): number | null {
  const parsed = numberFromCell(value);
  return parsed !== null && Math.abs(parsed) <= limit ? parsed : null;
}

/** A WGS84 point, or `null` unless both coordinates are inside their range. */
function geoPointOf(
  value: unknown,
): { readonly lon: number; readonly lat: number } | null {
  if (!isRecord(value)) return null;
  if (!finiteInRange(value.lon, MAX_LON)) return null;
  if (!finiteInRange(value.lat, MAX_LAT)) return null;
  return { lon: value.lon, lat: value.lat };
}

/** A distance from the pin; the schema refuses a non-number or a negative one. */
function distanceKmOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

/** The same, read from a table cell, where a number may arrive as text. */
function distanceKmFromCell(value: unknown): number | null {
  const number = numberFromCell(value);
  return number !== null && number >= 0 ? number : null;
}

function matchedNameOrNear(word: unknown): PlaceMatchKind | null {
  if (word === "name") return "name";
  if (word === "near") return "near";
  if (word === "both") return "both";
  return null;
}

/**
 * `matched_by` as one word, from the names a list carries. Unknown entries are
 * ignored — a source that adds a third way to match does not make the `name` it
 * also reported untrue — and a list with nothing recognised gives `null` rather
 * than a wrong label.
 */
function matchedByOfWords(value: readonly unknown[]): PlaceMatchKind | null {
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

/** The stored `geo.place_candidates@1` carries `matched_by` as a list. */
function matchedByOf(value: unknown): PlaceMatchKind | null {
  if (!Array.isArray(value)) return null;
  return matchedByOfWords(value);
}

/** A table cell carries it as `"both"`, or as a list when the table allows it. */
function matchedByOfCell(value: unknown): PlaceMatchKind | null {
  if (Array.isArray(value)) return matchedByOfWords(value);
  return matchedNameOrNear(textOrNull(value)?.toLowerCase());
}

function attributesOf(value: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return {};
  return { ...value };
}

/**
 * A scan link, https or http only. A source's own field is data, not markup: a
 * `javascript:` or `file:` value is read as no link at all.
 */
function scanUrlOf(value: unknown): string | null {
  const text = textOrNull(value);
  if (text === null) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return text;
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
  if (!finiteInRange(value.lon, MAX_LON)) return null;
  if (!finiteInRange(value.lat, MAX_LAT)) return null;
  return {
    index,
    pinIndex: index,
    id,
    label,
    source,
    lon: value.lon,
    lat: value.lat,
    scanUrl: scanUrlOf(value.scan_url),
    distanceKm: distanceKmOf(value.distance_km),
    matchedBy: matchedByOf(value.matched_by),
    detail: textOrNull(value.detail),
    attributes: attributesOf(value.attributes),
  };
}

/** The columns of a page, normalised to the shape the UI reads. */
function tableColumns(
  columns: readonly TablePageColumnLike[],
): PlaceTableColumn[] {
  const normalised: PlaceTableColumn[] = [];
  for (const column of columns) {
    const id = typeof column.id === "string" ? column.id.trim() : "";
    if (id === "") continue;
    const valueType = textOrNull(column.value_type ?? column.valueType);
    normalised.push({
      id,
      title: textOrNull(column.title) ?? id,
      ...(valueType === null ? {} : { valueType }),
    });
  }
  return normalised;
}

function hasColumn(
  columns: readonly PlaceTableColumn[],
  id: string | null | undefined,
): boolean {
  if (id === null || id === undefined) return false;
  return columns.some((column) => column.id === id);
}

/**
 * A name read the same way however it is written: `"Longitude"`, `"długość"` and
 * `"DŁUGOŚĆ"` all say the same thing once case, accents, and the Polish `ł` are
 * gone. Column headings come from whoever made the table, so they arrive in
 * whatever language and capitalisation that person typed.
 */
function foldName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l");
}

/** A column whose id, or whose title, reads as one of the names. */
function columnNamed(
  columns: readonly PlaceTableColumn[],
  names: readonly string[],
  from: "id" | "title",
): string | null {
  for (const name of names) {
    for (const column of columns) {
      if (foldName(column[from]) === name) return column.id;
    }
  }
  return null;
}

/** A column that can hold a place name: text, or of an unknown type. */
function isTextColumn(column: PlaceTableColumn): boolean {
  const valueType = column.valueType;
  return valueType === undefined || foldName(valueType) === "text";
}

function detectColumn(
  columns: readonly PlaceTableColumn[],
  names: readonly string[],
  override: string | null | undefined,
): string | null {
  if (hasColumn(columns, override)) return override ?? null;
  return (
    columnNamed(columns, names, "id") ?? columnNamed(columns, names, "title")
  );
}

/**
 * Which column plays each role in a result table.
 *
 * An override wins when it names a column the table has; a stale override naming
 * a column that is gone falls back to detection. Detection reads ids first, then
 * titles, case-insensitively and ignoring accents: `GeoNames lookup` writes `id`,
 * `label`, `lon`, `lat`, and a person's own table says `ID`, `Hasło`, `Szerokość`,
 * `Długość`.
 * With no label candidate at all the first text column stands in, because a
 * table of places leads with their names.
 */
export function detectTablePlaceColumns(
  columns: readonly PlaceTableColumn[],
  overrides: TablePlaceColumnOverrides = {},
): ResolvedTablePlaceColumns {
  const label =
    detectColumn(columns, LABEL_COLUMN_NAMES, overrides.labelColumn) ??
    columns.find(isTextColumn)?.id ??
    null;
  return {
    idColumn: detectColumn(columns, ID_COLUMN_NAMES, overrides.idColumn),
    labelColumn: label,
    lonColumn: detectColumn(columns, LON_COLUMN_NAMES, overrides.lonColumn),
    latColumn: detectColumn(columns, LAT_COLUMN_NAMES, overrides.latColumn),
    distanceColumn: detectColumn(columns, DISTANCE_COLUMN_NAMES, null),
    matchedByColumn: detectColumn(columns, MATCHED_BY_COLUMN_NAMES, null),
    detailColumn: detectColumn(columns, DETAIL_COLUMN_NAMES, null),
    sourceColumn: detectColumn(columns, SOURCE_COLUMN_NAMES, null),
    scanUrlColumn: detectColumn(columns, SCAN_URL_COLUMN_NAMES, null),
  };
}

/**
 * A row's identity. An id column of a typed table often holds numbers, and a
 * number is as good an id as the text the source would have written.
 */
function idFromCell(value: unknown): string | null {
  const text = textOrNull(value);
  if (text !== null) return text;
  const number = numberFromCell(value);
  return number === null ? null : String(number);
}

/**
 * A cell's value. A `TablePage` read from the API carries each cell as a preview
 * wrapper (`TableCellPreviewResponse`: `{display, truncated, original_length}`),
 * while a single-cell fetch uses `{value, row_index, …}` and a page built in the
 * app holds the scalar value directly.
 */
function cellValue(cell: unknown): unknown {
  if (!isRecord(cell)) return cell;
  if ("display" in cell) return cell.display;
  if ("value" in cell) return cell.value;
  return cell;
}

function unwrapRowCells(
  row: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const unwrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    unwrapped[key] = cellValue(value);
  }
  return unwrapped;
}

function cellOf(
  row: Readonly<Record<string, unknown>>,
  column: string | null,
): unknown {
  if (column === null) return undefined;
  return cellValue(row[column]);
}

/**
 * The rows of a `table.data@1` answer, in page order.
 *
 * Every row of the page becomes a candidate, including one without a point: a
 * historical headword the source cannot place is still a candidate a person can
 * read and choose, and dropping it would shift the pins under the rows below.
 * A row with no id cell is numbered into one (`row-7`) so `Choose` still has
 * something to record, and a blank label stays blank rather than inventing one.
 */
export function parseTablePlaceCandidates(
  page: TablePageLike,
  options: TablePlaceCandidatesOptions = {},
): ParsedPlaceCandidates {
  const columns = tableColumns(page.columns);
  const detected = detectTablePlaceColumns(columns, options.overrides ?? {});
  const sourceFallback = textOrNull(options.sourceFallback) ?? "";
  const near = geoPointOf(options.near ?? null);
  const rows: PlaceCandidateRow[] = [];
  let pins = 0;
  for (const [position, raw] of page.rows.entries()) {
    if (!isRecord(raw)) continue;
    const index = position + 1;
    const id = idFromCell(cellOf(raw, detected.idColumn)) ?? `row-${index}`;
    const lon = coordinateFromCell(cellOf(raw, detected.lonColumn), MAX_LON);
    const lat = coordinateFromCell(cellOf(raw, detected.latColumn), MAX_LAT);
    const located = lon !== null && lat !== null;
    if (located) pins += 1;
    rows.push({
      index,
      pinIndex: located ? pins : null,
      id,
      label: textOrNull(cellOf(raw, detected.labelColumn)) ?? "",
      source: textOrNull(cellOf(raw, detected.sourceColumn)) ?? sourceFallback,
      lon,
      lat,
      scanUrl: scanUrlOf(cellOf(raw, detected.scanUrlColumn)),
      distanceKm: distanceKmFromCell(cellOf(raw, detected.distanceColumn)),
      matchedBy: matchedByOfCell(cellOf(raw, detected.matchedByColumn)),
      detail: textOrNull(cellOf(raw, detected.detailColumn)),
      attributes: {},
      cells: unwrapRowCells(raw),
    });
  }
  return {
    // A row names its own source, or has already taken the fallback.
    source: rows.find((row) => row.source !== "")?.source ?? sourceFallback,
    query: textOrNull(options.query),
    near,
    rows,
    columns,
    detectedColumns: detected,
  };
}

function hasPoint(row: PlaceCandidateRow): boolean {
  return row.lon !== null && row.lat !== null;
}

/** A `table.data@1` page, as far as this module can tell from an unknown value. */
function isTablePageLike(
  value: unknown,
): value is Record<string, unknown> & TablePageLike {
  if (!isRecord(value)) return false;
  const { columns, rows } = value;
  if (!Array.isArray(columns) || !Array.isArray(rows)) return false;
  return columns.every(
    (column) => isRecord(column) && typeof column.id === "string",
  );
}

/**
 * A lookup answer read as table rows, whichever schema it arrived in:
 * `table.data@1` today, `geo.place_candidates@1` from stored Artifacts. Anything
 * that is neither answers with `EMPTY_PLACE_CANDIDATES`.
 */
export function parsePlaceCandidates(payload: unknown): ParsedPlaceCandidates {
  if (!isRecord(payload)) return EMPTY_PLACE_CANDIDATES;
  if (isTablePageLike(payload)) {
    return parseTablePlaceCandidates(payload, {
      sourceFallback: textOrNull(payload.source) ?? undefined,
      query: textOrNull(payload.query),
      near: geoPointOf(payload.near),
    });
  }
  if (!Array.isArray(payload.candidates)) return EMPTY_PLACE_CANDIDATES;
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
 * Rows renumbered in the order given: `index` through every row, `pinIndex`
 * through only the ones with a point.
 *
 * A pane that filters or re-sorts rows calls this so a row keeps the number its
 * table row and its pin carry. Rows already numbered come back unchanged.
 */
export function numberPlaceCandidateRows(
  rows: readonly PlaceCandidateRow[],
): PlaceCandidateRow[] {
  const numbered: PlaceCandidateRow[] = [];
  let pins = 0;
  for (const [position, row] of rows.entries()) {
    const index = position + 1;
    const pinIndex = hasPoint(row) ? (pins += 1) : null;
    numbered.push(
      row.index === index && row.pinIndex === pinIndex
        ? row
        : { ...row, index, pinIndex },
    );
  }
  return numbered;
}

/**
 * The lookup pins for `GeoMapPreview`'s edit overlay: one per row that has a
 * point, carrying the number its table row shows. A coordinate-less row gives no
 * pin, and never a pin at (0, 0).
 */
export function placeCandidateRowsToPins(
  rows: readonly PlaceCandidateRow[],
): NumberedPlaceCandidatePin[] {
  const pins: NumberedPlaceCandidatePin[] = [];
  let pinsEmitted = 0;
  for (const row of rows) {
    if (row.lon === null || row.lat === null) continue;
    pinsEmitted += 1;
    const number = row.pinIndex ?? pinsEmitted;
    pins.push({
      id: row.id,
      label: row.label,
      source: row.source,
      lon: row.lon,
      lat: row.lat,
      distanceKm: row.distanceKm,
      index: number,
      number: String(number),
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
