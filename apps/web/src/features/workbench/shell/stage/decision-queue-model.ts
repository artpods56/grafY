/**
 * The decision queue for one `table.apply_decisions@1` step.
 *
 * Rows, pins, filters, and the origin command are plain data. No React, no
 * DOM, and no fetch. The session hook loads artifacts and runs the edits.
 */

import type {
  ArtifactRef,
  SavedGraphEdge,
  SavedGraphNode,
  TableIdentityHint,
} from "@/lib/api";

import { createUuid } from "../../authoring/uuid";
import type { GraphCommand } from "../../authoring/graph-document";
import {
  haversineKm,
  type GeoMapCandidatePin,
  type GeoMapEditOverlay,
  type GeoMapToolMode,
  type GeoPoint,
} from "../../artifacts/geo-map/edit-overlay";
import {
  computeRowSnapshotHash,
  effectiveDecisionForKey,
  isVerifiedDecisionStatus,
  type DecisionStatus,
  type RecordDecision,
  type RecordDraft,
  type SharedEditState,
} from "../../artifacts/presentation/shared-record-edit-reducer";

/** The input port a verified decisions table is written onto. */
export const DECISIONS_PORT = "decisions";

export type DecisionQueueMode = "single_row" | "candidate_groups";

/** Camel-case view of `ApplyTableDecisionsConfig`. */
export interface DecisionQueueConfig {
  readonly keyColumn: string;
  readonly mode: DecisionQueueMode;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  readonly candidateSourceColumn: string | null;
  readonly autoStatusColumn: string | null;
  readonly autoResolvedValue: string;
}

export interface TablePayloadColumn {
  readonly id: string;
  readonly title: string;
  readonly value_type: string;
  readonly identity_hint?: TableIdentityHint;
}

/** A `table.data@1` document: column metadata plus one object per row. */
export interface TablePayload {
  readonly columns: readonly TablePayloadColumn[];
  readonly rows: readonly Record<string, unknown>[];
}

export type DecisionQueueFilter =
  | "pending"
  | "proposed"
  | "handback"
  | "verified"
  | "rejected"
  | "new_data"
  | "all";

export interface DecisionQueueCounts {
  readonly pending: number;
  /** Agent hypotheses awaiting human review. */
  readonly proposed: number;
  /** Records handed back to the agent with guidance. */
  readonly handback: number;
  readonly verified: number;
  readonly rejected: number;
  readonly newData: number;
  readonly all: number;
}

/** A source column, plus the names the queue pane reads. */
export interface DecisionQueueColumnView {
  readonly id: string;
  readonly title: string;
  readonly value_type: string;
  readonly valueType: string;
  readonly editable: boolean;
}

