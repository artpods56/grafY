import type { CollaborativeHead } from "@/lib/api";
import type { EffectReducer, ExecEffect } from "@/lib/state";

import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "../authoring/graph-document";
import type {
  ProjectRoomStatus,
  ProjectRoomTerminalReason,
} from "./graph-room-session";
import type { ProjectCommandAcceptedMessage } from "./protocol";
import { toLocalGraphCommand } from "./room-command-bridge";

/** The `?notice=` value the Projects page reads after a revoked room. */
export const REVOKED_NOTICE = "revoked";

/**
 * Where a closed room sends the person: the Workspace's Projects, never with a
 * question (T4). A revoked room adds the notice "You no longer have access to
 * that project."; a deleted Project lands there plainly.
 */
export function projectsPathAfterRoomClosed(
  workspaceSlug: string,
  reason: ProjectRoomTerminalReason,
): string {
  const path = `/workspaces/${encodeURIComponent(workspaceSlug)}/projects`;
  return reason === "access_revoked"
    ? `${path}?notice=${REVOKED_NOTICE}`
    : path;
}

/** Delay before a failed collaborative-head fetch is tried again. */
export const HEAD_REFRESH_RETRY_DELAY_MS = 1000;

const COLLABORATIVE_EDIT_REJECTED = "A collaborative edit was rejected.";

export type HeadRefreshPhase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "fetching";
      readonly requestId: number;
      readonly errorMessage: string | null;
    }
  | {
      readonly kind: "retryScheduled";
      readonly retryId: number;
      readonly errorMessage: string | null;
    };

export interface WorkbenchSyncState {
  readonly projectId: string | null;
  readonly unsyncedRoomEdits: boolean;
  readonly roomCommandsPending: boolean;
  readonly replayingCanvasProjectId: string | null;
  readonly headRefreshPhase: HeadRefreshPhase;
  readonly nextRefreshToken: number;
  /**
   * The call nodes opened on the way to what is looked at, outermost first.
   * Empty on the canvas itself. Opening a call only changes whose results the
   * steps show: the document stays the one canvas (ADR 0041).
   */
  readonly callPath: readonly string[];
}

export type WorkbenchSyncAction =
  | { readonly kind: "setProject"; readonly projectId: string | null }
  | { readonly kind: "roomReady"; readonly head: CollaborativeHead }
  | { readonly kind: "roomRehydrate"; readonly head: CollaborativeHead }
  | {
      readonly kind: "roomPendingCommandsChanged";
      readonly pending: boolean;
      readonly roomStatus: ProjectRoomStatus;
      readonly head: CollaborativeHead | null;
    }
  | {
      readonly kind: "roomCommandAccepted";
      readonly commands: readonly AcceptedCommand[];
      /** Whether this canvas already shows them. */
      readonly local: boolean;
    }
  | {
      readonly kind: "roomCommandRejected";
      readonly errorCode: string | null | undefined;
      readonly detail: string | null | undefined;
    }
  | {
      readonly kind: "roomSubmitFailed";
      readonly errorCode: string | null;
      readonly message: string | null;
      readonly fallback: string;
    }
  | {
      readonly kind: "roomTerminalClosed";
      readonly reason: ProjectRoomTerminalReason;
      readonly workspaceSlug: string;
    }
  | {
      readonly kind: "requestHeadRefresh";
      readonly errorMessage?: string | null;
    }
  | {
      readonly kind: "headRefreshSucceeded";
      readonly requestId: number;
      readonly head: CollaborativeHead;
    }
  | {
      readonly kind: "headRefreshFailed";
      readonly requestId: number;
      readonly message: string;
    }
  | { readonly kind: "headRefreshRetryFired"; readonly retryId: number }
  | { readonly kind: "openCall"; readonly nodeId: string }
  | { readonly kind: "backFromCall" }
  | { readonly kind: "setCallPath"; readonly callPath: readonly string[] };

export type WorkbenchSyncEffect =
  | { readonly kind: "syncCanvasFromHead"; readonly head: CollaborativeHead }
  | {
      readonly kind: "replaceRoomHeadAndSyncCanvas";
      readonly head: CollaborativeHead;
    }
  | {
      readonly kind: "applyRemoteCommandBatch";
      readonly commands: readonly AcceptedCommand[];
    }
  | {
      readonly kind: "fetchCollaborativeHead";
      readonly projectId: string;
      readonly requestId: number;
      readonly errorMessage: string | null;
    }
  | { readonly kind: "abortHeadRefresh" }
  | {
      readonly kind: "scheduleHeadRefreshRetry";
      readonly retryId: number;
      readonly delayMs: number;
      readonly errorMessage: string | null;
    }
  | { readonly kind: "cancelHeadRefreshRetry" }
  | { readonly kind: "reportError"; readonly message: string }
  | { readonly kind: "purgeLocalGraphState" }
  | {
      readonly kind: "navigateToWorkspace";
      readonly workspaceSlug: string;
      readonly reason: ProjectRoomTerminalReason;
    };

