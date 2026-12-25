"use client";

import * as React from "react";

import type { NodeRegistry } from "@/lib/api";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import type { AuthoringCommandOptions } from "./authoring-command-guard";
import type { AuthoredGraphDocument, GraphCommand } from "./graph-document";
import type { NodeOverlays } from "./graph-document-adapter";
import type { XYPosition } from "./types";
import {
  AuthoringCommitError,
  type AuthoringCommitResult,
  type WorkbenchRoomCommandSync,
} from "./workbench-authoring-commands";
import {
  initialWorkbenchAuthoringState,
  workbenchAuthoringReducer,
  type WorkbenchAuthoringAction,
  type WorkbenchAuthoringEffect,
  type WorkbenchAuthoringState,
} from "./workbench-authoring-reducer";

export interface WorkbenchAuthoringReducerDeps {
  readonly localAuthoringEnabledRef: React.RefObject<boolean>;
  readonly localAuthoringBlockedMessageRef: React.RefObject<string>;
  readonly nodeRegistryRef?: React.RefObject<NodeRegistry | null>;
  readonly nodeRegistry?: NodeRegistry | null;
  readonly roomCommandSyncRef: React.RefObject<WorkbenchRoomCommandSync>;
  readonly setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  readonly onClearRunError?: () => void;
  /** A batch landed in the document; anything chosen against the old one is stale. */
  readonly onBatchApplied?: () => void;
}

interface LiveAuthoringDeps {
  readonly localAuthoringEnabledRef: React.RefObject<boolean>;
  readonly localAuthoringBlockedMessageRef: React.RefObject<string>;
  readonly nodeRegistryRef: React.RefObject<NodeRegistry | null> | undefined;
  readonly nodeRegistry: NodeRegistry | null;
  readonly roomCommandSyncRef: React.RefObject<WorkbenchRoomCommandSync>;
  readonly setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  readonly onClearRunError: (() => void) | undefined;
  readonly onBatchApplied: (() => void) | undefined;
}

export interface WorkbenchAuthoringReducerApi {
  readonly state: WorkbenchAuthoringState;
  /** The state after the last action, before React renders it. */
  readonly stateRef: React.RefObject<WorkbenchAuthoringState>;
  readonly dispatch: React.Dispatch<WorkbenchAuthoringAction>;
  readonly authoredDocument: AuthoredGraphDocument;
  readonly nodeOverlays: NodeOverlays;
  readonly authoringError: string | null;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly nodeOverlaysRef: React.RefObject<NodeOverlays>;
  readonly applyAuthoringCommands: (
    commands: readonly GraphCommand[],
    options?: AuthoringCommandOptions,
  ) => void;
  /**
   * Apply a batch of authoring commands and settle only when the Project room
   * has confirmed its receipt and the local head covers it (or immediately for
   * a local draft / `syncRoom: false`). Rejects when blocked, locally invalid,
   * unmapped, disconnected, or rejected by the server.
   */
  readonly commitAuthoringCommands: (
    commands: readonly GraphCommand[],
    options?: AuthoringCommandOptions,
  ) => Promise<AuthoringCommitResult>;
  readonly replaceDocument: (
    document: AuthoredGraphDocument,
    nodeOverlays?: NodeOverlays,
  ) => void;
  readonly applyNodesSnapshot: (snapshot: {
    readonly selectedNodeIds: ReadonlySet<string>;
    readonly positionOverrides: Readonly<Record<string, XYPosition>>;
    readonly nodeOverlays: NodeOverlays;
  }) => void;
  readonly selectedNodeIdSet: ReadonlySet<string>;
  readonly setSelectedNodeIdSet: React.Dispatch<
    React.SetStateAction<ReadonlySet<string>>
  >;
  readonly selectedEdgeIdSet: ReadonlySet<string>;
  readonly setSelectedEdgeIdSet: React.Dispatch<
    React.SetStateAction<ReadonlySet<string>>
  >;
  readonly selectedCardIdSet: ReadonlySet<string>;
  readonly setSelectedCardIdSet: React.Dispatch<
    React.SetStateAction<ReadonlySet<string>>
  >;
  readonly selectedNoteIdSet: ReadonlySet<string>;
  readonly setSelectedNoteIdSet: React.Dispatch<
    React.SetStateAction<ReadonlySet<string>>
  >;
  readonly selectedGraphIdSet: ReadonlySet<string>;
  readonly setSelectedGraphIdSet: React.Dispatch<
    React.SetStateAction<ReadonlySet<string>>
  >;
  readonly positionOverrides: Readonly<Record<string, XYPosition>>;
  readonly setPositionOverrides: React.Dispatch<
    React.SetStateAction<Readonly<Record<string, XYPosition>>>
  >;
  readonly fitRevision: number;
  readonly requestCanvasRefit: () => void;
  readonly clearAuthoringError: () => void;
  readonly dismissAuthoringError: (message: string) => void;
}

