import { describe, expect, it } from "vitest";

import type { CollaborativeHead } from "@/lib/api";
import { runEffectReducer, runEffectSequence } from "@/lib/state";

import {
  authoredGraphDocument,
  emptyCanvasDocument,
} from "../authoring/graph-document";
import type { RoomProjectCommand } from "./room-command-bridge";
import {
  HEAD_REFRESH_RETRY_DELAY_MS,
  initialWorkbenchSyncState,
  nextNewGraphName,
  projectsPathAfterRoomClosed,
  planRemoteCommandBatch,
  workbenchSyncReducer,
  type WorkbenchSyncAction,
  type WorkbenchSyncState,
} from "./workbench-sync-reducer";

const PROJECT_ID = "99999999-9999-4999-8999-999999999991";
const OTHER_PROJECT_ID = "88888888-8888-4888-8888-888888888888";

function head(projectId = PROJECT_ID): CollaborativeHead {
  return {
    project_id: projectId,
    room_epoch: "22222222-2222-4222-8222-222222222222",
    collaboration_sequence: 3,
    checkpoint_sequence: 3,
    checkpoint_revision: 1,
    name: "Room project",
    updated_at: "2026-08-07T12:00:00Z",
    document: emptyCanvasDocument(),
  };
}

function state(
  overrides: Partial<WorkbenchSyncState> = {},
): WorkbenchSyncState {
  return { ...initialWorkbenchSyncState(PROJECT_ID), ...overrides };
}

function step(current: WorkbenchSyncState, action: WorkbenchSyncAction) {
  return runEffectReducer(workbenchSyncReducer, current, action);
}

const fetching = (
  requestId: number,
  errorMessage: string | null = null,
): WorkbenchSyncState["headRefreshPhase"] => ({
  kind: "fetching",
  requestId,
  errorMessage,
});

describe("room snapshots", () => {
  const roomHead = head();

  it("syncs the canvas from room.ready and remembers a replay while commands are pending", () => {
    const pending = state({
      roomCommandsPending: true,
      unsyncedRoomEdits: true,
    });
    const result = step(pending, { kind: "roomReady", head: roomHead });

    expect(result.state).toMatchObject({
      unsyncedRoomEdits: false,
      replayingCanvasProjectId: PROJECT_ID,
      roomCommandsPending: true,
    });
    expect(result.effects).toEqual([
      { kind: "syncCanvasFromHead", head: roomHead },
    ]);
  });

  it("does not arm a replay when the outbox is already empty", () => {
    const current = state({
      roomCommandsPending: false,
      unsyncedRoomEdits: true,
    });
    const ready = step(current, { kind: "roomRehydrate", head: roomHead });
    expect(ready.state.replayingCanvasProjectId).toBeNull();
    expect(ready.state.unsyncedRoomEdits).toBe(false);
  });

  it("projects the confirmed head once the pending replay drains", () => {
    const replaying = state({
      roomCommandsPending: true,
      replayingCanvasProjectId: PROJECT_ID,
      unsyncedRoomEdits: true,
    });
    const result = runEffectSequence(workbenchSyncReducer, replaying, [
      {
        kind: "roomPendingCommandsChanged",
        pending: false,
        roomStatus: "ready",
        head: roomHead,
      },
    ]);

    expect(result.state).toMatchObject({
      roomCommandsPending: false,
      replayingCanvasProjectId: null,
      unsyncedRoomEdits: false,
    });
    expect(result.effects).toEqual([
      { kind: "syncCanvasFromHead", head: roomHead },
    ]);
  });

  it("does not replay a drain for a different Project, a room that is not ready, or an unchanged flag", () => {
    const replaying = state({
      roomCommandsPending: true,
      replayingCanvasProjectId: PROJECT_ID,
    });
    const otherProject = step(replaying, {
      kind: "roomPendingCommandsChanged",
      pending: false,
      roomStatus: "ready",
      head: head(OTHER_PROJECT_ID),
    });
    expect(otherProject.effects).toEqual([]);
    expect(otherProject.state.replayingCanvasProjectId).toBe(PROJECT_ID);

    const connecting = step(replaying, {
      kind: "roomPendingCommandsChanged",
      pending: false,
      roomStatus: "connecting",
      head: roomHead,
    });
    expect(connecting.effects).toEqual([]);
    expect(connecting.state.roomCommandsPending).toBe(false);

    const unchanged = state({ roomCommandsPending: false });
    const same = step(unchanged, {
      kind: "roomPendingCommandsChanged",
      pending: false,
      roomStatus: "ready",
      head: roomHead,
    });
    expect(same.state).toBe(unchanged);
    expect(same.effects).toEqual([]);
  });
});