export interface DecisionQueueCandidate {
  readonly id: string;
  readonly source: string;
  readonly label: string;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly distanceKm: number | null;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface DecisionQueueItem {
  readonly key: string;
  readonly sourceRowIndex: number;
  readonly sourceRowIndices: readonly number[];
  readonly title: string;
  readonly subtitle: string | null;
  readonly mode: DecisionQueueMode;
  readonly autoResolved: boolean;
  readonly hasNewData: boolean;
  readonly missingCandidate?: boolean;
  readonly currentHash: string;
  /** A real label cell, before the display title falls back to the row key. */
  readonly queryLabel?: string | null;
  readonly baseRow: Readonly<Record<string, unknown>>;
  readonly candidates: readonly DecisionQueueCandidate[];
  readonly decision: RecordDecision | RecordDraft | null;
  readonly isDirty: boolean;
  readonly originalPin: GeoPoint | null;
  readonly effectivePin: GeoPoint | null;
  readonly effectiveLon: number | null;
  readonly effectiveLat: number | null;
}

export interface DecisionQueueRows {
  readonly items: readonly DecisionQueueItem[];
  readonly orphanKeys: readonly string[];
  readonly counts: DecisionQueueCounts;
}

export interface DecisionQueueOverlayCallbacks {
  readonly onToolModeChange: (mode: GeoMapToolMode) => void;
  readonly onMoveOrDropPin: (lon: number, lat: number) => void;
  readonly onPickCandidate?: (candidateId: string) => void;
}

/** An origin already wired to this step, if the caller has one. */
export interface DecisionOriginLocator {
  readonly id: string;
  readonly to_node?: string;
  readonly to_port?: string;
}

const AUTO_RESOLVED_DEFAULT = "auto_agreed";

const EMPTY_COUNTS: DecisionQueueCounts = {
  pending: 0,
  proposed: 0,
  handback: 0,
  verified: 0,
  rejected: 0,
  newData: 0,
  all: 0,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function columnText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function cellText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

/** Match the Review cell, including an explicit clear, without changing source evidence. */
export function lookupCell(
  row: Readonly<Record<string, unknown>> | undefined,
  decision: Pick<RecordDecision, "fieldOverrides"> | null | undefined,
  column: string,
): unknown {
  const edits = decision?.fieldOverrides;
  if (edits && Object.hasOwn(edits, column)) return edits[column];
  return row?.[column];
}

export function cellNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function recordKey(value: unknown): string | null {
  return cellText(value);
}

function copyRow(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row };
}

function sameCandidate(value: unknown, picked: string): boolean {
  if (value === picked) return true;
  if (value == null || typeof value === "object") return false;
  return String(value) === picked;
}

/**
 * The id of the column `ref` names. An id wins. A title matches only when
 * exactly one column uses it, the same rule as `resolve_table_column`.
 */
export function resolveColumnId(
  columns: readonly TablePayloadColumn[],
  ref: string,
): string | null {
  for (const column of columns) {
    if (column.id === ref) return column.id;
  }
  const titled = columns.filter((column) => column.title === ref);
  if (titled.length !== 1) return null;
  const match = titled[0];
  return match ? match.id : null;
}

function resolvedColumn(
  columns: readonly TablePayloadColumn[],
  ref: string | null,
): string | null {
  if (ref == null) return null;
  return resolveColumnId(columns, ref);
}

/**
 * Read a `table.apply_decisions` config object. Missing or blank `key_column`
 * is not a queue. Other blanks fall back to the node's defaults.
 */
export function parseDecisionQueueConfig(
  rawConfig: Readonly<Record<string, unknown>> | null | undefined,
): DecisionQueueConfig | null {
  if (!rawConfig) return null;
  const keyColumn = columnText(rawConfig.key_column);
  if (!keyColumn) return null;
  const mode =
    rawConfig.mode === "candidate_groups" ? "candidate_groups" : "single_row";
  const autoResolved = rawConfig.auto_resolved_value;
  return {
    keyColumn,
    mode,
    labelColumn: columnText(rawConfig.label_column),
    lonColumn: columnText(rawConfig.lon_column),
    latColumn: columnText(rawConfig.lat_column),
    candidateSourceColumn: columnText(rawConfig.candidate_source_column),
    autoStatusColumn: columnText(rawConfig.auto_status_column),
    autoResolvedValue:
      typeof autoResolved === "string" ? autoResolved : AUTO_RESOLVED_DEFAULT,
  };
}

/** Accept a fetched `table.data@1` body. Anything else is not a table. */
export function parseTablePayload(payload: unknown): TablePayload | null {
  if (!isRecord(payload)) return null;
  if (!Array.isArray(payload.columns) || !Array.isArray(payload.rows)) {
    return null;
  }
  const columns: TablePayloadColumn[] = [];
  for (const raw of payload.columns) {
    if (!isRecord(raw) || typeof raw.id !== "string") continue;
    if (typeof raw.title !== "string") continue;
    columns.push({
      id: raw.id,
      title: raw.title,
      value_type: typeof raw.value_type === "string" ? raw.value_type : "text",
      identity_hint:
        raw.identity_hint === "natural_key" ||
        raw.identity_hint === "content_hash" ||
        raw.identity_hint === "ordinal" ||
        raw.identity_hint === "run_metadata"
          ? raw.identity_hint
          : null,
    });
  }
  const rows: Record<string, unknown>[] = [];
  for (const raw of payload.rows) {
    if (isRecord(raw)) rows.push(raw);
  }
  return { columns, rows };
}

function pinFrom(
  row: Record<string, unknown>,
  lonColumn: string | null,
  latColumn: string | null,
): GeoPoint | null {
  if (!lonColumn || !latColumn) return null;
  const lon = cellNumber(row[lonColumn]);
  const lat = cellNumber(row[latColumn]);
  if (lon == null || lat == null) return null;
  return { lon, lat };
}

function presentedDecision(
  state: SharedEditState,
  key: string,
): RecordDecision | RecordDraft | null {
  const draft = state.drafts[key];
  const committed = state.deletions?.[key] ? undefined : state.committed[key];
  // A draft that was never saved is discarded, not reverted. Once a decision
  // is committed, the queue shows that decision so Revert stays available
  // beside Discard.
  if (draft && !committed) return draft;
  if (draft || committed) return effectiveDecisionForKey(state, key);
  return null;
}

function selectBaseRow(
  groupRows: readonly Record<string, unknown>[],
  decision: RecordDecision | RecordDraft | null,
  mode: DecisionQueueMode,
  sourceColumn: string | null,
): Record<string, unknown> {
  const first = groupRows[0] ?? {};
  if (
    !decision ||
    mode !== "candidate_groups" ||
    !sourceColumn ||
    decision.pickedCandidate == null
  ) {
    return first;
  }
  for (const row of groupRows) {
    if (sameCandidate(row[sourceColumn], decision.pickedCandidate)) return row;
  }
  return first;
}

export type DecisionBucket =
  "pending" | "proposed" | "handback" | "verified" | "rejected";

/**
 * An unsaved adjustment — a candidate picked, a field edited, a pin moved, a
 * note written — is work in hand on a record nobody has settled yet. It keeps
 * the record in the pending queue, so the person can finish reviewing it;
 * only a settled record (approved, rejected) or a saved one leaves. A saved
 * decision is presented merged (`RecordDecision`), a never-saved draft as
 * itself (`RecordDraft`), which is how the two are told apart here.
 *
 * An agent's `proposed` hypothesis and a `handback` are never verified: they
 * wait for a human to accept, correct, or reject them, so they get their own
 * buckets instead of joining `verified`.
 */
export function decisionBucket(item: DecisionQueueItem): DecisionBucket {
  const decision = item.decision;
  const status = decision?.status;
  if (status === "proposed") return "proposed";
  if (status === "handback") return "handback";
  if (item.hasNewData) return "pending";
  if (status === "rejected") return "rejected";
  if (decision && "dirty" in decision && decision.status !== "approved") {
    return "pending";
  }
  if (decision && isVerifiedDecisionStatus(status ?? "")) return "verified";
  if (item.autoResolved) return "verified";
  return "pending";
}

function matchesFilter(
  item: DecisionQueueItem,
  filter: DecisionQueueFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "new_data":
      return item.hasNewData;
    case "pending":
    case "proposed":
    case "handback":
    case "verified":
    case "rejected":
      return decisionBucket(item) === filter;
    default: {
      const unreachable: never = filter;
      return unreachable;
    }
  }
}

