/**
 * Shared draft for one review queue. A table row and its map pin commit together,
 * per record key, into the decisions table `table.apply_decisions@1` reads.
 *
 * No React, no DOM, and no fetch. The pane turns pointer events into actions
 * and runs the declared persist effect.
 */

import { isStoredNumber, stringifyLosslessJson } from "@/lib/lossless-json";
import type {
  DecisionStatus,
  ReviewDecisionRecord,
  ViewSessionPane,
} from "@/lib/api/contract";
import {
  coordinateCell,
  coordinateNumber,
  snapPoint,
  type CoordinateColumn,
} from "./coordinate-cells";

/** Review owns these fields, even when the input contains a namesake. */
export const DECISION_COLUMNS = new Set([
  "record_key",
  "decision_status",
  "picked_candidate",
  "picked_candidate_source",
  "decision_lon",
  "decision_lat",
  "decision_note",
  "field_overrides",
  "based_on_hash",
  "decided_by",
  "decided_at",
  "evidence",
  "inspection_context",
]);

/** Statuses a human has verified (gold). Agent hypotheses are not among them. */
const VERIFIED_DECISION_STATUSES: ReadonlySet<string> = new Set([
  "approved",
  "picked",
  "manual_pin",
  "edited",
]);

export function isVerifiedDecisionStatus(
  status: DecisionStatus | string,
): boolean {
  return VERIFIED_DECISION_STATUSES.has(status);
}

/** One piece of evidence an agent proposal points at. */
export interface ProposalEvidenceSource {
  readonly kind:
    "source_region" | "candidate" | "table_row" | "artifact" | "external";
  readonly label: string;
  readonly artifact_id?: string | null;
  readonly content_hash?: string | null;
  readonly page?: number | null;
  readonly region?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly candidate_id?: string | null;
  readonly row_index?: number | null;
  readonly url?: string | null;
  readonly quote?: string | null;
}

/** Why an agent proposed this decision, as the agent recorded it. */
export interface ProposalEvidence {
  readonly summary: string;
  readonly confidence?: number | null;
  readonly sources?: readonly ProposalEvidenceSource[];
}

/**
 * The View session a proposal was made in: enough to reopen the exact
 * panes, selection, filters, and viewports locally, without live tools.
 */
export interface InspectionContext {
  readonly graph_id: string;
  readonly view_id: string;
  readonly view_version?: string | null;
  readonly view_title?: string | null;
  readonly active_pane_id?: string | null;
  readonly captured_at?: string | null;
  /** Exactly `ViewSnapshot["panes"]`, so a snapshot can be rebuilt as-is. */
  readonly panes: readonly ViewSessionPane[];
}

export interface RecordDecision {
  readonly key: string;
  readonly status: DecisionStatus;
  readonly pickedCandidate: string | null;
  readonly pickedCandidateSource: "group" | "related" | null;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly note: string | null;
  readonly fieldOverrides: Readonly<Record<string, unknown>>;
  readonly basedOnHash: string;
  /** An agent proposal's evidence, when `status` is `proposed`/`handback`. */
  readonly evidence?: ProposalEvidence | null;
  /** The View session the decision was made in, when it was captured. */
  readonly inspectionContext?: InspectionContext | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string;
}

export interface RecordDraft {
  readonly key: string;
  readonly status: DecisionStatus;
  readonly pickedCandidate: string | null;
  readonly pickedCandidateSource: "group" | "related" | null;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly note: string | null;
  readonly fieldOverrides: Readonly<Record<string, unknown>>;
  readonly basedOnHash: string;
  readonly evidence?: ProposalEvidence | null;
  readonly inspectionContext?: InspectionContext | null;
  readonly dirty: boolean;
}

export interface SharedEditConflict {
  readonly key: string;
  readonly theirs: RecordDecision;
}

export interface SharedEditState {
  readonly baseArtifactId: string | null;
  readonly committed: Readonly<Record<string, RecordDecision>>;
  readonly drafts: Readonly<Record<string, RecordDraft>>;
  /** Keys deleted locally from `committed`, pending Save. */
  readonly deletions?: Readonly<Record<string, true>>;
  readonly activeKey: string | null;
  readonly conflict: SharedEditConflict | null;
  readonly saving: boolean;
  readonly saveError: string | null;
}