describe("accepted and rejected commands", () => {
  const commands: RoomProjectCommand[] = [
    { kind: "move_nodes", positions: [{ node_id: "a", x: 1, y: 2 }] },
  ];

  it("leaves a local acceptance on the canvas that already applied it", () => {
    const current = state();

    const result = step(current, {
      kind: "roomCommandAccepted",
      local: true,
      commands,
    });

    expect(result.state).toBe(current);
    expect(result.effects).toEqual([]);
  });

  it("hands a remote batch to the canvas", () => {
    const current = state();

    const result = step(current, {
      kind: "roomCommandAccepted",
      local: false,
      commands,
    });

    expect(result.state).toBe(current);
    expect(result.effects).toEqual([
      { kind: "applyRemoteCommandBatch", commands },
    ]);
  });

  it("reports a rejection and refreshes, except a head conflict which only refreshes", () => {
    const current = state();
    const conflict = step(current, {
      kind: "roomCommandRejected",
      errorCode: "head_conflict",
      detail: "stale",
    });
    expect(conflict.effects.map((effect) => effect.kind)).toEqual([
      "abortHeadRefresh",
      "fetchCollaborativeHead",
    ]);
    expect(conflict.effects[1]).toMatchObject({
      projectId: PROJECT_ID,
      requestId: 1,
      errorMessage: null,
    });
    expect(conflict.state.headRefreshPhase).toEqual(fetching(1, null));

    const rejected = step(current, {
      kind: "roomCommandRejected",
      errorCode: "invalid",
      detail: "",
    });
    expect(rejected.effects[0]).toEqual({
      kind: "reportError",
      message: "A collaborative edit was rejected.",
    });
    expect(rejected.effects[2]).toMatchObject({
      kind: "fetchCollaborativeHead",
      errorMessage: "A collaborative edit was rejected.",
    });
  });

  it("does not fetch a head when the Workbench has no Project", () => {
    const detached = initialWorkbenchSyncState(null);
    const result = step(detached, {
      kind: "roomCommandRejected",
      errorCode: "invalid",
      detail: "nope",
    });
    expect(result.state).toBe(detached);
    expect(result.effects).toEqual([{ kind: "reportError", message: "nope" }]);
  });
});

describe("submit failures", () => {
  const current = state();

  it.each(["not_ready", "send_failed", "reconnect_exhausted"] as const)(
    "marks %s unsynced and reports it",
    (errorCode) => {
      const result = step(current, {
        kind: "roomSubmitFailed",
        errorCode,
        message: null,
        fallback: "Collaborative sync failed.",
      });
      expect(result.state.unsyncedRoomEdits).toBe(true);
      expect(result.state.headRefreshPhase).toEqual({ kind: "idle" });
      expect(result.effects).toEqual([
        { kind: "reportError", message: "Collaborative sync failed." },
      ]);
    },
  );

  it("refreshes after a full queue and still reports the failure", () => {
    const result = step(current, {
      kind: "roomSubmitFailed",
      errorCode: "queue_full",
      message: "Queue full",
      fallback: "Collaborative sync failed.",
    });
    expect(result.state.unsyncedRoomEdits).toBe(true);
    expect(result.state.headRefreshPhase).toEqual(fetching(1, null));
    expect(result.effects.map((effect) => effect.kind)).toEqual([
      "abortHeadRefresh",
      "fetchCollaborativeHead",
      "reportError",
    ]);
    expect(result.effects[2]).toEqual({
      kind: "reportError",
      message: "Queue full",
    });
  });

  it("suppresses superseded and head_conflict submit failures", () => {
    for (const errorCode of ["superseded", "head_conflict"] as const) {
      const result = step(current, {
        kind: "roomSubmitFailed",
        errorCode,
        message: "hidden",
        fallback: "Collaborative sync failed.",
      });
      expect(result.state).toBe(current);
      expect(result.effects).toEqual([]);
    }
  });
});

