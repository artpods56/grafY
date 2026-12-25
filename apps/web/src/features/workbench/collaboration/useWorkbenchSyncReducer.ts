"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import type { CanvasPoint, CollaborativeHead, NodeRegistry } from "@/lib/api";
import { getCollaborativeHead } from "@/lib/api/projects";
import { useEffectReducer } from "@/lib/state";

import { NEW_PROJECT_ROUTE_ID } from "../routes";

import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "../authoring/graph-document";
import { DEFAULT_CANVAS_COLOR } from "../authoring/annotations";
import { duplicateGraphCommands } from "../authoring/duplicate-graph";
import type { CanvasMemberRef } from "../authoring/graph-frames";
import { liveCallPath, projectCatalogKey } from "../authoring/project-graphs";
import { createUuid } from "../authoring/uuid";
import {
  AuthoringCommitError,
  type AuthoringCommitResult,
  type WorkbenchRoomCommandSync,
} from "../authoring/workbench-authoring-commands";
import type { WorkflowNode } from "../execution/execution-plan";
import {
  PRESENCE_CLIENT_MIN_INTERVAL_MS,
  ProjectRoomCommandError,
  type ProjectRoomStatus,
} from "./graph-room-session";
import { graphReadiness } from "./graph-readiness";
import { ROOM_COMMAND_QUEUE_CAP, type TransientNodePosition } from "./protocol";
import {
  toRoomGraphCommand,
  type RoomProjectCommand,
} from "./room-command-bridge";
import type { AutosaveHold } from "./graph-autosave-reducer";
import { useGraphAutosave } from "./useGraphAutosave";
import {
  useProjectRoomSession,
  type ProjectRoomSubmitResult,
} from "./useProjectRoomSession";
import {
  createRouteApproval,
  useSavedGraphLifecycle,
  type ActiveSavedGraph,
} from "./useSavedGraphLifecycle";
import {
  initialWorkbenchSyncState,
  nextNewGraphName,
  planRemoteCommandBatch,
  projectsPathAfterRoomClosed,
  workbenchSyncReducer,
  type WorkbenchSyncAction,
  type WorkbenchSyncEffect,
} from "./workbench-sync-reducer";

const HEAD_REFRESH_ERROR = "The Project head could not be refreshed.";

/** Where a new Graph is drawn: around what it takes in, or empty at a point. */
export type NewGraphFrame =
  | { readonly members: readonly CanvasMemberRef[] }
  | { readonly position: CanvasPoint };

export interface CanvasCardDrag {
  readonly cardId: string;
  readonly col: number;
  readonly row: number;
}

export interface UseWorkbenchSyncReducerOptions {
  readonly workspaceId: string;
  readonly workspaceSlug: string;
  readonly projectId: string | null;
  readonly registry: NodeRegistry | undefined;
  readonly document: AuthoredGraphDocument;
  readonly isExecutionRunning?: () => boolean;
  readonly replaceDocument: (
    document: AuthoredGraphDocument,
    overlayNodes?: readonly WorkflowNode[],
  ) => void;
  readonly updateDocumentName: (name: string) => void;
  readonly refreshNodeSecretStatuses: (
    graph: ActiveSavedGraph,
    nodes: readonly WorkflowNode[],
    signal?: AbortSignal,
  ) => Promise<boolean>;
  readonly clearGraphSecretStatuses: () => void;
  readonly clearPendingConnectionRoute: () => void;
  readonly clearRunError: () => void;
  readonly closeNodeLibrary: () => void;
  readonly requestCanvasRefit: () => void;
  readonly refreshNodeRegistry: () => void | Promise<unknown>;
  readonly applyAuthoringCommands: (
    commands: readonly GraphCommand[],
    options?: { readonly syncRoom?: boolean },
  ) => void;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly setRunError: (message: string | null) => void;
  readonly executionRunning?: boolean;
  readonly canEditProject: boolean;
  readonly canCreateProject: boolean;
  readonly canvasReady: boolean;
  readonly selectedNodeIds: readonly string[];
  readonly screenToCanvasPoint: (point: {
    readonly x: number;
    readonly y: number;
  }) => { x: number; y: number } | null | undefined;
  readonly cellToWorldOrigin: (
    col: number,
    row: number,
  ) => { readonly x: number; readonly y: number };
  readonly roomCommandSyncRef: React.RefObject<WorkbenchRoomCommandSync>;
}

