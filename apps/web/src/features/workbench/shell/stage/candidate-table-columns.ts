/**
 * Which columns a `live-tool` pane shows for a place lookup's answer, and what
 * each cell reads.
 *
 * A `table.data@1` answer says what it holds: the pane leads with the row
 * number, the place and the line that tells it apart (`detail`, or SGKP's
 * powiat), then every other column that has something to say, in the table's own
 * order. Columns that only identify or locate a row (its id, its point, the
 * dictionary's cross-references) and columns empty on every row stay out, so an
 * SGKP answer reads Place, Powiat, Type, Note, Scan and a GeoNames one Place,
 * Detail, Distance, Matched by.
 *
 * No React, no DOM.
 */

import { isStoredNumber } from "@/lib/lossless-json";
import type {
  PlaceCandidateRow,
  PlaceMatchKind,
  PlaceTableColumn,
  ResolvedTablePlaceColumns,
} from "../../artifacts/presentation/place-candidates-model";

/** How a column's cells are drawn. */
export type CandidateColumnKind =
  "number" | "label" | "text" | "distance" | "matchedBy" | "scan";

export interface CandidateTableColumn {
  /** Unique in the plan; the table column id where there is one. */
  readonly key: string;
  readonly kind: CandidateColumnKind;
  readonly title: string;
  /** The answer column a `text` cell reads; `null` for the fixed ones. */
  readonly columnId: string | null;
}

export const MATCH_LABELS: Readonly<Record<PlaceMatchKind, string>> = {
  name: "Name",
  near: "Near",
  both: "Name and near",
};

/** `3.4 km`; one decimal under 100 km, whole kilometres beyond. */
export function formatCandidateDistance(distanceKm: number | null): string {
  if (distanceKm === null || !Number.isFinite(distanceKm)) return "";
  if (distanceKm >= 100) return `${Math.round(distanceKm)} km`;
  return `${(Math.round(distanceKm * 10) / 10).toFixed(1)} km`;
}

const NUMBER_COLUMN: CandidateTableColumn = {
  key: ":number",
  kind: "number",
  title: "#",
  columnId: null,
};

/**
 * The columns of rows that name none: a View session shares its candidates as
 * plain rows (`shared-candidates-model.ts`), without the answer table's schema.
 */
const SHARED_COLUMNS: readonly CandidateTableColumn[] = [
  NUMBER_COLUMN,
  { key: ":label", kind: "label", title: "Place", columnId: null },
  { key: ":detail", kind: "text", title: "Detail", columnId: null },
  { key: ":distance", kind: "distance", title: "Distance", columnId: null },
  { key: ":matched", kind: "matchedBy", title: "Matched by", columnId: null },
];

/**
 * Columns that identify or locate a row rather than describe the place: the
 * pin already shows the point, and the rest are other atlases' keys.
 */
const TECHNICAL_COLUMNS: ReadonlySet<string> = new Set([
  "id",
  "lon",
  "lat",
  "source",
  "map_label",
  "prng",
  "osm_id",
  "wig_id",
]);

/** GeoNames' parts of the line its `detail` column already writes out. */
const DETAIL_PARTS: ReadonlySet<string> = new Set([
  "country_code",
  "admin1",
  "feature_class",
  "feature_code",
  "population",
]);

export interface CandidateTableInput {
  /** The answer table's columns; a View session's shared rows carry none. */
  readonly columns?: readonly PlaceTableColumn[];
  readonly detectedColumns?: ResolvedTablePlaceColumns;
  readonly rows: readonly PlaceCandidateRow[];
  /**
   * The answer columns a person chose to show, in order; `null` or absent
   * keeps the plan below. Number stays first either way.
   */
  readonly visibleColumnIds?: readonly string[] | null;
}

/** A cell with nothing to read: no value, blank text, or an empty list. */
function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function kindOf(
  columnId: string,
  detected: ResolvedTablePlaceColumns | undefined,
): CandidateColumnKind {
  if (columnId === detected?.distanceColumn) return "distance";
  if (columnId === detected?.matchedByColumn) return "matchedBy";
  if (columnId === detected?.scanUrlColumn) return "scan";
  return "text";
}