function isStateUpdater<T>(
  update: React.SetStateAction<T>,
): update is (prevState: T) => T {
  return typeof update === "function";
}

function resolveSetState<T>(update: React.SetStateAction<T>, current: T): T {
  if (isStateUpdater(update)) return update(current);
  return update;
}

type QueuedCommandEffect =
  | {
      readonly kind: "effect";
      readonly effect: WorkbenchAuthoringEffect;
    }
  | {
      readonly kind: "trackedSync";
      readonly commands: readonly GraphCommand[];
      readonly before: AuthoredGraphDocument;
      readonly resolve: (result: AuthoringCommitResult) => void;
      readonly reject: (error: unknown) => void;
    };

function runAuthoringEffect(
  effect: WorkbenchAuthoringEffect,
  deps: LiveAuthoringDeps,
): void {
  switch (effect.kind) {
    case "reportBlockedError":
      deps.setRunError(effect.message);
      return;
    case "clearRunError":
      deps.setRunError(null);
      deps.onClearRunError?.();
      return;
    case "syncRoomCommands":
      deps.roomCommandSyncRef.current.submitLocal(
        effect.commands,
        effect.before,
      );
      return;
    case "batchApplied":
      deps.onBatchApplied?.();
      return;
    default: {
      const unreachable: never = effect;
      return unreachable;
    }
  }
}

