/**
 * When an unsaved draft is saved: after the person pauses, never while
 * something holds it, and never twice for one rejected document. Only a draft
 * is autosaved; an existing Project is saved by its room commands.
 */

import type { EffectReducer, ExecEffect } from "@/lib/state";

export const AUTOSAVE_DELAY_MS = 1000;

/** Why a dirty draft is not being counted down right now. */
export type AutosaveHold =
  | "run"
  | "persistence"
  | "unavailable"
  | "leavePrompt"
  | "gesture"
  | "textDraft"
  | "upload";

export type SaveOutcome = "saved" | "failed" | "skipped";

export type AutosaveStatus = "idle" | "saving" | "failed";

export interface AutosaveInput {
  /** The draft being saved. Nothing carries over to another one. */
  readonly scope: string;
  readonly dirty: boolean;
  readonly fingerprint: string;
  readonly holds: ReadonlySet<AutosaveHold>;
}

export type AutosavePhase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "counting";
      readonly fingerprint: string;
      readonly timerId: number;
    }
  | {
      readonly kind: "saving";
      readonly fingerprint: string;
      readonly attemptId: number;
    }
  | { readonly kind: "failed"; readonly fingerprint: string };

export interface GraphAutosaveState {
  readonly input: AutosaveInput;
  readonly phase: AutosavePhase;
  /** Numbers timers and attempts, so a stale one never matches a later one. */
  readonly nextId: number;
  /** Not counted down again until the draft changes or is saved by hand. */
  readonly cancelledFingerprint: string | null;
  /** A save by hand that waits for a gesture, an editor or an upload to end. */
  readonly queuedManualSave: boolean;
}

export type GraphAutosaveAction =
  | { readonly type: "sync"; readonly input: AutosaveInput }
  | { readonly type: "timerFired"; readonly timerId: number }
  | { readonly type: "manualSave" }
  | { readonly type: "cancelPending" }
  | {
      readonly type: "saveSettled";
      readonly attemptId: number;
      readonly outcome: SaveOutcome;
      /** What was on the canvas when the save was actually called. */
      readonly attemptedFingerprint?: string;
    };

export type GraphAutosaveEffect =
  | {
      readonly type: "startTimer";
      readonly timerId: number;
      readonly delayMs: number;
    }
  | { readonly type: "cancelTimer" }
  | { readonly type: "save"; readonly attemptId: number };

type Exec = ExecEffect<GraphAutosaveEffect>;

const IDLE: AutosavePhase = { kind: "idle" };

/** A save by hand is refused. */
const HARD_MANUAL_SAVE_HOLDS: readonly AutosaveHold[] = [
  "run",
  "persistence",
  "unavailable",
  "leavePrompt",
];

/**
 * A save by hand waits: saving now would miss what these are about to add.
 * Asking blurs the focused field first, so an editor still holding afterwards
 * did not commit on blur, or is still storing what it committed.
 */
const DEFERRED_MANUAL_SAVE_HOLDS: readonly AutosaveHold[] = [
  "gesture",
  "textDraft",
  "upload",
];

function holdsAny(
  holds: ReadonlySet<AutosaveHold>,
  kinds: readonly AutosaveHold[],
): boolean {
  return kinds.some((hold) => holds.has(hold));
}

export function initialGraphAutosaveState(): GraphAutosaveState {
  return {
    input: { scope: "", dirty: false, fingerprint: "", holds: new Set() },
    phase: IDLE,
    nextId: 1,
    cancelledFingerprint: null,
    queuedManualSave: false,
  };
}

export function autosaveStatus(state: GraphAutosaveState): AutosaveStatus {
  if (state.phase.kind === "saving") return "saving";
  if (state.phase.kind === "failed") return "failed";
  return "idle";
}

/** Whether asking to save now does anything, at once or once a hold ends. */
export function canManualSave(state: GraphAutosaveState): boolean {
  const { dirty, holds } = state.input;
  return (
    dirty &&
    state.phase.kind !== "saving" &&
    !holdsAny(holds, HARD_MANUAL_SAVE_HOLDS)
  );
}

/** Count down to a save of the current draft when nothing stands in the way. */
function countDown(state: GraphAutosaveState, exec: Exec): GraphAutosaveState {
  const { dirty, fingerprint, holds } = state.input;
  if (!dirty || holds.size > 0 || fingerprint === state.cancelledFingerprint) {
    return { ...state, phase: IDLE };
  }
  const timerId = state.nextId;
  exec({ type: "startTimer", timerId, delayMs: AUTOSAVE_DELAY_MS });
  return {
    ...state,
    phase: { kind: "counting", fingerprint, timerId },
    nextId: timerId + 1,
  };
}

