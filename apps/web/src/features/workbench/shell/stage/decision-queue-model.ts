/**
 * The decision queue for one `table.apply_decisions@1` step.
 *
 * Rows, pins and filters are plain data. No React, no
 * DOM, and no fetch. The session hook loads artifacts and runs the edits.
 */

import type {
  ArtifactRef,
  ReviewDecisionsResponse,
  CanvasEdge,
  CanvasNode,
  TableIdentityHint,
} from "@/lib/api";
import { isStoredNumber } from "@/lib/lossless-json";

import { createUuid } from "../../authoring/uuid";
import type { GraphCommand } from "../../authoring/graph-document";
import {
  haversineKm,
  type GeoMapCandidatePin,
  type GeoMapDecidedPin,
  type GeoMapEditOverlay,
  type GeoMapToolMode,
  type GeoPoint,
} from "../../artifacts/geo-map/edit-overlay";
import {
  coordinateCell,
  pointFromCells,
  type CoordinateColumn,
} from "../../artifacts/presentation/coordinate-cells";
import {
  effectiveDecisionForKey,
  isVerifiedDecisionStatus,
  type RecordDecision,
  type RecordDraft,
  type SharedEditState,
} from "../../artifacts/presentation/shared-record-edit-reducer";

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
  readonly ambiguous: boolean;
  readonly source: string;
  readonly label: string;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly distanceKm: number | null;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** The item columns the step names for its point, resolved to column ids. */