describe("terminal close", () => {
  it("purges local state and leaves the Workspace when access or the Project is gone", () => {
    const current = state({ headRefreshPhase: fetching(4, "earlier") });
    const result = step(current, {
      kind: "roomTerminalClosed",
      reason: "project_deleted",
      workspaceSlug: "alpha/team",
    });
    expect(result.state.headRefreshPhase).toEqual({ kind: "idle" });
    expect(result.effects).toEqual([
      { kind: "abortHeadRefresh" },
      { kind: "cancelHeadRefreshRetry" },
      { kind: "purgeLocalGraphState" },
      {
        kind: "navigateToWorkspace",
        workspaceSlug: "alpha/team",
        reason: "project_deleted",
      },
    ]);

    const idle = state();
    const revoked = step(idle, {
      kind: "roomTerminalClosed",
      reason: "access_revoked",
      workspaceSlug: "alpha",
    });
    expect(revoked.state).toBe(idle);
    expect(revoked.effects.map((effect) => effect.kind)).toEqual([
      "purgeLocalGraphState",
      "navigateToWorkspace",
    ]);
  });

  it("lands a revoked room on Projects with the notice, without asking", () => {
    expect(projectsPathAfterRoomClosed("alpha/team", "access_revoked")).toBe(
      "/workspaces/alpha%2Fteam/projects?notice=revoked",
    );
    expect(projectsPathAfterRoomClosed("alpha", "project_deleted")).toBe(
      "/workspaces/alpha/projects",
    );
  });

  it("ignores a recoverable terminal reason", () => {
    const current = state();
    const result = step(current, {
      kind: "roomTerminalClosed",
      reason: "reconnect_exhausted",
      workspaceSlug: "alpha",
    });
    expect(result.state).toBe(current);
    expect(result.effects).toEqual([]);
  });
});

