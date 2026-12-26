// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  getCollaborativeHead: vi.fn(),
  getSession: vi.fn(),
  notifyUnauthorized: vi.fn(),
  refreshProjects: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mocks.routerReplace,
    push: mocks.routerPush,
  }),
}));

vi.mock("@/hooks/use-api", () => ({
  useProjectSummaryRefresh: () => mocks.refreshProjects,
  useWorkspaceProjects: () => ({
    data: [],
    error: undefined,
    isLoading: false,
    mutate: vi.fn(),
  }),
}));

vi.mock("@/lib/api/projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/projects")>();
  return {
    ...actual,
    getCollaborativeHead: mocks.getCollaborativeHead,
  };
});

vi.mock("@/lib/api/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/auth")>();
  return {
    ...actual,
    getSession: mocks.getSession,
  };
});

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return {
    ...actual,
    notifyUnauthorized: mocks.notifyUnauthorized,
  };
});

import type { CollaborativeHead, CanvasDocument, CanvasNode } from "@/lib/api";

import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "../authoring/graph-document";
import { useWorkbenchAuthoringReducer } from "../authoring/useWorkbenchAuthoringReducer";
import {
  AuthoringCommitError,
  type AuthoringCommitResult,
  type WorkbenchRoomCommandSync,
} from "../authoring/workbench-authoring-commands";
import { renderHook } from "../test/renderHook";
import { ProjectRoomCommandError } from "./graph-room-session";
import type {
  ProjectCommandSubmitMessage,
  RoomProjectCommand,
} from "./protocol";
import { useWorkbenchSyncReducer } from "./useWorkbenchSyncReducer";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000007";
const WORKSPACE_SLUG = "test-ws";
const PROJECT_ID = "99999999-9999-4999-8999-999999999991";
const OTHER_PROJECT_ID = "88888888-8888-4888-8888-888888888881";
const GRAPH_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ROOM_EPOCH = "33333333-3333-4333-8333-333333333333";
const RESTORED_EPOCH = "44444444-4444-4444-8444-444444444444";
const DECISION_NODE_ID = "decision-node-1";

const ACTOR = {
  actor_id: "00000000-0000-4000-8000-000000000001",
  display_name: "Owner",
  color: "emerald",
};

function decisionNode(decisionsArtifactId: string): CanvasNode {
  return {
    id: DECISION_NODE_ID,
    kind: "builtin",
    operator_id: "table.apply_decisions",
    operator_version: 1,
    position: { x: 100, y: 120 },
    config: {
      key_column: "id",
      decisions_artifact_id: decisionsArtifactId,
    },
    input_plugs: [],
    refresh_generation: 0,
    artifact_type_bindings: [],
  };
}

function canvasDocument(decisionsArtifactId = "art-initial"): CanvasDocument {
  return {
    ...emptyCanvasDocument(),
    graphs: [
      {
        id: GRAPH_ID,
        name: "Decisions",
        color: "#475569",
        empty_position: { x: 0, y: 0 },
      },
    ],
    nodes: [decisionNode(decisionsArtifactId)],
  };
}

function projectHead(
  overrides: Partial<CollaborativeHead> = {},
  decisionsArtifactId = "art-initial",
): CollaborativeHead {
  return {
    project_id: PROJECT_ID,
    room_epoch: ROOM_EPOCH,
    collaboration_sequence: 4,
    checkpoint_sequence: 1,
    checkpoint_revision: 1,
    name: "Room project",
    updated_at: "2026-08-07T10:00:00Z",
    document: canvasDocument(decisionsArtifactId),
    ...overrides,
  };
}

