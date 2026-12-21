/**
 * A live tool pinned to a pane: it runs on its own for every record the pane
 * moves to, and the pane shows that one current answer.
 *
 * The pane owns the call — this module only says which call is owed and which
 * answer still counts. Three properties carry the review flow:
 *
 * 1. One request at a time. Moving to another record, pinning another tool, or
 *    losing the record cancels what was in flight (`cancel` effect) and asks for
 *    the new one (`invoke` effect), so fast clicking never leaves a stale call
 *    running.
 * 2. A late answer belongs to nobody. `succeeded` and `failed` are accepted only
 *    while their `requestId` is the one on screen and their `recordKey` is the
 *    record on screen; anything older is dropped without a state change, so a
 *    slow answer for the previous record cannot flicker over this one.
 * 3. Every phase names its record and its tool, so a status line can never
 *    promise a search that belongs to a row the person has already left.
 *
 * No React, no DOM, and no fetch: the pane's adapter runs the declared effects.
 */

import type { ArtifactRef } from "@/lib/api";

import type { PaneSelection } from "./selection-tools";
import {
  isRateLimitError,
  type ParsedPlaceCandidates,
} from "./place-candidates-model";

/** Why an answer did not arrive. A credit limit is waited out, not retried. */
export type PinnedToolFailureReason = "rate_limit" | "failed";

/**
 * Where the pinned tool stands. Each phase is one variant, so "loading and
 * holding a result" has no representation.
 *
 * The failure class is `reason`, because `kind` is the phase discriminant.
 */
export type PinnedLiveToolPhase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "loading";
      readonly requestId: number;
      readonly recordKey: string;
      readonly recordLabel: string;
      readonly toolNodeId: string;
      readonly toolTitle: string;
    }
  | {
      readonly kind: "ready";
      readonly recordKey: string;
      readonly recordLabel: string;
      readonly toolNodeId: string;
      readonly toolTitle: string;
      readonly candidates: ParsedPlaceCandidates;
      readonly notice?: string;
      /** The output the pane opens as its table; `null` when nothing wrote one. */
      readonly artifactRef: ArtifactRef | null;
    }
  | {
      readonly kind: "empty";
      readonly recordKey: string;
      readonly recordLabel: string;
      readonly toolNodeId: string;
      readonly toolTitle: string;
      /** What was asked for, so an empty answer says what found nothing. */
      readonly query: string | null;
    }
  | {
      readonly kind: "error";
      readonly recordKey: string;
      readonly recordLabel: string;
      readonly toolNodeId: string;
      readonly toolTitle: string;
      readonly reason: PinnedToolFailureReason;
      readonly message: string;
    };

/** The tool the pane pinned. */
export interface PinnedToolRef {
  readonly toolNodeId: string;
  readonly toolTitle: string;
}

/**
 * The record the pane is looking at, with what a call would be pointed at.
 *
 * `signature` is the pane's stable identity for the selection's contents: the
 * same record re-rendered builds a new `selection` object but the same
 * signature, and that must not cost a second call.
 */
export interface PinnedToolRecord {
  readonly key: string;
  readonly label: string;
  readonly selection: PaneSelection;
  readonly signature: string;
}

/** The call one record and one tool stand for. */
interface PinnedToolInvocation {
  readonly recordKey: string;
  readonly toolNodeId: string;
  readonly selectionSignature: string;
}

export interface PinnedLiveToolState {
  readonly paused: boolean;
  readonly phase: PinnedLiveToolPhase;
  /** `null` while nothing is pinned: the pane runs its tools by hand again. */
  readonly pinned: PinnedToolRef | null;
  /** The active record, kept across phases so re-pinning can call for it. */
  readonly record: PinnedToolRecord | null;
  /** The call the current or last answer belongs to, for the dedupe below. */
  readonly invokedFor: PinnedToolInvocation | null;
  /** Row the person is pointing at, so its pin can light up. */
  readonly hoveredCandidateId: string | null;
  /** Monotonic, so a request id never lands on a phase that already ended. */
  readonly nextRequestId: number;
}

