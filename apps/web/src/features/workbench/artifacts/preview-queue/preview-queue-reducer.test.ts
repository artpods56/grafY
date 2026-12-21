import { describe, expect, it } from "vitest";

import {
  initialPreviewQueue,
  previewProgress,
  reducePreviewQueue,
  type PreviewLane,
  type PreviewPriority,
  type PreviewQueueAction,
  type PreviewQueueEffect,
} from "./preview-queue-reducer";

function createQueue() {
  let state = initialPreviewQueue;
  const effects: PreviewQueueEffect[] = [];
  const holders = new Map<string, number>();
  const dispatch = (action: PreviewQueueAction) => {
    state = reducePreviewQueue(state, action, (effect) => effects.push(effect));
  };
  return {
    dispatch,
    hold(
      key: string,
      priority: PreviewPriority = "view",
      { lane = "light" as PreviewLane, holder = 1, ready = false } = {},
    ) {
      holders.set(key, holder);
      dispatch({
        type: "held",
        key,
        lane,
        holder,
        hold: {
          priority,
          countedCardId: priority === "near" ? null : `card-${key}-${holder}`,
        },
        ready,
      });
    },
    release: (key: string, holder = 1) =>
      dispatch({ type: "released", key, holder }),
    pump: () => dispatch({ type: "pumped" }),
    finish(key: string, outcome: "ready" | "failed" | "transient" = "ready") {
      const attempt = state.entries.get(key)!.attempt;
      dispatch({ type: "finished", key, attempt, outcome });
    },
    started: () =>
      effects.filter(({ type }) => type === "start").map(({ key }) => key),
    aborted: () =>
      effects.filter(({ type }) => type === "abort").map(({ key }) => key),
    phase: (key: string) => state.entries.get(key)?.phase,
    attempt: (key: string) => state.entries.get(key)!.attempt,
    progress: () => previewProgress(state),
  };
}