/** A configured coordinate column with the cell a person currently sees. */
export interface CoordinateCell extends CoordinateColumn {
  readonly shown: unknown;
}

/** A step may name one coordinate column only. It then has no map point. */
export interface ReviewCoordinates {
  readonly lon: CoordinateCell | null;
  readonly lat: CoordinateCell | null;
}

interface DraftInput {
  readonly key: string;
  readonly basedOnHash: string;
  /** A fresh decision starts from the source values currently on screen. */
  readonly fromSource?: boolean;
  /**
   * The configured coordinate columns, null when the step names none. A
   * decision holds its coordinates once (#600): either a whole point with no
   * coordinate override, or no point and any change in `fieldOverrides`. Only a
   * step that names both columns can hold a point.
   */
  readonly coordinates?: ReviewCoordinates | null;
}

export type SharedEditAction =
  | { readonly type: "select_key"; readonly key: string | null }
  | {
      readonly type: "hydrate_remote";
      readonly artifactId: string | null;
      readonly decisions: Readonly<Record<string, RecordDecision>>;
    }
  | (DraftInput &
      (
        | {
            readonly type: "pick_candidate";
            readonly candidateId: string;
            readonly candidateSource: "group" | "related";
            readonly lon: number | null;
            readonly lat: number | null;
            /** Columns that the newly chosen candidate replaces. */
            readonly clearOverrides?: readonly string[];
          }
        | {
            readonly type: "set_pin";
            /** An external lookup replaces any saved group or related choice. */
            readonly replaceCandidate?: boolean;
            readonly lon: number;
            readonly lat: number;
          }
        | {
            readonly type: "edit_field";
            readonly groupCandidateId?: string;
            readonly columnId: string;
            readonly value: unknown;
          }
        | { readonly type: "reject" }
        | { readonly type: "hand_back"; readonly note: string }
        | { readonly type: "approve_current" }
      ))
  | {
      readonly type: "set_note";
      readonly key: string;
      readonly note: string | null;
      readonly basedOnHash: string;
    }
  | { readonly type: "revert_decision"; readonly key: string }
  | { readonly type: "discard_draft"; readonly key: string }
  | { readonly type: "prune_orphans"; readonly liveKeys: readonly string[] }
  | {
      readonly type: "accept_new_data_keep_decision";
      readonly key: string;
      readonly basedOnHash: string;
      readonly coordinates?: ReviewCoordinates | null;
    }
  | { readonly type: "commit_requested" }
  | {
      readonly type: "commit_succeeded";
      readonly artifactId: string;
      readonly saved: Readonly<Record<string, RecordDecision>>;
    }
  | { readonly type: "commit_failed"; readonly message: string }
  | {
      readonly type: "resolve_conflict";
      readonly choice: "keep_mine" | "use_theirs";
    };

export type SharedEditEffect = {
  readonly kind: "submit_decisions";
  readonly baseArtifactId: string | null;
  readonly changes: readonly RecordDraft[];
  readonly resetKeys: readonly string[];
};

// A producer may assign any string as an ID, including "__proto__" or "constructor".
function keyed<T>(entries?: Readonly<Record<string, T>>): Record<string, T> {
  const values: Record<string, T> = Object.create(null);
  return Object.assign(values, entries);
}

