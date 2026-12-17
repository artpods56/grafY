import type { ExecEffect } from "@/lib/state/effect-reducer";

import type { RunInstanceFacts } from "./run-button-model";
import { type SavedCause } from "./run-freshness-model";

/**
 * Who owns "steps put out of date by what the person saved in this session"
 * (#454), as a pure reducer. `Workbench.tsx` held this in a
 * `useState<ReadonlyMap<string, SavedCause>>` with a render-time prune; the
 * graph the map belongs to was implied by which component happened to mount.
 * Here the graph id is part of the state: a late save for a graph the person
 * already left cannot poison the new graph's staleness, and switching graphs
 * clears the map in the same transition that switches the id.
 *
 * Each entry also tracks whether staleness has been observed and the baseline
 * result fingerprint at save time so a reconnect or batched room update that
 * jumps directly from `stale` to `fresh` (or recomputes to a new fingerprint)
 * retires the saved cause without pruning prematurely before the stale state
 * arrives.
 *
 * No effects: recording and pruning are all the state needs; readers derive the
 * freshness sentence from it through `runFreshness`.
 */

export interface SavedFreshnessEntry {
  readonly cause: SavedCause;
  readonly seenStale: boolean;
  readonly baselineFingerprint: string | null;
}

export interface SavedFreshnessState {
  readonly graphId: string | null;
  readonly saved: ReadonlyMap<string, SavedCause>;
  readonly entries?: ReadonlyMap<string, SavedFreshnessEntry>;
}

export const INITIAL_SAVED_FRESHNESS_STATE: SavedFreshnessState = {
  graphId: null,
  saved: new Map(),
  entries: new Map(),
};

export function createSavedFreshnessState(
  graphId: string | null,
): SavedFreshnessState {
  return {
    graphId,
    saved: new Map(),
    entries: new Map(),
  };
}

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
      readonly states?: Readonly<Record<string, RunInstanceFacts>>;
    }
  /**
   * Instance states moved: a step that started running or completed
   * recomputation back to `fresh` no longer reads as saved-stale.
   */
  | {
      readonly kind: "executionChanged";
      readonly states: Readonly<Record<string, RunInstanceFacts>>;
    }
  /** The open Graph changed: staleness never follows a person across graphs. */
  | { readonly kind: "graphChanged"; readonly graphId: string | null };

function entriesOf(
  state: SavedFreshnessState,
): ReadonlyMap<string, SavedFreshnessEntry> {
  if (state.entries) return state.entries;
  const derived = new Map<string, SavedFreshnessEntry>();
  for (const [id, cause] of state.saved) {
    derived.set(id, { cause, seenStale: false, baselineFingerprint: null });
  }
  return derived;
}

export function savedFreshnessReducer(
  state: SavedFreshnessState,
  action: SavedFreshnessAction,
  _exec: ExecEffect<never>,
): SavedFreshnessState {
  switch (action.kind) {
    case "saveConfirmed": {
      if (action.nodeIds.length === 0) return state;
      if (action.graphId !== state.graphId) {
        return state;
      }
      const prevEntries = entriesOf(state);
      const nextEntries = new Map(prevEntries);
      const nextSaved = new Map(state.saved);
      let changed = false;
      for (const id of action.nodeIds) {
        const facts = action.states?.[id];
        const nextEntry: SavedFreshnessEntry = {
          cause: action.cause,
          seenStale: facts?.state === "stale" || facts?.state === "failed",
          baselineFingerprint: facts?.lastResultFingerprint ?? null,
        };
        const prev = prevEntries.get(id);
        if (
          !prev ||
          prev.cause !== nextEntry.cause ||
          prev.seenStale !== nextEntry.seenStale ||
          prev.baselineFingerprint !== nextEntry.baselineFingerprint
        ) {
          changed = true;
        }
        nextEntries.set(id, nextEntry);
        nextSaved.set(id, action.cause);
      }
      if (!changed) return state;
      return {
        graphId: state.graphId,
        saved: nextSaved,
        entries: nextEntries,
      };
    }
    case "executionChanged": {
      if (state.saved.size === 0) return state;
      const prevEntries = entriesOf(state);
      const nextEntries = new Map<string, SavedFreshnessEntry>();
      const nextSaved = new Map<string, SavedCause>();
      let entriesChanged = false;
      let savedChanged = false;
      for (const [id, entry] of prevEntries) {
        const facts = action.states[id];
        if (!facts) {
          nextEntries.set(id, entry);
          nextSaved.set(id, entry.cause);
          continue;
        }
        const status = facts.state;
        if (
          status === "running" ||
          status === "queued" ||
          status === "cancelling"
        ) {
          entriesChanged = true;
          savedChanged = true;
          continue;
        }
        if (status === "stale" || status === "failed") {
          if (!entry.seenStale) {
            entriesChanged = true;
            nextEntries.set(id, { ...entry, seenStale: true });
          } else {
            nextEntries.set(id, entry);
          }
          nextSaved.set(id, entry.cause);
          continue;
        }
        if (status === "fresh") {
          const fingerprintChanged =
            entry.baselineFingerprint !== null &&
            facts.lastResultFingerprint !== null &&
            facts.lastResultFingerprint !== entry.baselineFingerprint;
          if (entry.seenStale || fingerprintChanged) {
            entriesChanged = true;
            savedChanged = true;
            continue;
          }
          if (
            entry.baselineFingerprint === null &&
            facts.lastResultFingerprint !== null
          ) {
            entriesChanged = true;
            nextEntries.set(id, {
              ...entry,
              baselineFingerprint: facts.lastResultFingerprint,
            });
          } else {
            nextEntries.set(id, entry);
          }
          nextSaved.set(id, entry.cause);
          continue;
        }
        nextEntries.set(id, entry);
        nextSaved.set(id, entry.cause);
      }
      if (!entriesChanged) return state;
      return {
        graphId: state.graphId,
        saved: savedChanged ? nextSaved : state.saved,
        entries: nextEntries,
      };
    }
    case "graphChanged": {
      if (action.graphId === state.graphId) return state;
      return createSavedFreshnessState(action.graphId);
    }
  }
}