export type PinnedLiveToolAction =
  | { readonly type: "set_paused"; readonly paused: boolean }
  | { readonly type: "searchNow" }
  | {
      readonly type: "pin_tool";
      readonly toolNodeId: string;
      readonly toolTitle: string;
    }
  | { readonly type: "unpin_tool" }
  | {
      readonly type: "record_changed";
      readonly recordKey: string;
      readonly recordLabel: string;
      readonly selection: PaneSelection;
      readonly selectionSignature: string;
    }
  | { readonly type: "record_cleared" }
  /** Asks again for the record on screen, whatever the dedupe would decide. */
  | { readonly type: "retry" }
  | { readonly type: "hover_candidate"; readonly candidateId: string | null }
  | {
      readonly type: "succeeded";
      readonly requestId: number;
      readonly recordKey: string;
      readonly candidates: ParsedPlaceCandidates;
      readonly artifactRef: ArtifactRef | null;
    }
  | {
      readonly type: "failed";
      readonly requestId: number;
      readonly recordKey: string;
      readonly message: string;
      /** The failure code the API carried, when it carried one. */
      readonly errorCode?: string | null;
    };

export type PinnedLiveToolEffect =
  | { readonly kind: "cancel"; readonly requestId: number }
  | {
      readonly kind: "invoke";
      readonly requestId: number;
      readonly recordKey: string;
      readonly recordLabel: string;
      readonly toolNodeId: string;
      readonly selection: PaneSelection;
    };

type Exec = (effect: PinnedLiveToolEffect) => void;

const IDLE: PinnedLiveToolPhase = { kind: "idle" };

export function initialPinnedLiveToolState(
  pinned: PinnedToolRef | null = null,
): PinnedLiveToolState {
  return {
    phase: IDLE,
    paused: false,
    pinned,
    record: null,
    invokedFor: null,
    hoveredCandidateId: null,
    nextRequestId: 0,
  };
}

function sameInvocation(
  left: PinnedToolInvocation,
  right: PinnedToolInvocation,
): boolean {
  return (
    left.recordKey === right.recordKey &&
    left.toolNodeId === right.toolNodeId &&
    left.selectionSignature === right.selectionSignature
  );
}

/**
 * Whether this exact call is already owed or already answered.
 *
 * A spent credit limit or a failed call is deliberately not covered: coming
 * back to the record is the natural way to ask again, and the limit is a clock
 * that has to run out.
 */
function alreadyRequested(
  state: PinnedLiveToolState,
  invocation: PinnedToolInvocation,
): boolean {
  const previous = state.invokedFor;
  if (!previous || !sameInvocation(previous, invocation)) return false;
  const kind = state.phase.kind;
  return kind === "loading" || kind === "ready" || kind === "empty";
}

/** Ends the call in flight, if any. The caller replaces the phase. */
function cancelInFlight(state: PinnedLiveToolState, exec: Exec): void {
  if (state.phase.kind === "loading") {
    exec({ kind: "cancel", requestId: state.phase.requestId });
  }
}

function startCall(
  state: PinnedLiveToolState,
  record: PinnedToolRecord,
  tool: PinnedToolRef,
  exec: Exec,
): PinnedLiveToolState {
  const requestId = state.nextRequestId + 1;
  exec({
    kind: "invoke",
    requestId,
    recordKey: record.key,
    recordLabel: record.label,
    toolNodeId: tool.toolNodeId,
    selection: record.selection,
  });
  return {
    ...state,
    record,
    pinned: tool,
    invokedFor: {
      recordKey: record.key,
      toolNodeId: tool.toolNodeId,
      selectionSignature: record.signature,
    },
    hoveredCandidateId: null,
    nextRequestId: requestId,
    phase: {
      kind: "loading",
      requestId,
      recordKey: record.key,
      recordLabel: record.label,
      toolNodeId: tool.toolNodeId,
      toolTitle: tool.toolTitle,
    },
  };
}

