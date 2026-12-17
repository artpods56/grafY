import type { ExecEffect } from "@/lib/state/effect-reducer";

import type { RunInstanceFacts } from "./run-button-model";
import {
  pruneSaved,
  recordSaved,
  type SavedCause,
} from "./run-freshness-model";

/**
 * Who owns "steps put out of date by what the person saved in this session"
 * (#454), as a pure reducer. `Workbench.tsx` held this in a
 * `useState<ReadonlyMap<string, SavedCause>>` with a render-time prune; the
 * graph the map belongs to was implied by which component happened to mount.
 * Here the graph id is part of the state: a late save for a graph the person
 * already left cannot poison the new graph's staleness, and switching graphs
 * clears the map in the same transition that switches the id.
 *
 * No effects: recording and pruning are all the state needs; readers derive the
 * freshness sentence from it through `runFreshness`.
 */

export interface SavedFreshnessState {
  readonly graphId: string | null;
  readonly saved: ReadonlyMap<string, SavedCause>;
}

export const INITIAL_SAVED_FRESHNESS_STATE: SavedFreshnessState = {
  graphId: null,
  saved: new Map(),
};

export type SavedFreshnessAction =
  /**
   * A save landed: these steps now read "from before your saved …" until the
   * engine recomputes them. A save carrying a graph the state does not belong
   * to is a late echo of an old session and is dropped.
   */
  | {
      readonly kind: "saveConfirmed";
      readonly graphId: string | null;
      readonly cause: SavedCause;
      readonly nodeIds: readonly string[];
    }
  /**
   * Instance states moved: a step that started running is being recomputed, so
   * it no longer reads as saved-stale.
   */
  | {
      readonly kind: "executionChanged";
      readonly states: Readonly<Record<string, RunInstanceFacts>>;
    }
  /** The open Graph changed: staleness never follows a person across graphs. */
  | { readonly kind: "graphChanged"; readonly graphId: string | null };

export function savedFreshnessReducer(
  state: SavedFreshnessState,
  action: SavedFreshnessAction,
  _exec: ExecEffect<never>,
): SavedFreshnessState {
  switch (action.kind) {
    case "saveConfirmed": {
      if (action.nodeIds.length === 0) return state;
      if (state.graphId !== null && action.graphId !== state.graphId) {
        return state;
      }
      const nextSaved = recordSaved(state.saved, action.nodeIds, action.cause);
      if (nextSaved === state.saved) return state;
      return {
        graphId: state.graphId === null ? action.graphId : state.graphId,
        saved: nextSaved,
      };
    }
    case "executionChanged": {
      const nextSaved = pruneSaved(state.saved, action.states);
      if (nextSaved === state.saved) return state;
      return { graphId: state.graphId, saved: nextSaved };
    }
    case "graphChanged": {
      if (action.graphId === state.graphId) return state;
      return { graphId: action.graphId, saved: new Map() };
    }
  }
}
