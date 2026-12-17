"use client";

import * as React from "react";

import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import type { RunInstanceFacts } from "./run-button-model";
import type { SavedCause } from "./run-freshness-model";
import {
  createSavedFreshnessState,
  savedFreshnessReducer,
} from "./saved-freshness-reducer";

export interface UseSavedFreshnessInput {
  readonly graphId: string | null;
  readonly states: Readonly<Record<string, RunInstanceFacts>>;
}

export interface SavedFreshnessController {
  readonly saved: ReadonlyMap<string, SavedCause>;
  readonly recordSaved: (
    graphId: string | null,
    cause: SavedCause,
    nodeIds: readonly string[],
  ) => void;
}

const NOOP_EFFECT = (): void => {};

/**
 * Graph-scoped saved-freshness tracker (`#454`) backed by
 * `savedFreshnessReducer`. Clears staleness when switching Graphs and prunes
 * entries once the engine begins recomputing them.
 */
export function useSavedFreshness({
  graphId,
  states,
}: UseSavedFreshnessInput): SavedFreshnessController {
  const statesRef = React.useRef(states);
  React.useLayoutEffect(() => {
    statesRef.current = states;
  });

  const [state, dispatch] = useEffectReducer(
    savedFreshnessReducer,
    () => createSavedFreshnessState(graphId),
    NOOP_EFFECT,
  );

  React.useLayoutEffect(() => {
    dispatch({ kind: "graphChanged", graphId });
  }, [dispatch, graphId]);

  React.useLayoutEffect(() => {
    dispatch({ kind: "executionChanged", states });
  }, [dispatch, states]);

  const recordSaved = React.useCallback(
    (
      savedGraphId: string | null,
      cause: SavedCause,
      nodeIds: readonly string[],
    ) => {
      dispatch({
        kind: "saveConfirmed",
        graphId: savedGraphId,
        cause,
        nodeIds,
        states: statesRef.current,
      });
    },
    [dispatch],
  );

  return { saved: state.saved, recordSaved };
}