describe("preview queue", () => {
  it("loads five light previews at a time, in the order they came", () => {
    const queue = createQueue();
    for (const key of ["a", "b", "c", "d", "e", "f"]) queue.hold(key);

    queue.pump();
    expect(queue.started()).toEqual(["a", "b", "c", "d", "e"]);

    queue.finish("b");
    expect(queue.started()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("puts what is on screen before what is just outside it", () => {
    const queue = createQueue();
    queue.hold("near", "near");
    queue.hold("detail", "detail");
    queue.hold("view", "view");
    queue.hold("fresh", "fresh");

    queue.pump();

    expect(queue.started()).toEqual(["fresh", "view", "detail", "near"]);
  });

  it("hands the slots of cards that left the frame to the ones in it", () => {
    const queue = createQueue();
    for (const key of ["a", "b", "c", "e", "f"]) queue.hold(key);
    queue.pump();

    for (const key of ["a", "b", "c", "e", "f"]) queue.hold(key, "near");
    queue.hold("d");
    queue.pump();

    expect(queue.aborted()).toEqual(["a", "b", "c", "e", "f"]);
    expect(queue.started().slice(5)).toEqual(["d", "a", "b", "c", "e"]);
  });

  it("fills all six slots even with a backlog of maps and tables ahead of pictures", () => {
    const queue = createQueue();
    for (let i = 0; i < 12; i++)
      queue.hold(`map-${i}`, "view", { lane: "map" });
    for (let i = 0; i < 12; i++)
      queue.hold(`table-${i}`, "view", { lane: "heavy" });
    for (let i = 0; i < 16; i++) queue.hold(`image-${i}`);

    queue.pump();

    expect(queue.started()).toEqual([
      "map-0",
      "table-0",
      "table-1",
      "image-0",
      "image-1",
      "image-2",
    ]);
  });

  it.each(["light", "heavy"] as const)(
    "starts selected %s previews beyond both caps",
    (lane) => {
      const queue = createQueue();
      const keys = ["a", "b", "c", "d", "e", "f"];
      for (const key of keys) queue.hold(key, "view", { lane });
      for (const key of keys)
        queue.hold("other-" + key, "view", {
          lane: lane === "light" ? "heavy" : "light",
        });
      queue.pump();
      expect(queue.started()).toHaveLength(6);
      expect(queue.phase("f")).toBe("waiting");

      queue.hold("f", "user", { lane });
      queue.pump();

      expect(queue.started()).toHaveLength(7);
      expect(queue.phase("f")).toBe("loading");
    },
  );

  it("releases a stalled map before drawing the selected map", () => {
    const queue = createQueue();
    queue.hold("first", "view", { lane: "map" });
    queue.pump();
    queue.hold("selected", "user", { lane: "map" });
    queue.pump();
    expect(queue.started()).toEqual(["first"]);

    queue.dispatch({
      type: "stalled",
      key: "first",
      attempt: queue.attempt("first"),
    });

    expect(queue.aborted()).toEqual(["first"]);
    expect(queue.started()).toEqual(["first", "selected"]);
  });

  it("loads content two cards show once, and keeps it while one still does", () => {
    const queue = createQueue();
    queue.hold("a", "view", { holder: 1 });
    queue.hold("a", "view", { holder: 2 });
    queue.pump();

    queue.release("a", 1);
    queue.pump();

    expect(queue.started()).toEqual(["a"]);
    expect(queue.aborted()).toEqual([]);
  });

  it("cancels the loads of a Graph that closed and starts the next one's", () => {
    const queue = createQueue();
    for (const key of ["a", "b", "c", "d"]) queue.hold(key);
    queue.pump();

    for (const key of ["a", "b", "c", "d"]) queue.release(key);
    queue.hold("next");
    queue.pump();

    expect(queue.aborted()).toEqual(["a", "b", "c", "d"]);
    expect(queue.started()).toEqual(["a", "b", "c", "d", "next"]);
    expect(queue.phase("d")).toBeUndefined();
  });

  it("keeps a running load when a card only changes its priority", () => {
    const queue = createQueue();
    queue.hold("a", "near");
    queue.pump();

    queue.release("a");
    queue.hold("a", "view");
    queue.pump();

    expect(queue.started()).toEqual(["a"]);
    expect(queue.aborted()).toEqual([]);
  });

  it("frees the slot of a failed preview", () => {
    const queue = createQueue();
    for (const key of ["a", "b", "c", "d", "e", "f"]) queue.hold(key);
    queue.pump();

    queue.finish("a", "failed");

    expect(queue.phase("a")).toBe("failed");
    expect(queue.phase("f")).toBe("loading");
  });

  it("retries a transient failure once by itself, then on request", () => {
    const queue = createQueue();
    queue.hold("a");
    queue.pump();

    queue.finish("a", "transient");
    expect(queue.phase("a")).toBe("loading");

    queue.finish("a", "transient");
    expect(queue.phase("a")).toBe("failed");

    queue.dispatch({ type: "retried", key: null });
    expect(queue.phase("a")).toBe("loading");
  });

  it("gives a stalled load's slot away and still takes its answer", () => {
    const queue = createQueue();
    for (const key of ["a", "b", "c", "d", "e", "f"]) queue.hold(key);
    queue.pump();

    queue.dispatch({ type: "stalled", key: "a", attempt: queue.attempt("a") });
    expect(queue.phase("f")).toBe("loading");

    queue.finish("a");
    expect(queue.phase("a")).toBe("ready");
  });

  it("ignores the answer of an attempt that was cancelled", () => {
    const queue = createQueue();
    queue.hold("a");
    queue.pump();
    const old = queue.attempt("a");
    queue.release("a");
    queue.pump();
    queue.hold("a");
    queue.pump();

    queue.dispatch({
      type: "finished",
      key: "a",
      attempt: old,
      outcome: "failed",
    });

    expect(queue.phase("a")).toBe("loading");
  });

  it("draws one map at a time and none while the camera moves", () => {
    const queue = createQueue();
    queue.dispatch({ type: "camera", moving: true });
    queue.hold("m1", "view", { lane: "map" });
    queue.hold("m2", "view", { lane: "map" });
    queue.hold("picture");
    queue.pump();
    expect(queue.started()).toEqual(["picture"]);

    queue.dispatch({ type: "camera", moving: false });
    expect(queue.started()).toEqual(["picture", "m1"]);

    queue.finish("m1");
    expect(queue.started()).toEqual(["picture", "m1", "m2"]);
  });

  it("does not start what a pan only passes by", () => {
    const queue = createQueue();
    queue.dispatch({ type: "camera", moving: true });
    queue.hold("near", "near");
    queue.pump();
    expect(queue.started()).toEqual([]);

    queue.dispatch({ type: "camera", moving: false });
    expect(queue.started()).toEqual(["near"]);
  });

  it("counts cards on screen, a failed one as settled", () => {
    const queue = createQueue();
    for (const key of ["a", "b", "c", "d"]) queue.hold(key);
    queue.hold("near", "near");
    queue.pump();

    queue.finish("a");
    queue.finish("b", "failed");

    expect(queue.progress()).toEqual({ total: 4, settled: 2, failed: 1 });
  });
});
