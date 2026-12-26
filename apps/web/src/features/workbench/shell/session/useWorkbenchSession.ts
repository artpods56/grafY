"use client";

import * as React from "react";

import { useNodeRegistry } from "@/hooks/use-api";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import {
  useCardActivity,
  type ActiveArtifactCardActivity,
} from "./useCardActivity";
export type { ActiveArtifactCardActivity };
import { configPatchCommands } from "../../authoring/config-commands";
import { nodeOverlaysFromNodes } from "../../authoring/graph-document-adapter";
import { NEW_PROJECT_ROUTE_ID, workbenchProjectPath } from "../../routes";
import { resolveGraphSemantics } from "../../authoring/graph-semantics";
import {
  createCanvasDraft,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";
import {
  hydrateAuthoredGraphDocument,
  savedGraphExecutionFingerprint,
} from "../../authoring/saved-graph";
import type {
  CanvasFitViewOptions,
  WorkflowEdge,
  WorkflowNodeConfig,
  XYPosition,
} from "../../authoring/types";
import { useCollectionSparePlug } from "../../authoring/useCollectionSparePlug";
import { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import type { WorkbenchRoomCommandSync } from "../../authoring/workbench-authoring-commands";
import { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import { useNodeCommands } from "../../authoring/workbench-node-commands";
import { useCanvasLab } from "../../cell-canvas/CanvasLabProvider";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import { cellToWorldOrigin } from "../../cell-canvas/cell-model";
import { useWorkbenchSyncReducer } from "../../collaboration/useWorkbenchSyncReducer";
import type { WorkflowNode } from "../../execution/execution-plan";
import { useNodeSecrets } from "../../execution/useNodeSecrets";
import { savedGraphRunBlockedReason } from "../../execution/useRunExecution";
import { useTiffWindowSizes } from "../run/use-tiff-window-sizes";
import { useWorkbenchRunReducer } from "../../execution/useWorkbenchRunReducer";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import {
  advanceDraftSession,
  canvasPlacementTarget,
  type CanvasPlacementTarget,
} from "../initiatingGraphPlacement";
import { useCardLayer, useCardLayerCommands } from "../workbench-card-layer";
import { selectedCardIds } from "./selection-model";
import {
  canRunSavedGraph as savedGraphCanRun,
  EMPTY_PROJECT_CATALOG,
  nextProjectCatalog,
  projectRegistry,
  workbenchPermissions,
  type ProjectCatalog,
} from "./session-model";
import { useShellUiStore } from "./useShellUiStore";

export interface WorkbenchSessionInput {
  readonly workspaceId: string;
  readonly workspaceSlug: string;
  /** The Project the address names, or null on `/projects/new` (a draft). */
  readonly projectId: string | null;
  readonly useMode: boolean;
}

/**
 * One owner for everything the Workbench knows about the open Project: the
 * registry with the Project's own catalog, the authored document and its
 * hydrated nodes, the artifact-card layer, selection, credentials, the room
 * sync and the Runs, plus the shell UI state around the canvas.
 *
 * Authoring, sync and runs need each other: authoring submits through the
 * room, the room needs the document, runs need both, and authoring reports
 * errors through runs. The bridge refs that close that loop live here and
 * nowhere else, filled in one layout pass after each render.
 */
export function useWorkbenchSession({
  workspaceId,
  workspaceSlug,
  projectId,
  useMode,
}: WorkbenchSessionInput) {
  const {
    data: apiRegistry,
    error: registryError,
    mutate: refreshNodeRegistry,
  } = useNodeRegistry(workspaceId);
  /**
   * The Project head that names the catalog is read by the sync hook further
   * down, but the registry it shapes is needed before that hook: the hydrated
   * nodes feed the credential statuses and the held ids the sync hook takes.
   * So the catalog is the one value carried back up the render. When the sync
   * hook offers a different one, this render adopts it and React renders
   * again before committing, so no commit pairs a new head with an old
   * registry. Moving it to an effect would let the route and secret effects
   * run once against the old registry.
   */
  const [heldCatalog, setHeldCatalog] = React.useState<ProjectCatalog>(
    EMPTY_PROJECT_CATALOG,
  );
  const registry = React.useMemo(
    () => projectRegistry(apiRegistry, heldCatalog),
    [apiRegistry, heldCatalog],
  );
  const { setPanelOpen: setLabPanelOpen } = useCanvasLab();
  const { workspace } = useWorkspaceContext();
  const permissions = React.useMemo(
    () =>
      workbenchPermissions(
        workspace.capabilities,
        workbenchProjectPath(workspaceSlug, projectId ?? NEW_PROJECT_ROUTE_ID),
        useMode,
      ),
    [workspace.capabilities, workspaceSlug, projectId, useMode],
  );
  const { canCreateProject, canEditProject, canStartRun } = permissions;

  // A Run starting or ending reaches the authoring gate through the run
  // hook's own layout pass (`onRunningChange`), never by copying it here
  // during render.
  const [executionRunning, setExecutionRunning] = React.useState(false);
  const executionRunningRef = React.useRef<() => boolean>(() => false);
  const isExecutionRunning = React.useCallback(
    () => executionRunningRef.current(),
    [],
  );
  const localAuthoringEnabledRef = React.useRef(
    projectId === null && canCreateProject,
  );
  const draftSessionRef = React.useRef(1);
  const placementProjectIdRef = React.useRef<string | null>(projectId);
  const canvasTargetRef = React.useRef<CanvasPlacementTarget | null>(
    projectId === null ? { kind: "draft", sessionId: "1" } : null,
  );
  const localAuthoringBlockedMessageRef = React.useRef(
    "Editing is unavailable until this Project is synchronized.",
  );
  const roomCommandSyncRef = React.useRef<WorkbenchRoomCommandSync>({
    submitLocal: () => undefined,
  });
  const [cleanupPanelOpen, setCleanupPanelOpen] = React.useState(false);
  const closeGridPanel = React.useCallback(() => {
    setLabPanelOpen(false);
    setCleanupPanelOpen(false);
  }, [setCleanupPanelOpen, setLabPanelOpen]);
  const runErrorBridgeRef = React.useRef<{
    set: React.Dispatch<React.SetStateAction<string | null>>;
    clear: () => void;
  }>({ set: () => {}, clear: () => {} });
  const setRunError = React.useCallback<
    React.Dispatch<React.SetStateAction<string | null>>
  >((error) => runErrorBridgeRef.current.set(error), []);
  const clearRunError = React.useCallback(
    () => runErrorBridgeRef.current.clear(),
    [],
  );

  const shellUiStore = useShellUiStore<
    ContextualDiscoverySession,
    CanvasMenuRequest
  >({
    onCloseGridPanel: closeGridPanel,
  });
  const {
    resetForProject: resetShellUiForProject,
    onAuthoringBatchApplied,
    setPendingConnectionRoute,
    setLibraryOpen,
  } = shellUiStore.actions;
  React.useLayoutEffect(() => {
    resetShellUiForProject();
  }, [projectId, resetShellUiForProject, workspaceId]);
  const authoring = useWorkbenchAuthoringReducer({
    localAuthoringEnabledRef,
    localAuthoringBlockedMessageRef,
    nodeRegistry: registry ?? null,
    roomCommandSyncRef,
    setRunError,
    onBatchApplied: onAuthoringBatchApplied,
  });
  const {
    authoredDocument,
    authoredDocumentRef,
    nodeOverlays,
    selectedNodeIdSet,
    selectedEdgeIdSet,
    positionOverrides,
    setSelectedNodeIdSet,
    setSelectedEdgeIdSet,
    setSelectedCardIdSet,
    setSelectedNoteIdSet,
    selectedGraphIdSet,
    setSelectedGraphIdSet,
    applyNodesSnapshot,
    replaceDocument: replaceAuthoredDocument,
    applyAuthoringCommands,
    requestCanvasRefit,
  } = authoring;
  const {
    cardLayer,
    scene: sceneCardLayer,
    cardLayerRef,
  } = useCardLayer(authoring.state, authoring.stateRef);

  const graphSemantics = React.useMemo(
    () => (registry ? resolveGraphSemantics(authoredDocument, registry) : null),
    [authoredDocument, registry],
  );
  const hydratedDocument = React.useMemo(
    () =>
      registry
        ? hydrateAuthoredGraphDocument(
            authoredDocument,
            registry,
            [],
            graphSemantics ?? undefined,
          )
        : { nodes: [], edges: [] },
    [authoredDocument, graphSemantics, registry],
  );
  const nodesRef = React.useRef<WorkflowNode[]>([]);
  const edgesRef = React.useRef<WorkflowEdge[]>([]);
  const sceneNodes = React.useMemo<WorkflowNode[]>(
    () =>
      hydratedDocument.nodes.map((node) => {
        return {
          ...node,
          position: positionOverrides[node.id] ?? node.position,
          data: {
            ...node.data,
            ...(nodeOverlays[node.id] ?? {}),
            mappedInputPorts:
              graphSemantics?.nodes.get(node.id)?.mappedInputPorts ?? [],
          },
        };
      }),
    [graphSemantics, hydratedDocument.nodes, nodeOverlays, positionOverrides],
  );
  const nodes = React.useMemo<WorkflowNode[]>(
    () =>
      sceneNodes.map((node) => ({
        ...node,
        selected: selectedNodeIdSet.has(node.id),
      })),
    [sceneNodes, selectedNodeIdSet],
  );
  const sceneEdges = hydratedDocument.edges;
  const edges = React.useMemo<WorkflowEdge[]>(
    () =>
      sceneEdges.map((edge) => ({
        ...edge,
        selected: selectedEdgeIdSet.has(edge.id),
      })),
    [sceneEdges, selectedEdgeIdSet],
  );
  React.useLayoutEffect(() => {
    nodesRef.current = nodes;
    edgesRef.current = edges;
  }, [edges, nodes]);
  const setNodes = React.useCallback<
    React.Dispatch<React.SetStateAction<WorkflowNode[]>>
  >(
    (action) => {
      const currentNodes = nodesRef.current;
      const nextNodes =
        typeof action === "function" ? action(currentNodes) : action;
      nodesRef.current = nextNodes;
      const positionOverrides: Record<string, XYPosition> = {};
      const authoredNodesById = new Map(
        authoredDocumentRef.current.nodes.map((node) => [node.id, node]),
      );
      for (const node of nextNodes) {
        const authoredNode = authoredNodesById.get(node.id);
        if (
          authoredNode &&
          (authoredNode.position.x !== node.position.x ||
            authoredNode.position.y !== node.position.y)
        ) {
          positionOverrides[node.id] = { ...node.position };
        }
      }
      applyNodesSnapshot({
        selectedNodeIds: new Set(
          nextNodes.filter((node) => node.selected).map((node) => node.id),
        ),
        positionOverrides,
        nodeOverlays: nodeOverlaysFromNodes(nextNodes),
      });
    },
    [applyNodesSnapshot, authoredDocumentRef],
  );
  // Nodes, wires, cards, notes and frames each have their own selection, and one
  // gesture can hold any mix of them. Anything that moves what is held goes
  // through here so no layer is left holding what the person already let go.
  const canvasSelection = useCanvasSelection({
    setSelectedCardIdSet,
    setSelectedEdgeIdSet,
    setSelectedGraphIdSet,
    setSelectedNodeIdSet,
    setSelectedNoteIdSet,
  });
  const [artifactCardActivities, setArtifactCardActivities] = React.useState<
    Record<string, ActiveArtifactCardActivity>
  >({});
  const { cardActivity, dismissLinkedView } = useCardActivity(
    artifactCardActivities,
    setArtifactCardActivities,
  );
  const artifactCardActivityRevisionRef = React.useRef(0);
  const secrets = useNodeSecrets(workspaceId, sceneNodes);
  const {
    nodeSecretStatuses,
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses,
    forgetNodeSecretStatuses,
  } = secrets;
  const [cellCanvasHandle, setCellCanvasHandle] =
    React.useState<CellCanvasHandle | null>(null);
  const canvasReady = cellCanvasHandle !== null;
  const screenToCanvasPoint = React.useCallback(
    (point: XYPosition) =>
      cellCanvasHandle?.viewportHandle.screenToWorld(point.x, point.y),
    [cellCanvasHandle],
  );
  const fitCanvasView = React.useCallback(
    ({ nodes, padding, maxZoom, minZoom, glide }: CanvasFitViewOptions) => {
      const motion = glide ? "glide" : "jump";
      if (nodes) {
        cellCanvasHandle?.fitCards(
          nodes.map(({ id }) => id),
          padding,
          maxZoom,
          motion,
        );
      } else {
        cellCanvasHandle?.fitGraph(padding, maxZoom, minZoom, motion);
      }
    },
    [cellCanvasHandle],
  );
  const updateConfigPatch = React.useCallback(
    (nodeId: string, patch: WorkflowNodeConfig) => {
      applyAuthoringCommands(
        configPatchCommands(authoredDocumentRef.current, nodeId, patch),
      );
    },
    [applyAuthoringCommands, authoredDocumentRef],
  );
  const updateConfig = React.useCallback(
    (nodeId: string, name: string, value: unknown) =>
      updateConfigPatch(nodeId, { [name]: value }),
    [updateConfigPatch],
  );

  const cardLayerCommands = useCardLayerCommands({
    cardLayer,
    cardLayerRef,
    artifactCardActivityRevisionRef,
    applyAuthoringCommands,
    authoredDocumentRef,
    localAuthoringBlockedMessageRef,
    localAuthoringEnabledRef,
    setArtifactCardActivities,
    setRunError,
    setSelectedCardIdSet,
    setSelectedNoteIdSet,
  });

  const nodeCommands = useNodeCommands({
    applyAuthoringCommands,
    edges: sceneEdges,
    forgetNodeSecretStatuses,
    nodes: sceneNodes,
    setPendingConnectionRoute,
    setRunError,
  });

  const replaceDocument = React.useCallback(
    (
      nextDocument: AuthoredGraphDocument,
      overlayNodes?: readonly WorkflowNode[],
    ) => {
      const nextNodeIds = new Set(nextDocument.nodes.map((node) => node.id));
      // Run updates can read the replacement before React commits the canvas.
      nodesRef.current =
        overlayNodes === undefined
          ? nodesRef.current.filter((node) => nextNodeIds.has(node.id))
          : [...overlayNodes];
      edgesRef.current = [];
      replaceAuthoredDocument(
        nextDocument,
        overlayNodes === undefined
          ? undefined
          : nodeOverlaysFromNodes(overlayNodes),
      );
    },
    [replaceAuthoredDocument],
  );
  const currentExecutionFingerprint = React.useMemo(
    () => savedGraphExecutionFingerprint(createCanvasDraft(authoredDocument)),
    [authoredDocument],
  );
  const updateDocumentName = React.useCallback(
    (name: string) => {
      applyAuthoringCommands([{ kind: "rename_project", name }]);
    },
    [applyAuthoringCommands],
  );
  const { notes: noteNodes, nodes: cardNodes } = cardLayer;
  const selectedNodeIds = React.useMemo(
    () =>
      selectedCardIds(
        nodes,
        { nodes: cardNodes, notes: noteNodes },
        selectedGraphIdSet,
      ),
    [cardNodes, nodes, noteNodes, selectedGraphIdSet],
  );
  const selectedNodeIdsRef = React.useRef(selectedNodeIds);
  React.useLayoutEffect(() => {
    selectedNodeIdsRef.current = selectedNodeIds;
  }, [selectedNodeIds]);
  const nodeTitles = React.useMemo(
    () =>
      Object.fromEntries(
        sceneNodes.map((node) => [node.id, node.data.spec.title]),
      ),
    [sceneNodes],
  );
  const clearPendingConnectionRoute = React.useCallback(() => {
    setPendingConnectionRoute(null);
  }, [setPendingConnectionRoute]);
  const closeNodeLibrary = React.useCallback(() => {
    setLibraryOpen(false);
  }, [setLibraryOpen]);

  const sync = useWorkbenchSyncReducer({
    workspaceId,
    workspaceSlug,
    projectId,
    registry,
    document: authoredDocument,
    executionRunning,
    isExecutionRunning,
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
    canEditProject,
    canCreateProject,
    canvasReady,
    selectedNodeIds,
    screenToCanvasPoint,
    cellToWorldOrigin,
    roomCommandSyncRef,
  });
  const {
    // `projectId` is the address; this is the Project the canvas follows.
    effectiveProjectId,
    activeGraph,
    isDirty,
    projectRoom,
    projectEditsTrusted,
    localAuthoringEnabled,
    localAuthoringBlockedMessage,
    callPath,
    unsyncedRoomEdits,
  } = sync;

  useCollectionSparePlug({
    enabled: localAuthoringEnabled,
    nodes: sceneNodes,
    edges: sceneEdges,
    origins: authoredDocument.origins,
    applyCommands: applyAuthoringCommands,
  });
  const canRunSavedGraph = savedGraphCanRun({
    hasActiveGraph: activeGraph !== null,
    canStartRun,
    projectEditsTrusted,
    isDirty,
  });
  const runBlockedReason = savedGraphRunBlockedReason({
    activeGraph: activeGraph !== null,
    canStartRun,
    projectEditsTrusted,
    hasUnsyncedRoomEdits: unsyncedRoomEdits,
    isDirty,
  });

  const { windowSizes, retry: retryWindowSizes } = useTiffWindowSizes(
    workspaceId,
    sceneNodes,
    sceneEdges,
    authoredDocument.origins,
  );
  const run = useWorkbenchRunReducer({
    windowSizes,
    workspaceId,
    registryAvailable: Boolean(registry),
    sceneNodes,
    nodes,
    edges,
    origins: authoredDocument.origins,
    projectId: effectiveProjectId,
    activeGraph,
    currentExecutionFingerprint,
    canRunSavedGraph,
    runBlockedReason,
    nodeSecretStatuses,
    roomConnected: projectRoom.status === "ready",
    roomActiveRuns: projectRoom.activeRuns,
    roomRunsRevision: projectRoom.runsRevision,
    roomInstancesRevision: projectRoom.instancesRevision,
    roomInstances: projectRoom.instances,
    callPath,
    setNodes,
    authoringError: authoring.authoringError,
    onClearAuthoringError: authoring.clearAuthoringError,
    onDismissAuthoringError: authoring.dismissAuthoringError,
    onRunningChange: setExecutionRunning,
  });

  const catalog = nextProjectCatalog(heldCatalog, sync.projectCatalog);
  if (catalog !== heldCatalog) setHeldCatalog(catalog);

  React.useLayoutEffect(() => {
    localAuthoringEnabledRef.current = localAuthoringEnabled;
    const draftSession = advanceDraftSession(
      placementProjectIdRef.current,
      effectiveProjectId,
      draftSessionRef.current,
    );
    draftSessionRef.current = draftSession;
    placementProjectIdRef.current = effectiveProjectId;
    canvasTargetRef.current = canvasPlacementTarget({
      projectId: effectiveProjectId,
      draftSessionId: String(draftSession),
      createdFromDraftProjectId: sync.createdFromDraftProjectId,
    });
    localAuthoringBlockedMessageRef.current = localAuthoringBlockedMessage;
    executionRunningRef.current = run.isExecutionRunning;
    runErrorBridgeRef.current = {
      set: run.setRunError,
      clear: run.clearRunError,
    };
  }, [
    effectiveProjectId,
    localAuthoringBlockedMessage,
    localAuthoringEnabled,
    run.clearRunError,
    run.isExecutionRunning,
    run.setRunError,
    sync.createdFromDraftProjectId,
  ]);

  return {
    retryWindowSizes,
    windowSizes,
    projectId: effectiveProjectId,
    registry,
    registryError,
    permissions,
    // Bridges and refs the canvas controller writes through.
    localAuthoringEnabledRef,
    canvasTargetRef,
    setRunError,
    clearRunError,
    // Grid panels the canvas popovers close.
    cleanupPanelOpen,
    setCleanupPanelOpen,
    closeGridPanel,
    // The document, its hydrated nodes and the artifact-card layer.
    authoring,
    shellUiStore,
    graphSemantics,
    sceneNodes,
    sceneEdges,
    sceneCardLayer,
    nodes,
    edges,
    nodesRef,
    edgesRef,
    cardLayer,
    cardLayerRef,
    selectedGraphIds: selectedGraphIdSet,
    currentExecutionFingerprint,
    canvasSelection,
    selectedNodeIds,
    selectedNodeIdsRef,
    nodeTitles,
    artifactCardActivities,
    setArtifactCardActivities,
    cardActivity,
    dismissLinkedView,
    cardLayerCommands,
    nodeCommands,
    updateConfig,
    updateConfigPatch,
    secrets,
    // The canvas handle the sync hook projects presence through.
    cellCanvasHandle,
    setCellCanvasHandle,
    canvasReady,
    screenToCanvasPoint,
    fitCanvasView,
    sync,
    run,
    canRunSavedGraph,
    runBlockedReason,
  };
}

export type WorkbenchSession = ReturnType<typeof useWorkbenchSession>;