function roomReady(
  head: CollaborativeHead = projectHead(),
  capabilities: readonly string[] = [
    "view_project",
    "join_project_room",
    "edit_project",
    "publish_presence",
    "start_run",
  ],
) {
  return {
    protocol_version: 3,
    type: "room.ready",
    workspace_id: WORKSPACE_ID,
    project_id: head.project_id,
    project_room_session_id: SESSION_ID,
    actor: ACTOR,
    capabilities: {
      capabilities,
      authorization_version: 2,
    },
    head,
    participants: [
      {
        project_room_session_id: SESSION_ID,
        actor: ACTOR,
        presence_sequence: 0,
        cursor: null,
        selected_node_ids: [],
        selected_edge_ids: [],
        activity: null,
        activity_target_ids: [],
        transient_node_positions: [],
      },
    ],
    active_runs: [],
    instances: [],
    registry_marker: "builtin",
  };
}

function commandAccepted(
  commandId: string,
  sequence: number,
  commands: readonly RoomProjectCommand[],
) {
  return {
    protocol_version: 3,
    type: "project.command.accepted",
    command_id: commandId,
    room_epoch: ROOM_EPOCH,
    sequence,
    actor: ACTOR,
    project_room_session_id: SESSION_ID,
    commands,
  };
}

function commandReceipt(
  commandId: string,
  acceptedSequence: number,
  overrides: {
    outcome?: "accepted" | "idempotent_replay";
    acceptedRoomEpoch?: string;
    currentRoomEpoch?: string;
    currentSequence?: number;
    deduplicated?: boolean;
    requiresHeadRehydration?: boolean;
  } = {},
) {
  return {
    protocol_version: 3,
    type: "project.command.receipt",
    command_id: commandId,
    outcome: overrides.outcome ?? "accepted",
    accepted_room_epoch: overrides.acceptedRoomEpoch ?? ROOM_EPOCH,
    accepted_sequence: acceptedSequence,
    current_room_epoch: overrides.currentRoomEpoch ?? ROOM_EPOCH,
    current_sequence: overrides.currentSequence ?? acceptedSequence,
    deduplicated: overrides.deduplicated ?? false,
    requires_head_rehydration: overrides.requiresHeadRehydration ?? false,
  };
}

