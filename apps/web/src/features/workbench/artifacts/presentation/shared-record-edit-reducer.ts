/**
 * Shared draft for one review queue. A table row and its map pin commit together,
 * per record key, into the decisions table `table.apply_decisions@1` reads.
 *
 * No React, no DOM, and no fetch. The pane turns pointer events into actions
 * and runs the declared persist effect.
 */

import type { components } from "@/lib/api/generated/grafy";

/** One pane of a recorded View session, as `ViewSnapshot["panes"]` carries it. */
export type ViewSessionPane = components["schemas"]["ViewSessionPane"];

/** Column ids fixed by `table.apply_decisions@1`. */
export const DECISION_KEY_COL = "record_key";
export const DECISION_STATUS_COL = "decision_status";
export const DECISION_CANDIDATE_COL = "picked_candidate";
export const DECISION_LON_COL = "decision_lon";
export const DECISION_LAT_COL = "decision_lat";
export const DECISION_NOTE_COL = "decision_note";
export const DECISION_PATCH_COL = "field_overrides";
export const DECISION_BASED_ON_COL = "based_on_hash";
export const DECISION_BY_COL = "decided_by";
export const DECISION_AT_COL = "decided_at";
/** Optional JSON column carrying an agent proposal's evidence. */
export const DECISION_EVIDENCE_COL = "evidence";
/** Optional JSON column carrying the View session a proposal was made in. */
export const DECISION_CONTEXT_COL = "inspection_context";

const DECISION_COLUMNS = [
  { id: DECISION_KEY_COL, title: "Record key", value_type: "text" },
  { id: DECISION_STATUS_COL, title: "Decision status", value_type: "text" },
  { id: DECISION_CANDIDATE_COL, title: "Picked candidate", value_type: "text" },
  { id: DECISION_LON_COL, title: "Decision longitude", value_type: "number" },
  { id: DECISION_LAT_COL, title: "Decision latitude", value_type: "number" },
  { id: DECISION_NOTE_COL, title: "Decision note", value_type: "text" },
  { id: DECISION_PATCH_COL, title: "Field overrides", value_type: "json" },
  { id: DECISION_BASED_ON_COL, title: "Based on hash", value_type: "text" },
  { id: DECISION_BY_COL, title: "Decided by", value_type: "text" },
  { id: DECISION_AT_COL, title: "Decided at", value_type: "text" },
] as const;

/** The two optional JSON columns, added only when some row carries them. */
const DECISION_EVIDENCE_COLUMN: DecisionTableColumn = {
  id: DECISION_EVIDENCE_COL,
  title: "Evidence",
  value_type: "json",
};
const DECISION_CONTEXT_COLUMN: DecisionTableColumn = {
  id: DECISION_CONTEXT_COL,
  title: "Inspection context",
  value_type: "json",
};

const DECISION_STATUSES = [
  "approved",
  "picked",
  "manual_pin",
  "edited",
  "rejected",
  "proposed",
  "handback",
] as const;

export type DecisionStatus = (typeof DECISION_STATUSES)[number];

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

export type SharedEditAction =
  | { readonly type: "select_key"; readonly key: string | null }
  | {
      readonly type: "hydrate_remote";
      readonly artifactId: string | null;
      readonly decisions: Readonly<Record<string, RecordDecision>>;
    }
  | {
      readonly type: "pick_candidate";
      readonly key: string;
      readonly candidateId: string;
      readonly lon: number | null;
      readonly lat: number | null;
      readonly basedOnHash: string;
      /**
       * Field edits the new candidate makes stale: the columns it stands in
       * for. Left out, every edit the record had stays.
       */
      readonly clearOverrides?: readonly string[];
    }
  | {
      readonly type: "set_pin";
      readonly key: string;
      readonly lon: number;
      readonly lat: number;
      readonly basedOnHash: string;
    }
  | {
      readonly type: "edit_field";
      readonly key: string;
      readonly columnId: string;
      readonly value: unknown;
      readonly basedOnHash: string;
    }
  | {
      readonly type: "set_note";
      readonly key: string;
      readonly note: string | null;
      readonly basedOnHash: string;
    }
  | {
      readonly type: "reject";
      readonly key: string;
      readonly basedOnHash: string;
    }
  | {
      /** Hands the record back to the agent with guidance in `note`. */
      readonly type: "hand_back";
      readonly key: string;
      readonly note: string;
      readonly basedOnHash: string;
    }
  | {
      readonly type: "approve_current";
      readonly key: string;
      readonly basedOnHash: string;
    }
  | { readonly type: "revert_decision"; readonly key: string }
  | { readonly type: "discard_draft"; readonly key: string }
  | { readonly type: "prune_orphans"; readonly liveKeys: readonly string[] }
  | {
      readonly type: "accept_new_data_keep_decision";
      readonly key: string;
      readonly basedOnHash: string;
    }
  | { readonly type: "commit_requested"; readonly keys?: readonly string[] }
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
  readonly kind: "persist_decisions_table";
  readonly derivedFromArtifactId: string | null;
  readonly decisions: Readonly<Record<string, RecordDecision>>;
};