/**
 * Calls for `record` with `tool` unless that exact call is already owed or
 * already answered, which is what keeps a re-rendered selection from costing a
 * second lookup.
 */
function callFor(
  state: PinnedLiveToolState,
  record: PinnedToolRecord,
  tool: PinnedToolRef,
  exec: Exec,
): PinnedLiveToolState {
  const invocation: PinnedToolInvocation = {
    recordKey: record.key,
    toolNodeId: tool.toolNodeId,
    selectionSignature: record.signature,
  };
  // The pane re-emitted what is already on screen — same record, same tool, and
  // the same selection contents, since its signature is that identity — so the
  // state it already holds is the answer. Returning it untouched keeps the pane
  // from repainting a search that did not change.
  if (alreadyRequested(state, invocation)) return state;
  const base: PinnedLiveToolState = { ...state, record, pinned: tool };
  cancelInFlight(state, exec);
  if (state.paused)
    return { ...base, phase: IDLE, invokedFor: null, hoveredCandidateId: null };
  return startCall(base, record, tool, exec);
}

/** The call on screen, when this answer is the one it is owed. */
function loadingFor(
  state: PinnedLiveToolState,
  requestId: number,
  recordKey: string,
): Extract<PinnedLiveToolPhase, { kind: "loading" }> | null {
  const phase = state.phase;
  if (phase.kind !== "loading") return null;
  if (phase.requestId !== requestId) return null;
  if (phase.recordKey !== recordKey) return null;
  return phase;
}

function settledOn(
  phase: Extract<PinnedLiveToolPhase, { kind: "loading" }>,
): Omit<
  Extract<PinnedLiveToolPhase, { kind: "ready" }>,
  "kind" | "candidates" | "artifactRef"
> {
  return {
    recordKey: phase.recordKey,
    recordLabel: phase.recordLabel,
    toolNodeId: phase.toolNodeId,
    toolTitle: phase.toolTitle,
  };
}

