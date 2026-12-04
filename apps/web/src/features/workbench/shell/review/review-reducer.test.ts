import { describe, expect, it } from "vitest";

import {
  initialReviewState,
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
    expect(run(editing, { type: "next" }).state.index).toBe(0);
    const cancelled = run(editing, { type: "close" });
    expect(cancelled.state.phase.kind).toBe("reading");
    expect(cancelled.effects).toEqual([]);
    expect(run(cancelled.state, { type: "close" }).effects).toEqual([
      { kind: "close" },
    ]);
  });
});