/**
 * Keep items in `filter`, then keep those whose title or key contains
 * `searchQuery`. The search is a case-insensitive substring. A blank query
 * keeps every item the filter kept.
 */
export function filterItems(
  items: readonly DecisionQueueItem[],
  filter: DecisionQueueFilter,
  searchQuery: string,
): DecisionQueueItem[] {
  const needle = searchQuery.trim().toLocaleLowerCase();
  const filtered: DecisionQueueItem[] = [];
  for (const item of items) {
    if (!matchesFilter(item, filter)) continue;
    if (needle === "") {
      filtered.push(item);
      continue;
    }
    const title = item.title.toLocaleLowerCase();
    const key = item.key.toLocaleLowerCase();
    if (title.includes(needle) || key.includes(needle)) filtered.push(item);
  }
  return filtered;
}

function countItems(items: readonly DecisionQueueItem[]): DecisionQueueCounts {
  let pending = 0;
  let proposed = 0;
  let handback = 0;
  let verified = 0;
  let rejected = 0;
  let newData = 0;
  for (const item of items) {
    const bucket = decisionBucket(item);
    if (bucket === "pending") pending += 1;
    else if (bucket === "proposed") proposed += 1;
    else if (bucket === "handback") handback += 1;
    else if (bucket === "verified") verified += 1;
    else rejected += 1;
    if (item.hasNewData) newData += 1;
  }
  return {
    pending,
    proposed,
    handback,
    verified,
    rejected,
    newData,
    all: items.length,
  };
}

function snapshotRow(row: Record<string, unknown>, keyColumn: string) {
  // Match places assigns a new ordinal after sorting the references.
  if (
    keyColumn !== "reference_id" ||
    typeof row.match_id !== "number" ||
    !Number.isSafeInteger(row.match_id) ||
    row.match_id < 1 ||
    ![
      "reference_id",
      "candidate_id",
      "candidate_rank",
      "match_score",
      "match_status",
    ].every((column) => Object.hasOwn(row, column))
  )
    return row;
  const copy = { ...row };
  delete copy.match_id;
  return copy;
}

export function decisionSnapshotHash(
  rows: readonly Record<string, unknown>[],
  keyColumn: string,
  related: Record<string, unknown> | null = null,
): string {
  const snapshot = rows.map((row) => snapshotRow(row, keyColumn));
  if (related) {
    snapshot.push(snapshotRow(related, keyColumn));
    return `related:${computeRowSnapshotHash(snapshot)}`;
  }
  return computeRowSnapshotHash(snapshot);
}

type RelatedRow = (key: string, pick: string) => Record<string, unknown> | null;

function standalonePin(
  decision: RecordDecision,
  lonColumn: string | null,
  latColumn: string | null,
) {
  return (
    decision.status === "manual_pin" &&
    lonColumn !== null &&
    latColumn !== null &&
    decision.pickedCandidate === null &&
    Object.keys(decision.fieldOverrides).length === 0 &&
    decision.lon !== null &&
    Math.abs(decision.lon) <= 180 &&
    decision.lat !== null &&
    Math.abs(decision.lat) <= 90
  );
}

/**
 * One queue row per key, in the order the keys first appear. Decisions whose
 * key is no longer in the table are `orphanKeys` (a revert already dropped
 * the key from `committed`, so it is not listed).
 */