export interface CoordinateColumns {
  readonly lon: CoordinateColumn | null;
  readonly lat: CoordinateColumn | null;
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
  readonly coordinateColumns?: CoordinateColumns;
  /** The cells a related candidate pick writes over `baseRow`. */
  readonly reflected?: Readonly<Record<string, unknown>> | null;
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
  if (isStoredNumber(value)) return value.source;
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

/**
 * The item's cells as the step will write them: the source row, then a related
 * candidate's cells, then field edits, then the decision's point. The table and
 * the map pin both read this, so they cannot disagree (#600).
 */
export function shownCells(
  item: Pick<
    DecisionQueueItem,
    "baseRow" | "decision" | "hasNewData" | "coordinateColumns"
  >,
  reflected: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, unknown> {
  // Changed evidence shows the source until a person decides again.
  if (item.hasNewData) return { ...item.baseRow };
  const decision = item.decision;
  const cells: Record<string, unknown> = {
    ...item.baseRow,
    ...reflected,
    ...decision?.fieldOverrides,
  };
  for (const [column, value] of [
    [item.coordinateColumns?.lon, decision?.lon],
    [item.coordinateColumns?.lat, decision?.lat],
  ] as const) {
    if (!column || value == null) continue;
    cells[column.id] = coordinateCell(value, column.type, cells[column.id]);
  }
  return cells;
}

function copyRow(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row };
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
  return pointFromCells(row[lonColumn], row[latColumn]);
}

function coordinateColumn(
  columns: readonly TablePayloadColumn[],
  id: string | null,
): CoordinateColumn | null {
  const column = columns.find((entry) => entry.id === id);
  return column ? { id: column.id, type: column.value_type } : null;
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
  ids: readonly string[],
): Record<string, unknown> {
  const first = groupRows[0] ?? {};
  if (
    !decision ||
    mode !== "candidate_groups" ||
    decision.pickedCandidateSource !== "group" ||
    decision.pickedCandidate == null
  ) {
    return first;
  }
  return groupRows[ids.indexOf(decision.pickedCandidate)] ?? first;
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

export function countItems(
  items: readonly DecisionQueueItem[],
): DecisionQueueCounts {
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

export type QueueEvidence = Pick<
  ReviewDecisionsResponse,
  | "item_keys"
  | "group_candidate_ids"
  | "evidence_hashes"
  | "decisions_artifact_id"
> & {
  readonly needsReview: ReadonlyMap<string, boolean>;
};

function standalonePin(
  decision: RecordDecision,
  keyColumn: string,
  lonColumn: string | null,
  latColumn: string | null,
) {
  return (
    decision.status === "manual_pin" &&
    lonColumn !== null &&
    latColumn !== null &&
    lonColumn !== latColumn &&
    lonColumn !== keyColumn &&
    latColumn !== keyColumn &&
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
  evidence: QueueEvidence,
  /** The cells a related pick writes, when the step has a candidates table. */
  reflect?: (
    key: string,
    decision: RecordDecision | RecordDraft,
  ) => Readonly<Record<string, unknown>> | null,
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

  const coordinateColumns: CoordinateColumns = {
    lon: coordinateColumn(itemsTable.columns, lonColumn),
    lat: coordinateColumn(itemsTable.columns, latColumn),
  };

  // A group shares its decision point. Only the remaining fields belong to
  // individual candidate rows (#600).
  const candidateFieldIds = itemsTable.columns
    .map((column) => column.id)
    .filter((id) => id !== lonColumn && id !== latColumn);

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
    const key = evidence.item_keys[rowIndex];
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
      candidateFieldIds,
      groupIds:
        config.mode === "candidate_groups"
          ? rowIndices.map((i) => evidence.group_candidate_ids[i]!)
          : [],
      hashes: evidence.evidence_hashes[key]!,
      needsReview:
        !editState.drafts[key] &&
        !editState.deletions?.[key] &&
        editState.baseArtifactId === evidence.decisions_artifact_id
          ? evidence.needsReview.get(key)
          : undefined,
      rows,
      rowIndices,
      config,
      editState,
      labelColumn,
      lonColumn,
      latColumn,
      coordinateColumns,
      reflect,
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
  readonly needsReview: boolean | undefined;
  readonly candidateFieldIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly hashes: QueueEvidence["evidence_hashes"][string];
  readonly key: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly rowIndices: readonly number[];
  readonly config: DecisionQueueConfig;
  readonly editState: SharedEditState;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  readonly coordinateColumns: CoordinateColumns;
  readonly reflect: Parameters<typeof buildDecisionQueueRows>[4];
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
    coordinateColumns,
    sourceColumn,
    autoColumn,
  } = input;
  const decision = presentedDecision(editState, key);
  const effective = effectiveDecisionForKey(editState, key);
  const relatedPick =
    effective?.pickedCandidateSource === "related"
      ? effective.pickedCandidate
      : null;
  const relatedHash =
    relatedPick !== null && Object.hasOwn(input.hashes.related, relatedPick)
      ? input.hashes.related[relatedPick]
      : undefined;
  const missingCandidate = relatedPick !== null && !relatedHash;
  const currentHash = relatedHash ?? input.hashes.item;
  // Saved decisions use the server verdict. Local drafts can be newer than that read.
  const hasNewData =
    input.needsReview ??
    Boolean(
      effective &&
      effective.status !== "proposed" &&
      effective.status !== "handback" &&
      !standalonePin(effective, input.keyColumn, lonColumn, latColumn) &&
      (missingCandidate || effective.basedOnHash !== currentHash),
    );
  const applicable = hasNewData ? null : decision;
  const baseRow = selectBaseRow(rows, applicable, config.mode, input.groupIds);
  const pickedPos = rows.indexOf(baseRow);
  const sourceRowIndex = rowIndices[pickedPos >= 0 ? pickedPos : 0] ?? 0;
  const showCandidates = config.mode === "candidate_groups";
  const reference = pinFrom(rows[0] ?? {}, lonColumn, latColumn);
  const idCounts = new Map<string, number>();
  for (const id of input.groupIds)
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  const candidates = showCandidates
    ? rows.map((row, index) =>
        candidateFrom(
          row,
          input.candidateFieldIds,
          input.groupIds[index]!,
          idCounts.get(input.groupIds[index]!) !== 1,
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
  const reflected = applicable
    ? (input.reflect?.(key, applicable) ?? null)
    : null;
  const cells = shownCells(
    { baseRow, coordinateColumns, decision: applicable, hasNewData },
    reflected,
  );
  const decidedLon = applicable?.lon ?? null;
  const decidedLat = applicable?.lat ?? null;
  const decidedPin =
    decidedLon != null && decidedLat != null
      ? { lon: decidedLon, lat: decidedLat }
      : null;
  // Without both columns there are no cells to read a point from.
  const effectivePin =
    lonColumn && latColumn
      ? pointFromCells(cells[lonColumn], cells[latColumn])
      : (decidedPin ?? originalPin);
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
    missingCandidate,
    currentHash,
    queryLabel,
    baseRow: copyRow(baseRow),
    coordinateColumns,
    reflected,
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
  fieldIds: readonly string[],
  id: string,
  ambiguous: boolean,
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
    id,
    ambiguous,
    source,
    label,
    lon: pin?.lon ?? null,
    lat: pin?.lat ?? null,
    distanceKm,
    fields: Object.fromEntries(fieldIds.map((id) => [id, row[id]])),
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
  const picked =
    item.hasNewData || item.decision?.pickedCandidateSource !== "group"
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
 * Every decided record but the one being edited, so the map shows the work
 * already done without a second pin on the record under the cursor. Rejected
 * records are left off: a rejection says the place is wrong, and a pin there
 * reads as an answer. A record with no finite coordinates cannot be placed.
 */
export function buildDecidedPinsForOverlay(
  items: readonly DecisionQueueItem[],
  activeKey: string | null,
): GeoMapDecidedPin[] {
  const pins: GeoMapDecidedPin[] = [];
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

export interface InlineDecisionEdgeRef {
  readonly id: string;
  readonly source: string;
  readonly sourcePort: string | null | undefined;
  readonly target: string;
  readonly targetPort: string | null | undefined;
  readonly targetPlug?: string | null;
  readonly enabled?: boolean;
  readonly collectionMode?: "direct" | "map";
  readonly projection?: CanvasEdge["projection"];
  readonly conversionPath?: CanvasEdge["conversion_path"];
  readonly routeOffset?: CanvasEdge["route_offset"];
  readonly targetOperatorId?: string | null;
}

/**
 * Insert a `table.apply_decisions` step inline behind a table output or card,
 * rewiring existing downstream edges onto its `resolved` port so corrections
 * flow forward automatically while the original output stays untouched.
 */
export function buildInlineDecisionInsertCommands(input: {
  readonly newNode: CanvasNode;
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
        role: "constant",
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