const KIND_TITLES: Partial<Record<CandidateColumnKind, string>> = {
  distance: "Distance",
  matchedBy: "Matched by",
  scan: "Scan",
};

/** Whether any row of the page has something to show in this column. */
function hasContent(
  kind: CandidateColumnKind,
  columnId: string,
  rows: readonly PlaceCandidateRow[],
): boolean {
  for (const row of rows) {
    if (kind === "scan") {
      if (row.scanUrl) return true;
    } else if (kind === "distance") {
      if (row.distanceKm !== null) return true;
    } else if (kind === "matchedBy") {
      if (row.matchedBy !== null) return true;
    } else if (!isBlank(row.cells?.[columnId])) {
      return true;
    }
  }
  return false;
}

/**
 * The columns to draw, number first. `Choose` is the pane's own and is not in
 * the plan: a reader's pane has none.
 */
export function planCandidateTableColumns({
  columns,
  detectedColumns: detected,
  rows,
  visibleColumnIds,
}: CandidateTableInput): readonly CandidateTableColumn[] {
  if (!columns?.length) return SHARED_COLUMNS;
  const labelColumn = detected?.labelColumn ?? null;
  if (visibleColumnIds) {
    const byId = new Map(columns.map((column) => [column.id, column]));
    const chosen: CandidateTableColumn[] = [NUMBER_COLUMN];
    for (const id of visibleColumnIds) {
      const column = byId.get(id);
      if (!column) continue;
      byId.delete(id);
      const kind = id === labelColumn ? "label" : kindOf(id, detected);
      chosen.push({
        key: id,
        kind,
        title: KIND_TITLES[kind] ?? column.title,
        columnId: id,
      });
    }
    if (chosen.length > 1) return chosen;
  }
  const hidden = new Set<string>(TECHNICAL_COLUMNS);
  for (const role of [
    detected?.idColumn,
    detected?.lonColumn,
    detected?.latColumn,
    detected?.sourceColumn,
  ]) {
    if (role) hidden.add(role);
  }
  const hasDetail = columns.some((column) => column.id === "detail");
  if (hasDetail) for (const part of DETAIL_PARTS) hidden.add(part);

  const plan: CandidateTableColumn[] = [NUMBER_COLUMN];
  const label = columns.find((column) => column.id === labelColumn);
  if (label)
    plan.push({
      key: label.id,
      kind: "label",
      title: label.title,
      columnId: label.id,
    });
  const detail = columns.find(
    (column) =>
      column.id === detected?.detailColumn && column.id !== labelColumn,
  );
  const ordered = detail
    ? [detail, ...columns.filter((column) => column !== detail)]
    : columns;
  for (const column of ordered) {
    if (column.id === labelColumn || hidden.has(column.id)) continue;
    const kind = kindOf(column.id, detected);
    if (!hasContent(kind, column.id, rows)) continue;
    plan.push({
      key: column.id,
      kind,
      title: KIND_TITLES[kind] ?? column.title,
      columnId: column.id,
    });
  }
  return plan;
}

/** A cell value as one line of text. */
function cellLine(value: unknown): string {
  if (isBlank(value)) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (isStoredNumber(value)) return value.source;
  if (Array.isArray(value)) return value.map(cellLine).join(", ");
  return "";
}

/**
 * What a `text`, `distance` or `matchedBy` cell says. A `label` cell is the
 * row's label; `number` and `scan` cells are drawn, not written.
 */
export function candidateCellText(
  column: CandidateTableColumn,
  row: PlaceCandidateRow,
): string {
  switch (column.kind) {
    case "number":
      return row.pinIndex === null ? "—" : String(row.pinIndex);
    case "label":
      return row.label;
    case "distance":
      return formatCandidateDistance(row.distanceKm);
    case "matchedBy":
      return row.matchedBy ? MATCH_LABELS[row.matchedBy] : "";
    case "scan":
      return row.scanUrl ? "Scan" : "";
    case "text":
      return column.columnId === null
        ? (row.detail ?? "")
        : cellLine(row.cells?.[column.columnId]);
  }
}