export function buildDecisionQueueRows(
  itemsTable: TablePayload | null,
  config: DecisionQueueConfig | null,
  editState: SharedEditState,
  relatedRow?: RelatedRow,
): DecisionQueueRows {
  if (!itemsTable || !config) {
    return { items: [], orphanKeys: [], counts: EMPTY_COUNTS };
  }
  const keyColumn = resolveColumnId(itemsTable.columns, config.keyColumn);
  if (!keyColumn) {
    return { items: [], orphanKeys: [], counts: EMPTY_COUNTS };
  }
  const labelColumn = resolvedColumn(itemsTable.columns, config.labelColumn);
  const lonColumn = resolvedColumn(itemsTable.columns, config.lonColumn);
  const latColumn = resolvedColumn(itemsTable.columns, config.latColumn);
  const sourceColumn = resolvedColumn(
    itemsTable.columns,
    config.candidateSourceColumn,
  );
  const autoColumn = resolvedColumn(
    itemsTable.columns,
    config.autoStatusColumn,
  );

  const groups: {
    key: string;
    rows: Record<string, unknown>[];
    rowIndices: number[];
  }[] = [];
  const byKey = new Map<
    string,
    { rows: Record<string, unknown>[]; rowIndices: number[] }
  >();
  for (let rowIndex = 0; rowIndex < itemsTable.rows.length; rowIndex++) {
    const row = itemsTable.rows[rowIndex]!;
    const key = recordKey(row[keyColumn]);
    if (key == null) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.rows.push(row);
      existing.rowIndices.push(rowIndex);
      continue;
    }
    const entry = { rows: [row], rowIndices: [rowIndex] };
    byKey.set(key, entry);
    groups.push({ key, ...entry });
  }

  const items = groups.map(({ key, rows, rowIndices }) =>
    buildItem({
      key,
      keyColumn,
      relatedRow,
      rows,
      rowIndices,
      config,
      editState,
      labelColumn,
      lonColumn,
      latColumn,
      sourceColumn,
      autoColumn,
    }),
  );

  const live = new Set(items.map((item) => item.key));
  const orphanKeys: string[] = [];
  for (const key of Object.keys(editState.committed)) {
    if (!live.has(key) && !editState.deletions?.[key]) orphanKeys.push(key);
  }

  return { items, orphanKeys, counts: countItems(items) };
}

function buildItem(input: {
  readonly keyColumn: string;
  readonly relatedRow: RelatedRow | undefined;
  readonly key: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly rowIndices: readonly number[];
  readonly config: DecisionQueueConfig;
  readonly editState: SharedEditState;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  readonly sourceColumn: string | null;
  readonly autoColumn: string | null;
}): DecisionQueueItem {
  const {
    key,
    rows,
    rowIndices,
    config,
    editState,
    labelColumn,
    lonColumn,
    latColumn,
    sourceColumn,
    autoColumn,
  } = input;
  const decision = presentedDecision(editState, key);
  const effective = effectiveDecisionForKey(editState, key);
  const pick = effective?.pickedCandidate;
  const relatedPick = pick?.startsWith("related:") === true;
  const related = relatedPick ? (input.relatedRow?.(key, pick) ?? null) : null;
  const currentHash = decisionSnapshotHash(rows, input.keyColumn, related);
  const saved = effective?.basedOnHash;
  const hasNewData = Boolean(
    effective &&
    effective.status !== "proposed" &&
    effective.status !== "handback" &&
    !standalonePin(effective, lonColumn, latColumn) &&
    (relatedPick
      ? !related || saved !== currentHash
      : saved !== currentHash &&
        (input.keyColumn !== "reference_id" ||
          saved !== computeRowSnapshotHash(rows))),
  );
  const applicable = hasNewData ? null : decision;
  const baseRow = selectBaseRow(rows, applicable, config.mode, sourceColumn);
  const pickedPos = rows.indexOf(baseRow);
  const sourceRowIndex = rowIndices[pickedPos >= 0 ? pickedPos : 0] ?? 0;
  const showCandidates = config.mode === "candidate_groups" || rows.length > 1;
  const reference = pinFrom(rows[0] ?? {}, lonColumn, latColumn);
  const candidates = showCandidates
    ? rows.map((row, index) =>
        candidateFrom(
          row,
          index,
          key,
          labelColumn,
          lonColumn,
          latColumn,
          sourceColumn,
          reference,
        ),
      )
    : [];
  const queryLabel = labelColumn
    ? cellText(lookupCell(baseRow, applicable, labelColumn))
    : null;
  const title = queryLabel ?? key;
  const source =
    sourceColumn && config.mode === "candidate_groups"
      ? cellText(baseRow[sourceColumn])
      : null;
  const originalPin = pinFrom(baseRow, lonColumn, latColumn);
  const decidedLon = applicable?.lon ?? null;
  const decidedLat = applicable?.lat ?? null;
  const effectivePin =
    decidedLon != null && decidedLat != null
      ? { lon: decidedLon, lat: decidedLat }
      : originalPin;
  const autoResolved =
    decision == null &&
    autoColumn != null &&
    baseRow[autoColumn] === config.autoResolvedValue;
  return {
    key,
    sourceRowIndex,
    sourceRowIndices: rowIndices,
    title,
    subtitle: source,
    mode: config.mode,
    autoResolved,
    hasNewData,
    missingCandidate: relatedPick && !related,
    currentHash,
    queryLabel,
    baseRow: copyRow(baseRow),
    candidates,
    decision,
    isDirty: editState.drafts[key]?.dirty === true,
    originalPin,
    effectivePin,
    effectiveLon: effectivePin?.lon ?? null,
    effectiveLat: effectivePin?.lat ?? null,
  };
}

