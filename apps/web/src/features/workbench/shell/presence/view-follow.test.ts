import { describe, expect, it } from "vitest";

import type { ViewSnapshot } from "@/lib/api/contract";
import {
  reduceViewFollow,
  type ViewFollowAction,
  type ViewFollowState,
  type ViewPointer,
} from "./view-follow";

function run(state: ViewFollowState, action: ViewFollowAction) {
  return reduceViewFollow(state, action);
}

const pointer: ViewPointer = {
  session_id: "sess-1",
  view_id: "view-1",
  pane_id: "places",
  revision: 3,
};

function snapshot(overrides: Partial<ViewSnapshot> = {}): ViewSnapshot {
  return {
    session_id: "sess-1",
    view_id: "view-1",
    graph_id: "main",
    revision: 3,
    active_pane_id: "places",
    view_title: "Historical sources",
    expires_at: "2030-01-01T00:00:00Z",
    panes: [],
    ...overrides,
  };
}

const opening: ViewFollowState = {
  kind: "opening",
  pointer,
  graphId: "main",
  continuous: true,
};
const following: ViewFollowState = {
  kind: "following",
  snapshot: snapshot(),
};

describe("reduceViewFollow", () => {
  it("opens continuous and jump sessions alike", () => {
    expect(
      run(
        { kind: "idle" },
        { kind: "open", pointer, graphId: "main", continuous: true },
      ),
    ).toEqual(opening);
    expect(
      run(
        { kind: "idle" },
        { kind: "open", pointer, graphId: "main", continuous: false },
      ),
    ).toEqual({ ...opening, continuous: false });
    // Switching the follow target re-opens on the new pointer.
    const other = { ...pointer, session_id: "sess-2" };
    expect(
      run(following, {
        kind: "open",
        pointer: other,
        graphId: "main",
        continuous: true,
      }),
    ).toEqual({
      kind: "opening",
      pointer: other,
      graphId: "main",
      continuous: true,
    });
  });

  it("a continuous open follows the first snapshot; a jump goes local", () => {
    expect(run(opening, { kind: "received", snapshot: snapshot() })).toEqual(
      following,
    );
    expect(
      run(
        { ...opening, continuous: false },
        { kind: "received", snapshot: snapshot() },
      ),
    ).toEqual({ kind: "local", snapshot: snapshot() });
  });

  it("advances on a newer revision and drops stale, late and equal ones", () => {
    const newer = snapshot({ revision: 4 });
    expect(run(following, { kind: "received", snapshot: newer })).toEqual({
      kind: "following",
      snapshot: newer,
    });
    // Same revision again (a refetch of what is already applied): no change.
    expect(run(following, { kind: "received", snapshot: snapshot() })).toBe(
      following,
    );
    // Older than what is applied: no change.
    expect(
      run(following, { kind: "received", snapshot: snapshot({ revision: 2 }) }),
    ).toBe(following);
    // A late answer to an older open: the pointer expects revision 3, not 2.
    expect(
      run(opening, { kind: "received", snapshot: snapshot({ revision: 2 }) }),
    ).toBe(opening);
  });

  it("drops snapshots for another session, view, graph or the wrong view id", () => {
    expect(
      run(following, {
        kind: "received",
        snapshot: snapshot({ session_id: "other" }),
      }),
    ).toBe(following);
    expect(
      run(following, {
        kind: "received",
        snapshot: snapshot({ view_id: "view-2" }),
      }),
    ).toBe(following);
    expect(
      run(following, {
        kind: "received",
        snapshot: snapshot({ graph_id: "other" }),
      }),
    ).toBe(following);
    expect(
      run(opening, {
        kind: "received",
        snapshot: snapshot({ view_id: "view-2" }),
      }),
    ).toBe(opening);
  });

  it("never applies a snapshot while idle or local", () => {
    const local = { kind: "local", snapshot: snapshot() } as const;
    expect(
      run(
        { kind: "idle" },
        { kind: "received", snapshot: snapshot({ revision: 9 }) },
      ),
    ).toEqual({
      kind: "idle",
    });
    // A local takeover keeps its snapshot even when the agent pushes more.
    expect(
      run(local, { kind: "received", snapshot: snapshot({ revision: 9 }) }),
    ).toBe(local);
  });

  it("takeover preserves the snapshot in local; from opening it is idle", () => {
    expect(run(following, { kind: "takeover" })).toEqual({
      kind: "local",
      snapshot: snapshot(),
    });
    expect(run(opening, { kind: "takeover" })).toEqual({ kind: "idle" });
    expect(run({ kind: "idle" }, { kind: "takeover" })).toEqual({
      kind: "idle",
    });
    const local = { kind: "local", snapshot: snapshot() } as const;
    expect(run(local, { kind: "takeover" })).toBe(local);
  });

  it("leave resets to idle from any phase", () => {
    expect(run(opening, { kind: "leave" })).toEqual({ kind: "idle" });
    expect(run(following, { kind: "leave" })).toEqual({ kind: "idle" });
    expect(
      run({ kind: "local", snapshot: snapshot() }, { kind: "leave" }),
    ).toEqual({ kind: "idle" });
    expect(run({ kind: "idle" }, { kind: "leave" })).toEqual({ kind: "idle" });
  });

  it("restore goes straight to local with the recorded snapshot, from any phase", () => {
    const recorded = snapshot({
      session_id: "inspection-context",
      revision: 1,
      expires_at: "",
      view_title: "Agent view",
      panes: [
        {
          pane_id: "pane-a",
          candidates: null,
          filters: [],
          selection: null,
          viewport: null,
        },
      ],
    });
    const restored = { kind: "local", snapshot: recorded } as const;
    expect(
      run({ kind: "idle" }, { kind: "restore", snapshot: recorded }),
    ).toEqual(restored);
    expect(run(opening, { kind: "restore", snapshot: recorded })).toEqual(
      restored,
    );
    expect(run(following, { kind: "restore", snapshot: recorded })).toEqual(
      restored,
    );
    // A restored recording is never followed: later snapshots do not advance it.
    expect(
      run(restored, {
        kind: "received",
        snapshot: snapshot({ revision: 99 }),
      }),
    ).toBe(restored);
    expect(run(restored, { kind: "takeover" })).toBe(restored);
    expect(run(restored, { kind: "leave" })).toEqual({ kind: "idle" });
  });
});