export interface DecisionTableColumn {
  readonly id: string;
  readonly title: string;
  readonly value_type: "text" | "number" | "json";
}

/** A `table.data@1` payload: ten fixed columns, rows sorted by `record_key`. */
export interface DecisionTablePayload {
  readonly columns: readonly DecisionTableColumn[];
  readonly rows: readonly Record<string, unknown>[];
}

export const INITIAL_SHARED_EDIT_STATE: SharedEditState = {
  baseArtifactId: null,
  committed: {},
  drafts: {},
  deletions: {},
  activeKey: null,
  conflict: null,
  saving: false,
  saveError: null,
};

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

const DECISION_STATUS_SET: ReadonlySet<string> = new Set(DECISION_STATUSES);

function isDecisionStatus(value: unknown): value is DecisionStatus {
  return typeof value === "string" && DECISION_STATUS_SET.has(value);
}

function finiteOrNull(value: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function canonicalize(value: unknown): unknown {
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
    const sorted: Record<string, unknown> = {};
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
  return JSON.stringify(canonicalize(value));
}

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const paddedLength = (bytes.length + 9 + 63) & ~63;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 2 ** 32));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const words = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const older = words[index - 15] ?? 0;
      const recent = words[index - 2] ?? 0;
      const small =
        rotateRight(older, 7) ^ rotateRight(older, 18) ^ (older >>> 3);
      const large =
        rotateRight(recent, 17) ^ rotateRight(recent, 19) ^ (recent >>> 10);
      words[index] =
        ((words[index - 16] ?? 0) + small + (words[index - 7] ?? 0) + large) >>>
        0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 =
        (h + sum1 + choose + (SHA256_K[index] ?? 0) + (words[index] ?? 0)) >>>
        0;
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sum0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/** SHA-256 of the rows as canonical JSON. Object keys are sorted. Row order is not. */
export function computeRowSnapshotHash(
  rows: readonly Record<string, unknown>[],
): string {
  return sha256Hex(new TextEncoder().encode(canonicalJson(rows)));
}

function reviewShape(decision: {
  readonly key: string;
  readonly status: DecisionStatus;
  readonly pickedCandidate: string | null;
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
  return { ...overrides };
}

function seedDraft(
  state: SharedEditState,
  key: string,
  basedOnHash: string,
  status: DecisionStatus,
): RecordDraft {
  const draft = state.drafts[key];
  if (draft)
    return {
      ...draft,
      fieldOverrides: copyOverrides(draft.fieldOverrides),
      basedOnHash,
    };
  const committed = state.deletions?.[key] ? undefined : state.committed[key];
  if (committed) {
    return {
      key,
      status: committed.status,
      pickedCandidate: committed.pickedCandidate,
      lon: committed.lon,
      lat: committed.lat,
      note: committed.note,
      fieldOverrides: copyOverrides(committed.fieldOverrides),
      evidence: committed.evidence ?? null,
      inspectionContext: committed.inspectionContext ?? null,
      basedOnHash,
      dirty: true,
    };
  }
  return {
    key,
    status,
    pickedCandidate: null,
    lon: null,
    lat: null,
    note: null,
    fieldOverrides: {},
    evidence: null,
    inspectionContext: null,
    basedOnHash,
    dirty: true,
  };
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
    drafts: { ...state.drafts, [draft.key]: next },
    deletions: nextDeletions,
  };
}