function candidateFrom(
  row: Record<string, unknown>,
  index: number,
  key: string,
  labelColumn: string | null,
  lonColumn: string | null,
  latColumn: string | null,
  sourceColumn: string | null,
  reference: GeoPoint | null,
): DecisionQueueCandidate {
  const source = (sourceColumn ? cellText(row[sourceColumn]) : null) ?? "";
  const label =
    (labelColumn ? cellText(row[labelColumn]) : null) ?? (source || key);
  const pin = pinFrom(row, lonColumn, latColumn);
  const distanceKm = reference && pin ? haversineKm(reference, pin) : null;
  return {
    id: source || `row-${index}`,
    source,
    label,
    lon: pin?.lon ?? null,
    lat: pin?.lat ?? null,
    distanceKm,
    fields: copyRow(row),
  };
}

/**
 * The edit overlay for the queue item in hand. Candidates without a finite
 * longitude and latitude are left off the map. `selected` follows the
 * decision's picked candidate.
 */
export function buildMapEditOverlayForItem(
  item: DecisionQueueItem,
  toolMode: GeoMapToolMode,
  radiusKm: number | null,
  callbacks: DecisionQueueOverlayCallbacks,
): GeoMapEditOverlay {
  const picked = item.hasNewData
    ? null
    : (item.decision?.pickedCandidate ?? null);
  const candidates: GeoMapCandidatePin[] = [];
  for (const candidate of item.candidates) {
    if (candidate.lon == null || candidate.lat == null) continue;
    if (!Number.isFinite(candidate.lon) || !Number.isFinite(candidate.lat)) {
      continue;
    }
    candidates.push({
      id: candidate.id,
      label: candidate.label,
      source: candidate.source,
      lon: candidate.lon,
      lat: candidate.lat,
      distanceKm: candidate.distanceKm,
      selected: picked != null && candidate.id === picked,
    });
  }
  return {
    activeKey: item.key,
    toolMode,
    onToolModeChange: callbacks.onToolModeChange,
    activePin: item.effectivePin,
    originalPin: item.originalPin,
    candidates,
    radiusKm,
    onMoveOrDropPin: callbacks.onMoveOrDropPin,
    onPickCandidate: callbacks.onPickCandidate,
  };
}

/**
 * One already-decided record drawn on the map while a different one is in hand.
 * The map preview owns how it looks; this is only where it sits and what was
 * decided there. Shaped to match `GeoMapDecidedPin` in `edit-overlay.ts`.
 */
export interface DecisionQueueDecidedPin {
  readonly key: string;
  readonly lon: number;
  readonly lat: number;
  readonly status: DecisionStatus;
  readonly label?: string;
}

/**
 * Every decided record but the one being edited, so the map shows the work
 * already done without a second pin on the record under the cursor. Rejected
 * records are left off: a rejection says the place is wrong, and a pin there
 * reads as an answer. A record with no finite coordinates cannot be placed.
 */
export function buildDecidedPinsForOverlay(
  items: readonly DecisionQueueItem[],
  activeKey: string | null,
): DecisionQueueDecidedPin[] {
  const pins: DecisionQueueDecidedPin[] = [];
  for (const item of items) {
    if (item.key === activeKey || item.hasNewData) continue;
    const status = item.decision?.status;
    if (!status || status === "rejected") continue;
    const pin = item.effectivePin;
    if (!pin || !Number.isFinite(pin.lon) || !Number.isFinite(pin.lat)) {
      continue;
    }
    pins.push({
      key: item.key,
      lon: pin.lon,
      lat: pin.lat,
      status,
      label: item.title,
    });
  }
  return pins;
}

/**
 * The queue columns a `table.data@1` table offers. Names are the only clue on
 * a table nobody has configured yet, so the common spellings of an identity, a
 * label, and a position are recognised in a column's id or its title, in either
 * case and with spaces or dashes read as underscores.
 */
