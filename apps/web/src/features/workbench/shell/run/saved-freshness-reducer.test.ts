import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
  type EffectReducer,
} from "@/lib/state/effect-reducer";

import type { RunInstanceFacts } from "./run-button-model";
import {
  INITIAL_SAVED_FRESHNESS_STATE,
  savedFreshnessReducer,
  type SavedFreshnessAction,
  type SavedFreshnessState,
} from "./saved-freshness-reducer";

const reducer: EffectReducer<SavedFreshnessState, SavedFreshnessAction, never> =
  savedFreshnessReducer;

function facts(state: RunInstanceFacts["state"]): RunInstanceFacts {
  return { state, lastResultFingerprint: "r" };
}

function saved(
  graphId: string | null,
  entries: readonly (readonly [string, "decisions" | "corrections"])[],
): SavedFreshnessState {
  return { graphId, saved: new Map(entries) };
}

function step(
  state: SavedFreshnessState,
  ...actions: SavedFreshnessAction[]
): { state: SavedFreshnessState; effects: readonly never[] } {
  return runEffectSequence(reducer, state, actions);
}

describe("savedFreshnessReducer", () => {
  it("conforms to the framework-free EffectReducer contract with never effects", () => {
    const { state, effects } = runEffectReducer(
      reducer,
      INITIAL_SAVED_FRESHNESS_STATE,
      { kind: "graphChanged", graphId: "g1" },
    );
    expect(state).toEqual({ graphId: "g1", saved: new Map() });
    expect(effects).toEqual([]);
  });

  it("records a save against the open graph", () => {
    const { state } = step(saved("g1", []), {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "decisions",
      nodeIds: ["a", "b"],
    });
    expect(state.graphId).toBe("g1");
    expect([...state.saved]).toEqual([
      ["a", "decisions"],
      ["b", "decisions"],
    ]);
  });

  it("adopts the graph id when state has none", () => {
    const { state } = step(INITIAL_SAVED_FRESHNESS_STATE, {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "corrections",
      nodeIds: ["a"],
    });
    expect(state).toEqual({
      graphId: "g1",
      saved: new Map([["a", "corrections"]]),
    });
  });

  it("the latest save wins: decisions overwrite corrections and vice versa", () => {
    const withCorrections = saved("g1", [["a", "corrections"]]);
    const overwritten = step(withCorrections, {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "decisions",
      nodeIds: ["a"],
    }).state;
    expect(overwritten.saved.get("a")).toBe("decisions");

    const backAgain = step(overwritten, {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "corrections",
      nodeIds: ["a"],
    }).state;
    expect(backAgain.saved.get("a")).toBe("corrections");
  });

  it("prunes steps that are being recomputed and keeps the rest", () => {
    const start = saved("g1", [
      ["running", "decisions"],
      ["queued", "decisions"],
      ["cancelling", "corrections"],
      ["stale", "decisions"],
      ["failed", "corrections"],
      ["fresh", "decisions"],
    ]);
    const { state } = step(start, {
      kind: "executionChanged",
      states: {
        running: facts("running"),
        queued: facts("queued"),
        cancelling: facts("cancelling"),
        stale: facts("stale"),
        failed: facts("failed"),
        fresh: facts("fresh"),
      },
    });
    expect([...state.saved.keys()].sort()).toEqual([
      "failed",
      "fresh",
      "stale",
    ]);
    // The graph scope survives pruning.
    expect(state.graphId).toBe("g1");
  });

  it("keeps saved steps whose instance facts have not arrived", () => {
    const start = saved("g1", [["a", "decisions"]]);
    const { state } = step(start, { kind: "executionChanged", states: {} });
    expect(state).toBe(start);
  });

  it("switching graphs clears the saved map and re-scopes", () => {
    const start = saved("g1", [["a", "decisions"]]);
    const { state } = step(start, { kind: "graphChanged", graphId: "g2" });
    expect(state).toEqual({ graphId: "g2", saved: new Map() });
  });

  it("ignores a late saveConfirmed for a graph the person left", () => {
    const onG2 = step(saved("g1", [["a", "decisions"]]), {
      kind: "graphChanged",
      graphId: "g2",
    }).state;
    const { state } = step(onG2, {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "decisions",
      nodeIds: ["a"],
    });
    expect(state).toBe(onG2);
    expect(state.saved.size).toBe(0);
  });

  it("drops a save naming no steps", () => {
    const start = saved("g1", [["a", "decisions"]]);
    const { state } = step(start, {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "corrections",
      nodeIds: [],
    });
    expect(state).toBe(start);
  });

  it("is referentially stable on every no-op", () => {
    const start = saved("g1", [["a", "decisions"]]);
    const noop = step(
      start,
      { kind: "graphChanged", graphId: "g1" },
      { kind: "executionChanged", states: { a: facts("stale") } },
    );
    expect(noop.state).toBe(start);
  });
});