interface RoomView {
  readonly pending: boolean;
  readonly status: ProjectRoomStatus;
  readonly head: CollaborativeHead | null;
}

function submitFailureAction(
  error: unknown,
  fallback: string,
): Extract<WorkbenchSyncAction, { kind: "roomSubmitFailed" }> {
  if (error instanceof ProjectRoomCommandError) {
    return {
      kind: "roomSubmitFailed",
      errorCode: error.errorCode,
      message: error.message,
      fallback,
    };
  }
  return {
    kind: "roomSubmitFailed",
    errorCode: null,
    message: error instanceof Error ? error.message : null,
    fallback,
  };
}

function refreshFailureMessage(
  error: unknown,
  errorMessage: string | null,
): string {
  if (errorMessage !== null) return errorMessage;
  if (error instanceof Error && error.message.length > 0) return error.message;
  return HEAD_REFRESH_ERROR;
}

interface SyncEffectHost {
  readonly workspaceId: string;
  readonly router: { replace: (href: string) => void };
  readonly setRunError: (message: string | null) => void;
  readonly applyAuthoringCommands: (
    commands: readonly GraphCommand[],
    options?: { readonly syncRoom?: boolean },
  ) => void;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly headRefreshControllerRef: React.RefObject<AbortController | null>;
  readonly headRefreshRetryRef: React.RefObject<number | null>;
  readonly clearHeadRefreshRetry: () => void;
  readonly replaceHeadRef: React.RefObject<
    (head: CollaborativeHead) => CollaborativeHead
  >;
  readonly syncFromCollaborativeHeadRef: React.RefObject<
    (head: CollaborativeHead) => void
  >;
  readonly purgeLocalGraphStateRef: React.RefObject<() => void>;
}

function runWorkbenchSyncEffect(
  effect: WorkbenchSyncEffect,
  effectDispatch: React.Dispatch<WorkbenchSyncAction>,
  host: SyncEffectHost,
): void {
  switch (effect.kind) {
    case "syncCanvasFromHead":
      host.syncFromCollaborativeHeadRef.current(effect.head);
      return;
    case "replaceRoomHeadAndSyncCanvas": {
      let nextHead = effect.head;
      try {
        nextHead = host.replaceHeadRef.current(effect.head);
      } catch {
        nextHead = effect.head;
      }
      host.syncFromCollaborativeHeadRef.current(nextHead);
      if (
        nextHead.room_epoch !== effect.head.room_epoch ||
        nextHead.collaboration_sequence !== effect.head.collaboration_sequence
      ) {
        effectDispatch({ kind: "roomRehydrate", head: nextHead });
      }
      return;
    }
    case "applyRemoteCommandBatch":
      applyRemoteBatch(effect, effectDispatch, host);
      return;
    case "fetchCollaborativeHead":
      fetchHead(effect, effectDispatch, host);
      return;
    case "abortHeadRefresh":
      host.headRefreshControllerRef.current?.abort();
      host.headRefreshControllerRef.current = null;
      host.clearHeadRefreshRetry();
      return;
    case "scheduleHeadRefreshRetry":
      host.clearHeadRefreshRetry();
      host.headRefreshRetryRef.current = window.setTimeout(() => {
        host.headRefreshRetryRef.current = null;
        effectDispatch({
          kind: "headRefreshRetryFired",
          retryId: effect.retryId,
        });
      }, effect.delayMs);
      return;
    case "cancelHeadRefreshRetry":
      host.clearHeadRefreshRetry();
      return;
    case "reportError":
      host.setRunError(effect.message);
      return;
    case "purgeLocalGraphState":
      host.purgeLocalGraphStateRef.current();
      return;
    case "navigateToWorkspace":
      host.router.replace(
        projectsPathAfterRoomClosed(effect.workspaceSlug, effect.reason),
      );
      return;
    default: {
      const unexpected: never = effect;
      return unexpected;
    }
  }
}

