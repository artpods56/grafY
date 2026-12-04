import { describe, expect, it } from "vitest";

import {
  entryCount,
  filterCount,
  initialReviewState,
  itemIndexAt,
  reviewReducer,
  type ReviewAction,
  type ReviewEffect,
  type ReviewState,
} from "./review-reducer";

function run(state: ReviewState, ...actions: ReviewAction[]) {
  const effects: ReviewEffect[] = [];
  let next = state;
  for (const action of actions) {
    next = reviewReducer(next, action, (effect) => effects.push(effect));
  }
  return { state: next, effects };
}

const loaded = (count: number, failedCount = 0): ReviewAction => ({
  type: "loaded",
  count,
  failedCount,
});

describe("reviewReducer", () => {
  it("starts loading and reads once the output is loaded, prefetching around the page", () => {
    const { state, effects } = run(
      initialReviewState({ index: 4 }),
      loaded(200),
    );
    expect(state.phase.kind).toBe("reading");
    expect(state.index).toBe(4);
    expect(effects).toEqual([{ kind: "prefetch", indexes: [5, 3, 6, 2] }]);
  });

  it("lands a link past the end on the last entry and writes it back", () => {
    const { state, effects } = run(initialReviewState({ index: 9 }), loaded(5));
    expect(state.index).toBe(4);
    expect(effects[0]).toEqual({ kind: "setItem", index: 4 });
  });

  it("pages with next and prev inside the list and writes the item", () => {
    const start = run(initialReviewState(), loaded(3)).state;
    const forward = run(
      start,
      { type: "next" },
      { type: "next" },
      { type: "next" },
    );
    expect(forward.state.index).toBe(2);
    expect(
      forward.effects.filter((effect) => effect.kind === "setItem"),
    ).toEqual([
      { kind: "setItem", index: 1 },
      { kind: "setItem", index: 2 },
    ]);
    const back = run(forward.state, { type: "prev" });
    expect(back.state.index).toBe(1);
    expect(run(start, { type: "prev" }).effects).toEqual([]);
  });

  it("follows the route's item (Back, a typed page)", () => {
    const start = run(initialReviewState(), loaded(10)).state;
    expect(run(start, { type: "itemFromRoute", index: 7 }).state.index).toBe(7);
    expect(run(start, { type: "itemFromRoute", index: 70 }).state.index).toBe(
      9,
    );
  });

  it("walks the failed sources under Failed and falls back to All when none failed", () => {
    const start = run(initialReviewState({ index: 3 }), loaded(10, 2)).state;
    const failed = run(start, { type: "setFilter", filter: "failed" });
    expect(failed.state).toMatchObject({ filter: "failed", index: 0 });
    expect(failed.effects[0]).toEqual({ kind: "setItem", index: 0 });
    expect(
      run(failed.state, { type: "next" }, { type: "next" }).state.index,
    ).toBe(1);

    const none = run(
      initialReviewState({ filter: "failed" }),
      loaded(10, 0),
    ).state;
    expect(none.filter).toBe("all");

    // A failed step with no earlier output opens on its failed pages.
    expect(run(initialReviewState(), loaded(0, 3)).state.filter).toBe("failed");
  });

  it("shows an error, and Try again reloads", () => {
    const failed = run(initialReviewState(), {
      type: "loadFailed",
      message: null,
    });
    expect(failed.state.phase.kind).toBe("error");
    const retried = run(failed.state, { type: "retry" });
    expect(retried.state.phase.kind).toBe("loading");
    expect(retried.effects).toEqual([{ kind: "reload" }]);
  });

  it("Esc cancels an edit first, then closes", () => {
    const start = run(initialReviewState(), loaded(3)).state;
    const editing = run(start, { type: "edit" }).state;
    expect(editing.phase.kind).toBe("editing");
    // An unchanged editor simply pages on.
    expect(run(editing, { type: "next" }).state.index).toBe(1);
    const cancelled = run(editing, { type: "close" });
    expect(cancelled.state.phase.kind).toBe("reading");
    expect(cancelled.effects).toEqual([]);
    expect(run(cancelled.state, { type: "close" }).effects).toEqual([
      { kind: "close" },
    ]);
  });

  const subsets = (
    notChecked: number[],
    corrected: number[] = [],
    newReading: number[] = [],
  ) => ({ notChecked, corrected, newReading });

  it("walks the mark filters through their items and counts them", () => {
    const start = run(initialReviewState(), {
      type: "loaded",
      count: 5,
      failedCount: 0,
      subsets: subsets([1, 3, 4], [2]),
    }).state;
    const notChecked = run(start, {
      type: "setFilter",
      filter: "notChecked",
    }).state;
    expect(entryCount(notChecked)).toBe(3);
    expect(itemIndexAt(notChecked, 1)).toBe(3);
    expect(filterCount(start, "corrected")).toBe(1);
  });

  it("X marks the page and moves on; under Not checked the next slides in", () => {
    const start = run(initialReviewState(), {
      type: "loaded",
      count: 5,
      failedCount: 0,
      subsets: subsets([0, 1, 2, 3, 4]),
    }).state;
    const all = run(start, { type: "check" });
    expect(all.effects[0]).toEqual({
      kind: "putCheck",
      item: 0,
      checked: true,
    });
    expect(all.state.index).toBe(1);

    const filtered = run(start, { type: "setFilter", filter: "notChecked" });
    const checked = run(filtered.state, { type: "check" });
    expect(checked.effects).toEqual([
      { kind: "putCheck", item: 0, checked: true },
    ]);
    expect(checked.state.index).toBe(0);
    expect(itemIndexAt(checked.state, 0)).toBe(1);
    expect(run(checked.state, { type: "uncheck" }).effects).toEqual([
      { kind: "putCheck", item: 1, checked: false },
    ]);
  });

  it("keeps the page on screen when the marks change", () => {
    const start = run(
      initialReviewState({ filter: "notChecked" }),
      {
        type: "loaded",
        count: 5,
        failedCount: 0,
        subsets: subsets([1, 3, 4]),
      },
      { type: "next" },
    ).state;
    expect(itemIndexAt(start, start.index)).toBe(3);
    const moved = run(start, { type: "marks", subsets: subsets([0, 1, 3]) });
    expect(moved.state.index).toBe(2);
    expect(moved.effects).toEqual([{ kind: "setItem", index: 2 }]);
  });

  it("asks once before adding the Corrections step, then saves and goes on", () => {
    const start = run(initialReviewState(), loaded(3)).state;
    const dirty = run(
      start,
      { type: "edit" },
      { type: "draftChanged", dirty: true },
      { type: "save", next: true, hasStep: false },
    );
    expect(dirty.state.phase.kind).toBe("confirmStep");
    expect(dirty.effects).toEqual([]);
    const cancelled = run(dirty.state, { type: "cancelConfirm" });
    expect(cancelled.state.phase).toMatchObject({
      kind: "editing",
      dirty: true,
    });

    const confirmed = run(dirty.state, { type: "confirmStep" });
    expect(confirmed.state.phase.kind).toBe("saving");
    expect(confirmed.effects).toEqual([
      { kind: "submitCorrection", item: 0, addStep: true },
    ]);
    const saved = run(confirmed.state, { type: "saved" });
    expect(saved.state.phase.kind).toBe("reading");
    expect(saved.state.index).toBe(1);
  });

  it("saves straight away once the step exists, and keeps the draft on failure", () => {
    const start = run(initialReviewState(), loaded(3)).state;
    const saving = run(
      start,
      { type: "edit" },
      { type: "draftChanged", dirty: true },
      { type: "save", hasStep: true },
    );
    expect(saving.effects).toEqual([
      { kind: "submitCorrection", item: 0, addStep: false },
    ]);
    const failed = run(saving.state, { type: "saveFailed", message: "No" });
    expect(failed.state.phase).toMatchObject({
      kind: "editing",
      dirty: true,
      error: "No",
    });
  });

  it("asks before leaving a changed page: save, discard or keep editing", () => {
    const start = run(initialReviewState(), loaded(3)).state;
    const dirty = run(
      start,
      { type: "edit" },
      { type: "draftChanged", dirty: true },
    ).state;
    const asked = run(dirty, { type: "next" });
    expect(asked.state.index).toBe(0);
    expect(asked.state.phase).toMatchObject({ ask: { kind: "next" } });
    expect(run(asked.state, { type: "keepEditing" }).state.phase).toMatchObject(
      { kind: "editing", ask: null },
    );
    const discarded = run(asked.state, { type: "discard" });
    expect(discarded.state.phase.kind).toBe("reading");
    expect(discarded.state.index).toBe(1);
    const saving = run(asked.state, { type: "save", hasStep: true });
    expect(saving.state.phase).toEqual({
      kind: "saving",
      then: { kind: "next" },
    });
  });

  it("raises a conflict over a changed draft, never replacing it", () => {
    const start = run(initialReviewState(), loaded(3)).state;
    const clean = run(start, { type: "edit" }).state;
    expect(run(clean, { type: "peerCorrected", name: "Anna" }).state).toBe(
      clean,
    );
    const dirty = run(clean, { type: "draftChanged", dirty: true }).state;
    const conflict = run(dirty, { type: "peerCorrected", name: "Anna" }).state;
    expect(conflict.phase).toEqual({ kind: "conflict", name: "Anna" });
    expect(run(conflict, { type: "keepMine" }).state.phase).toMatchObject({
      kind: "editing",
      dirty: true,
    });
    expect(run(conflict, { type: "useTheirs" }).state.phase.kind).toBe(
      "reading",
    );
  });
});