describe("head refresh", () => {
  it("does nothing without a Project", () => {
    const detached = initialWorkbenchSyncState(null);
    const result = step(detached, { kind: "requestHeadRefresh" });
    expect(result.state).toBe(detached);
    expect(result.effects).toEqual([]);
  });

  it("aborts the previous fetch and ignores its result", () => {
    const first = step(state(), {
      kind: "requestHeadRefresh",
      errorMessage: "first",
    });
    const second = step(first.state, { kind: "requestHeadRefresh" });
    expect(second.state.headRefreshPhase).toEqual(fetching(2, null));
    expect(second.state.nextRefreshToken).toBe(2);
    expect(second.effects[0]).toEqual({ kind: "abortHeadRefresh" });

    const stale = step(second.state, {
      kind: "headRefreshSucceeded",
      requestId: 1,
      head: head(),
    });
    expect(stale.state).toBe(second.state);
    expect(stale.effects).toEqual([]);

    const staleFailure = step(second.state, {
      kind: "headRefreshFailed",
      requestId: 1,
      message: "late",
    });
    expect(staleFailure.state).toBe(second.state);
    expect(staleFailure.effects).toEqual([]);
  });

  it("installs a successful head and drops unsynced edits", () => {
    const fetchingState = state({
      headRefreshPhase: fetching(3, "detail"),
      nextRefreshToken: 3,
      unsyncedRoomEdits: true,
      roomCommandsPending: true,
    });
    const result = step(fetchingState, {
      kind: "headRefreshSucceeded",
      requestId: 3,
      head: head(),
    });
    expect(result.state).toMatchObject({
      headRefreshPhase: { kind: "idle" },
      unsyncedRoomEdits: false,
      replayingCanvasProjectId: PROJECT_ID,
      nextRefreshToken: 3,
    });
    expect(result.effects).toEqual([
      { kind: "cancelHeadRefreshRetry" },
      { kind: "replaceRoomHeadAndSyncCanvas", head: head() },
    ]);
  });

  it("reports the refresh error and schedules one retry", () => {
    const withDetail = state({
      headRefreshPhase: fetching(2, "kept"),
      nextRefreshToken: 2,
    });
    const failed = step(withDetail, {
      kind: "headRefreshFailed",
      requestId: 2,
      message: "network",
    });
    expect(failed.state.headRefreshPhase).toEqual({
      kind: "retryScheduled",
      retryId: 3,
      errorMessage: "kept",
    });
    expect(failed.state.nextRefreshToken).toBe(3);
    expect(failed.effects).toEqual([
      { kind: "reportError", message: "kept" },
      {
        kind: "scheduleHeadRefreshRetry",
        retryId: 3,
        delayMs: HEAD_REFRESH_RETRY_DELAY_MS,
        errorMessage: "kept",
      },
    ]);

    const withoutDetail = state({
      headRefreshPhase: fetching(1, null),
      nextRefreshToken: 1,
    });
    const fallback = step(withoutDetail, {
      kind: "headRefreshFailed",
      requestId: 1,
      message: "The Project head could not be refreshed.",
    });
    expect(fallback.effects[0]).toEqual({
      kind: "reportError",
      message: "The Project head could not be refreshed.",
    });
  });

  it("ignores a stale or early retry and fetches again when the scheduled one fires", () => {
    const scheduled = state({
      headRefreshPhase: {
        kind: "retryScheduled",
        retryId: 4,
        errorMessage: "kept",
      },
      nextRefreshToken: 4,
    });
    const stale = step(scheduled, {
      kind: "headRefreshRetryFired",
      retryId: 3,
    });
    expect(stale.state).toBe(scheduled);

    const whileFetching = step(
      state({ headRefreshPhase: fetching(4, "kept"), nextRefreshToken: 4 }),
      { kind: "headRefreshRetryFired", retryId: 4 },
    );
    expect(whileFetching.effects).toEqual([]);

    const detached = step(
      {
        ...scheduled,
        projectId: null,
      },
      { kind: "headRefreshRetryFired", retryId: 4 },
    );
    expect(detached.effects).toEqual([]);

    const fired = step(scheduled, {
      kind: "headRefreshRetryFired",
      retryId: 4,
    });
    expect(fired.state.headRefreshPhase).toEqual(fetching(5, "kept"));
    expect(fired.effects).toEqual([
      {
        kind: "fetchCollaborativeHead",
        projectId: PROJECT_ID,
        requestId: 5,
        errorMessage: "kept",
      },
    ]);
  });

  it("walks from failure through a retry to a settled head", () => {
    const result = runEffectSequence(workbenchSyncReducer, state(), [
      { kind: "requestHeadRefresh", errorMessage: "detail" },
      { kind: "headRefreshFailed", requestId: 1, message: "network" },
      { kind: "headRefreshRetryFired", retryId: 2 },
      { kind: "headRefreshSucceeded", requestId: 3, head: head() },
    ]);
    expect(result.state.headRefreshPhase).toEqual({ kind: "idle" });
    expect(result.state.unsyncedRoomEdits).toBe(false);
    expect(result.effects.map((effect) => effect.kind)).toEqual([
      "abortHeadRefresh",
      "fetchCollaborativeHead",
      "reportError",
      "scheduleHeadRefreshRetry",
      "fetchCollaborativeHead",
      "cancelHeadRefreshRetry",
      "replaceRoomHeadAndSyncCanvas",
    ]);
  });
});

describe("project", () => {
  it("resets Project-scoped sync state when the Project changes", () => {
    const current = state({
      unsyncedRoomEdits: true,
      roomCommandsPending: true,
      replayingCanvasProjectId: PROJECT_ID,
      callPath: ["call"],
      headRefreshPhase: fetching(2, "detail"),
      nextRefreshToken: 2,
    });
    const result = step(current, {
      kind: "setProject",
      projectId: OTHER_PROJECT_ID,
    });
    expect(result.state).toMatchObject({
      projectId: OTHER_PROJECT_ID,
      unsyncedRoomEdits: false,
      roomCommandsPending: false,
      replayingCanvasProjectId: null,
      callPath: [],
      headRefreshPhase: { kind: "idle" },
      nextRefreshToken: 2,
    });
    expect(result.effects).toEqual([
      { kind: "abortHeadRefresh" },
      { kind: "cancelHeadRefreshRetry" },
    ]);

    const same = step(result.state, {
      kind: "setProject",
      projectId: OTHER_PROJECT_ID,
    });
    expect(same.state).toBe(result.state);
  });
});

