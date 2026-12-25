import { describe, expect, it } from "vitest";

import { runEffectReducer, runEffectSequence } from "@/lib/state";

import {
  AUTOSAVE_DELAY_MS,
  autosaveStatus,
  canManualSave,
  graphAutosaveReducer,
  initialGraphAutosaveState,
  type AutosaveHold,
  type AutosaveInput,
  type GraphAutosaveAction,
  type GraphAutosaveState,
  type SaveOutcome,
} from "./graph-autosave-reducer";

const ALL_HOLDS: readonly AutosaveHold[] = [
  "run",
  "persistence",
  "unavailable",
  "gesture",
  "textDraft",
  "upload",
  "leavePrompt",
];

function input(
  fingerprint: string,
  holds: readonly AutosaveHold[] = [],
  overrides: Partial<AutosaveInput> = {},
): AutosaveInput {
  return {
    scope: "draft:0",
    dirty: true,
    fingerprint,
    holds: new Set(holds),
    ...overrides,
  };
}

function sync(
  fingerprint: string,
  holds: readonly AutosaveHold[] = [],
  overrides: Partial<AutosaveInput> = {},
): GraphAutosaveAction {
  return { type: "sync", input: input(fingerprint, holds, overrides) };
}

function after(
  actions: readonly GraphAutosaveAction[],
  from: GraphAutosaveState = initialGraphAutosaveState(),
): GraphAutosaveState {
  return runEffectSequence(graphAutosaveReducer, from, actions).state;
}

function step(state: GraphAutosaveState, action: GraphAutosaveAction) {
  return runEffectReducer(graphAutosaveReducer, state, action);
}

function timerId(state: GraphAutosaveState): number {
  if (state.phase.kind !== "counting") throw new Error("Not counting down");
  return state.phase.timerId;
}

function attemptId(state: GraphAutosaveState): number {
  if (state.phase.kind !== "saving") throw new Error("Not saving");
  return state.phase.attemptId;
}

function fire(state: GraphAutosaveState): GraphAutosaveState {
  return step(state, { type: "timerFired", timerId: timerId(state) }).state;
}

function settled(
  state: GraphAutosaveState,
  outcome: SaveOutcome,
  attemptedFingerprint?: string,
): GraphAutosaveAction {
  return {
    type: "saveSettled",
    attemptId: attemptId(state),
    outcome,
    attemptedFingerprint,
  };
}

/** A draft whose one save of "a" the server rejected. */
function failedState(): GraphAutosaveState {
  const saving = fire(after([sync("a")]));
  return after([settled(saving, "failed")], saving);
}