function commandRejected(
  commandId: string,
  errorCode: string,
  detail: string,
  currentSequence = 5,
) {
  return {
    protocol_version: 3,
    type: "project.command.rejected",
    command_id: commandId,
    error_code: errorCode,
    detail,
    current_room_epoch: ROOM_EPOCH,
    current_sequence: currentSequence,
  };
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  readonly sent: string[] = [];
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  receive(message: unknown) {
    this.emit("message", { data: JSON.stringify(message) });
  }

  sentSubmits(): ProjectCommandSubmitMessage[] {
    return this.sent
      .map((frame) => JSON.parse(frame) as { type?: string })
      .filter(
        (frame): frame is ProjectCommandSubmitMessage =>
          frame.type === "project.command.submit",
      );
  }

  private emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function useTrackedCommitHarness(props: {
  readonly projectId: string | null;
  readonly executionRunning?: boolean;
}) {
  const localAuthoringEnabledRef = React.useRef(true);
  const localAuthoringBlockedMessageRef = React.useRef("Editing is paused.");
  const roomCommandSyncRef = React.useRef<WorkbenchRoomCommandSync>({
    submitLocal: () => undefined,
  });
  const [runError, setRunError] = React.useState<string | null>(null);

  const authoring = useWorkbenchAuthoringReducer({
    localAuthoringEnabledRef,
    localAuthoringBlockedMessageRef,
    nodeRegistry: null,
    roomCommandSyncRef,
    setRunError,
  });

  const { replaceDocument: replaceAuthoredDocument, applyAuthoringCommands } =
    authoring;
  const replaceDocument = React.useCallback(
    (doc: AuthoredGraphDocument) => {
      replaceAuthoredDocument(doc);
    },
    [replaceAuthoredDocument],
  );
  const updateDocumentName = React.useCallback(
    (name: string) => {
      applyAuthoringCommands([{ kind: "rename_project", name }], {
        syncRoom: false,
      });
    },
    [applyAuthoringCommands],
  );
  const isExecutionRunning = React.useCallback(
    () => props.executionRunning ?? false,
    [props.executionRunning],
  );
  const noop = React.useCallback(() => undefined, []);
  const refreshNodeSecretStatuses = React.useCallback(async () => true, []);
  const screenToCanvasPoint = React.useCallback(() => null, []);
  const cellToWorldOrigin = React.useCallback(
    (col: number, row: number) => ({ x: col, y: row }),
    [],
  );
  const clearRunError = React.useCallback(() => setRunError(null), []);
  const selectedNodeIds = React.useMemo(() => [] as readonly string[], []);

  const sync = useWorkbenchSyncReducer({
    workspaceId: WORKSPACE_ID,
    workspaceSlug: WORKSPACE_SLUG,
    projectId: props.projectId,
    registry: undefined,
    document: authoring.authoredDocument,
    isExecutionRunning,
    replaceDocument,
    updateDocumentName,
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses: noop,
    clearPendingConnectionRoute: noop,
    clearRunError,
    closeNodeLibrary: noop,
    requestCanvasRefit: authoring.requestCanvasRefit,
    refreshNodeRegistry: noop,
    applyAuthoringCommands,
    authoredDocumentRef: authoring.authoredDocumentRef,
    setRunError,
    executionRunning: props.executionRunning,
    canEditProject: true,
    canCreateProject: true,
    canvasReady: true,
    selectedNodeIds,
    screenToCanvasPoint,
    cellToWorldOrigin,
    roomCommandSyncRef,
  });

  React.useLayoutEffect(() => {
    localAuthoringEnabledRef.current = sync.localAuthoringEnabled;
    localAuthoringBlockedMessageRef.current = sync.localAuthoringBlockedMessage;
  }, [sync.localAuthoringBlockedMessage, sync.localAuthoringEnabled]);

  return { authoring, sync, runError };
}

describe("tracked authoring commits over the Project room outbox", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    mocks.routerReplace.mockReset();
    mocks.routerPush.mockReset();
    mocks.getCollaborativeHead.mockReset();
    mocks.getSession.mockReset();
    mocks.notifyUnauthorized.mockReset();
    mocks.refreshProjects.mockReset();
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.stubGlobal("WebSocket", originalWebSocket);
  });

  async function connectReadyRoom(head: CollaborativeHead = projectHead()) {
    const props: Parameters<typeof useTrackedCommitHarness>[0] = {
      projectId: head.project_id,
    };
    const hook = await renderHook(useTrackedCommitHarness, props);
    const socket = FakeWebSocket.instances.at(-1);
    if (!socket) throw new Error("expected Project room WebSocket");
    act(() => {
      socket.open();
      socket.receive(roomReady(head));
    });
    return { hook, socket };
  }

  it("resolves immediately as local for an unsaved draft project", async () => {
    const hook = await renderHook(useTrackedCommitHarness, { projectId: null });

    let promise!: Promise<AuthoringCommitResult>;
    act(() => {
      promise = hook.result.current.authoring.commitAuthoringCommands([
        { kind: "rename_project", name: "Draft rename" },
      ]);
    });

    await expect(promise).resolves.toEqual({ kind: "local" });
    expect(hook.result.current.authoring.authoredDocument.name).toBe(
      "Draft rename",
    );
    expect(FakeWebSocket.instances).toHaveLength(0);
    await hook.unmount();
  });

  it("submits a canvas edit to the ready room while a Run is active", async () => {
    const { hook, socket } = await connectReadyRoom();
    await hook.rerender({
      projectId: projectHead().project_id,
      executionRunning: true,
    });

    act(() => {
      hook.result.current.authoring.applyAuthoringCommands([
        { kind: "rename_project", name: "Edited during a Run" },
      ]);
    });

    expect(hook.result.current.sync.localAuthoringEnabled).toBe(true);
    expect(socket.sentSubmits()).toHaveLength(1);
    await hook.unmount();
  });

  it("stays pending until both accepted and receipt arrive, then resolves with confirmed sequence", async () => {
    const { hook, socket } = await connectReadyRoom();

    let settled: AuthoringCommitResult | null = null;
    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-v2",
        },
      ]);
      void commitPromise.then((result) => {
        settled = result;
      });
    });

    const submits = socket.sentSubmits();
    expect(submits).toHaveLength(1);
    const submit = submits[0]!;
    await flushMicrotasks();
    expect(settled).toBeNull();

    // Accepted alone does not resolve the commit before receipt arrives.
    act(() => {
      socket.receive(commandAccepted(submit.command_id, 5, submit.commands));
    });
    await flushMicrotasks();
    expect(settled).toBeNull();

    await act(async () => {
      socket.receive(commandReceipt(submit.command_id, 5));
      await commitPromise;
    });
    await expect(commitPromise).resolves.toEqual({
      kind: "confirmed",
      commandId: submit.command_id,
      roomEpoch: ROOM_EPOCH,
      sequence: 5,
      headSequence: 5,
    });
    expect(
      hook.result.current.sync.projectRoom.head?.collaboration_sequence,
    ).toBe(5);
    await hook.unmount();
  });

  it("holds resolution when receipt requires head rehydration until the refreshed head covers it", async () => {
    const refresh = deferred<CollaborativeHead>();
    mocks.getCollaborativeHead.mockReturnValue(refresh.promise);
    const { hook, socket } = await connectReadyRoom();

    let settled: AuthoringCommitResult | null = null;
    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-v2",
        },
      ]);
      void commitPromise.then((result) => {
        settled = result;
      });
    });

    const submit = socket.sentSubmits()[0]!;
    act(() => {
      socket.receive(
        commandReceipt(submit.command_id, 5, {
          currentSequence: 6,
          requiresHeadRehydration: true,
        }),
      );
    });
    await flushMicrotasks();
    expect(settled).toBeNull();
    expect(mocks.getCollaborativeHead).toHaveBeenCalledTimes(1);

    await act(async () => {
      refresh.resolve(projectHead({ collaboration_sequence: 6 }, "art-v2"));
      await refresh.promise;
    });

    await expect(commitPromise).resolves.toEqual({
      kind: "confirmed",
      commandId: submit.command_id,
      roomEpoch: ROOM_EPOCH,
      sequence: 5,
      headSequence: 6,
    });
    await hook.unmount();
  });

  it("rejects on server head_conflict and rolls back the local document to the refreshed head", async () => {
    const refresh = deferred<CollaborativeHead>();
    mocks.getCollaborativeHead.mockReturnValue(refresh.promise);
    const { hook, socket } = await connectReadyRoom();

    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-stale-write",
        },
      ]);
    });
    // Optimistically applied locally while in flight.
    expect(
      hook.result.current.authoring.authoredDocument.nodes[0]?.config
        ?.decisions_artifact_id,
    ).toBe("art-stale-write");

    const submit = socket.sentSubmits()[0]!;
    act(() => {
      socket.receive(
        commandRejected(
          submit.command_id,
          "head_conflict",
          "A peer edited this step first.",
          5,
        ),
      );
    });

    await expect(commitPromise).rejects.toBeInstanceOf(ProjectRoomCommandError);
    await expect(commitPromise).rejects.toMatchObject({
      commandId: submit.command_id,
      errorCode: "head_conflict",
    });

    await act(async () => {
      refresh.resolve(
        projectHead({ collaboration_sequence: 5 }, "art-peer-winner"),
      );
      await refresh.promise;
    });
    expect(
      hook.result.current.authoring.authoredDocument.nodes[0]?.config
        ?.decisions_artifact_id,
    ).toBe("art-peer-winner");
    await hook.unmount();
  });

  it("rejects in-flight commits on project switch without leaking stale disconnect errors", async () => {
    const { hook } = await connectReadyRoom();

    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-v2",
        },
      ]);
    });

    const rejection = commitPromise.catch((error: unknown) => error);
    await hook.rerender({ projectId: OTHER_PROJECT_ID });

    const error = await rejection;
    expect(error).toBeInstanceOf(ProjectRoomCommandError);
    expect(error).toMatchObject({
      errorCode: "disconnected",
    });
    expect(hook.result.current.runError).toBeNull();
    await hook.unmount();
  });

  it("queues concurrent tracked commits in FIFO order and settles each at its own sequence", async () => {
    const { hook, socket } = await connectReadyRoom();

    let first!: Promise<AuthoringCommitResult>;
    let second!: Promise<AuthoringCommitResult>;
    act(() => {
      first = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-v2",
        },
      ]);
      second = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-v3",
        },
      ]);
    });

    // Only the first batch is in flight; the second waits in the outbox.
    expect(socket.sentSubmits()).toHaveLength(1);
    const firstSubmit = socket.sentSubmits()[0]!;

    await act(async () => {
      socket.receive(
        commandAccepted(firstSubmit.command_id, 5, firstSubmit.commands),
      );
      socket.receive(commandReceipt(firstSubmit.command_id, 5));
      await first;
    });

    await expect(first).resolves.toMatchObject({
      kind: "confirmed",
      commandId: firstSubmit.command_id,
      sequence: 5,
      headSequence: 5,
    });

    // Now the second batch drained onto the wire.
    expect(socket.sentSubmits()).toHaveLength(2);
    const secondSubmit = socket.sentSubmits()[1]!;
    expect(secondSubmit.command_id).not.toBe(firstSubmit.command_id);

    await act(async () => {
      socket.receive(
        commandAccepted(secondSubmit.command_id, 6, secondSubmit.commands),
      );
      socket.receive(commandReceipt(secondSubmit.command_id, 6));
      await second;
    });

    await expect(second).resolves.toMatchObject({
      kind: "confirmed",
      commandId: secondSubmit.command_id,
      sequence: 6,
      headSequence: 6,
    });
    await hook.unmount();
  });

  it("rejects when local authoring is blocked before the room is ready", async () => {
    const hook = await renderHook(useTrackedCommitHarness, {
      projectId: PROJECT_ID,
    });

    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        { kind: "rename_project", name: "Offline rename" },
      ]);
    });

    await expect(commitPromise).rejects.toBeInstanceOf(AuthoringCommitError);
    await expect(commitPromise).rejects.toMatchObject({
      code: "blocked",
    });
    expect(FakeWebSocket.instances[0]?.sentSubmits() ?? []).toEqual([]);
    await hook.unmount();
  });

  it("rejects cross-epoch idempotent_replay instead of falsely confirming against a restored epoch head", async () => {
    const refresh = deferred<CollaborativeHead>();
    mocks.getCollaborativeHead.mockReturnValue(refresh.promise);
    const { hook, socket } = await connectReadyRoom();

    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: DECISION_NODE_ID,
          field: "decisions_artifact_id",
          value: "art-v2",
        },
      ]);
    });
    const rejection = commitPromise.catch((error: unknown) => error);
    const submit = socket.sentSubmits()[0]!;

    // Server replays an earlier acceptance on ROOM_EPOCH/5, but current epoch
    // is RESTORED_EPOCH/0 (e.g. after a restore that discarded ROOM_EPOCH/5).
    act(() => {
      socket.receive(
        commandReceipt(submit.command_id, 5, {
          outcome: "idempotent_replay",
          acceptedRoomEpoch: ROOM_EPOCH,
          currentRoomEpoch: RESTORED_EPOCH,
          currentSequence: 0,
          deduplicated: true,
          requiresHeadRehydration: true,
        }),
      );
    });
    expect(mocks.getCollaborativeHead).toHaveBeenCalledTimes(1);

    await act(async () => {
      refresh.resolve(
        projectHead(
          {
            room_epoch: RESTORED_EPOCH,
            collaboration_sequence: 0,
            checkpoint_revision: 2,
          },
          "art-initial",
        ),
      );
      await refresh.promise;
    });

    const error = await rejection;
    expect(error).toBeInstanceOf(AuthoringCommitError);
    expect(error).toMatchObject({ code: "epoch_reset" });
    await hook.unmount();
  });

  it("reconciles optimistic edits back to server head when the first command in a batch fails to map", async () => {
    const refresh = deferred<CollaborativeHead>();
    mocks.getCollaborativeHead.mockReturnValue(refresh.promise);
    const { hook, socket } = await connectReadyRoom();

    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = hook.result.current.authoring.commitAuthoringCommands([
        // First command maps to null because the node has no such binding.
        {
          kind: "reset_artifact_type_binding",
          node_id: DECISION_NODE_ID,
          variable: "T",
        },
        // Second command mutated the local document optimistically.
        { kind: "rename_project", name: "Optimistic rename" },
      ]);
    });

    await expect(commitPromise).rejects.toBeInstanceOf(AuthoringCommitError);
    await expect(commitPromise).rejects.toMatchObject({
      code: "unmapped_command",
    });
    expect(socket.sentSubmits()).toHaveLength(0);
    expect(mocks.getCollaborativeHead).toHaveBeenCalledTimes(1);

    await act(async () => {
      refresh.resolve(projectHead({ collaboration_sequence: 4 }));
      await refresh.promise;
    });
    expect(hook.result.current.authoring.authoredDocument.name).toBe(
      "Room project",
    );
    await hook.unmount();
  });

  it("rejects stranded commits with forbidden when reconnecting into a read-only room", async () => {
    vi.useFakeTimers();
    try {
      const { hook, socket: firstSocket } = await connectReadyRoom();

      let commitPromise!: Promise<AuthoringCommitResult>;
      act(() => {
        commitPromise = hook.result.current.authoring.commitAuthoringCommands([
          {
            kind: "update_node_configuration",
            node_id: DECISION_NODE_ID,
            field: "decisions_artifact_id",
            value: "art-before-downgrade",
          },
        ]);
      });
      const rejection = commitPromise.catch((error: unknown) => error);
      expect(firstSocket.sentSubmits()).toHaveLength(1);

      // Transient disconnect interrupts the in-flight batch and triggers reconnect.
      act(() => {
        firstSocket.close(1006, "network drop");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });

      const reconnectedSocket = FakeWebSocket.instances.at(-1);
      if (!reconnectedSocket || reconnectedSocket === firstSocket) {
        throw new Error("expected reconnected WebSocket");
      }

      // Server sends room.ready WITHOUT edit_project capability.
      await act(async () => {
        reconnectedSocket.open();
        reconnectedSocket.receive(
          roomReady(projectHead({ collaboration_sequence: 4 }, "art-initial"), [
            "view_project",
            "join_project_room",
          ]),
        );
        await rejection;
      });

      const error = await rejection;
      expect(error).toBeInstanceOf(ProjectRoomCommandError);
      expect(error).toMatchObject({ errorCode: "forbidden" });
      expect(hook.result.current.sync.projectRoom.hasPendingCommands).toBe(
        false,
      );
      expect(
        hook.result.current.authoring.authoredDocument.nodes[0]?.config
          ?.decisions_artifact_id,
      ).toBe("art-initial");
      await hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends only the edited Graph when a frame is added, renamed or taken away", async () => {
    const { hook, socket } = await connectReadyRoom();

    let graphId = "";
    act(() => {
      graphId = hook.result.current.sync.addProjectGraph({
        members: [{ kind: "node", id: DECISION_NODE_ID }],
      });
    });
    const created = socket.sentSubmits()[0]!;
    await act(async () => {
      socket.receive(commandAccepted(created.command_id, 5, created.commands));
      socket.receive(commandReceipt(created.command_id, 5));
      await Promise.resolve();
    });
    act(() => {
      hook.result.current.sync.renameProjectGraph(graphId, "Review");
    });
    const renamed = socket.sentSubmits()[1]!;
    await act(async () => {
      socket.receive(commandAccepted(renamed.command_id, 6, renamed.commands));
      socket.receive(commandReceipt(renamed.command_id, 6));
      await Promise.resolve();
    });
    act(() => {
      hook.result.current.authoring.applyAuthoringCommands([
        { kind: "dissolve_graph", graph_id: graphId },
      ]);
    });
    const dissolved = socket.sentSubmits()[2]!;

    expect(created.commands).toEqual([
      expect.objectContaining({
        kind: "create_graph",
        graph_id: graphId,
        name: "Graph 2",
      }),
    ]);
    expect(renamed.commands).toEqual([
      expect.objectContaining({
        kind: "rename_graph",
        graph_id: graphId,
        name: "Review",
        expected_name: "Graph 2",
      }),
    ]);
    expect(dissolved.commands).toEqual([
      expect.objectContaining({ kind: "dissolve_graph", graph_id: graphId }),
    ]);
    const document = hook.result.current.authoring.authoredDocument;
    expect(document.graphs.map(({ id }) => id)).toEqual([GRAPH_ID]);
    expect(document.nodes.map(({ id }) => id)).toEqual([DECISION_NODE_ID]);
    await hook.unmount();
  });

  it("draws a peer's edit without sending it back", async () => {
    const { hook, socket } = await connectReadyRoom();
    const note: CanvasDocument["notes"][number] = {
      id: "annotation-1",
      graph_id: null,
      text: "Check the 1905 sheet",
      position: { x: 10, y: 20 },
      color: "#475569",
      layout: { width: 220, height: 120 },
    };

    act(() => {
      socket.receive({
        ...commandAccepted("dddddddd-dddd-4ddd-8ddd-dddddddddddd", 5, [
          { kind: "add_note", note },
        ]),
        project_room_session_id: "55555555-5555-4555-8555-555555555555",
      });
    });

    expect(hook.result.current.authoring.authoredDocument.notes).toMatchObject([
      { id: "annotation-1", text: "Check the 1905 sheet" },
    ]);
    expect(socket.sentSubmits()).toEqual([]);
    await hook.unmount();
  });

  it("draws a batch the canvas did not show once the room says where it went", async () => {
    const { hook, socket } = await connectReadyRoom();
    const placed: CanvasNode = {
      ...decisionNode("art-new"),
      id: "placed-by-server",
      position: { x: 640, y: 480 },
    };
    const { position: _position, ...unplaced } = placed;

    let commit!: Promise<unknown>;
    act(() => {
      commit = hook.result.current.sync.commitProjectBatch([
        { kind: "add_node", node: unplaced },
      ]);
    });
    const drawnBeforeAnswer =
      hook.result.current.authoring.authoredDocument.nodes.length;
    const submit = socket.sentSubmits()[0]!;
    await act(async () => {
      socket.receive(
        commandAccepted(submit.command_id, 5, [
          { kind: "add_node", node: placed },
        ]),
      );
      socket.receive(commandReceipt(submit.command_id, 5));
      await commit;
    });

    expect(drawnBeforeAnswer).toBe(1);
    expect(
      hook.result.current.authoring.authoredDocument.nodes.map(
        ({ id, position }) => ({ id, position }),
      ),
    ).toEqual([
      { id: DECISION_NODE_ID, position: { x: 100, y: 120 } },
      { id: "placed-by-server", position: { x: 640, y: 480 } },
    ]);
    await hook.unmount();
  });

  it("leaves an opened call once its step is gone, on the same canvas", async () => {
    const callNode: CanvasNode = {
      ...decisionNode("art-initial"),
      id: "call-1",
      kind: "call",
      operator_id: GRAPH_ID,
      config: {},
    };
    const document = canvasDocument();
    const { hook } = await connectReadyRoom(
      projectHead({
        document: { ...document, nodes: [...document.nodes, callNode] },
      }),
    );

    act(() => hook.result.current.sync.openCall("call-1"));
    const opened = hook.result.current.sync.callPath;
    act(() => {
      hook.result.current.authoring.applyAuthoringCommands([
        { kind: "remove_nodes", node_ids: ["call-1"] },
      ]);
    });

    expect(opened).toEqual(["call-1"]);
    expect(hook.result.current.sync.callPath).toEqual([]);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await hook.unmount();
  });
});