export const INITIAL_SHARED_EDIT_STATE: SharedEditState = {
  baseArtifactId: null,
  committed: keyed<RecordDecision>(),
  drafts: keyed<RecordDraft>(),
  deletions: keyed<true>(),
  activeKey: null,
  conflict: null,
  saving: false,
  saveError: null,
};

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function finiteOrNull(value: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function canonicalize(value: unknown): unknown {
  if (isStoredNumber(value)) return value;
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (typeof value === "object") {
    const sorted: Record<string, unknown> = Object.create(null);
    const entries = Object.entries(value).filter(
      (entry): entry is [string, unknown] => entry[1] !== undefined,
    );
    entries.sort((left, right) => compareText(left[0], right[0]));
    for (const [key, nested] of entries) sorted[key] = canonicalize(nested);
    return sorted;
  }
  return null;
}

function canonicalJson(value: unknown): string {
  return stringifyLosslessJson(canonicalize(value));
}

function reviewShape(decision: {
  readonly key: string;
  readonly status: DecisionStatus;
  readonly pickedCandidate: string | null;
  readonly pickedCandidateSource: "group" | "related" | null;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly note: string | null;
  readonly fieldOverrides: Readonly<Record<string, unknown>>;
  readonly basedOnHash: string;
}) {
  return {
    key: decision.key,
    status: decision.status,
    pickedCandidate: decision.pickedCandidate,
    pickedCandidateSource: decision.pickedCandidateSource,
    lon: decision.lon,
    lat: decision.lat,
    note: decision.note,
    fieldOverrides: decision.fieldOverrides,
    basedOnHash: decision.basedOnHash,
  };
}

function sameReview(
  draft: RecordDraft,
  decision: RecordDecision | undefined,
): boolean {
  if (!decision) return false;
  return (
    canonicalJson(reviewShape(draft)) === canonicalJson(reviewShape(decision))
  );
}

export function sameDecision(
  left: RecordDecision | null | undefined,
  right: RecordDecision | null | undefined,
): boolean {
  if (left == null || right == null) return left == null && right == null;
  return (
    canonicalJson({
      ...reviewShape(left),
      decidedBy: left.decidedBy,
      decidedAt: left.decidedAt,
    }) ===
    canonicalJson({
      ...reviewShape(right),
      decidedBy: right.decidedBy,
      decidedAt: right.decidedAt,
    })
  );
}

function toDecision(
  draft: RecordDraft,
  previous: RecordDecision | undefined,
): RecordDecision {
  return {
    key: draft.key,
    status: draft.status,
    pickedCandidate: draft.pickedCandidate,
    pickedCandidateSource: draft.pickedCandidateSource,
    lon: draft.lon,
    lat: draft.lat,
    note: draft.note,
    fieldOverrides: draft.fieldOverrides,
    basedOnHash: draft.basedOnHash,
    evidence: draft.evidence ?? null,
    inspectionContext: draft.inspectionContext ?? null,
    decidedBy: previous?.decidedBy ?? null,
    decidedAt: previous?.decidedAt ?? "",
  };
}

export function effectiveDecisionForKey(
  state: SharedEditState,
  key: string,
): RecordDecision | null {
  if (state.deletions?.[key]) return null;
  const draft = state.drafts[key];
  if (draft) return toDecision(draft, state.committed[key]);
  return state.committed[key] ?? null;
}

export function dirtyDecisionKeys(state: SharedEditState): string[] {
  const keys = new Set<string>();
  for (const key of Object.keys(state.drafts)) {
    if (state.drafts[key]?.dirty === true) keys.add(key);
  }
  if (state.deletions) {
    for (const key of Object.keys(state.deletions)) {
      if (state.deletions[key] && state.committed[key]) keys.add(key);
    }
  }
  return [...keys].sort(compareText);
}

function copyOverrides(
  overrides: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return keyed(overrides);
}

function coordinateAxes(coordinates: ReviewCoordinates) {
  const axes: ["lon" | "lat", CoordinateCell][] = [];
  if (coordinates.lon) axes.push(["lon", coordinates.lon]);
  if (coordinates.lat) axes.push(["lat", coordinates.lat]);
  return axes;
}

/** Both columns, or null when the step has nowhere to write a whole point. */
function pointColumns(coordinates: ReviewCoordinates | null | undefined) {
  const { lon, lat } = coordinates ?? {};
  return lon && lat ? { lon, lat } : null;
}

/**
 * Older decisions can hold a point and coordinate overrides. The point wins, as
 * it does when the step runs, and is snapped as a new one would be. Half a
 * point, or a point with only one configured column, is written over its cell
 * there, so it is kept as that cell.
 */
function withOneCoordinateSource(
  draft: RecordDraft,
  coordinates: ReviewCoordinates | null | undefined,
): RecordDraft {
  const { lon, lat } = draft;
  if (!coordinates || (lon === null && lat === null)) return draft;
  const fieldOverrides = copyOverrides(draft.fieldOverrides);
  const columns = pointColumns(coordinates);
  if (columns && lon !== null && lat !== null) {
    delete fieldOverrides[columns.lon.id];
    delete fieldOverrides[columns.lat.id];
    return { ...draft, ...snapPoint({ lon, lat }, columns), fieldOverrides };
  }
  for (const [axis, column] of coordinateAxes(coordinates)) {
    if (draft[axis] !== null) {
      fieldOverrides[column.id] = coordinateCell(
        draft[axis],
        column.type,
        column.shown,
      );
    }
  }
  return { ...draft, fieldOverrides, lon: null, lat: null };
}

/** The shown cell as an override of its own column's type. */
function shownOverride({ type, shown }: CoordinateCell): unknown {
  const value = coordinateNumber(shown);
  return value === null ? (shown ?? null) : coordinateCell(value, type, shown);
}

/**
 * The point a gesture leaves: both numbers, snapped to their columns. When no
 * coordinate columns are configured, a complete point passes through; when
 * only one column is configured, no point is stored so the candidate's cell
 * cannot conflict with a cell override.
 */
function gesturePoint(
  lon: number | null,
  lat: number | null,
  coordinates: ReviewCoordinates | null | undefined,
): Pick<RecordDraft, "lon" | "lat"> {
  const point = { lon: finiteOrNull(lon), lat: finiteOrNull(lat) };
  if (point.lon === null || point.lat === null) {
    return { lon: null, lat: null };
  }
  if (!coordinates) return point;
  const columns = pointColumns(coordinates);
  if (!columns) return { lon: null, lat: null };
  return snapPoint({ lon: point.lon, lat: point.lat }, columns);
}

function withoutColumns(
  overrides: Readonly<Record<string, unknown>>,
  columnIds: readonly string[],
): Record<string, unknown> {
  const kept = copyOverrides(overrides);
  for (const columnId of columnIds) delete kept[columnId];
  return kept;
}

function coordinateIds(
  coordinates: ReviewCoordinates | null | undefined,
): string[] {
  return coordinates
    ? coordinateAxes(coordinates).map(([, column]) => column.id)
    : [];
}

function seedDraft(
  state: SharedEditState,
  { key, basedOnHash, fromSource, coordinates }: DraftInput,
  status: DecisionStatus,
): RecordDraft {
  const previous = effectiveDecisionForKey(state, key);
  // Only Keep decision carries hidden corrections over changed evidence.
  // Notes and provenance remain available even for a fresh choice.
  const applied = fromSource ? null : previous;
  const draft: RecordDraft = {
    key,
    status: applied?.status ?? status,
    pickedCandidate: applied?.pickedCandidate ?? null,
    pickedCandidateSource: applied?.pickedCandidateSource ?? null,
    lon: applied?.lon ?? null,
    lat: applied?.lat ?? null,
    note: previous?.note ?? null,
    fieldOverrides: applied ? copyOverrides(applied.fieldOverrides) : {},
    evidence: previous?.evidence ?? null,
    inspectionContext: previous?.inspectionContext ?? null,
    basedOnHash,
    dirty: true,
  };
  // `set_note` passes no coordinates: a note must not rewrite a stale record.
  return withOneCoordinateSource(draft, coordinates);
}

function sameDraft(left: RecordDraft, right: RecordDraft): boolean {
  return (
    left.dirty === right.dirty &&
    canonicalJson(reviewShape(left)) === canonicalJson(reviewShape(right))
  );
}

function withDraft(
  state: SharedEditState,
  draft: RecordDraft,
): SharedEditState {
  const current = state.drafts[draft.key];
  const hadDeletion = Boolean(state.deletions?.[draft.key]);
  const nextDeletions = hadDeletion
    ? withoutKey(state.deletions!, draft.key)
    : state.deletions;
  const next = { ...draft, dirty: true };
  if (sameReview(next, state.committed[draft.key])) {
    if (!current && !hadDeletion) return state;
    return {
      ...state,
      drafts: current ? withoutKey(state.drafts, draft.key) : state.drafts,
      deletions: nextDeletions,
    };
  }
  if (current && !hadDeletion && sameDraft(current, next)) return state;
  return {
    ...state,
    drafts: keyed({ ...state.drafts, [draft.key]: next }),
    deletions: nextDeletions,
  };
}

function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  const next = keyed<T>();
  for (const [entryKey, value] of Object.entries(record)) {
    if (entryKey !== key) next[entryKey] = value;
  }
  return next;
}

