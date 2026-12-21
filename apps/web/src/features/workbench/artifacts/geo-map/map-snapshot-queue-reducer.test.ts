import { describe, expect, it } from "vitest";

import {
  initialMapSnapshotQueue,
  reduceMapSnapshotQueue,
  type MapFrameRequest,
  type MapSnapshotQueueAction,
  type MapSnapshotQueueEffect,
  type MapSnapshotQueueState,
} from "./map-snapshot-queue-reducer";

function request(
  artifactId: string,
  overrides: Partial<MapFrameRequest> = {},
): MapFrameRequest {
  return {
    artifactId,
    workspaceId: "ws",
    width: 392,
    height: 276,
    fresh: false,
    ...overrides,
  };
}

function run(
  actions: readonly MapSnapshotQueueAction[],
  state: MapSnapshotQueueState = initialMapSnapshotQueue,
) {
  const effects: MapSnapshotQueueEffect[] = [];
  let next = state;
  for (const action of actions) {
    next = reduceMapSnapshotQueue(next, action, (effect) =>
      effects.push(effect),
    );
  }
  return {
    state: next,
    effects,
    rendered: effects
      .filter((e) => e.type === "render")
      .map((e) => e.request.artifactId),
  };
}

const wanted = (id: string, overrides?: Partial<MapFrameRequest>) =>
  ({ type: "wanted", request: request(id, overrides) }) as const;
const finished = (id: string, ok = true) =>
  ({
    type: "render_finished",
    artifactId: id,
    outcome: ok ? "ok" : "failed",
  }) as const;

describe("reduceMapSnapshotQueue", () => {
  it("draws one frame at a time, in the order cards asked", () => {
    const { state, rendered } = run([wanted("a"), wanted("b"), wanted("c")]);
    expect(rendered).toEqual(["a"]);
    expect(state.rendering).toBe("a");

    const after = run([finished("a"), finished("b")], state);
    expect(after.rendered).toEqual(["b", "c"]);
    expect(after.state.framed).toEqual(new Set(["a", "b"]));
  });

  it("draws a Run's fresh result before cards that were already waiting", () => {
    const { rendered } = run([
      wanted("a"),
      wanted("b"),
      wanted("fresh", { fresh: true }),
      finished("a"),
    ]);
    expect(rendered).toEqual(["a", "fresh"]);
  });

  it("starts nothing while the canvas camera moves", () => {
    const moving = run([{ type: "camera_moved" }, wanted("a"), wanted("b")]);
    expect(moving.rendered).toEqual([]);

    const settled = run([{ type: "camera_settled" }], moving.state);
    expect(settled.rendered).toEqual(["a"]);
  });

  it("lets a frame in flight finish when the camera starts moving", () => {
    const { state, rendered } = run([
      wanted("a"),
      wanted("b"),
      { type: "camera_moved" },
      finished("a"),
    ]);
    expect(rendered).toEqual(["a"]);
    expect(state.framed.has("a")).toBe(true);
    expect(state.rendering).toBeNull();
  });

  it("forgets a frame once every card that asked for it is gone", () => {
    const { state, rendered } = run([
      { type: "camera_moved" },
      wanted("a"),
      wanted("a"),
      { type: "unwanted", artifactId: "a" },
      { type: "camera_settled" },
    ]);
    expect(rendered).toEqual(["a"]);

    const gone = run(
      [
        { type: "camera_moved" },
        finished("a", false),
        { type: "unwanted", artifactId: "a" },
        wanted("b"),
        { type: "unwanted", artifactId: "b" },
        { type: "camera_settled" },
      ],
      state,
    );
    expect(gone.rendered).toEqual([]);
    expect(gone.state.wanted.size).toBe(0);
  });

  it("aborts only after the last holder leaves and waits for teardown before reusing the map", () => {
    const shared = run([
      wanted("a"),
      wanted("a"),
      wanted("b"),
      { type: "unwanted", artifactId: "a" },
    ]);
    expect(shared.effects).toEqual([{ type: "render", request: request("a") }]);

    const gone = run([{ type: "unwanted", artifactId: "a" }], shared.state);
    expect(gone.effects).toEqual([{ type: "abort" }]);

    const next = run(
      [{ type: "render_finished", artifactId: "a", outcome: "aborted" }],
      gone.state,
    );

    expect(next.rendered).toEqual(["b"]);
    expect(next.state.failed.size).toBe(0);
    expect(next.state.framed.size).toBe(0);
  });

  it("survives a card re-registering on every canvas re-render", () => {
    let current = run([wanted("a"), wanted("b")]);
    for (let i = 0; i < 5; i += 1) {
      current = run(
        [{ type: "unwanted", artifactId: "b" }, wanted("b")],
        current.state,
      );
      expect(current.rendered).toEqual([]);
    }
    expect(current.state.rendering).toBe("a");
    expect(current.state.wanted.get("b")?.holders).toBe(1);
  });

  it("keeps a live map's frame and never draws over it", () => {
    const { state, rendered } = run([
      { type: "frame_kept", artifactId: "a" },
      wanted("a"),
      wanted("b"),
    ]);
    expect(rendered).toEqual(["b"]);
    expect(state.framed.has("a")).toBe(true);
  });

  it("draws a frame again when a kept one is dropped while a card still waits", () => {
    const { rendered } = run([
      { type: "frame_kept", artifactId: "a" },
      wanted("a"),
      { type: "frame_dropped", artifactId: "a" },
    ]);
    expect(rendered).toEqual(["a"]);
  });

  it("does not retry a frame that failed", () => {
    const { state, rendered } = run([
      wanted("a"),
      finished("a", false),
      { type: "unwanted", artifactId: "a" },
      wanted("a"),
    ]);
    expect(rendered).toEqual(["a"]);
    expect(state.failed.has("a")).toBe(true);
    expect(state.rendering).toBeNull();
  });

  it("ignores a finish for a frame it did not start", () => {
    const { state } = run([wanted("a"), finished("b")]);
    expect(state.rendering).toBe("a");
    expect(state.framed.size).toBe(0);
  });

  it("draws at the card's latest size", () => {
    const effects: MapSnapshotQueueEffect[] = [];
    let state = reduceMapSnapshotQueue(
      initialMapSnapshotQueue,
      { type: "camera_moved" },
      (effect) => effects.push(effect),
    );
    for (const action of [
      wanted("a", { width: 200 }),
      { type: "unwanted", artifactId: "a" } as const,
      wanted("a", { width: 480 }),
      { type: "camera_settled" } as const,
    ]) {
      state = reduceMapSnapshotQueue(state, action, (effect) =>
        effects.push(effect),
      );
    }
    expect(
      effects
        .filter((effect) => effect.type === "render")
        .map((effect) => effect.request.width),
    ).toEqual([480]);
  });
});