function fetchHead(
  effect: Extract<WorkbenchSyncEffect, { kind: "fetchCollaborativeHead" }>,
  effectDispatch: React.Dispatch<WorkbenchSyncAction>,
  host: SyncEffectHost,
): void {
  host.headRefreshControllerRef.current?.abort();
  const request = new AbortController();
  host.headRefreshControllerRef.current = request;
  void getCollaborativeHead(host.workspaceId, effect.projectId, request.signal)
    .then((nextHead) => {
      if (request.signal.aborted) return;
      effectDispatch({
        kind: "headRefreshSucceeded",
        requestId: effect.requestId,
        head: nextHead,
      });
    })
    .catch((error: unknown) => {
      if (request.signal.aborted) return;
      effectDispatch({
        kind: "headRefreshFailed",
        requestId: effect.requestId,
        message: refreshFailureMessage(error, effect.errorMessage),
      });
    });
}

function applyRemoteBatch(
  effect: Extract<WorkbenchSyncEffect, { kind: "applyRemoteCommandBatch" }>,
  effectDispatch: React.Dispatch<WorkbenchSyncAction>,
  host: SyncEffectHost,
): void {
  const plan = planRemoteCommandBatch(
    effect.commands,
    host.authoredDocumentRef.current,
  );
  if (plan.kind === "needsHeadRefresh") {
    effectDispatch({ kind: "requestHeadRefresh" });
    return;
  }
  host.applyAuthoringCommands(plan.commands, { syncRoom: false });
}

interface RouteHold {
  /** The address as of the last render. */
  readonly route: string | null;
  /** A Project address the canvas does not follow yet. */
  readonly heldRoute: string | null;
  /** Whether that render's canvas held a draft that is not saved. */
  readonly draftAtRisk: boolean;
}

/**
 * Back and Forward change the address before the person is asked about their
 * draft. Until a navigation is approved, the new address must not reach the
 * room: its first head would replace the draft.
 */
function heldRouteFor(
  hold: RouteHold,
  route: string | null,
  approved: string | null,
): string | null {
  if (route === null || route === approved) return null;
  if (route === hold.route) return hold.heldRoute;
  // Another approved navigation is under way: the draft was already given up.
  if (approved !== null && approved !== NEW_PROJECT_ROUTE_ID) return null;
  return hold.draftAtRisk ? route : null;
}

/**
 * Project room, saved-Graph lifecycle, and the sync decisions around them.
 *
 * The reducer owns the phase of a head refresh and the path of opened calls. This hook runs the effects and keeps the room session, autosave,
 * and canvas presence beside that state.
 */