function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  const next: Record<string, T> = {};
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

  const drafts: Record<string, RecordDraft> = {};
  const deletions: Record<string, true> = {};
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
    if (!incoming) continue;
    drafts[key] = draft;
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
    committed: { ...action.decisions },
    drafts,
    deletions,
    conflict,
  };
}

function persistedDecisions(
  state: SharedEditState,
  keys: readonly string[] | undefined,
): Record<string, RecordDecision> {
  const selected = keys === undefined ? null : new Set(keys);
  const merged: Record<string, RecordDecision> = {};
  for (const key of Object.keys(state.committed).sort(compareText)) {
    const decision = state.committed[key];
    if (!decision) continue;
    if (state.deletions?.[key] && (!selected || selected.has(key))) continue;
    merged[key] = decision;
  }
  for (const key of Object.keys(state.drafts).sort(compareText)) {
    const draft = state.drafts[key];
    if (!draft?.dirty) continue;
    if (selected && !selected.has(key)) continue;
    merged[key] = toDecision(draft, state.committed[key]);
  }
  return merged;
}

function recordKeyFrom(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function fieldOverridesFrom(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return fieldOverridesFrom(JSON.parse(value) as unknown);
    } catch {
      return {};
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const overrides: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (nested !== undefined) overrides[key] = nested;
  }
  return overrides;
}

function jsonOverrides(
  overrides: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const canonical = canonicalize(overrides);
  if (
    typeof canonical !== "object" ||
    canonical === null ||
    Array.isArray(canonical)
  ) {
    return {};
  }
  return Object.fromEntries(Object.entries(canonical));
}

/** A JSON column cell: the canonical plain object, or null. */
function jsonCell(value: unknown): Record<string, unknown> | null {
  const canonical = canonicalize(value);
  if (
    typeof canonical !== "object" ||
    canonical === null ||
    Array.isArray(canonical)
  ) {
    return null;
  }
  return Object.fromEntries(Object.entries(canonical));
}

export function decisionsToTablePayload(
  decisions: Readonly<Record<string, RecordDecision>>,
): DecisionTablePayload {
  const list = Object.values(decisions).sort((left, right) =>
    compareText(left.key, right.key),
  );
  // The two proposal columns exist only when some row carries them, so a
  // purely human decisions table keeps its ten fixed columns.
  const withEvidence = list.some((decision) => decision.evidence != null);
  const withContext = list.some(
    (decision) => decision.inspectionContext != null,
  );
  const columns: DecisionTableColumn[] = DECISION_COLUMNS.map((column) => ({
    ...column,
  }));
  if (withEvidence) columns.push({ ...DECISION_EVIDENCE_COLUMN });
  if (withContext) columns.push({ ...DECISION_CONTEXT_COLUMN });
  const rows = list.map((decision) => {
    const row: Record<string, unknown> = {
      [DECISION_KEY_COL]: decision.key,
      [DECISION_STATUS_COL]: decision.status,
      [DECISION_CANDIDATE_COL]: decision.pickedCandidate,
      [DECISION_LON_COL]: finiteOrNull(decision.lon),
      [DECISION_LAT_COL]: finiteOrNull(decision.lat),
      [DECISION_NOTE_COL]: decision.note,
      [DECISION_PATCH_COL]: jsonOverrides(decision.fieldOverrides),
      [DECISION_BASED_ON_COL]: decision.basedOnHash,
      [DECISION_BY_COL]: decision.decidedBy,
      [DECISION_AT_COL]: decision.decidedAt,
    };
    if (withEvidence) row[DECISION_EVIDENCE_COL] = jsonCell(decision.evidence);
    if (withContext)
      row[DECISION_CONTEXT_COL] = jsonCell(decision.inspectionContext);
    return row;
  });
  return { columns, rows };
}

function unknownRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  return Object.fromEntries(Object.entries(value));
}

/** A JSON column cell read from a string or an object. */
function jsonRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return jsonRecord(JSON.parse(value) as unknown);
    } catch {
      return null;
    }
  }
  return unknownRecord(value);
}

const EVIDENCE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  "source_region",
  "candidate",
  "table_row",
  "artifact",
  "external",
]);

function optionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function evidenceRegionFrom(
  value: unknown,
): ProposalEvidenceSource["region"] | null {
  const body = unknownRecord(value);
  if (!body) return null;
  const x = optionalNumber(body.x);
  const y = optionalNumber(body.y);
  const width = optionalNumber(body.width);
  const height = optionalNumber(body.height);
  if (x === null || y === null || width === null || height === null) {
    return null;
  }
  return { x, y, width, height };
}

function evidenceSourceFrom(value: unknown): ProposalEvidenceSource | null {
  const body = unknownRecord(value);
  if (!body) return null;
  const kind = body.kind;
  if (typeof kind !== "string" || !EVIDENCE_SOURCE_KINDS.has(kind)) return null;
  if (typeof body.label !== "string") return null;
  // Absent optional fields stay absent, so a parsed source equals the one
  // that was written.
  const artifactId = optionalText(body.artifact_id);
  const contentHash = optionalText(body.content_hash);
  const page = optionalNumber(body.page);
  const region = evidenceRegionFrom(body.region);
  const candidateId = optionalText(body.candidate_id);
  const rowIndex = optionalNumber(body.row_index);
  const url = optionalText(body.url);
  const quote = optionalText(body.quote);
  return {
    kind: kind as ProposalEvidenceSource["kind"],
    label: body.label,
    ...(artifactId !== null ? { artifact_id: artifactId } : {}),
    ...(contentHash !== null ? { content_hash: contentHash } : {}),
    ...(page !== null ? { page } : {}),
    ...(region !== null ? { region } : {}),
    ...(candidateId !== null ? { candidate_id: candidateId } : {}),
    ...(rowIndex !== null ? { row_index: rowIndex } : {}),
    ...(url !== null ? { url } : {}),
    ...(quote !== null ? { quote } : {}),
  };
}

/** Parse the optional `evidence` column; anything else is no evidence. */
function proposalEvidenceFrom(value: unknown): ProposalEvidence | null {
  const body = jsonRecord(value);
  if (!body) return null;
  if (typeof body.summary !== "string" || body.summary.trim() === "") {
    return null;
  }
  let sources: ProposalEvidenceSource[] | undefined;
  if (body.sources !== undefined && body.sources !== null) {
    if (!Array.isArray(body.sources)) return null;
    sources = [];
    for (const raw of body.sources) {
      const source = evidenceSourceFrom(raw);
      if (!source) return null;
      sources.push(source);
    }
  }
  const confidence = optionalNumber(body.confidence);
  return {
    summary: body.summary,
    ...(confidence !== null ? { confidence } : {}),
    ...(sources !== undefined ? { sources } : {}),
  };
}

/** Parse the optional `inspection_context` column safely. */
function inspectionContextFrom(value: unknown): InspectionContext | null {
  const body = jsonRecord(value);
  if (!body) return null;
  const graphId = body.graph_id;
  const viewId = body.view_id;
  if (
    typeof graphId !== "string" ||
    graphId === "" ||
    typeof viewId !== "string" ||
    viewId === ""
  ) {
    return null;
  }
  if (!Array.isArray(body.panes)) return null;
  const panes: ViewSessionPane[] = [];
  for (const raw of body.panes) {
    // Each pane is kept as recorded; only its shape is checked here.
    if (!unknownRecord(raw)) return null;
    panes.push(raw as unknown as ViewSessionPane);
  }
  const viewVersion = optionalText(body.view_version);
  const viewTitle = optionalText(body.view_title);
  const activePaneId = optionalText(body.active_pane_id);
  const capturedAt = optionalText(body.captured_at);
  return {
    graph_id: graphId,
    view_id: viewId,
    ...(viewVersion !== null ? { view_version: viewVersion } : {}),
    ...(viewTitle !== null ? { view_title: viewTitle } : {}),
    ...(activePaneId !== null ? { active_pane_id: activePaneId } : {}),
    ...(capturedAt !== null ? { captured_at: capturedAt } : {}),
    panes,
  };
}