function clearConflict(
  state: SharedEditState,
  key: string,
): SharedEditConflict | null {
  return state.conflict?.key === key ? null : state.conflict;
}

/**
 * Remote snapshot versus the base we edited from. A draft stays, and stays
 * quiet, when that key's committed decision did not change. A different
 * committed decision for the same key keeps the draft and records the conflict.
 * The active key wins when several keys collide. A same artifact id is ignored.
 */
function hydrateRemote(
  state: SharedEditState,
  action: Extract<SharedEditAction, { type: "hydrate_remote" }>,
): SharedEditState {
  if (action.artifactId === state.baseArtifactId) return state;

  const drafts = keyed<RecordDraft>();
  const deletions = keyed<true>();
  let conflict: SharedEditConflict | null = null;
  for (const key of Object.keys(state.drafts).sort(compareText)) {
    const draft = state.drafts[key];
    if (!draft) continue;
    const previous = state.committed[key];
    const incoming = action.decisions[key];
    if (sameDecision(previous, incoming)) {
      drafts[key] = draft;
      continue;
    }
    drafts[key] = draft;
    if (!incoming) continue;
    if (key === state.activeKey || conflict === null) {
      conflict = { key, theirs: incoming };
    }
  }
  if (state.deletions) {
    for (const key of Object.keys(state.deletions).sort(compareText)) {
      if (!state.deletions[key]) continue;
      const previous = state.committed[key];
      const incoming = action.decisions[key];
      if (!incoming) continue;
      deletions[key] = true;
      if (!sameDecision(previous, incoming)) {
        if (key === state.activeKey || conflict === null) {
          conflict = { key, theirs: incoming };
        }
      }
    }
  }

  return {
    ...state,
    baseArtifactId: action.artifactId,
    committed: keyed(action.decisions),
    drafts,
    deletions,
    conflict,
  };
}

