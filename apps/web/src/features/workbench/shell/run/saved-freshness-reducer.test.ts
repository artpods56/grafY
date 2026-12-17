import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
  type EffectReducer,
} from "@/lib/state/effect-reducer";

import type { RunInstanceFacts } from "./run-button-model";
import {
  createSavedFreshnessState,
  INITIAL_SAVED_FRESHNESS_STATE,
  savedFreshnessReducer,
  type SavedFreshnessAction,
  type SavedFreshnessState,
} from "./saved-freshness-reducer";

const reducer: EffectReducer<SavedFreshnessState, SavedFreshnessAction, never> =
  savedFreshnessReducer;

function facts(
  state: RunInstanceFacts["state"],
  lastResultFingerprint: string | null = "r",
): RunInstanceFacts {
  return { state, lastResultFingerprint };
}

function saved(
  graphId: string | null,
  entries: readonly (readonly [string, "decisions" | "corrections"])[],
): SavedFreshnessState {
  return {
    graphId,
    saved: new Map(entries),
    entries: new Map(
      entries.map(([id, cause]) => [
        id,
        { cause, seenStale: false, baselineFingerprint: null },
      ]),
    ),
  };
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
    expect(state).toEqual(createSavedFreshnessState("g1"));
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

  it("drops late saves for a named graph when the active graphId is null", () => {
    const { state } = step(INITIAL_SAVED_FRESHNESS_STATE, {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "corrections",
      nodeIds: ["a"],
    });
    expect(state).toBe(INITIAL_SAVED_FRESHNESS_STATE);
    expect(state.saved.size).toBe(0);
  });

  it("accepts a draft save when both active and confirmed graphId are null", () => {
    const { state } = step(INITIAL_SAVED_FRESHNESS_STATE, {
      kind: "saveConfirmed",
      graphId: null,
      cause: "decisions",
      nodeIds: ["a"],
    });
    expect(state.graphId).toBeNull();
    expect(state.saved.get("a")).toBe("decisions");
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

  it("retires a saved cause when a step moves directly from stale to fresh (reconnect/batch)", () => {
    const { state: afterSave } = step(createSavedFreshnessState("g1"), {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "decisions",
      nodeIds: ["a"],
      states: { a: facts("fresh", "fp-1") },
    });
    expect(afterSave.saved.get("a")).toBe("decisions");

    const { state: afterStale } = step(afterSave, {
      kind: "executionChanged",
      states: { a: facts("stale", "fp-1") },
    });
    expect(afterStale.saved.get("a")).toBe("decisions");

    // Reconnect / batched room update jumps directly from stale to fresh without
    // showing running/queued.
    const { state: afterFresh } = step(afterStale, {
      kind: "executionChanged",
      states: { a: facts("fresh", "fp-2") },
    });
    expect(afterFresh.saved.size).toBe(0);

    // A later unrelated stale transition must not inherit the old decisions cause.
    const { state: afterUnrelatedStale } = step(afterFresh, {
      kind: "executionChanged",
      states: { a: facts("stale", "fp-2") },
    });
    expect(afterUnrelatedStale.saved.size).toBe(0);
  });

  it("retires a saved cause when a fresh step recomputes directly to a new fingerprint", () => {
    const { state: afterSave } = step(createSavedFreshnessState("g1"), {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "decisions",
      nodeIds: ["a"],
      states: { a: facts("fresh", "fp-1") },
    });
    const { state: sameFp } = step(afterSave, {
      kind: "executionChanged",
      states: { a: facts("fresh", "fp-1") },
    });
    expect(sameFp).toBe(afterSave);

    const { state: newFp } = step(sameFp, {
      kind: "executionChanged",
      states: { a: facts("fresh", "fp-2") },
    });
    expect(newFp.saved.size).toBe(0);
  });

  it("keeps saved steps whose instance facts have not arrived", () => {
    const start = saved("g1", [["a", "decisions"]]);
    const { state } = step(start, { kind: "executionChanged", states: {} });
    expect(state).toBe(start);
  });

  it("switching graphs clears the saved map and re-scopes", () => {
    const start = saved("g1", [["a", "decisions"]]);
    const { state } = step(start, { kind: "graphChanged", graphId: "g2" });
    expect(state).toEqual(createSavedFreshnessState("g2"));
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
    const start = step(createSavedFreshnessState("g1"), {
      kind: "saveConfirmed",
      graphId: "g1",
      cause: "decisions",
      nodeIds: ["a"],
      states: { a: facts("stale") },
    }).state;
    const noop = step(
      start,
      { kind: "graphChanged", graphId: "g1" },
      { kind: "executionChanged", states: { a: facts("stale") } },
    );
    expect(noop.state).toBe(start);
  });
});
