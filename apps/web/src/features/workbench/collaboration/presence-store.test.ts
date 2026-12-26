import { afterEach, describe, expect, it, vi } from "vitest";

import type { PresenceParticipant } from "./protocol";
import {
  ProjectRoomPresenceStore,
  sameVisualParticipants,
} from "./presence-store";

const LOCAL_SESSION_ID = "local-session";

function participant(
  sessionId: string,
  overrides: Partial<PresenceParticipant> = {},
): PresenceParticipant {
  return {
    project_room_session_id: sessionId,
    actor: {
      actor_id: `actor-${sessionId}`,
      display_name: `Editor ${sessionId}`,
      color: "indigo",
    },
    presence_sequence: 1,
    cursor: { x: 10, y: 20 },
    selected_node_ids: ["selected-node"],
    selected_edge_ids: ["selected-edge"],
    activity: "moving_nodes",
    activity_target_ids: ["dragged-node"],
    transient_node_positions: [{ node_id: "dragged-node", x: 30, y: 40 }],
    ...overrides,
  };
}

describe("ProjectRoomPresenceStore", () => {
  it("compares every visual protocol field but ignores presence_sequence", () => {
    const base = participant("remote");
    const sequenceOnly = { ...base, presence_sequence: 2 };
    expect(sameVisualParticipants([base], [sequenceOnly])).toBe(true);

    const changes: PresenceParticipant[] = [
      { ...base, project_room_session_id: "other-session" },
      { ...base, actor: { ...base.actor, actor_id: "other-actor" } },
      { ...base, actor: { ...base.actor, display_name: "Other editor" } },
      { ...base, actor: { ...base.actor, color: "rose" } },
      { ...base, source: "agent" },
      { ...base, cursor: null },
      { ...base, cursor: { x: 11, y: 20 } },
      { ...base, cursor: { x: 10, y: 21 } },
      { ...base, selected_node_ids: ["other-node"] },
      { ...base, selected_edge_ids: ["other-edge"] },
      { ...base, activity: "editing_node" },
      { ...base, activity_target_ids: ["other-target"] },
      {
        ...base,
        transient_node_positions: [{ node_id: "other-node", x: 30, y: 40 }],
      },
      {
        ...base,
        transient_node_positions: [{ node_id: "dragged-node", x: 31, y: 40 }],
      },
      {
        ...base,
        transient_node_positions: [{ node_id: "dragged-node", x: 30, y: 41 }],
      },
      { ...base, transient_node_positions: [] },
    ];

    for (const changed of changes) {
      expect(sameVisualParticipants([base], [changed])).toBe(false);
    }
    expect(sameVisualParticipants([base], [])).toBe(false);
  });

  it("caches each projection and keeps cursor arrival timing", () => {
    const store = new ProjectRoomPresenceStore();
    const local = participant(LOCAL_SESSION_ID);
    const first = participant("remote-first", {
      actor: {
        actor_id: "actor-first",
        display_name: "First",
        color: "teal",
      },
    });
    const last = participant("remote-last", {
      actor: {
        actor_id: "actor-last",
        display_name: "Last",
        color: "orange",
      },
      transient_node_positions: [{ node_id: "dragged-node", x: 50, y: 60 }],
    });
    store.replaceParticipants([local, first, last], LOCAL_SESSION_ID);

    const people = store.getPeople();
    const cursors = store.getCursorSamples();
    const selections = store.getRemoteSelectionColors();
    const drags = store.getRemoteDragTargets();

    expect(people.map((item) => item.name)).toEqual(["First", "Last"]);
    expect(selections.get("selected-node")).toBe("#0f766e");
    expect(drags.get("dragged-node")).toEqual({
      node_id: "dragged-node",
      x: 50,
      y: 60,
    });

    store.upsertParticipant({ ...first, presence_sequence: 2 });

    expect(store.getPeople()).toBe(people);
    expect(store.getRemoteSelectionColors()).toBe(selections);
    expect(store.getRemoteDragTargets()).toBe(drags);
    const nextCursors = store.getCursorSamples();
    expect(nextCursors).not.toBe(cursors);
    expect(nextCursors[0]?.sampleRevision).toBeGreaterThan(
      cursors[0]?.sampleRevision ?? 0,
    );
  });

  it("shows everyone else on the canvas and publishes removals", () => {
    const store = new ProjectRoomPresenceStore();
    const current = participant("current");
    store.replaceParticipants(
      [participant(LOCAL_SESSION_ID), current],
      LOCAL_SESSION_ID,
    );

    expect(store.getPeople().map((item) => item.sessionId)).toEqual([
      "current",
    ]);
    expect(store.getCursorSamples()).toHaveLength(1);

    const liveTargets = store.getRemoteDragTargets();
    expect(liveTargets.has("dragged-node")).toBe(true);
    store.upsertParticipant({
      ...current,
      presence_sequence: 2,
      activity: null,
      activity_target_ids: [],
      transient_node_positions: [],
    });
    const releasedTargets = store.getRemoteDragTargets();
    expect(releasedTargets).not.toBe(liveTargets);
    expect(releasedTargets.has("dragged-node")).toBe(false);

    store.removeParticipant("current");
    expect(store.getPeople()).toEqual([]);
    expect(store.getCursorSamples()).toEqual([]);
    expect(store.getRemoteSelectionColors().size).toBe(0);
    expect(store.getRemoteDragTargets().size).toBe(0);
  });

  describe("expiry", () => {
    afterEach(() => vi.useRealTimers());

    it("drops a participant whose leave frame never came", () => {
      vi.useFakeTimers();
      const store = new ProjectRoomPresenceStore();
      const agent = participant("agent", {
        source: "agent",
        expires_in_seconds: 30,
      });
      store.replaceParticipants([agent, participant("tab")], "local");
      vi.advanceTimersByTime(25_000);
      store.upsertParticipant({ ...agent, presence_sequence: 2 });
      vi.advanceTimersByTime(30_000);
      expect(store.getParticipant("agent")).not.toBeNull();
      vi.advanceTimersByTime(3_000);
      expect(store.getParticipant("agent")).toBeNull();
      expect(store.getParticipant("tab")).not.toBeNull();
    });

    it("leaves no timer behind once the room is cleared", () => {
      vi.useFakeTimers();
      const store = new ProjectRoomPresenceStore();
      store.upsertParticipant(participant("agent", { expires_in_seconds: 30 }));
      store.clear();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("publishes new people snapshots when an agent view_session revision advances", () => {
      const store = new ProjectRoomPresenceStore();
      const base = participant("agent", {
        source: "agent",
        view_session: {
          session_id: "sess-1",
          view_id: "view-1",
          pane_id: "places",
          revision: 2,
        },
      });
      store.replaceParticipants([base], "local");
      expect(store.getPeople()[0]?.viewSession?.revision).toBe(2);

      store.upsertParticipant({
        ...base,
        presence_sequence: 2,
        view_session: {
          session_id: "sess-1",
          view_id: "view-1",
          pane_id: "places",
          revision: 3,
        },
      });
      expect(store.getPeople()[0]?.viewSession?.revision).toBe(3);
    });
  });
});