export function decisionsFromTablePayload(
  payload: unknown,
): Record<string, RecordDecision> {
  const body = unknownRecord(payload);
  if (!body) return {};
  const rows = body.rows;
  if (!Array.isArray(rows)) return {};
  const decisions: Record<string, RecordDecision> = {};
  for (const raw of rows) {
    const row = unknownRecord(raw);
    if (!row) continue;
    const key = recordKeyFrom(row[DECISION_KEY_COL]);
    const status = row[DECISION_STATUS_COL];
    if (key === null || !isDecisionStatus(status)) continue;
    decisions[key] = {
      key,
      status,
      pickedCandidate: textOrNull(row[DECISION_CANDIDATE_COL]),
      lon: numberOrNull(row[DECISION_LON_COL]),
      lat: numberOrNull(row[DECISION_LAT_COL]),
      note: textOrNull(row[DECISION_NOTE_COL]),
      fieldOverrides: fieldOverridesFrom(row[DECISION_PATCH_COL]),
      basedOnHash:
        typeof row[DECISION_BASED_ON_COL] === "string"
          ? row[DECISION_BASED_ON_COL]
          : "",
      evidence: proposalEvidenceFrom(row[DECISION_EVIDENCE_COL]),
      inspectionContext: inspectionContextFrom(row[DECISION_CONTEXT_COL]),
      decidedBy: textOrNull(row[DECISION_BY_COL]),
      decidedAt:
        typeof row[DECISION_AT_COL] === "string" ? row[DECISION_AT_COL] : "",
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
      ? { ...state.drafts, [conflict.key]: { ...draft, dirty: true } }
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
      const seeded = seedDraft(state, action.key, action.basedOnHash, "picked");
      let fieldOverrides = seeded.fieldOverrides;
      if (action.clearOverrides?.length) {
        const kept = copyOverrides(fieldOverrides);
        for (const columnId of action.clearOverrides) delete kept[columnId];
        fieldOverrides = kept;
      }
      return withDraft(state, {
        ...seeded,
        fieldOverrides,
        status: "picked",
        pickedCandidate: action.candidateId,
        lon: finiteOrNull(action.lon),
        lat: finiteOrNull(action.lat),
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "set_pin":
      return withDraft(state, {
        ...seedDraft(state, action.key, action.basedOnHash, "manual_pin"),
        status: "manual_pin",
        lon: finiteOrNull(action.lon),
        lat: finiteOrNull(action.lat),
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    case "edit_field": {
      const seeded = seedDraft(state, action.key, action.basedOnHash, "edited");
      const fieldOverrides = copyOverrides(seeded.fieldOverrides);
      if (action.value === undefined) delete fieldOverrides[action.columnId];
      else fieldOverrides[action.columnId] = action.value;
      return withDraft(state, {
        ...seeded,
        status: "edited",
        fieldOverrides,
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "set_note":
      return withDraft(state, {
        ...seedDraft(state, action.key, action.basedOnHash, "edited"),
        note: action.note,
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    case "reject":
      return withDraft(state, {
        ...seedDraft(state, action.key, action.basedOnHash, "rejected"),
        status: "rejected",
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    case "hand_back": {
      const seeded = seedDraft(
        state,
        action.key,
        action.basedOnHash,
        "handback",
      );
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
        ...seedDraft(state, action.key, action.basedOnHash, "approved"),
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
          ? { ...state.deletions, [action.key]: true }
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
      const drafts: Record<string, RecordDraft> = {};
      const deletions: Record<string, true> = { ...state.deletions };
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
      return withDraft(state, {
        key: action.key,
        status: current.status,
        pickedCandidate: current.pickedCandidate,
        lon: current.lon,
        lat: current.lat,
        note: current.note,
        fieldOverrides: copyOverrides(current.fieldOverrides),
        evidence: current.evidence ?? null,
        inspectionContext: current.inspectionContext ?? null,
        basedOnHash: action.basedOnHash,
        dirty: true,
      });
    }
    case "commit_requested": {
      if (state.saving) return state;
      const decisions = persistedDecisions(state, action.keys);
      exec({
        kind: "persist_decisions_table",
        derivedFromArtifactId: state.baseArtifactId,
        decisions,
      });
      return { ...state, saving: true, saveError: null };
    }
    case "commit_succeeded": {
      const drafts: Record<string, RecordDraft> = {};
      for (const [key, draft] of Object.entries(state.drafts)) {
        const saved = action.saved[key];
        if (saved && sameReview(draft, saved)) continue;
        drafts[key] = draft;
      }
      const deletions: Record<string, true> = {};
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
        committed: { ...action.saved },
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