export type RemoteCommandPlan =
  | { readonly kind: "needsHeadRefresh" }
  | { readonly kind: "apply"; readonly commands: readonly GraphCommand[] };

type AcceptedCommand = ProjectCommandAcceptedMessage["commands"][number];

const UNSYNCED_SUBMIT_ERRORS = new Set([
  "queue_full",
  "not_ready",
  "send_failed",
  "reconnect_exhausted",
]);

export function initialWorkbenchSyncState(
  projectId: string | null,
): WorkbenchSyncState {
  return {
    projectId,
    unsyncedRoomEdits: false,
    roomCommandsPending: false,
    replayingCanvasProjectId: null,
    headRefreshPhase: { kind: "idle" },
    nextRefreshToken: 0,
    callPath: [],
  };
}

/**
 * Turn an accepted remote batch into commands for this canvas.
 *
 * A batch this canvas cannot take whole, because it does not know a command or
 * no longer has what one edits, asks for the head instead: the snapshot is the
 * reconciliation.
 */
export function planRemoteCommandBatch(
  commands: readonly AcceptedCommand[],
  canvas: AuthoredGraphDocument,
): RemoteCommandPlan {
  const planned: GraphCommand[] = [];
  let current = canvas;
  try {
    for (const command of commands) {
      const local = toLocalGraphCommand(command, current.name);
      current = applyGraphCommandNormalized(current, local);
      planned.push(local);
    }
  } catch {
    return { kind: "needsHeadRefresh" };
  }
  return { kind: "apply", commands: planned };
}

/** The name of a Graph added to this canvas: the next free "Graph N". */
export function nextNewGraphName(
  graphs: readonly { readonly name: string }[],
): string {
  const taken = new Set<string>();
  for (const graph of graphs) taken.add(graph.name.toLowerCase());
  let suffix = graphs.length + 1;
  while (taken.has(`graph ${suffix}`)) suffix += 1;
  return `Graph ${suffix}`;
}

export const workbenchSyncReducer: EffectReducer<
  WorkbenchSyncState,
  WorkbenchSyncAction,
  WorkbenchSyncEffect
> = (state, action, exec) => {
  switch (action.kind) {
    case "setProject":
      return applySetProject(state, action.projectId, exec);
    case "roomReady":
    case "roomRehydrate":
      return recoverRoomCanvas(state, action.head, exec);
    case "roomPendingCommandsChanged":
      return applyPendingCommands(state, action, exec);
    case "roomCommandAccepted":
      if (!action.local)
        exec({ kind: "applyRemoteCommandBatch", commands: action.commands });
      return state;
    case "roomCommandRejected":
      return applyCommandRejected(state, action, exec);
    case "roomSubmitFailed":
      return applySubmitFailed(state, action, exec);
    case "roomTerminalClosed":
      return applyTerminalClosed(state, action, exec);
    case "requestHeadRefresh":
      return beginHeadRefresh(state, action.errorMessage ?? null, exec);
    case "headRefreshSucceeded":
      return applyHeadRefreshSucceeded(state, action, exec);
    case "headRefreshFailed":
      return applyHeadRefreshFailed(state, action, exec);
    case "headRefreshRetryFired":
      return applyHeadRefreshRetryFired(state, action, exec);
    case "openCall":
      return { ...state, callPath: [...state.callPath, action.nodeId] };
    case "backFromCall":
      if (state.callPath.length === 0) return state;
      return { ...state, callPath: state.callPath.slice(0, -1) };
    case "setCallPath":
      return { ...state, callPath: action.callPath };
    default: {
      const unexpected: never = action;
      return unexpected;
    }
  }
};

function applySetProject(
  state: WorkbenchSyncState,
  projectId: string | null,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  if (state.projectId === projectId) return state;
  stopHeadRefresh(state, exec);
  return {
    ...state,
    projectId,
    unsyncedRoomEdits: false,
    roomCommandsPending: false,
    replayingCanvasProjectId: null,
    headRefreshPhase: { kind: "idle" },
    callPath: [],
  };
}

function recoverRoomCanvas(
  state: WorkbenchSyncState,
  head: CollaborativeHead,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  exec({ kind: "syncCanvasFromHead", head });
  return {
    ...state,
    replayingCanvasProjectId: state.roomCommandsPending
      ? head.project_id
      : null,
    unsyncedRoomEdits: false,
  };
}

function applyPendingCommands(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "roomPendingCommandsChanged" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  const replay =
    !action.pending &&
    action.roomStatus === "ready" &&
    action.head !== null &&
    state.replayingCanvasProjectId === action.head.project_id;
  if (state.roomCommandsPending === action.pending && !replay) return state;

  const withPending = { ...state, roomCommandsPending: action.pending };
  if (!replay || action.head === null) return withPending;

  exec({ kind: "syncCanvasFromHead", head: action.head });
  return {
    ...withPending,
    replayingCanvasProjectId: null,
    unsyncedRoomEdits: false,
  };
}

