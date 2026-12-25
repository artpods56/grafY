"use client";

import * as React from "react";

import { reportClientError } from "@/lib/report-client-error";
import { runEffectReducer } from "@/lib/state";

import {
  AUTOSAVE_DELAY_MS,
  autosaveStatus,
  canManualSave,
  graphAutosaveReducer,
  initialGraphAutosaveState,
  type AutosaveHold,
  type AutosaveInput,
  type AutosaveStatus,
  type GraphAutosaveAction,
  type SaveOutcome,
} from "./graph-autosave-reducer";

export interface GraphAutosaveOptions {
  readonly scope: string;
  readonly dirty: boolean;
  readonly fingerprint: string;
  readonly holds: ReadonlySet<AutosaveHold>;
  readonly save: () => Promise<SaveOutcome>;
  readonly delayMs?: number;
}

export interface GraphAutosaveHandle {
  readonly status: AutosaveStatus;
  /** Whether `triggerManualSave` would save, at once or once a hold ends. */
  readonly canManualSave: boolean;
  /** Saves after the next commit, so a field blurred just before is included. */
  readonly triggerManualSave: () => void;
  readonly cancelPending: () => void;
  /**
   * Hold the autosave while `id` is busy. Holds of one kind stack by id, and
   * taking or releasing one renders nothing unless `status` or `canManualSave`
   * changes.
   */
  readonly setHold: (kind: AutosaveHold, id: string, active: boolean) => void;
}

async function attemptSave(
  save: () => Promise<SaveOutcome>,
): Promise<SaveOutcome> {
  try {
    return await save();
  } catch (error) {
    reportClientError(error, { boundary: "draft autosave" });
    return "failed";
  }
}

export function useGraphAutosave({
  scope,
  dirty,
  fingerprint,
  holds,
  save,
  delayMs,
}: GraphAutosaveOptions): GraphAutosaveHandle {
  const [status, setStatus] = React.useState<AutosaveStatus>("idle");
  const [canSaveNow, setCanSaveNow] = React.useState(false);
  const [manualSaves, setManualSaves] = React.useState(0);
  // A save a released hold asked for, run once its commit is in.
  const [releasedSave, setReleasedSave] = React.useState<number | null>(null);
  const [initialState] = React.useState(initialGraphAutosaveState);
  // The state lives in a ref: a hold that flips during a gesture or a keystroke
  // must not render the canvas.
  const stateRef = React.useRef(initialState);
  const statusRef = React.useRef<AutosaveStatus>("idle");
  const canSaveNowRef = React.useRef(false);
  const inputRef = React.useRef<AutosaveInput>({
    scope,
    dirty,
    fingerprint,
    holds,
  });
  const heldIdsRef = React.useRef(new Map<AutosaveHold, Set<string>>());
  const saveRef = React.useRef(save);
  const delayRef = React.useRef(delayMs);
  const timerRef = React.useRef<number | undefined>(undefined);
  const mountedRef = React.useRef(true);

  const runSave = React.useCallback(function runSave(
    attemptId: number,
    settle: (action: GraphAutosaveAction) => void,
  ): void {
    const attemptedFingerprint = inputRef.current.fingerprint;
    void attemptSave(saveRef.current).then((outcome) => {
      settle({
        type: "saveSettled",
        attemptId,
        outcome,
        attemptedFingerprint,
      });
    });
  }, []);

  const dispatch = React.useCallback(
    function dispatch(action: GraphAutosaveAction): void {
      if (!mountedRef.current) return;
      const { state, effects } = runEffectReducer(
        graphAutosaveReducer,
        stateRef.current,
        action,
      );
      stateRef.current = state;
      const nextStatus = autosaveStatus(state);
      if (nextStatus !== statusRef.current) {
        statusRef.current = nextStatus;
        setStatus(nextStatus);
      }
      const nextCanSave = canManualSave(state);
      if (nextCanSave !== canSaveNowRef.current) {
        canSaveNowRef.current = nextCanSave;
        setCanSaveNow(nextCanSave);
      }
      for (const effect of effects) {
        switch (effect.type) {
          case "cancelTimer":
            window.clearTimeout(timerRef.current);
            break;
          case "startTimer":
            timerRef.current = window.setTimeout(
              () => dispatch({ type: "timerFired", timerId: effect.timerId }),
              delayRef.current ?? effect.delayMs,
            );
            break;
          case "save":
            // A hold is released from effects and event handlers that are still
            // committing: a dropped card or a field's words are not in `save`
            // until the next commit.
            if (action.type === "sync") setReleasedSave(effect.attemptId);
            else runSave(effect.attemptId, dispatch);
            break;
        }
      }
    },
    [runSave],
  );

  const sync = React.useCallback(() => {
    const input = inputRef.current;
    const allHolds = new Set([...input.holds, ...heldIdsRef.current.keys()]);
    dispatch({ type: "sync", input: { ...input, holds: allHolds } });
  }, [dispatch]);

  React.useLayoutEffect(() => {
    saveRef.current = save;
    delayRef.current = delayMs;
  }, [delayMs, save]);

  React.useLayoutEffect(() => {
    mountedRef.current = true;
    // Strict Mode runs the cleanup and then this again on the same instance:
    // restart the delay the cleanup stopped.
    const { phase } = stateRef.current;
    if (phase.kind === "counting") {
      timerRef.current = window.setTimeout(
        () => dispatch({ type: "timerFired", timerId: phase.timerId }),
        delayRef.current ?? AUTOSAVE_DELAY_MS,
      );
    }
    sync();
    return () => {
      mountedRef.current = false;
      window.clearTimeout(timerRef.current);
    };
  }, [dispatch, sync]);

  React.useLayoutEffect(() => {
    inputRef.current = { scope, dirty, fingerprint, holds };
    sync();
  }, [dirty, fingerprint, holds, scope, sync]);

  React.useEffect(() => {
    const { phase } = stateRef.current;
    // Another draft may have taken over since the hold was released.
    if (phase.kind !== "saving" || phase.attemptId !== releasedSave) return;
    runSave(releasedSave, dispatch);
  }, [dispatch, releasedSave, runSave]);

  // Passive, so it runs after the commit that carries a just-blurred field.
  React.useEffect(() => {
    if (manualSaves === 0) return;
    dispatch({ type: "manualSave" });
  }, [dispatch, manualSaves]);

  const triggerManualSave = React.useCallback(() => {
    setManualSaves((count) => count + 1);
  }, []);
  const cancelPending = React.useCallback(() => {
    dispatch({ type: "cancelPending" });
  }, [dispatch]);
  const setHold = React.useCallback(
    (kind: AutosaveHold, id: string, active: boolean) => {
      const heldIds = heldIdsRef.current;
      const ids = heldIds.get(kind);
      if (active) {
        if (ids) {
          ids.add(id);
          return;
        }
        heldIds.set(kind, new Set([id]));
      } else {
        if (!ids?.delete(id) || ids.size > 0) return;
        heldIds.delete(kind);
      }
      sync();
    },
    [sync],
  );

  return {
    status,
    canManualSave: canSaveNow,
    triggerManualSave,
    cancelPending,
    setHold,
  };
}