export function decisionsFromResponse(
  records: readonly ReviewDecisionRecord[],
): Record<string, RecordDecision> {
  const decisions = keyed<RecordDecision>();
  for (const row of records) {
    decisions[row.record_key] = {
      key: row.record_key,
      status: row.decision_status,
      pickedCandidate: row.picked_candidate ?? null,
      pickedCandidateSource: row.picked_candidate_source ?? null,
      lon: row.decision_lon ?? null,
      lat: row.decision_lat ?? null,
      note: row.decision_note ?? null,
      fieldOverrides: row.field_overrides ?? {},
      basedOnHash: row.based_on_hash,
      evidence: row.evidence ?? null,
      inspectionContext: row.inspection_context ?? null,
      decidedBy: row.decided_by ?? null,
      decidedAt: row.decided_at,
    };
  }
  return decisions;
}

function keepMine(state: SharedEditState): SharedEditState {
  const conflict = state.conflict;
  if (!conflict) return state;
  const draft = state.drafts[conflict.key];
  return {
    ...state,
    conflict: null,
    drafts: draft
      ? keyed({ ...state.drafts, [conflict.key]: { ...draft, dirty: true } })
      : state.drafts,
  };
}

function takeTheirs(state: SharedEditState): SharedEditState {
  const conflict = state.conflict;
  if (!conflict) return state;
  return {
    ...state,
    conflict: null,
    drafts: withoutKey(state.drafts, conflict.key),
    deletions: state.deletions
      ? withoutKey(state.deletions, conflict.key)
      : state.deletions,
  };
}