function applyCommandRejected(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "roomCommandRejected" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  const isHeadConflict = action.errorCode === "head_conflict";
  const detail = action.detail || COLLABORATIVE_EDIT_REJECTED;
  if (!isHeadConflict) exec({ kind: "reportError", message: detail });
  return beginHeadRefresh(state, isHeadConflict ? null : detail, exec);
}

function applySubmitFailed(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "roomSubmitFailed" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  let next = state;
  if (
    action.errorCode !== null &&
    UNSYNCED_SUBMIT_ERRORS.has(action.errorCode)
  ) {
    next = { ...next, unsyncedRoomEdits: true };
  }
  if (action.errorCode === "queue_full") {
    next = beginHeadRefresh(next, null, exec);
  }
  if (
    action.errorCode !== "superseded" &&
    action.errorCode !== "head_conflict"
  ) {
    exec({ kind: "reportError", message: action.message ?? action.fallback });
  }
  return next;
}

function applyTerminalClosed(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "roomTerminalClosed" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  if (
    action.reason !== "access_revoked" &&
    action.reason !== "project_deleted"
  ) {
    return state;
  }
  stopHeadRefresh(state, exec);
  exec({ kind: "purgeLocalGraphState" });
  exec({
    kind: "navigateToWorkspace",
    workspaceSlug: action.workspaceSlug,
    reason: action.reason,
  });
  if (state.headRefreshPhase.kind === "idle") return state;
  return { ...state, headRefreshPhase: { kind: "idle" } };
}

function applyHeadRefreshSucceeded(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "headRefreshSucceeded" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  if (!isActiveFetch(state, action.requestId)) return state;
  exec({ kind: "cancelHeadRefreshRetry" });
  exec({ kind: "replaceRoomHeadAndSyncCanvas", head: action.head });
  return {
    ...state,
    headRefreshPhase: { kind: "idle" },
    replayingCanvasProjectId: state.roomCommandsPending
      ? action.head.project_id
      : null,
    unsyncedRoomEdits: false,
  };
}

function applyHeadRefreshFailed(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "headRefreshFailed" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  if (!isActiveFetch(state, action.requestId)) return state;
  const phase = state.headRefreshPhase;
  const message =
    phase.kind === "fetching" && phase.errorMessage !== null
      ? phase.errorMessage
      : action.message;
  exec({ kind: "reportError", message });
  const retryId = state.nextRefreshToken + 1;
  exec({
    kind: "scheduleHeadRefreshRetry",
    retryId,
    delayMs: HEAD_REFRESH_RETRY_DELAY_MS,
    errorMessage: message,
  });
  return {
    ...state,
    nextRefreshToken: retryId,
    headRefreshPhase: {
      kind: "retryScheduled",
      retryId,
      errorMessage: message,
    },
  };
}

function applyHeadRefreshRetryFired(
  state: WorkbenchSyncState,
  action: Extract<WorkbenchSyncAction, { kind: "headRefreshRetryFired" }>,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  if (
    state.headRefreshPhase.kind !== "retryScheduled" ||
    state.headRefreshPhase.retryId !== action.retryId ||
    state.projectId === null
  ) {
    return state;
  }
  const requestId = state.nextRefreshToken + 1;
  const errorMessage = state.headRefreshPhase.errorMessage;
  exec({
    kind: "fetchCollaborativeHead",
    projectId: state.projectId,
    requestId,
    errorMessage,
  });
  return {
    ...state,
    nextRefreshToken: requestId,
    headRefreshPhase: { kind: "fetching", requestId, errorMessage },
  };
}

function beginHeadRefresh(
  state: WorkbenchSyncState,
  errorMessage: string | null,
  exec: ExecEffect<WorkbenchSyncEffect>,
): WorkbenchSyncState {
  if (state.projectId === null) return state;
  exec({ kind: "abortHeadRefresh" });
  const requestId = state.nextRefreshToken + 1;
  exec({
    kind: "fetchCollaborativeHead",
    projectId: state.projectId,
    requestId,
    errorMessage,
  });
  return {
    ...state,
    nextRefreshToken: requestId,
    headRefreshPhase: { kind: "fetching", requestId, errorMessage },
  };
}

function stopHeadRefresh(
  state: WorkbenchSyncState,
  exec: ExecEffect<WorkbenchSyncEffect>,
): void {
  if (state.headRefreshPhase.kind === "idle") return;
  exec({ kind: "abortHeadRefresh" });
  exec({ kind: "cancelHeadRefreshRetry" });
}

function isActiveFetch(state: WorkbenchSyncState, requestId: number): boolean {
  return (
    state.headRefreshPhase.kind === "fetching" &&
    state.headRefreshPhase.requestId === requestId
  );
}