describe("call path", () => {
  it("goes into a call and back out without touching the canvas", () => {
    const opened = runEffectSequence(workbenchSyncReducer, state(), [
      { kind: "openCall", nodeId: "call-outer" },
      { kind: "openCall", nodeId: "call-inner" },
    ]);
    const back = step(opened.state, { kind: "backFromCall" });

    expect(opened.state.callPath).toEqual(["call-outer", "call-inner"]);
    expect(back.state.callPath).toEqual(["call-outer"]);
    expect([...opened.effects, ...back.effects]).toEqual([]);
  });

  it("stays on the canvas when there is no call to leave", () => {
    const current = state();

    const result = step(current, { kind: "backFromCall" });

    expect(result.state).toBe(current);
  });

  it("jumps to any call on the path", () => {
    const current = state({ callPath: ["a", "b", "c"] });

    const result = step(current, { kind: "setCallPath", callPath: ["a"] });

    expect(result.state.callPath).toEqual(["a"]);
  });

  it("keeps the opened call when a head arrives", () => {
    const current = state({ callPath: ["call"] });

    const result = step(current, { kind: "roomRehydrate", head: head() });

    expect(result.state.callPath).toEqual(["call"]);
  });
});

describe("planRemoteCommandBatch", () => {
  const canvas = authoredGraphDocument({
    name: "Room project",
    document: {
      ...emptyCanvasDocument(),
      notes: [
        {
          id: "annotation-1",
          graph_id: null,
          position: { x: 0, y: 0 },
          layout: { width: 200, height: 100 },
          text: "Check",
          color: "#475569",
        },
      ],
    },
  });

  it("maps the batch in order, so a command can edit what one before it added", () => {
    const plan = planRemoteCommandBatch(
      [
        {
          kind: "create_graph",
          graph_id: "maps",
          name: "Maps",
          color: "#475569",
          empty_position: { x: 0, y: 0 },
          member_assignments: [],
        },
        {
          kind: "assign_to_graph",
          graph_id: "maps",
          assignments: [
            { kind: "note", id: "annotation-1", expected_graph_id: null },
          ],
        },
        {
          kind: "rename_project",
          name: "Atlas",
          expected_name: "Room project",
        },
      ],
      canvas,
    );

    expect(plan).toEqual({
      kind: "apply",
      commands: [
        {
          kind: "create_graph",
          graph: {
            id: "maps",
            name: "Maps",
            color: "#475569",
            empty_position: { x: 0, y: 0 },
          },
          members: [],
        },
        {
          kind: "assign_to_graph",
          graph_id: "maps",
          members: [{ kind: "note", id: "annotation-1" }],
        },
        { kind: "rename_project", name: "Atlas" },
      ],
    });
  });

  it("keeps a new Project name when the same batch replaces the canvas", () => {
    const plan = planRemoteCommandBatch(
      [
        {
          kind: "rename_project",
          name: "Atlas",
          expected_name: "Room project",
        },
        { kind: "replace_canvas", document: emptyCanvasDocument() },
      ],
      canvas,
    );

    expect(plan).toMatchObject({
      kind: "apply",
      commands: [
        { kind: "rename_project" },
        { kind: "replace_document", document: { name: "Atlas", notes: [] } },
      ],
    });
  });

  it.each<{ what: string; command: RoomProjectCommand }>([
    {
      what: "edits something the canvas does not have",
      command: {
        kind: "rename_graph",
        graph_id: "gone",
        name: "Next",
        expected_name: "Gone",
      },
    },
    {
      what: "is of a kind this client does not know",
      command: { kind: "fold_graph" } as unknown as RoomProjectCommand,
    },
  ])("asks for the head when a command $what", ({ command }) => {
    const plan = planRemoteCommandBatch(
      [
        {
          kind: "move_notes",
          positions: [{ note_id: "annotation-1", x: 1, y: 2 }],
        },
        command,
      ],
      canvas,
    );

    expect(plan).toEqual({ kind: "needsHeadRefresh" });
  });
});

describe("nextNewGraphName", () => {
  it.each([
    { names: [], next: "Graph 1" },
    { names: ["Demo"], next: "Graph 2" },
    { names: ["Demo", "Graph 2", "GRAPH 3"], next: "Graph 4" },
  ])("names a Graph beside $names $next", ({ names, next }) => {
    const name = nextNewGraphName(names.map((taken) => ({ name: taken })));

    expect(name).toBe(next);
  });
});