export function pinnedLiveToolReducer(
  state: PinnedLiveToolState,
  action: PinnedLiveToolAction,
  exec: Exec,
): PinnedLiveToolState {
  switch (action.type) {
    case "set_paused": {
      if (state.paused === action.paused) return state;
      const next = { ...state, paused: action.paused };
      if (action.paused && state.phase.kind === "loading") {
        cancelInFlight(state, exec);
        return {
          ...next,
          phase: IDLE,
          invokedFor: null,
          hoveredCandidateId: null,
        };
      }
      if (!action.paused && state.record && state.pinned)
        return callFor(next, state.record, state.pinned, exec);
      return next;
    }
    case "pin_tool": {
      const tool: PinnedToolRef = {
        toolNodeId: action.toolNodeId,
        toolTitle: action.toolTitle,
      };
      const record = state.record;
      if (!record) {
        const pinned = state.pinned;
        if (
          pinned &&
          pinned.toolNodeId === tool.toolNodeId &&
          pinned.toolTitle === tool.toolTitle
        ) {
          return state;
        }
        cancelInFlight(state, exec);
        return {
          ...state,
          pinned: tool,
          invokedFor: null,
          hoveredCandidateId: null,
          phase: IDLE,
        };
      }
      return callFor(state, record, tool, exec);
    }
    case "unpin_tool": {
      if (!state.pinned && state.phase.kind === "idle") return state;
      cancelInFlight(state, exec);
      return {
        ...state,
        pinned: null,
        invokedFor: null,
        hoveredCandidateId: null,
        phase: IDLE,
      };
    }
    case "record_changed": {
      const record: PinnedToolRecord = {
        key: action.recordKey,
        label: action.recordLabel,
        selection: action.selection,
        signature: action.selectionSignature,
      };
      const pinned = state.pinned;
      if (!pinned) {
        // Nothing is pinned, so no call is owed. The record is still remembered,
        // because pinning a tool a moment later is about the record on screen.
        const sameRecord = state.record?.key === record.key;
        return {
          ...state,
          record,
          hoveredCandidateId: sameRecord ? state.hoveredCandidateId : null,
        };
      }
      return callFor(state, record, pinned, exec);
    }
    case "record_cleared": {
      if (!state.record && state.phase.kind === "idle") return state;
      cancelInFlight(state, exec);
      return {
        ...state,
        record: null,
        invokedFor: null,
        hoveredCandidateId: null,
        phase: IDLE,
      };
    }
    case "searchNow":
    case "retry": {
      const record = state.record;
      const pinned = state.pinned;
      if (!record || !pinned) return state;
      cancelInFlight(state, exec);
      return startCall({ ...state, record, pinned }, record, pinned, exec);
    }
    case "hover_candidate": {
      if (state.hoveredCandidateId === action.candidateId) return state;
      return { ...state, hoveredCandidateId: action.candidateId };
    }
    case "succeeded": {
      // An answer for a request that has already been replaced, or for the
      // record the pane has left, is not news: the phase for the record on
      // screen stays exactly as it was.
      const loading = loadingFor(state, action.requestId, action.recordKey);
      if (!loading) return state;
      const settled = settledOn(loading);
      const phase: PinnedLiveToolPhase =
        action.candidates.rows.length === 0
          ? {
              kind: "empty",
              ...settled,
              query: action.candidates.query,
            }
          : {
              kind: "ready",
              ...settled,
              candidates: action.candidates,
              artifactRef: action.artifactRef,
            };
      return { ...state, phase };
    }
    case "failed": {
      const loading = loadingFor(state, action.requestId, action.recordKey);
      if (!loading) return state;
      return {
        ...state,
        phase: {
          kind: "error",
          ...settledOn(loading),
          reason: isRateLimitError(action.errorCode ?? null, action.message)
            ? "rate_limit"
            : "failed",
          message: action.message,
        },
      };
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/** The record a phase belongs to, phrased. A blank label falls back to its key. */
function recordSubject(recordLabel: string, recordKey: string): string | null {
  const label = recordLabel.trim() || recordKey.trim();
  return label === "" ? null : label;
}

function toolSubject(toolTitle: string): string {
  return toolTitle.trim() || "the pinned tool";
}

/** `" for Городище"`, or `""` when the record has nothing readable to name. */
function forRecord(recordLabel: string, recordKey: string): string {
  const subject = recordSubject(recordLabel, recordKey);
  return subject === null ? "" : ` for ${subject}`;
}

/**
 * One line about the pinned tool, always naming the tool and the record it is
 * about, so a person clicking through records can tell which row a sentence
 * belongs to. Idle has nothing to say and answers with `""`.
 */
export function formatPinnedToolStatusLine(state: PinnedLiveToolState): string {
  const phase = state.phase;
  switch (phase.kind) {
    case "idle":
      return "";
    case "loading":
      return `Searching ${toolSubject(phase.toolTitle)}${forRecord(
        phase.recordLabel,
        phase.recordKey,
      )}…`;
    case "ready": {
      const count = phase.candidates.rows.length;
      const noun = count === 1 ? "candidate" : "candidates";
      return `${toolSubject(phase.toolTitle)} found ${count} ${noun}${forRecord(
        phase.recordLabel,
        phase.recordKey,
      )}`;
    }
    case "empty":
      return `No matches in ${toolSubject(phase.toolTitle)}${forRecord(
        phase.recordLabel,
        phase.recordKey,
      )}`;
    case "error": {
      const subject = forRecord(phase.recordLabel, phase.recordKey);
      return phase.reason === "rate_limit"
        ? `${toolSubject(phase.toolTitle)} limit reached while searching${subject}`
        : `${toolSubject(phase.toolTitle)} could not finish the search${subject}`;
    }
    default: {
      const exhaustive: never = phase;
      return exhaustive;
    }
  }
}