const KEY_COLUMN_NAMES = ["id", "key", "record_key", "seat_id"];
const LON_COLUMN_NAMES = [
  "lon",
  "lng",
  "longitude",
  "x",
  "coord_lon",
  "decided_lon",
];
const LAT_COLUMN_NAMES = ["lat", "latitude", "y", "coord_lat", "decided_lat"];
const LABEL_COLUMN_NAMES = [
  "name",
  "label",
  "title",
  "seat",
  "seat_name",
  "seat_raw",
  "place",
  "place_name",
  "toponym",
];
/** The spellings a coordinate is read at before any other. */
const LON_COLUMN_NAMES_FIRST = ["lon", "longitude"];
const LAT_COLUMN_NAMES_FIRST = ["lat", "latitude"];
const NUMERIC_VALUE_TYPES = new Set([
  "number",
  "integer",
  "int",
  "float",
  "double",
]);

/** `Seat ID`, `seat-id`, `seatId` and `seat_id` are one name here. */
function columnName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function columnNamed(
  column: TablePayloadColumn,
  names: readonly string[],
): boolean {
  return [columnName(column.id), columnName(column.title)].some((name) =>
    names.includes(name),
  );
}

function columnIsNumeric(column: TablePayloadColumn): boolean {
  return NUMERIC_VALUE_TYPES.has(column.value_type.trim().toLowerCase());
}

function firstColumnNamed(
  columns: readonly TablePayloadColumn[],
  names: readonly string[],
  predicate: (column: TablePayloadColumn) => boolean,
): string | undefined {
  for (const column of columns) {
    if (predicate(column) && columnNamed(column, names)) return column.id;
  }
  return undefined;
}

/**
 * A starting column binding for a table nobody has pointed the queue at yet:
 * the identity, the label shown on a pin, and the pair of numbers a pin reads.
 * A coordinate is only offered when it holds numbers. Anything the table
 * cannot answer is left out, so the form shows it unset rather than wrong.
 */
export function suggestDecisionColumns(
  columns: readonly TablePayloadColumn[],
): {
  readonly key_column?: string;
  readonly label_column?: string;
  readonly lon_column?: string;
  readonly lat_column?: string;
} {
  const suggested: {
    key_column?: string;
    label_column?: string;
    lon_column?: string;
    lat_column?: string;
  } = {};
  const anyColumn = () => true;
  const rankedReference = isMatchPlacesSchema(columns)
    ? columns.find((column) => column.id === "reference_id")?.id
    : undefined;
  const key =
    rankedReference ??
    firstColumnNamed(columns, KEY_COLUMN_NAMES, anyColumn) ??
    columns.find((column) => columnName(column.id).endsWith("_id"))?.id ??
    columns[0]?.id;
  if (key) suggested.key_column = key;
  const lon =
    firstColumnNamed(columns, LON_COLUMN_NAMES_FIRST, columnIsNumeric) ??
    firstColumnNamed(columns, LON_COLUMN_NAMES, columnIsNumeric);
  if (lon) suggested.lon_column = lon;
  const lat =
    firstColumnNamed(columns, LAT_COLUMN_NAMES_FIRST, columnIsNumeric) ??
    firstColumnNamed(columns, LAT_COLUMN_NAMES, columnIsNumeric);
  if (lat) suggested.lat_column = lat;
  // A label names the record on the map, so it never repeats the identity or
  // one of the two numbers.
  const candidates = columns.filter(
    (column) => column.id !== key && column.id !== lon && column.id !== lat,
  );
  const textOnly = (column: TablePayloadColumn) => !columnIsNumeric(column);
  const label =
    firstColumnNamed(candidates, LABEL_COLUMN_NAMES, textOnly) ??
    candidates.find(textOnly)?.id;
  if (label) suggested.label_column = label;
  return suggested;
}

function isDecisionsOrigin(
  nodeId: string,
  origin: DecisionOriginLocator,
): boolean {
  if (origin.to_node !== undefined && origin.to_node !== nodeId) return false;
  if (origin.to_port !== undefined && origin.to_port !== DECISIONS_PORT) {
    return false;
  }
  return true;
}

/**
 * One command that points `nodeId`'s `decisions` port at `artifactRef`.
 * An origin already on that port is updated. Anything else is a new cardless
 * origin. Pass `newOriginId` when the caller needs a stable id.
 */
export function buildDecisionOriginCommands(
  nodeId: string,
  existingOrigin: DecisionOriginLocator | null,
  artifactRef: ArtifactRef,
  newOriginId: () => string = createUuid,
): GraphCommand[] {
  if (existingOrigin && isDecisionsOrigin(nodeId, existingOrigin)) {
    return [
      {
        kind: "update_origin",
        origin_id: existingOrigin.id,
        update: { value: artifactRef, source_card_ids: null },
      },
    ];
  }
  return [
    {
      kind: "add_origin",
      origin: {
        id: newOriginId(),
        to_node: nodeId,
        to_port: DECISIONS_PORT,
        to_plug: null,
        value: artifactRef,
        source_card_ids: null,
        collection_mode: "direct",
        conversion_path: [],
      },
    },
  ];
}