describe("graph autosave countdown", () => {
  it("saves one delay after an edit", () => {
    const edited = step(initialGraphAutosaveState(), sync("a"));
    const fired = step(edited.state, {
      type: "timerFired",
      timerId: timerId(edited.state),
    });

    expect(edited.effects).toEqual([
      { type: "startTimer", timerId: 1, delayMs: AUTOSAVE_DELAY_MS },
    ]);
    expect(fired.effects).toEqual([{ type: "save", attemptId: 2 }]);
    expect(autosaveStatus(fired.state)).toBe("saving");
  });

  it("stays still while the draft is clean", () => {
    const transition = step(
      initialGraphAutosaveState(),
      sync("a", [], { dirty: false }),
    );

    expect(transition.effects).toEqual([]);
    expect(transition.state.phase).toEqual({ kind: "idle" });
  });

  it("restarts the delay for each new edit", () => {
    const counting = after([sync("a")]);

    const edited = step(counting, sync("b"));

    expect(edited.effects).toEqual([
      { type: "cancelTimer" },
      { type: "startTimer", timerId: 2, delayMs: AUTOSAVE_DELAY_MS },
    ]);
    expect(edited.state.phase).toMatchObject({ fingerprint: "b" });
  });

  it("keeps the running delay when nothing changed", () => {
    const counting = after([sync("a")]);

    const synced = step(counting, sync("a"));

    expect(synced.effects).toEqual([]);
    expect(synced.state.phase).toEqual(counting.phase);
  });

  it("stops when the draft becomes clean", () => {
    const counting = after([sync("a")]);

    const cleaned = step(counting, sync("a", [], { dirty: false }));

    expect(cleaned.effects).toEqual([{ type: "cancelTimer" }]);
    expect(cleaned.state.phase).toEqual({ kind: "idle" });
  });

  it.each(ALL_HOLDS)(
    "stops for the %s hold and counts the full delay after it",
    (hold) => {
      const counting = after([sync("a")]);

      const held = step(counting, sync("a", [hold]));
      const released = step(held.state, sync("a"));

      expect(held.effects).toEqual([{ type: "cancelTimer" }]);
      expect(held.state.phase).toEqual({ kind: "idle" });
      expect(released.effects).toEqual([
        { type: "startTimer", timerId: 2, delayMs: AUTOSAVE_DELAY_MS },
      ]);
    },
  );

  it("waits for every hold to clear", () => {
    const held = after([sync("a", ["gesture", "upload"])]);

    const oneLeft = step(held, sync("a", ["upload"]));
    const released = step(oneLeft.state, sync("a"));

    expect(oneLeft.effects).toEqual([]);
    expect(released.effects).toMatchObject([{ type: "startTimer" }]);
  });

  it("ignores a timer that was replaced", () => {
    const first = after([sync("a")]);
    const second = after([sync("b")], first);

    const transition = step(second, {
      type: "timerFired",
      timerId: timerId(first),
    });

    expect(transition.effects).toEqual([]);
    expect(transition.state).toBe(second);
  });
});

describe("graph autosave settlement", () => {
  it("does not start a second save while one is in flight", () => {
    const saving = fire(after([sync("a")]));

    const edited = step(saving, sync("b"));

    expect(edited.effects).toEqual([]);
    expect(edited.state.phase).toEqual(saving.phase);
  });

  it.each(["saved", "failed", "skipped"] as const)(
    "counts down for an edit made during a save that %s",
    (outcome) => {
      const saving = fire(after([sync("a")]));
      const edited = after([sync("b")], saving);

      const transition = step(edited, settled(saving, outcome));

      expect(transition.effects).toMatchObject([{ type: "startTimer" }]);
      expect(transition.state.phase).toMatchObject({ fingerprint: "b" });
    },
  );

  it("needs no follow-up when the save called already held the newer edit", () => {
    const saving = fire(after([sync("a")]));
    const edited = after([sync("b")], saving);

    const transition = step(edited, settled(saving, "saved", "b"));

    expect(transition.effects).toEqual([]);
    expect(transition.state.phase).toEqual({ kind: "idle" });
  });

  it("leaves a follow-up held until the hold clears", () => {
    const saving = fire(after([sync("a")]));
    const edited = after([sync("b", ["gesture"])], saving);

    const done = step(edited, settled(saving, "saved"));
    const released = step(done.state, sync("b"));

    expect(done.effects).toEqual([]);
    expect(released.effects).toMatchObject([{ type: "startTimer" }]);
  });

  it("ignores the result of an attempt it is not waiting for", () => {
    const saving = fire(after([sync("a")]));

    const transition = step(saving, {
      type: "saveSettled",
      attemptId: attemptId(saving) - 1,
      outcome: "saved",
    });

    expect(transition.state).toBe(saving);
  });

  it("does not resubmit a rejected draft when holds come and go", () => {
    const failed = failedState();

    const held = step(failed, sync("a", ["gesture"]));
    const released = step(held.state, sync("a"));

    expect(autosaveStatus(released.state)).toBe("failed");
    expect([...held.effects, ...released.effects]).toEqual([]);
  });

  it("counts down again after a rejected draft is edited", () => {
    const failed = failedState();

    const edited = step(failed, sync("b"));

    expect(edited.effects).toMatchObject([{ type: "startTimer" }]);
  });

  it("counts an edit made under a hold once the hold clears", () => {
    const failed = failedState();

    const held = step(failed, sync("b", ["textDraft"]));
    const released = step(held.state, sync("b"));

    expect(autosaveStatus(held.state)).toBe("idle");
    expect(released.effects).toMatchObject([{ type: "startTimer" }]);
  });

  it("does not loop on a skipped save", () => {
    const saving = fire(after([sync("a")]));

    const skipped = step(saving, settled(saving, "skipped"));
    const synced = step(skipped.state, sync("a"));
    const edited = step(synced.state, sync("b"));

    expect([...skipped.effects, ...synced.effects]).toEqual([]);
    expect(edited.effects).toMatchObject([{ type: "startTimer" }]);
  });
});