export function useWorkbenchSyncReducer({
  workspaceId,
  workspaceSlug,
  projectId: routeProjectId,
  registry,
  document,
  replaceDocument,
  updateDocumentName,
  refreshNodeSecretStatuses,
  clearGraphSecretStatuses,
  clearPendingConnectionRoute,
  clearRunError,
  closeNodeLibrary,
  requestCanvasRefit,
  refreshNodeRegistry,
  applyAuthoringCommands,
  authoredDocumentRef,
  setRunError,
  executionRunning = false,
  canEditProject,
  canCreateProject,
  canvasReady,
  selectedNodeIds,
  screenToCanvasPoint,
  cellToWorldOrigin,
  roomCommandSyncRef,
}: UseWorkbenchSyncReducerOptions) {
  const router = useRouter();
  const [routeApproval] = React.useState(createRouteApproval);
  const [routeHold, setRouteHold] = React.useState<RouteHold>({
    route: routeProjectId,
    heldRoute: null,
    draftAtRisk: false,
  });
  // The approval is written by the handler or effect that starts a navigation,
  // always before the render that carries the new address.
  const heldRoute = heldRouteFor(
    routeHold,
    routeProjectId,
    routeApproval.get(),
  );
  if (routeHold.route !== routeProjectId || routeHold.heldRoute !== heldRoute) {
    setRouteHold((current) => ({
      ...current,
      route: routeProjectId,
      heldRoute,
    }));
  }
  // The Project this canvas follows: the draft stays one while its address is
  // held.
  const projectId = heldRoute === null ? routeProjectId : null;
  const headRefreshControllerRef = React.useRef<AbortController | null>(null);
  const headRefreshRetryRef = React.useRef<number | null>(null);
  const replaceHeadRef = React.useRef<
    (head: CollaborativeHead) => CollaborativeHead
  >((nextHead) => nextHead);
  const syncFromCollaborativeHeadRef = React.useRef<
    (head: CollaborativeHead) => void
  >(() => undefined);
  const purgeLocalGraphStateRef = React.useRef<() => void>(() => undefined);
  const projectIdRef = React.useRef<string | null>(projectId);
  const selectedNodeIdsRef = React.useRef(selectedNodeIds);
  const presenceCursorRef = React.useRef<{ x: number; y: number } | null>(null);
  const presenceClientPointRef = React.useRef<{ x: number; y: number } | null>(
    null,
  );
  const presenceClientPointDirtyRef = React.useRef(false);
  const presenceOverCanvasRef = React.useRef(false);
  const presenceDragRef = React.useRef<{
    positions: TransientNodePosition[];
    targetIds: string[];
  } | null>(null);
  const presencePublishTimerRef = React.useRef<number | null>(null);
  const lastPresencePublishAtRef = React.useRef(0);

  const clearHeadRefreshRetry = React.useCallback(() => {
    if (headRefreshRetryRef.current === null) return;
    window.clearTimeout(headRefreshRetryRef.current);
    headRefreshRetryRef.current = null;
  }, []);

  const runEffect = React.useCallback(
    (
      effect: WorkbenchSyncEffect,
      effectDispatch: React.Dispatch<WorkbenchSyncAction>,
    ) => {
      runWorkbenchSyncEffect(effect, effectDispatch, {
        workspaceId,
        router,
        setRunError,
        applyAuthoringCommands,
        authoredDocumentRef,
        headRefreshControllerRef,
        headRefreshRetryRef,
        clearHeadRefreshRetry,
        replaceHeadRef,
        syncFromCollaborativeHeadRef,
        purgeLocalGraphStateRef,
      });
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      clearHeadRefreshRetry,
      router,
      setRunError,
      workspaceId,
    ],
  );
  const [state, dispatch] = useEffectReducer(
    workbenchSyncReducer,
    () => initialWorkbenchSyncState(projectId),
    runEffect,
  );
  if (state.projectId !== projectId) {
    dispatch({ kind: "setProject", projectId });
  }
  // A call on the path can go away under the person who opened it.
  const callPath = liveCallPath(document.nodes, state.callPath);
  if (callPath !== state.callPath) dispatch({ kind: "setCallPath", callPath });

  const projectRoom = useProjectRoomSession({
    workspaceId,
    projectId,
    onReady: (ready) => {
      dispatch({ kind: "roomReady", head: ready.head });
    },
    onRehydrate: (nextHead) => {
      dispatch({ kind: "roomRehydrate", head: nextHead });
    },
    onPendingCommandsChange: (pending) => {
      // The outbox can flip this flag in the same turn as room.ready, before
      // React has rendered the head. Record the flag now; replay waits until
      // the rendered head is known.
      dispatch({
        kind: "roomPendingCommandsChanged",
        pending,
        roomStatus: "idle",
        head: null,
      });
    },
    onHeadRefreshRequired: () => {
      dispatch({ kind: "requestHeadRefresh", errorMessage: null });
    },
    onCommandAccepted: (message, meta) => {
      dispatch({
        kind: "roomCommandAccepted",
        commands: message.commands,
        local: meta.local,
      });
    },
    onCommandRejected: (message) => {
      dispatch({
        kind: "roomCommandRejected",
        errorCode: message.error_code,
        detail: message.detail,
      });
    },
    onTerminalClose: (reason) => {
      dispatch({
        kind: "roomTerminalClosed",
        reason,
        workspaceSlug,
      });
    },
  });

  const roomView: RoomView = {
    pending: projectRoom.hasPendingCommands,
    status: projectRoom.status,
    head: projectRoom.head,
  };
  const [seenRoomView, setSeenRoomView] = React.useState(roomView);
  if (
    seenRoomView.pending !== roomView.pending ||
    seenRoomView.status !== roomView.status ||
    seenRoomView.head !== roomView.head
  ) {
    setSeenRoomView(roomView);
    dispatch({
      kind: "roomPendingCommandsChanged",
      pending: roomView.pending,
      roomStatus: roomView.status,
      head: roomView.head,
    });
  }

  const lifecycle = useSavedGraphLifecycle({
    workspaceId,
    workspaceSlug,
    // The raw address: the lifecycle is what notices it and asks.
    initialGraphId: routeProjectId,
    routeApproval,
    registry,
    document,
    replaceDocument,
    updateDocumentName,
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses,
    clearPendingConnectionRoute,
    clearRunError,
    closeNodeLibrary,
    requestCanvasRefit,
    refreshNodeRegistry,
    roomHead:
      projectRoom.terminalReason === "access_revoked" ||
      projectRoom.terminalReason === "project_deleted"
        ? null
        : projectRoom.head,
    roomSessionId: projectRoom.localSessionId,
    hasPendingRoomCommands: projectRoom.hasPendingCommands,
    hasUnsyncedRoomEdits: state.unsyncedRoomEdits,
  });
  if (routeHold.draftAtRisk !== lifecycle.showsUnsavedDraft) {
    setRouteHold((current) => ({
      ...current,
      draftAtRisk: lifecycle.showsUnsavedDraft,
    }));
  }

  // The catalog follows the canvas, but only when what it offers changes: a
  // moved step must not hand every reader a new catalog.
  const catalogKey = React.useMemo(
    () => projectCatalogKey(document, registry),
    [document, registry],
  );
  const [projectCatalog, setProjectCatalog] = React.useState<{
    readonly key: string;
    readonly canvas: AuthoredGraphDocument;
  }>({ key: catalogKey, canvas: document });
  if (projectCatalog.key !== catalogKey) {
    setProjectCatalog({ key: catalogKey, canvas: document });
  }

  const projectReadiness = graphReadiness(
    projectRoom.status,
    projectRoom.head !== null,
  );
  const projectEditsTrusted = projectId === null || projectReadiness.trusted;
  const graphOperationBusy = lifecycle.persistenceOperationBusy;
  // A full outbox pauses editing until it drains (P10): another edit could
  // not be queued.
  const outboxFull = projectRoom.pendingCommandCount >= ROOM_COMMAND_QUEUE_CAP;
  const localAuthoringEnabled =
    !graphOperationBusy &&
    (projectId
      ? canEditProject &&
        projectEditsTrusted &&
        projectRoom.canSubmitCommands &&
        !outboxFull
      : canCreateProject && lifecycle.activeGraph === null);
  const localAuthoringBlockedMessage = !(projectId
    ? canEditProject
    : canCreateProject)
    ? "You do not have permission to edit this Project."
    : graphOperationBusy
      ? "Editing is paused while another Project operation is in progress."
      : "Editing is paused until the Project room is ready.";
  const runActive = executionRunning || projectRoom.activeRuns.length > 0;
  const autosaveUnavailable =
    !registry ||
    !localAuthoringEnabled ||
    projectId !== null ||
    heldRoute !== null ||
    lifecycle.activeGraph !== null;
  const leavePromptOpen = lifecycle.leaveRequest !== null;
  const autosaveHolds = React.useMemo(() => {
    const holds = new Set<AutosaveHold>();
    if (runActive) holds.add("run");
    if (graphOperationBusy) holds.add("persistence");
    if (autosaveUnavailable) holds.add("unavailable");
    if (leavePromptOpen) holds.add("leavePrompt");
    return holds;
  }, [autosaveUnavailable, graphOperationBusy, leavePromptOpen, runActive]);
  const autosave = useGraphAutosave({
    scope:
      projectId === null
        ? `${workspaceId}:draft:${lifecycle.draftScopeGeneration}`
        : `${workspaceId}:project:${projectId}`,
    // A held address makes the lifecycle read the canvas as a saved Project.
    dirty:
      projectId === null &&
      lifecycle.activeGraph === null &&
      (lifecycle.isDirty || lifecycle.showsUnsavedDraft),
    fingerprint: lifecycle.currentFingerprint,
    holds: autosaveHolds,
    save: lifecycle.saveCurrentGraph,
  });

  React.useLayoutEffect(() => {
    replaceHeadRef.current = projectRoom.replaceHead;
    syncFromCollaborativeHeadRef.current = lifecycle.syncFromCollaborativeHead;
    purgeLocalGraphStateRef.current = lifecycle.purgeLocalGraphState;
    projectIdRef.current = projectId;
    selectedNodeIdsRef.current = selectedNodeIds;
  }, [
    lifecycle.purgeLocalGraphState,
    lifecycle.syncFromCollaborativeHead,
    projectId,
    projectRoom.replaceHead,
    selectedNodeIds,
  ]);

  React.useEffect(
    () => () => {
      headRefreshControllerRef.current?.abort();
      clearHeadRefreshRetry();
    },
    [clearHeadRefreshRetry],
  );

  const submitRoomBatch = projectRoom.submitCommands;
  const submitRoomCommands = React.useCallback(
    (commands: readonly RoomProjectCommand[], fallback: string) => {
      if (projectId === null) return;
      void submitRoomBatch(commands).catch((error: unknown) => {
        dispatch(submitFailureAction(error, fallback));
      });
    },
    [dispatch, projectId, submitRoomBatch],
  );
  /**
   * Submit commands the canvas does not show yet, such as steps the server
   * places, and draw them once the room says where they went. The caller
   * reports a failure.
   */
  const commitProjectBatch = React.useCallback(
    async (
      commands: readonly RoomProjectCommand[],
    ): Promise<ProjectRoomSubmitResult> => {
      const result = await submitRoomBatch(commands);
      if (result.accepted) {
        dispatch({
          kind: "roomCommandAccepted",
          commands: result.accepted.commands,
          local: false,
        });
      } else {
        dispatch({ kind: "requestHeadRefresh" });
      }
      return result;
    },
    [dispatch, submitRoomBatch],
  );

  const addProjectGraph = React.useCallback(
    (frame: NewGraphFrame, name?: string): string => {
      const graphId = createUuid();
      applyAuthoringCommands([
        {
          kind: "create_graph",
          graph: {
            id: graphId,
            name: name ?? nextNewGraphName(authoredDocumentRef.current.graphs),
            color: DEFAULT_CANVAS_COLOR,
            empty_position: "position" in frame ? frame.position : null,
          },
          members: "members" in frame ? frame.members : [],
        },
      ]);
      return graphId;
    },
    [applyAuthoringCommands, authoredDocumentRef],
  );
  const renameProjectGraph = React.useCallback(
    (graphId: string, name: string) => {
      applyAuthoringCommands([
        { kind: "rename_graph", graph_id: graphId, name },
      ]);
    },
    [applyAuthoringCommands],
  );
  /** Returns the copy's id, or null when the Graph is gone. */
  const duplicateProjectGraph = React.useCallback(
    (graphId: string, position: CanvasPoint): string | null => {
      const copyId = createUuid();
      const commands = duplicateGraphCommands(
        authoredDocumentRef.current,
        graphId,
        copyId,
        position,
      );
      if (commands.length === 0) return null;
      applyAuthoringCommands(commands);
      return copyId;
    },
    [applyAuthoringCommands, authoredDocumentRef],
  );
  /** Take the frame away and leave what stood in it on the canvas. */
  const dissolveProjectGraph = React.useCallback(
    (graphId: string) => {
      applyAuthoringCommands([{ kind: "dissolve_graph", graph_id: graphId }]);
    },
    [applyAuthoringCommands],
  );
  /** Remove the frame with everything that stands in it. */
  const removeProjectGraph = React.useCallback(
    (graphId: string) => {
      applyAuthoringCommands([{ kind: "remove_graph", graph_id: graphId }]);
    },
    [applyAuthoringCommands],
  );
  const openCall = React.useCallback(
    (nodeId: string) => dispatch({ kind: "openCall", nodeId }),
    [dispatch],
  );
  const backFromCall = React.useCallback(
    () => dispatch({ kind: "backFromCall" }),
    [dispatch],
  );
  const setCallPath = React.useCallback(
    (path: readonly string[]) =>
      dispatch({ kind: "setCallPath", callPath: path }),
    [dispatch],
  );

  React.useLayoutEffect(() => {
    roomCommandSyncRef.current = {
      submitLocal: (commands, before) => {
        const batch: RoomProjectCommand[] = [];
        let current = before;
        for (const command of commands) {
          const mapped = toRoomGraphCommand(command, current);
          if (mapped) batch.push(mapped);
          current = applyGraphCommandNormalized(current, command);
        }
        if (batch.length === 0) return;
        submitRoomCommands(batch, "Collaborative sync failed.");
      },
      submitLocalTracked: async (
        commands,
        before,
      ): Promise<AuthoringCommitResult> => {
        if (projectId === null) return { kind: "local" };
        const batch: RoomProjectCommand[] = [];
        let current = before;
        for (const command of commands) {
          const mapped = toRoomGraphCommand(command, current);
          if (mapped === null) {
            const message = `The ${command.kind} change could not be encoded for collaborative sync.`;
            // The full batch already applied optimistically, even if the first
            // command failed to map, so always reconcile back to server head.
            if (projectIdRef.current === projectId) {
              dispatch({ kind: "requestHeadRefresh", errorMessage: message });
            }
            throw new AuthoringCommitError("unmapped_command", message);
          }
          batch.push(mapped);
          current = applyGraphCommandNormalized(current, command);
        }
        if (batch.length === 0) {
          return { kind: "noop" };
        }
        let submitted: Awaited<ReturnType<typeof submitRoomBatch>>;
        try {
          submitted = await submitRoomBatch(batch);
        } catch (error: unknown) {
          if (projectIdRef.current === projectId) {
            dispatch(submitFailureAction(error, "Collaborative sync failed."));
          }
          throw error;
        }
        const { receipt, head } = submitted;
        // A cross-epoch idempotent_replay receipt can resolve against a newly
        // restored epoch head that discarded the original epoch's edit. Never
        // confirm persistence unless the effective head is on the accepted
        // epoch and at or past the accepted sequence.
        if (
          head.room_epoch !== receipt.accepted_room_epoch ||
          head.collaboration_sequence < receipt.accepted_sequence
        ) {
          throw new AuthoringCommitError(
            "epoch_reset",
            "The Project room was restored to a different epoch before this change could be confirmed.",
          );
        }
        return {
          kind: "confirmed",
          commandId: receipt.command_id,
          roomEpoch: receipt.accepted_room_epoch,
          sequence: receipt.accepted_sequence,
          headSequence: head.collaboration_sequence,
        };
      },
    };
  }, [
    dispatch,
    projectId,
    roomCommandSyncRef,
    submitRoomBatch,
    submitRoomCommands,
  ]);
  const canPublishRoomPresence = projectRoom.canPublishPresence;
  const publishRoomPresence = projectRoom.publishPresence;
  const schedulePresenceSnapshot = React.useCallback(() => {
    if (!canPublishRoomPresence) return;
    if (presencePublishTimerRef.current !== null) return;
    const elapsed = Date.now() - lastPresencePublishAtRef.current;
    const delay = Math.max(0, PRESENCE_CLIENT_MIN_INTERVAL_MS - elapsed);
    presencePublishTimerRef.current = window.setTimeout(() => {
      presencePublishTimerRef.current = null;
      if (!canPublishRoomPresence) return;
      const clientPoint = presenceClientPointRef.current;
      if (presenceClientPointDirtyRef.current && clientPoint) {
        presenceCursorRef.current = screenToCanvasPoint(clientPoint) ?? null;
        presenceClientPointDirtyRef.current = false;
      }
      const drag = presenceDragRef.current;
      const published = publishRoomPresence({
        cursor: presenceCursorRef.current,
        selected_node_ids: selectedNodeIdsRef.current,
        activity: drag ? "moving_nodes" : null,
        activity_target_ids: drag?.targetIds ?? [],
        transient_node_positions: drag?.positions ?? [],
      });
      if (published) lastPresencePublishAtRef.current = Date.now();
    }, delay);
  }, [canPublishRoomPresence, publishRoomPresence, screenToCanvasPoint]);

  React.useEffect(() => {
    if (canPublishRoomPresence) return;
    if (presencePublishTimerRef.current !== null) {
      window.clearTimeout(presencePublishTimerRef.current);
      presencePublishTimerRef.current = null;
    }
    lastPresencePublishAtRef.current = 0;
  }, [canPublishRoomPresence]);
  React.useEffect(
    () => () => {
      if (presencePublishTimerRef.current !== null) {
        window.clearTimeout(presencePublishTimerRef.current);
      }
    },
    [],
  );
  const presenceSelectionKey = selectedNodeIds.join("\0");
  React.useEffect(() => {
    schedulePresenceSnapshot();
  }, [presenceSelectionKey, schedulePresenceSnapshot]);
  React.useEffect(() => {
    if (!canPublishRoomPresence) return;
    const timer = window.setInterval(() => {
      if (!presenceOverCanvasRef.current || !presenceCursorRef.current) return;
      schedulePresenceSnapshot();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [canPublishRoomPresence, schedulePresenceSnapshot]);

  const onCanvasPointerMove = React.useCallback(
    (event: { clientX: number; clientY: number }) => {
      if (!canPublishRoomPresence || !canvasReady) return;
      presenceOverCanvasRef.current = true;
      presenceClientPointRef.current = { x: event.clientX, y: event.clientY };
      presenceClientPointDirtyRef.current = true;
      schedulePresenceSnapshot();
    },
    [canPublishRoomPresence, canvasReady, schedulePresenceSnapshot],
  );
  const onCanvasPointerLeave = React.useCallback(() => {
    presenceOverCanvasRef.current = false;
    presenceClientPointRef.current = null;
    presenceClientPointDirtyRef.current = false;
    presenceCursorRef.current = null;
    schedulePresenceSnapshot();
  }, [schedulePresenceSnapshot]);
  const onDragCardsProgress = React.useCallback(
    (moves: readonly CanvasCardDrag[] | null) => {
      presenceDragRef.current =
        moves && moves.length > 0
          ? {
              targetIds: moves.map(({ cardId }) => cardId),
              positions: moves.map(({ cardId, col, row }) => ({
                node_id: cardId,
                ...cellToWorldOrigin(col, row),
              })),
            }
          : null;
      schedulePresenceSnapshot();
    },
    [cellToWorldOrigin, schedulePresenceSnapshot],
  );

  const cancelPendingAutosave = autosave.cancelPending;
  const resolveLifecycleLeave = lifecycle.resolveLeave;
  const resolveLeave = React.useCallback(
    (leave: boolean) => {
      // Leaving gives the draft up: nothing may save it on the way out.
      if (leave) cancelPendingAutosave();
      resolveLifecycleLeave(leave);
    },
    [cancelPendingAutosave, resolveLifecycleLeave],
  );

  return {
    ...lifecycle,
    effectiveProjectId: projectId,
    resolveLeave,
    autosaveStatus: autosave.status,
    canManualSave: autosave.canManualSave,
    triggerManualSave: autosave.triggerManualSave,
    setAutosaveHold: autosave.setHold,
    projectRoom,
    projectCatalog,
    projectReadiness,
    projectEditsTrusted,
    unsyncedRoomEdits: state.unsyncedRoomEdits,
    callPath,
    localAuthoringEnabled,
    localAuthoringBlockedMessage,
    graphOperationBusy,
    submitRoomCommands,
    commitProjectBatch,
    addProjectGraph,
    renameProjectGraph,
    duplicateProjectGraph,
    dissolveProjectGraph,
    removeProjectGraph,
    openCall,
    backFromCall,
    setCallPath,
    schedulePresenceSnapshot,
    onCanvasPointerMove,
    onCanvasPointerLeave,
    onDragCardsProgress,
  };
}