const WKT_GEOMETRY_RE =
  /^\s*(SRID=\d+;\s*)?(POINT|MULTIPOINT|LINESTRING|MULTILINESTRING|POLYGON|MULTIPOLYGON|GEOMETRYCOLLECTION)\b/i;

function isMatchPlacesSchema(columns: readonly TablePayloadColumn[]): boolean {
  const ids = new Set(columns.map((column) => columnName(column.id)));
  return (
    ids.has("match_id") && (ids.has("match_status") || ids.has("match_score"))
  );
}

function isWktGeometryColumn(
  columnId: string,
  rows?: readonly Readonly<Record<string, unknown>>[],
): boolean {
  const name = columnName(columnId);
  if (name === "wkt" || name.endsWith("_wkt") || name === "geometry") {
    return true;
  }
  if (!rows || rows.length === 0) return false;
  let sawValue = false;
  for (const row of rows) {
    const value = row[columnId];
    if (value == null || value === "") continue;
    if (typeof value !== "string" || !WKT_GEOMETRY_RE.test(value)) {
      return false;
    }
    sawValue = true;
  }
  return sawValue;
}

function hasUniqueRowKeys(
  columnId: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): boolean {
  if (rows.length === 0) return false;
  const seen = new Set<string>();
  for (const row of rows) {
    const key = recordKey(row[columnId]);
    if (key == null || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/**
 * Pick a stable unique identity column for `table.apply_decisions` without
 * asking the person unless the table genuinely has no safe unique key.
 *
 * Excludes ordinal `match_id` on `table.match_places` outputs, coordinate
 * columns, and WKT geometry columns (coordinates change with corrections and
 * never identify a record).
 */
export function findSafeKeyColumn(
  columns: readonly TablePayloadColumn[],
  rows?: readonly Readonly<Record<string, unknown>>[],
): string | null {
  if (columns.length === 0) return null;
  const suggested = suggestDecisionColumns(columns);
  const matchOutput = isMatchPlacesSchema(columns);
  const safeColumns = columns.filter((column) => {
    const normalized = columnName(column.id);
    if (matchOutput && normalized === "match_id") return false;
    if (
      column.id === suggested.lon_column ||
      column.id === suggested.lat_column
    ) {
      return false;
    }
    if (isWktGeometryColumn(column.id, rows)) return false;
    return true;
  });
  if (safeColumns.length === 0) return null;

  if (rows && rows.length > 0) {
    const uniqueSafe = safeColumns.filter((column) =>
      hasUniqueRowKeys(column.id, rows),
    );
    if (uniqueSafe.length === 0) return null;
    if (
      suggested.key_column &&
      uniqueSafe.some((column) => column.id === suggested.key_column)
    ) {
      return suggested.key_column;
    }
    const namedKey =
      firstColumnNamed(uniqueSafe, KEY_COLUMN_NAMES, () => true) ??
      uniqueSafe.find((column) => {
        const name = columnName(column.id);
        return name.endsWith("_id") || name.endsWith("_key");
      })?.id;
    if (namedKey) return namedKey;
    const preferred = uniqueSafe.find(
      (column) =>
        column.value_type !== "number" && column.value_type !== "decimal",
    );
    return (preferred ?? uniqueSafe[0])?.id ?? null;
  }

  if (
    suggested.key_column &&
    safeColumns.some((column) => column.id === suggested.key_column)
  ) {
    return suggested.key_column;
  }
  return null;
}

export interface InlineDecisionEdgeRef {
  readonly id: string;
  readonly source: string;
  readonly sourcePort: string | null | undefined;
  readonly target: string;
  readonly targetPort: string | null | undefined;
  readonly targetPlug?: string | null;
  readonly enabled?: boolean;
  readonly collectionMode?: "direct" | "map";
  readonly projection?: SavedGraphEdge["projection"];
  readonly conversionPath?: SavedGraphEdge["conversion_path"];
  readonly routeOffset?: SavedGraphEdge["route_offset"];
  readonly targetOperatorId?: string | null;
}

/**
 * Insert a `table.apply_decisions` step inline behind a table output or card,
 * rewiring existing downstream edges onto its `resolved` port so corrections
 * flow forward automatically while the original output stays untouched.
 */
export function buildInlineDecisionInsertCommands(input: {
  readonly newNode: SavedGraphNode;
  readonly sourceNodeId: string | null;
  readonly sourcePort: string | null;
  readonly candidatesPort?: string;
  readonly sourceCardId?: string | null;
  readonly sourceArtifactRef?: ArtifactRef | null;
  readonly existingEdges: readonly InlineDecisionEdgeRef[];
  readonly createId?: () => string;
}): GraphCommand[] {
  const {
    newNode,
    sourceNodeId,
    sourcePort,
    sourceCardId = null,
    sourceArtifactRef = null,
    existingEdges,
    createId = createUuid,
  } = input;
  const commands: GraphCommand[] = [{ kind: "add_node", node: newNode }];

  if (sourceNodeId && sourcePort) {
    const connect = (fromPort: string, toPort: string): GraphCommand => {
      return {
        kind: "add_edge",
        edge: {
          id: `edge-${createId()}`,
          from_node: sourceNodeId,
          from_port: fromPort,
          to_node: newNode.id,
          to_port: toPort,
          to_plug: null,
          enabled: true,
          collection_mode: "direct",
          projection: null,
          conversion_path: [],
        },
      };
    };
    commands.push(connect(sourcePort, "items"));
    if (input.candidatesPort)
      commands.push(connect(input.candidatesPort, "candidates"));
    const rewiredEdgeIds: string[] = [];
    const addedRewiredEdges: GraphCommand[] = [];
    for (const edge of existingEdges) {
      if (
        edge.source !== sourceNodeId ||
        edge.sourcePort !== sourcePort ||
        edge.target === newNode.id ||
        edge.targetOperatorId === "table.apply_decisions" ||
        !edge.targetPort
      ) {
        continue;
      }
      rewiredEdgeIds.push(edge.id);
      addedRewiredEdges.push({
        kind: "add_edge",
        edge: {
          id: `edge-${createId()}`,
          from_node: newNode.id,
          from_port: "resolved",
          to_node: edge.target,
          to_port: edge.targetPort,
          to_plug: edge.targetPlug ?? null,
          enabled: edge.enabled ?? true,
          collection_mode: edge.collectionMode ?? "direct",
          projection: edge.projection ?? null,
          conversion_path: edge.conversionPath ?? [],
          route_offset: edge.routeOffset ?? null,
        },
      });
    }
    if (rewiredEdgeIds.length > 0) {
      commands.push({ kind: "remove_edges", edge_ids: rewiredEdgeIds });
      commands.push(...addedRewiredEdges);
    }
  } else if (sourceArtifactRef) {
    commands.push({
      kind: "add_origin",
      origin: {
        id: `origin-${createId()}`,
        to_node: newNode.id,
        to_port: "items",
        to_plug: null,
        value: sourceArtifactRef,
        source_card_ids: sourceCardId ? [sourceCardId] : null,
        collection_mode: "direct",
        conversion_path: [],
      },
    });
  }

  return commands;
}

export interface CheapDownstreamPlan {
  readonly leafTargetIds: readonly string[];
  /** The decision step and every step after it: what a save puts out of date. */
  readonly closureIds: readonly string[];
  readonly allCheap: boolean;
  readonly hasDownstream: boolean;
}

/**
 * Inspect nodes reachable downstream from a `table.apply_decisions` step.
 * `allCheap` is true when no step in the closure requires a service engine
 * (LLM / OCR) or has HTTP egress, so saving decisions can immediately refresh downstream views.
 */
export function cheapDownstreamTargets(
  decisionNodeId: string,
  nodes: readonly {
    readonly id: string;
    readonly hasRequiredServiceInput: boolean;
    readonly hasHttpEgress?: boolean;
    readonly callsGraph?: boolean;
  }[],
  edges: readonly {
    readonly source: string;
    readonly target: string;
    readonly enabled?: boolean;
  }[],
): CheapDownstreamPlan {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.enabled === false) continue;
    const parents = incoming.get(edge.target) ?? [];
    parents.push(edge.source);
    incoming.set(edge.target, parents);
    const list = outgoing.get(edge.source);
    if (list) list.push(edge.target);
    else outgoing.set(edge.source, [edge.target]);
  }

  const visited = new Set<string>([decisionNodeId]);
  const queue = [decisionNodeId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of outgoing.get(current) ?? []) {
      if (!nodeById.has(next) || visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }

  // Refreshing a leaf also schedules its other inputs. Keep these out of the
  // stale marks, but never refresh through an expensive or unknown dependency.
  const scheduled = new Set(visited);
  for (const id of scheduled) {
    for (const parent of incoming.get(id) ?? []) scheduled.add(parent);
  }
  for (const id of scheduled) {
    const node = nodeById.get(id);
    if (
      !node ||
      node.hasRequiredServiceInput ||
      node.hasHttpEgress ||
      node.callsGraph
    ) {
      return {
        allCheap: false,
        closureIds: [...visited],
        leafTargetIds: [],
        hasDownstream: visited.size > 1,
      };
    }
  }
  const leafTargetIds: string[] = [];
  for (const id of visited) {
    const nextInClosure = (outgoing.get(id) ?? []).some((target) =>
      visited.has(target),
    );
    if (!nextInClosure) {
      leafTargetIds.push(id);
    }
  }

  return {
    leafTargetIds: leafTargetIds.length ? leafTargetIds : [decisionNodeId],
    closureIds: [...visited],
    allCheap: true,
    hasDownstream: visited.size > 1,
  };
}