function startSave(
  state: GraphAutosaveState,
  fingerprint: string,
  exec: Exec,
): GraphAutosaveState {
  const attemptId = state.nextId;
  exec({ type: "save", attemptId });
  return {
    ...state,
    phase: { kind: "saving", fingerprint, attemptId },
    nextId: attemptId + 1,
  };
}

function sync(
  state: GraphAutosaveState,
  input: AutosaveInput,
  exec: Exec,
): GraphAutosaveState {
  let { phase, cancelledFingerprint, queuedManualSave } = state;
  if (input.scope !== state.input.scope) {
    if (phase.kind === "counting") exec({ type: "cancelTimer" });
    phase = IDLE;
    cancelledFingerprint = null;
    queuedManualSave = false;
  }
  if (!input.dirty || input.fingerprint !== cancelledFingerprint) {
    cancelledFingerprint = null;
  }
  // A run, an outage or a leave prompt drops the request: nobody expects a
  // save long after they asked.
  if (!input.dirty || holdsAny(input.holds, HARD_MANUAL_SAVE_HOLDS)) {
    queuedManualSave = false;
  }
  const next = {
    ...state,
    input,
    phase,
    cancelledFingerprint,
    queuedManualSave,
  };

  if (queuedManualSave) {
    if (holdsAny(input.holds, DEFERRED_MANUAL_SAVE_HOLDS)) return next;
    return startSave(
      { ...next, queuedManualSave: false },
      input.fingerprint,
      exec,
    );
  }

  switch (phase.kind) {
    case "idle":
      return countDown(next, exec);
    case "counting":
      if (
        input.dirty &&
        input.holds.size === 0 &&
        input.fingerprint === phase.fingerprint
      ) {
        return next;
      }
      exec({ type: "cancelTimer" });
      return countDown(next, exec);
    case "saving":
      return next;
    case "failed":
      // A rejected document is not resubmitted, whatever holds come and go.
      if (input.dirty && input.fingerprint === phase.fingerprint) return next;
      return countDown(next, exec);
  }
}

function settle(
  state: GraphAutosaveState,
  action: Extract<GraphAutosaveAction, { type: "saveSettled" }>,
  exec: Exec,
): GraphAutosaveState {
  const { phase, input } = state;
  if (phase.kind !== "saving" || phase.attemptId !== action.attemptId) {
    return state;
  }
  const attempted = action.attemptedFingerprint ?? phase.fingerprint;
  const idle = { ...state, phase: IDLE };
  if (input.fingerprint !== attempted) return countDown(idle, exec);

  switch (action.outcome) {
    case "saved":
      return idle;
    case "failed":
      if (!input.dirty) return idle;
      return { ...state, phase: { kind: "failed", fingerprint: attempted } };
    case "skipped":
      // Counting it down again straight away would only skip again, forever.
      if (!input.dirty) return idle;
      return { ...idle, cancelledFingerprint: attempted };
  }
}

export const graphAutosaveReducer: EffectReducer<
  GraphAutosaveState,
  GraphAutosaveAction,
  GraphAutosaveEffect
> = (state, action, exec) => {
  switch (action.type) {
    case "sync":
      return sync(state, action.input, exec);
    case "timerFired": {
      const { phase } = state;
      if (phase.kind !== "counting" || phase.timerId !== action.timerId) {
        return state;
      }
      return startSave(state, phase.fingerprint, exec);
    }
    case "manualSave": {
      if (!canManualSave(state)) return state;
      const { input, phase } = state;
      if (phase.kind === "counting") exec({ type: "cancelTimer" });
      const asked = { ...state, cancelledFingerprint: null };
      if (holdsAny(input.holds, DEFERRED_MANUAL_SAVE_HOLDS)) {
        return { ...asked, phase: IDLE, queuedManualSave: true };
      }
      return startSave(
        { ...asked, queuedManualSave: false },
        input.fingerprint,
        exec,
      );
    }
    case "cancelPending": {
      let { phase } = state;
      if (phase.kind === "counting") {
        exec({ type: "cancelTimer" });
        phase = IDLE;
      }
      const { dirty, fingerprint } = state.input;
      const cancelledFingerprint = dirty
        ? fingerprint
        : state.cancelledFingerprint;
      return {
        ...state,
        phase,
        cancelledFingerprint,
        queuedManualSave: false,
      };
    }
    case "saveSettled":
      return settle(state, action, exec);
  }
};
