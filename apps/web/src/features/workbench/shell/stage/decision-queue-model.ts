/**
 * The decision queue for one `table.apply_decisions@1` step.
 *
 * Rows, pins, filters, and the origin command are plain data. No React, no
 * DOM, and no fetch. The session hook loads artifacts and runs the edits.
 */

import type { ArtifactRef } from "@/lib/api";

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
}

/** A `table.data@1` document: column metadata plus one object per row. */
export interface TablePayload {
  readonly columns: readonly TablePayloadColumn[];
  readonly rows: readonly Record<string, unknown>[];
}

export type DecisionQueueFilter =
  "pending" | "verified" | "rejected" | "new_data" | "all";

export interface DecisionQueueCounts {
  readonly pending: number;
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
  readonly title: string;
  readonly subtitle: string | null;
  readonly mode: DecisionQueueMode;
  readonly autoResolved: boolean;
  readonly hasNewData: boolean;
  readonly currentHash: string;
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
  readonly onRadiusKmChange?: (km: number | null) => void;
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

function cellText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

function cellNumber(value: unknown): number | null {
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
  const committed = state.committed[key];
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

function bucketOf(
  item: DecisionQueueItem,
): "pending" | "verified" | "rejected" {
  if (item.decision?.status === "rejected") return "rejected";
  if (item.decision || item.autoResolved) return "verified";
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
    case "verified":
    case "rejected":
      return bucketOf(item) === filter;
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
  let verified = 0;
  let rejected = 0;
  let newData = 0;
  for (const item of items) {
    const bucket = bucketOf(item);
    if (bucket === "pending") pending += 1;
    else if (bucket === "verified") verified += 1;
    else rejected += 1;
    if (item.hasNewData) newData += 1;
  }
  return { pending, verified, rejected, newData, all: items.length };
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

  const groups: { key: string; rows: Record<string, unknown>[] }[] = [];
  const byKey = new Map<string, Record<string, unknown>[]>();
  for (const row of itemsTable.rows) {
    const key = recordKey(row[keyColumn]);
    if (key == null) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.push(row);
      continue;
    }
    const rows = [row];
    byKey.set(key, rows);
    groups.push({ key, rows });
  }

  const items = groups.map(({ key, rows }) =>
    buildItem({
      key,
      rows,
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
    if (!live.has(key)) orphanKeys.push(key);
  }

  return { items, orphanKeys, counts: countItems(items) };
}

function buildItem(input: {
  readonly key: string;
  readonly rows: readonly Record<string, unknown>[];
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
  const baseRow = selectBaseRow(rows, decision, config.mode, sourceColumn);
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
  const title = (labelColumn ? cellText(baseRow[labelColumn]) : null) ?? key;
  const source =
    sourceColumn && config.mode === "candidate_groups"
      ? cellText(baseRow[sourceColumn])
      : null;
  const originalPin = pinFrom(baseRow, lonColumn, latColumn);
  const decidedLon = effective?.lon ?? null;
  const decidedLat = effective?.lat ?? null;
  const effectivePin =
    decidedLon != null && decidedLat != null
      ? { lon: decidedLon, lat: decidedLat }
      : originalPin;
  const autoResolved =
    decision == null &&
    autoColumn != null &&
    baseRow[autoColumn] === config.autoResolvedValue;
  const currentHash = computeRowSnapshotHash(rows);
  const hasNewData = Boolean(
    effective && effective.basedOnHash && effective.basedOnHash !== currentHash,
  );
  return {
    key,
    title,
    subtitle: source,
    mode: config.mode,
    autoResolved,
    hasNewData,
    currentHash,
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
  const picked = item.decision?.pickedCandidate ?? null;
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
    onRadiusKmChange: callbacks.onRadiusKmChange,
    onMoveOrDropPin: callbacks.onMoveOrDropPin,
    onPickCandidate: callbacks.onPickCandidate,
  };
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
