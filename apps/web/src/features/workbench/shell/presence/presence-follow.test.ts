import { describe, expect, it } from "vitest";

import {
  followCentre,
  IDLE_FOLLOW,
  reducePresenceFollow,
  type PresenceFollowAction,
  type PresenceFollowEffect,
  type PresenceFollowState,
} from "./presence-follow";

function run(state: PresenceFollowState, action: PresenceFollowAction) {
  const effects: PresenceFollowEffect[] = [];
  const next = reducePresenceFollow(state, action, (effect) =>
    effects.push(effect),
  );
  return { next, effects };
}

const following: PresenceFollowState = { kind: "following", key: "ada" };

describe("reducePresenceFollow", () => {
  it("jumps once on the open Graph and ends another follow", () => {
    const { next, effects } = run(following, {
      kind: "jump",
      key: "grace",
      graphId: "main",
      openGraphId: "main",
    });
    expect(next).toBe(IDLE_FOLLOW);
    expect(effects).toEqual([{ kind: "show", key: "grace" }]);
  });

  it("opens the other Graph first and shows the person once it settles", () => {
    const jump = run(IDLE_FOLLOW, {
      kind: "jump",
      key: "grace",
      graphId: "report",
      openGraphId: "main",
    });
    expect(jump.effects).toEqual([{ kind: "openGraph", graphId: "report" }]);
    const settled = run(jump.next, {
      kind: "graphSettled",
      graphId: "report",
      followedGraphId: null,
    });
    expect(settled.next).toBe(IDLE_FOLLOW);
    expect(settled.effects).toEqual([{ kind: "show", key: "grace" }]);
  });

  it("ends a follow when the camera is taken, stopped, or the person leaves", () => {
    expect(run(following, { kind: "cameraTaken" }).next).toBe(IDLE_FOLLOW);
    expect(run(following, { kind: "stop" }).next).toBe(IDLE_FOLLOW);
    expect(
      run(following, { kind: "peopleChanged", keys: new Set(["grace"]) }).next,
    ).toBe(IDLE_FOLLOW);
    expect(
      run(following, { kind: "peopleChanged", keys: new Set(["ada"]) }).next,
    ).toBe(following);
  });

  it("keeps following into their Graph, and ends in any other", () => {
    const settle = (graphId: string) =>
      run(following, {
        kind: "graphSettled",
        graphId,
        followedGraphId: "report",
      }).next;
    expect(settle("report")).toBe(following);
    expect(settle("notes")).toBe(IDLE_FOLLOW);
  });
});

describe("followCentre", () => {
  const view = { x: 500, y: 500, zoom: 1 };
  const canvas = { width: 1000, height: 800 };

  it("leaves the camera alone while the target is in view", () => {
    const target = { x: 600, y: 450, width: 200, height: 100 };
    expect(followCentre(view, canvas, target)).toBeNull();
  });

  it("centres a target past the edge", () => {
    const target = { x: 1400, y: 450, width: 200, height: 100 };
    expect(followCentre(view, canvas, target)).toEqual({ x: 1500, y: 500 });
  });

  it("settles on a target larger than the canvas", () => {
    const target = { x: 0, y: 0, width: 5000, height: 5000 };
    const centre = followCentre(view, canvas, target);
    expect(centre).toEqual({ x: 2500, y: 2500 });
    expect(followCentre({ ...view, x: 2500, y: 2500 }, canvas, target)).toBe(
      null,
    );
  });
});