describe("graph autosave by hand", () => {
  it.each([
    ["before the delay has run out", after([sync("a")])],
    ["after a rejected save", failedState()],
  ])("saves at once %s", (_case, state) => {
    const transition = step(state, { type: "manualSave" });

    expect(transition.effects).toContainEqual(
      expect.objectContaining({ type: "save" }),
    );
    expect(autosaveStatus(transition.state)).toBe("saving");
  });

  it("waits for an editor that is still open after its blur", () => {
    const editing = after([sync("a", ["textDraft"])]);

    const asked = step(editing, { type: "manualSave" });
    const committed = step(asked.state, sync("b"));

    expect(asked.effects).toEqual([]);
    expect(committed.effects).toMatchObject([{ type: "save" }]);
  });

  it("stops the running delay so only one save happens", () => {
    const counting = after([sync("a")]);

    const manual = step(counting, { type: "manualSave" });
    const late = step(manual.state, {
      type: "timerFired",
      timerId: timerId(counting),
    });

    expect(manual.effects).toMatchObject([
      { type: "cancelTimer" },
      { type: "save" },
    ]);
    expect(late.effects).toEqual([]);
  });

  it.each(["run", "persistence", "unavailable", "leavePrompt"] as const)(
    "is refused under the %s hold, then and afterwards",
    (hold) => {
      const held = after([sync("a", [hold])]);

      const asked = step(held, { type: "manualSave" });
      const released = step(asked.state, sync("a"));

      expect(asked.effects).toEqual([]);
      expect(released.effects).toMatchObject([{ type: "startTimer" }]);
    },
  );

  it.each([
    ["a clean draft", after([sync("a", [], { dirty: false })])],
    ["a save in flight", fire(after([sync("a")]))],
  ])("does nothing for %s", (_case, state) => {
    const transition = step(state, { type: "manualSave" });

    expect(transition.state).toBe(state);
    expect(transition.effects).toEqual([]);
  });
});