export function useWorkbenchAuthoringReducer(
  deps: WorkbenchAuthoringReducerDeps,
): WorkbenchAuthoringReducerApi {
  const {
    localAuthoringEnabledRef,
    localAuthoringBlockedMessageRef,
    nodeRegistryRef,
    nodeRegistry = null,
    roomCommandSyncRef,
    setRunError,
    onClearRunError,
    onBatchApplied,
  } = deps;

  const [initialState] = React.useState(initialWorkbenchAuthoringState);
  const stateRef = React.useRef(initialState);
  const authoredDocumentRef = React.useRef(initialState.document);
  const nodeOverlaysRef = React.useRef(initialState.nodeOverlays);
  const commandEffectsRef = React.useRef<WorkbenchAuthoringEffect[]>([]);
  const pendingCommandEffectsRef = React.useRef<QueuedCommandEffect[]>([]);
  const flushingCommandEffectsRef = React.useRef(false);
  const liveDepsRef = React.useRef<LiveAuthoringDeps>({
    localAuthoringEnabledRef,
    localAuthoringBlockedMessageRef,
    nodeRegistryRef,
    nodeRegistry,
    roomCommandSyncRef,
    setRunError,
    onClearRunError,
    onBatchApplied,
  });

  // Writes the refs inside the reducer call, which runs on dispatch, so a
  // later command in the same turn reads the document the previous one produced.
  const reducer = React.useCallback(
    (
      state: WorkbenchAuthoringState,
      action: WorkbenchAuthoringAction,
      exec: (effect: WorkbenchAuthoringEffect) => void,
    ) => {
      const next = workbenchAuthoringReducer(
        state,
        action,
        action.kind === "applyCommands"
          ? (effect) => commandEffectsRef.current.push(effect)
          : exec,
      );
      stateRef.current = next;
      authoredDocumentRef.current = next.document;
      nodeOverlaysRef.current = next.nodeOverlays;
      return next;
    },
    [],
  );

  const runEffect = React.useCallback((effect: WorkbenchAuthoringEffect) => {
    runAuthoringEffect(effect, liveDepsRef.current);
  }, []);

  const [state, dispatch] = useEffectReducer(reducer, initialState, runEffect);

  const syncLiveDeps = React.useCallback(() => {
    liveDepsRef.current = {
      localAuthoringEnabledRef,
      localAuthoringBlockedMessageRef,
      nodeRegistryRef,
      nodeRegistry,
      roomCommandSyncRef,
      setRunError,
      onClearRunError,
      onBatchApplied,
    };
  }, [
    localAuthoringBlockedMessageRef,
    localAuthoringEnabledRef,
    nodeRegistry,
    nodeRegistryRef,
    onBatchApplied,
    onClearRunError,
    roomCommandSyncRef,
    setRunError,
  ]);

  const drainCommandEffects = React.useCallback(() => {
    if (flushingCommandEffectsRef.current) return;
    flushingCommandEffectsRef.current = true;
    try {
      while (pendingCommandEffectsRef.current.length > 0) {
        const entry = pendingCommandEffectsRef.current.shift()!;
        if (entry.kind === "effect") {
          runAuthoringEffect(entry.effect, liveDepsRef.current);
          continue;
        }
        const submitTracked =
          liveDepsRef.current.roomCommandSyncRef.current.submitLocalTracked;
        if (!submitTracked) {
          entry.reject(
            new AuthoringCommitError(
              "not_connected",
              "Tracked room sync is not available.",
            ),
          );
          continue;
        }
        try {
          Promise.resolve(submitTracked(entry.commands, entry.before)).then(
            entry.resolve,
            entry.reject,
          );
        } catch (error: unknown) {
          entry.reject(error);
        }
      }
    } catch (error: unknown) {
      const remaining = pendingCommandEffectsRef.current.splice(0);
      for (const entry of remaining) {
        if (entry.kind === "trackedSync") {
          entry.reject(error);
        }
      }
      throw error;
    } finally {
      flushingCommandEffectsRef.current = false;
    }
  }, []);

  const dispatchAction = React.useCallback(
    (action: WorkbenchAuthoringAction) => {
      syncLiveDeps();
      let commandEffects: WorkbenchAuthoringEffect[] = [];
      let dispatched = false;
      try {
        dispatch(action);
        dispatched = true;
      } finally {
        if (action.kind === "applyCommands") {
          // A gesture can apply several batches in one turn. Submit this one
          // before control returns, so the room hears them in order.
          commandEffects = commandEffectsRef.current.splice(0);
        }
      }
      if (dispatched && commandEffects.length > 0) {
        for (const effect of commandEffects) {
          pendingCommandEffectsRef.current.push({ kind: "effect", effect });
        }
        drainCommandEffects();
      }
    },
    [dispatch, drainCommandEffects, syncLiveDeps],
  );

  const applyAuthoringCommands = React.useCallback(
    (commands: readonly GraphCommand[], options?: AuthoringCommandOptions) => {
      const registry = nodeRegistryRef ? nodeRegistryRef.current : nodeRegistry;
      dispatchAction({
        kind: "applyCommands",
        commands,
        options,
        localAuthoringEnabled: localAuthoringEnabledRef.current,
        blockedMessage: localAuthoringBlockedMessageRef.current,
        nodeRegistry: registry,
      });
    },
    [
      dispatchAction,
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      nodeRegistry,
      nodeRegistryRef,
    ],
  );

  const commitAuthoringCommands = React.useCallback(
    (
      commands: readonly GraphCommand[],
      options?: AuthoringCommandOptions,
    ): Promise<AuthoringCommitResult> => {
      if (commands.length === 0) {
        return Promise.resolve({ kind: "noop" });
      }
      syncLiveDeps();
      const registry = nodeRegistryRef ? nodeRegistryRef.current : nodeRegistry;
      const action: WorkbenchAuthoringAction = {
        kind: "applyCommands",
        commands,
        options,
        localAuthoringEnabled: localAuthoringEnabledRef.current,
        blockedMessage: localAuthoringBlockedMessageRef.current,
        nodeRegistry: registry,
      };
      let commandEffects: WorkbenchAuthoringEffect[] = [];
      let dispatched = false;
      try {
        dispatch(action);
        dispatched = true;
      } finally {
        commandEffects = commandEffectsRef.current.splice(0);
      }
      if (!dispatched) {
        return Promise.reject(
          new AuthoringCommitError(
            "invalid_command",
            "The change could not be applied.",
          ),
        );
      }

      let blockedMessage: string | null = null;
      let batchApplied = false;
      let trackedCommit: Promise<AuthoringCommitResult> | null = null;

      for (const effect of commandEffects) {
        if (effect.kind === "reportBlockedError") {
          blockedMessage = effect.message;
          pendingCommandEffectsRef.current.push({ kind: "effect", effect });
          continue;
        }
        if (effect.kind === "syncRoomCommands") {
          trackedCommit = new Promise<AuthoringCommitResult>(
            (resolve, reject) => {
              pendingCommandEffectsRef.current.push({
                kind: "trackedSync",
                commands: effect.commands,
                before: effect.before,
                resolve,
                reject,
              });
            },
          );
          continue;
        }
        if (effect.kind === "batchApplied") {
          batchApplied = true;
        }
        pendingCommandEffectsRef.current.push({ kind: "effect", effect });
      }

      drainCommandEffects();

      if (blockedMessage !== null) {
        return Promise.reject(
          new AuthoringCommitError("blocked", blockedMessage),
        );
      }
      if (!batchApplied) {
        return Promise.reject(
          new AuthoringCommitError(
            "invalid_command",
            stateRef.current.error ?? "The change could not be applied.",
          ),
        );
      }
      if (trackedCommit !== null) {
        return trackedCommit;
      }
      return Promise.resolve({ kind: "local" });
    },
    [
      dispatch,
      drainCommandEffects,
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      nodeRegistry,
      nodeRegistryRef,
      syncLiveDeps,
    ],
  );

  const replaceDocument = React.useCallback(
    (document: AuthoredGraphDocument, nodeOverlays?: NodeOverlays) => {
      dispatchAction(
        nodeOverlays === undefined
          ? { kind: "replaceDocument", document }
          : { kind: "replaceDocument", document, nodeOverlays },
      );
    },
    [dispatchAction],
  );

  const applyNodesSnapshot = React.useCallback(
    (snapshot: {
      readonly selectedNodeIds: ReadonlySet<string>;
      readonly positionOverrides: Readonly<Record<string, XYPosition>>;
      readonly nodeOverlays: NodeOverlays;
    }) => {
      dispatchAction({ kind: "applyNodesSnapshot", ...snapshot });
    },
    [dispatchAction],
  );

  const setSelectedNodeIdSet = React.useCallback<
    React.Dispatch<React.SetStateAction<ReadonlySet<string>>>
  >(
    (update) => {
      dispatchAction({
        kind: "setSelectedNodeIds",
        ids: resolveSetState(update, stateRef.current.selectedNodeIds),
      });
    },
    [dispatchAction],
  );

  const setSelectedEdgeIdSet = React.useCallback<
    React.Dispatch<React.SetStateAction<ReadonlySet<string>>>
  >(
    (update) => {
      dispatchAction({
        kind: "setSelectedEdgeIds",
        ids: resolveSetState(update, stateRef.current.selectedEdgeIds),
      });
    },
    [dispatchAction],
  );

  const setSelectedCardIdSet = React.useCallback<
    React.Dispatch<React.SetStateAction<ReadonlySet<string>>>
  >(
    (update) => {
      dispatchAction({
        kind: "setSelectedCardIds",
        ids: resolveSetState(update, stateRef.current.selectedCardIds),
      });
    },
    [dispatchAction],
  );

  const setSelectedNoteIdSet = React.useCallback<
    React.Dispatch<React.SetStateAction<ReadonlySet<string>>>
  >(
    (update) => {
      dispatchAction({
        kind: "setSelectedNoteIds",
        ids: resolveSetState(update, stateRef.current.selectedNoteIds),
      });
    },
    [dispatchAction],
  );

  const setSelectedGraphIdSet = React.useCallback<
    React.Dispatch<React.SetStateAction<ReadonlySet<string>>>
  >(
    (update) => {
      dispatchAction({
        kind: "setSelectedGraphIds",
        ids: resolveSetState(update, stateRef.current.selectedGraphIds),
      });
    },
    [dispatchAction],
  );

  const setPositionOverrides = React.useCallback<
    React.Dispatch<React.SetStateAction<Readonly<Record<string, XYPosition>>>>
  >(
    (update) => {
      dispatchAction({
        kind: "setPositionOverrides",
        overrides: resolveSetState(update, stateRef.current.positionOverrides),
      });
    },
    [dispatchAction],
  );

  const requestCanvasRefit = React.useCallback(() => {
    dispatchAction({ kind: "requestCanvasRefit" });
  }, [dispatchAction]);

  const clearAuthoringError = React.useCallback(() => {
    dispatchAction({ kind: "clearError" });
  }, [dispatchAction]);

  const dismissAuthoringError = React.useCallback(
    (message: string) => {
      dispatchAction({ kind: "dismissError", message });
      setRunError((current) => (current === message ? null : current));
    },
    [dispatchAction, setRunError],
  );

  return {
    state,
    stateRef,
    dispatch: dispatchAction,
    authoredDocument: state.document,
    nodeOverlays: state.nodeOverlays,
    authoringError: state.error,
    authoredDocumentRef,
    nodeOverlaysRef,
    applyAuthoringCommands,
    commitAuthoringCommands,
    replaceDocument,
    applyNodesSnapshot,
    selectedNodeIdSet: state.selectedNodeIds,
    setSelectedNodeIdSet,
    selectedEdgeIdSet: state.selectedEdgeIds,
    setSelectedEdgeIdSet,
    selectedCardIdSet: state.selectedCardIds,
    setSelectedCardIdSet,
    selectedNoteIdSet: state.selectedNoteIds,
    setSelectedNoteIdSet,
    selectedGraphIdSet: state.selectedGraphIds,
    setSelectedGraphIdSet,
    positionOverrides: state.positionOverrides,
    setPositionOverrides,
    fitRevision: state.fitRevision,
    requestCanvasRefit,
    clearAuthoringError,
    dismissAuthoringError,
  };
}
