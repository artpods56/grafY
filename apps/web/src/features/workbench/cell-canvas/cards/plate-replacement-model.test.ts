import { describe, expect, it } from "vitest";

import { runEffectSequence } from "@/lib/state/effect-reducer";

import {
  initialPlateReplacement,
  reducePlateReplacement,
  type PlateReplacementAction,
} from "./plate-replacement-model";

const landed = (
  id: string | null,
  previous: string,
  motion = true,
): PlateReplacementAction<string> => ({ type: "landed", id, previous, motion });

function run(
  start: string | null,
  actions: readonly PlateReplacementAction<string>[],
) {
  return runEffectSequence(
    reducePlateReplacement<string>,
    initialPlateReplacement<string>(start),
    actions,
  );
}

describe("plate replacement", () => {
  it("keeps the old content while the new artifact loads, then wipes the new one in", () => {
    const holding = run("a1", [landed("a2", "old plate")]);
    expect(holding.state).toEqual({
      phase: "loading",
      held: "old plate",
      heldId: "a1",
      pendingId: "a2",
      motion: true,
    });
    expect(holding.effects).toEqual([{ type: "load", id: "a2" }]);

    const revealing = run("a1", [
      landed("a2", "old plate"),
      { type: "loaded", id: "a2" },
    ]);
    expect(revealing.state).toEqual({
      phase: "revealing",
      outgoing: "old plate",
      shownId: "a2",
    });

    const settled = run("a1", [
      landed("a2", "old plate"),
      { type: "loaded", id: "a2" },
      { type: "revealed", id: "a2" },
    ]);
    expect(settled.state).toEqual({ phase: "settled", shownId: "a2" });
  });

  it("shows a first artifact, or an emptied card, without a reveal", () => {
    expect(run(null, [landed("a1", "empty plate")]).state).toEqual({
      phase: "settled",
      shownId: "a1",
    });
    expect(run("a1", [landed(null, "old plate")]).state).toEqual({
      phase: "settled",
      shownId: null,
    });
  });

  it("replaces the content without a wipe under reduced motion", () => {
    const { state, effects } = run("a1", [
      landed("a2", "old plate", false),
      { type: "loaded", id: "a2" },
    ]);
    expect(state).toEqual({ phase: "settled", shownId: "a2" });
    expect(effects).toEqual([{ type: "load", id: "a2" }]);
  });

  it("keeps holding the content on the plate when a newer artifact lands mid-load", () => {
    const { state } = run("a1", [
      landed("a2", "old plate"),
      landed("a3", "a2 never painted"),
      { type: "loaded", id: "a2" },
    ]);
    expect(state).toEqual({
      phase: "loading",
      held: "old plate",
      heldId: "a1",
      pendingId: "a3",
      motion: true,
    });
  });
});