describe("a save by hand that has to wait", () => {
  /** Asked for while `hold` was busy. */
  function queued(hold: AutosaveHold): GraphAutosaveState {
    return after([sync("a", [hold]), { type: "manualSave" }]);
  }

  it.each(["gesture", "upload"] as const)(
    "saves as soon as the %s ends, without the delay",
    (hold) => {
      const waiting = queued(hold);

      const released = step(waiting, sync("b"));

      expect(autosaveStatus(waiting)).toBe("idle");
      expect(released.effects).toMatchObject([{ type: "save" }]);
      expect(released.state.phase).toMatchObject({ fingerprint: "b" });
      expect(released.state.queuedManualSave).toBe(false);
    },
  );

  it("waits for both a gesture and an upload, counting nothing down", () => {
    const waiting = after([
      sync("a", ["gesture", "upload"]),
      { type: "manualSave" },
    ]);

    const oneLeft = step(waiting, sync("b", ["upload"]));
    const released = step(oneLeft.state, sync("b"));

    expect(oneLeft.effects).toEqual([]);
    expect(released.effects).toMatchObject([{ type: "save" }]);
  });

  it("also waits for a field opened since it was asked", () => {
    const waiting = queued("upload");

    const typing = step(waiting, sync("a", ["textDraft"]));
    const left = step(typing.state, sync("a"));

    expect(typing.effects).toEqual([]);
    expect(left.effects).toMatchObject([{ type: "save" }]);
  });

  it("retries a rejected draft once the gesture ends", () => {
    const held = after([sync("a", ["gesture"])], failedState());

    const asked = step(held, { type: "manualSave" });
    const released = step(asked.state, sync("a"));

    expect(autosaveStatus(asked.state)).toBe("idle");
    expect(released.effects).toMatchObject([{ type: "save" }]);
  });

  it.each([
    ["a run starts", sync("a", ["gesture", "run"])],
    ["an operation starts", sync("a", ["gesture", "persistence"])],
    ["saving becomes unavailable", sync("a", ["gesture", "unavailable"])],
    ["the leave prompt opens", sync("a", ["gesture", "leavePrompt"])],
    ["another draft takes over", sync("a", ["gesture"], { scope: "draft:1" })],
    ["the draft becomes clean", sync("a", ["gesture"], { dirty: false })],
    ["pending saves are cancelled", { type: "cancelPending" }],
  ] as const)("is dropped when %s", (_case, action) => {
    const waiting = queued("gesture");

    const dropped = step(waiting, action);
    const released = step(dropped.state, sync("a"));

    expect(dropped.state.queuedManualSave).toBe(false);
    expect(released.effects.map((effect) => effect.type)).not.toContain("save");
  });
});

describe("canManualSave", () => {
  it.each(["gesture", "upload", "textDraft"] as const)(
    "stays true under the %s hold",
    (hold) => {
      const state = after([sync("a", [hold])]);

      const answer = canManualSave(state);

      expect(answer).toBe(true);
    },
  );

  it.each(["run", "persistence", "unavailable", "leavePrompt"] as const)(
    "is false under the %s hold",
    (hold) => {
      const state = after([sync("a", [hold])]);

      const answer = canManualSave(state);

      expect(answer).toBe(false);
    },
  );

  it.each([
    ["a clean draft", after([sync("a", [], { dirty: false })])],
    ["a save in flight", fire(after([sync("a")]))],
  ])("is false for %s", (_case, state) => {
    const answer = canManualSave(state);

    expect(answer).toBe(false);
  });
});

describe("graph autosave cancellation and scope", () => {
  it("stays cancelled until the next edit", () => {
    const counting = after([sync("a")]);

    const cancelled = step(counting, { type: "cancelPending" });
    const synced = step(cancelled.state, sync("a"));
    const edited = step(synced.state, sync("b"));

    expect(cancelled.effects).toEqual([{ type: "cancelTimer" }]);
    expect(synced.effects).toEqual([]);
    expect(edited.effects).toMatchObject([{ type: "startTimer" }]);
  });

  it("still saves a cancelled draft by hand", () => {
    const cancelled = after([sync("a"), { type: "cancelPending" }]);

    const transition = step(cancelled, { type: "manualSave" });

    expect(transition.effects).toMatchObject([{ type: "save" }]);
  });

  it.each([
    ["a counting", after([sync("a")])],
    ["a failed", failedState()],
    ["a cancelled", after([sync("a"), { type: "cancelPending" }])],
  ])("starts afresh for another draft after %s one", (_case, state) => {
    const transition = step(state, sync("a", [], { scope: "draft:1" }));

    expect(transition.effects.at(-1)).toMatchObject({ type: "startTimer" });
    expect(transition.state.nextId).toBeGreaterThan(state.nextId);
  });

  it("drops the result of a save another draft started", () => {
    const saving = fire(after([sync("a")]));
    const elsewhere = after([sync("a", [], { scope: "draft:1" })], saving);

    const transition = step(elsewhere, settled(saving, "failed"));

    expect(transition.state).toBe(elsewhere);
  });
});