export function reduceSharedEdit(
  state: SharedEditState,
  action: SharedEditAction,
  exec: (effect: SharedEditEffect) => void,
): SharedEditState {
  switch (action.type) {
    case "select_key":
      return action.key === state.activeKey
        ? state
        : { ...state, activeKey: action.key };
    case "hydrate_remote":
      return hydrateRemote(state, action);
    case "pick_candidate": {
      const seeded = seedDraft(state, action, "picked");
      return withDraft(state, {
        ...seeded,
        ...gesturePoint(action.lon, action.lat, action.coordinates),
        fieldOverrides: withoutColumns(seeded.fieldOverrides, [
          ...(action.clearOverrides ?? []),
          ...coordinateIds(action.coordinates),
        ]),
        status: "picked",
        pickedCandidate: action.candidateId,
        pickedCandidateSource: action.candidateSource,
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "set_pin": {
      // The server refuses a pin it cannot write, which would block the batch.
      if (!pointColumns(action.coordinates)) return state;
      const seeded = seedDraft(state, action, "manual_pin");
      return withDraft(state, {
        ...seeded,
        ...(action.replaceCandidate
          ? { pickedCandidate: null, pickedCandidateSource: null }
          : {}),
        ...gesturePoint(action.lon, action.lat, action.coordinates),
        fieldOverrides: withoutColumns(
          seeded.fieldOverrides,
          coordinateIds(action.coordinates),
        ),
        status: "manual_pin",
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "edit_field": {
      const seeded = seedDraft(state, action, "edited");
      const { coordinates, groupCandidateId, columnId, value } = action;
      let fieldOverrides = copyOverrides(seeded.fieldOverrides);
      let { lon, lat } = seeded;
      const axes = coordinateIds(coordinates);
      const switchesRow =
        groupCandidateId !== undefined &&
        (seeded.pickedCandidateSource !== "group" ||
          seeded.pickedCandidate !== groupCandidateId);
      if (coordinates && switchesRow) {
        // The old row's point and corrections do not describe the new one.
        fieldOverrides = withoutColumns(fieldOverrides, axes);
        lon = lat = null;
      } else if (coordinates && lon !== null && axes.includes(columnId)) {
        // Editing one cell of a point turns both cells into corrections.
        for (const [, column] of coordinateAxes(coordinates))
          fieldOverrides[column.id] = shownOverride(column);
        lon = lat = null;
      }
      if (value === undefined) delete fieldOverrides[columnId];
      else fieldOverrides[columnId] = value;
      return withDraft(state, {
        ...seeded,
        status: "edited",
        pickedCandidate: groupCandidateId ?? seeded.pickedCandidate,
        pickedCandidateSource:
          groupCandidateId === undefined
            ? seeded.pickedCandidateSource
            : "group",
        lon,
        lat,
        fieldOverrides,
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "set_note": {
      // Annotating an old decision must not silently reconfirm new evidence.
      const previous = effectiveDecisionForKey(state, action.key);
      return withDraft(state, {
        ...seedDraft(state, action, "edited"),
        note: action.note,
        basedOnHash: previous?.basedOnHash ?? action.basedOnHash,
        dirty: true,
      });
    }
    case "reject":
      return withDraft(state, {
        ...seedDraft(state, action, "rejected"),
        status: "rejected",
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    case "hand_back": {
      const seeded = seedDraft(state, action, "handback");
      const trimmed = action.note.trim();
      return withDraft(state, {
        ...seeded,
        status: "handback",
        note: trimmed !== "" ? trimmed : (seeded.note ?? null),
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "approve_current":
      return withDraft(state, {
        ...seedDraft(state, action, "approved"),
        status: "approved",
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    case "revert_decision": {
      const hasDraft = Boolean(state.drafts[action.key]);
      const hasCommitted = Boolean(state.committed[action.key]);
      const alreadyDeleted = Boolean(state.deletions?.[action.key]);
      if (!hasDraft && (!hasCommitted || alreadyDeleted)) return state;
      return {
        ...state,
        drafts: hasDraft ? withoutKey(state.drafts, action.key) : state.drafts,
        deletions: hasCommitted
          ? keyed<true>({ ...state.deletions, [action.key]: true })
          : state.deletions,
        conflict: clearConflict(state, action.key),
      };
    }
    case "discard_draft":
      if (!state.drafts[action.key] && !state.deletions?.[action.key]) {
        return state;
      }
      return {
        ...state,
        drafts: withoutKey(state.drafts, action.key),
        deletions: state.deletions
          ? withoutKey(state.deletions, action.key)
          : state.deletions,
        conflict: clearConflict(state, action.key),
      };
    case "prune_orphans": {
      const live = new Set(action.liveKeys);
      const drafts = keyed<RecordDraft>();
      const deletions = keyed(state.deletions);
      let addedDeletion = false;
      for (const [key, draft] of Object.entries(state.drafts)) {
        if (live.has(key)) drafts[key] = draft;
      }
      for (const key of Object.keys(state.committed)) {
        if (!live.has(key) && !deletions[key]) {
          deletions[key] = true;
          addedDeletion = true;
        }
      }
      const activeKey =
        state.activeKey !== null && live.has(state.activeKey)
          ? state.activeKey
          : null;
      const conflict =
        state.conflict && live.has(state.conflict.key) ? state.conflict : null;
      if (
        activeKey === state.activeKey &&
        conflict === state.conflict &&
        Object.keys(drafts).length === Object.keys(state.drafts).length &&
        !addedDeletion
      ) {
        return state;
      }
      return { ...state, drafts, deletions, activeKey, conflict };
    }
    case "accept_new_data_keep_decision": {
      const current = effectiveDecisionForKey(state, action.key);
      if (!current) return state;
      const kept: RecordDraft = {
        key: action.key,
        status: current.status,
        pickedCandidate: current.pickedCandidate,
        pickedCandidateSource: current.pickedCandidateSource,
        lon: current.lon,
        lat: current.lat,
        note: current.note,
        fieldOverrides: copyOverrides(current.fieldOverrides),
        evidence: current.evidence ?? null,
        inspectionContext: current.inspectionContext ?? null,
        basedOnHash: action.basedOnHash,
        dirty: true,
      };
      return withDraft(
        state,
        withOneCoordinateSource(kept, action.coordinates),
      );
    }
    case "commit_requested": {
      if (state.saving || state.conflict) return state;
      const changes: RecordDraft[] = [];
      const resetKeys: string[] = [];
      for (const key of dirtyDecisionKeys(state)) {
        const draft = state.drafts[key];
        if (draft) changes.push(draft);
        else resetKeys.push(key);
      }
      if (!changes.length && !resetKeys.length) return state;
      exec({
        kind: "submit_decisions",
        baseArtifactId: state.baseArtifactId,
        changes,
        resetKeys,
      });
      return { ...state, saving: true, saveError: null };
    }
    case "commit_succeeded": {
      const drafts = keyed<RecordDraft>();
      for (const [key, draft] of Object.entries(state.drafts)) {
        const saved = action.saved[key];
        if (saved && sameReview(draft, saved)) continue;
        drafts[key] = draft;
      }
      const deletions = keyed<true>();
      if (state.deletions) {
        for (const key of Object.keys(state.deletions)) {
          if (state.deletions[key] && action.saved[key]) {
            deletions[key] = true;
          }
        }
      }
      let conflict = state.conflict;
      if (conflict) {
        const draft = drafts[conflict.key];
        const deleting = Boolean(deletions[conflict.key]);
        const saved = action.saved[conflict.key];
        if (
          (!draft && !deleting) ||
          !saved ||
          (draft && sameReview(draft, saved))
        )
          conflict = null;
        else conflict = { key: conflict.key, theirs: saved };
      }
      return {
        ...state,
        baseArtifactId: action.artifactId,
        committed: keyed(action.saved),
        drafts,
        deletions,
        saving: false,
        saveError: null,
        conflict,
      };
    }
    case "commit_failed":
      return { ...state, saving: false, saveError: action.message };
    case "resolve_conflict":
      return action.choice === "keep_mine"
        ? keepMine(state)
        : takeTheirs(state);
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}
