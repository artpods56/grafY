"use client";

import * as React from "react";

import { useNodeRegistry } from "@/hooks/use-api";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import {
  artifactViewersFromPresentation,
  presentationFromArtifactViewers,
  type GraphPresentation,
} from "../../artifacts/artifact-viewer";
import {
  useArtifactViewerActivity,
  type ActiveArtifactViewerActivity,
} from "./useArtifactViewerActivity";
export type { ActiveArtifactViewerActivity };
import { configPatchCommands } from "../../authoring/config-commands";
import { nodeOverlaysFromNodes } from "../../authoring/graph-document-adapter";
import { NEW_PROJECT_ROUTE_ID, workbenchProjectPath } from "../../routes";
import { resolveGraphSemantics } from "../../authoring/graph-semantics";
import {
  createGraphDraft,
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
import {
  useArtifactViewerCommands,
  useArtifactViewerState,
} from "../workbench-artifact-viewers";
import {
  editableGraphPresentation,
  createGraphMembershipEdits,
} from "./graph-membership";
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
  const [membership] = React.useState(createGraphMembershipEdits);
  const roomCommandSyncRef = membership.graphEdits;
  const presentationRoomSyncRef = membership.presentationEdits;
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

  const [
    artifactViewers,
    setArtifactViewers,
    artifactViewersRef,
    sceneArtifactViewers,
  ] = useArtifactViewerState({
    nodes: [],
    edges: [],
    bindings: [],
    annotations: [],
    views: [],
  });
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
    setArtifactViewers,
    setRunError,
    onBatchApplied: onAuthoringBatchApplied,
  });
  const {
    authoredDocument,
    authoredDocumentRef,
    nodeOverlays,
    selectedNodeIdSet,
    selectedEdgeIdSet,
    selectedAgentIds,
    positionOverrides,
    setSelectedNodeIdSet,
    setSelectedEdgeIdSet,
    setSelectedAgentIds,
    applyNodesSnapshot,
    replaceDocument: replaceAuthoredDocument,
    applyAuthoringCommands,
    requestCanvasRefit,
  } = authoring;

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
  // The canvas draws nodes, cards, and annotations out of three stores, and one
  // gesture can hold any mix of them. Anything that moves what is held goes
  // through here so no layer is left holding what the person already let go.
  const canvasSelection = useCanvasSelection({
    setSelectedAgentIds,
    setArtifactViewers,
    setSelectedEdgeIdSet,
    setSelectedNodeIdSet,
  });
  const [artifactViewerActivities, setArtifactViewerActivities] =
    React.useState<Record<string, ActiveArtifactViewerActivity>>({});
  const { viewerActivity, dismissLinkedView } = useArtifactViewerActivity(
    artifactViewerActivities,
    setArtifactViewerActivities,
  );
  const artifactViewerActivityRevisionRef = React.useRef(0);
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

  const viewerCommands = useArtifactViewerCommands({
    artifactViewers,
    artifactViewersRef,
    artifactViewerActivityRevisionRef,
    applyAuthoringCommands,
    authoredDocumentRef,
    localAuthoringBlockedMessageRef,
    localAuthoringEnabledRef,
    presentationRoomSyncRef,
    setArtifactViewerActivities,
    setArtifactViewers,
    setRunError,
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
  const replacePresentation = React.useCallback(
    (presentation: GraphPresentation) => {
      membership.setPending(null);
      setArtifactViewers(artifactViewersFromPresentation(presentation));
    },
    [membership, setArtifactViewers],
  );
  /**
   * The artifact-card layer is replaced whole whenever the active graph changes, and both
   * the canvas and the save body read this one value, so they cannot disagree about whose
   * cards are current and a graph opened earlier in the session cannot ride into this
   * save. A presentation that still reached the request holding references the document
   * dropped is filtered in `createGraphDraft`.
   */
  const storedPresentation = React.useMemo(
    () => presentationFromArtifactViewers(sceneArtifactViewers),
    [sceneArtifactViewers],
  );
  const sharedPresentation = React.useMemo(
    () =>
      editableGraphPresentation(authoredDocument, storedPresentation, registry),
    [authoredDocument, storedPresentation, registry],
  );
  // Freeze legacy membership locally before the next gesture. The normal
  // presentation commit persists it when the person edits the canvas.
  React.useLayoutEffect(() => {
    if (sharedPresentation === storedPresentation) return;
    setArtifactViewers((current) => {
      if (current !== artifactViewers) return current;
      if (
        storedPresentation.annotations.some(
          (a) => a.kind === "section" && a.member_ids == null,
        )
      ) {
        membership.setPending(() => artifactViewersRef.current);
      }
      return {
        ...current,
        annotations: current.annotations.map((annotation, index) => {
          const memberIds = sharedPresentation.annotations[index]?.member_ids;
          if (
            memberIds == null ||
            memberIds === storedPresentation.annotations[index]?.member_ids
          )
            return annotation;
          return { ...annotation, data: { ...annotation.data, memberIds } };
        }),
      };
    });
  }, [
    artifactViewers,
    artifactViewersRef,
    membership,
    setArtifactViewers,
    sharedPresentation,
    storedPresentation,
  ]);
  const currentExecutionFingerprint = React.useMemo(
    () =>
      savedGraphExecutionFingerprint(
        createGraphDraft(authoredDocument, sharedPresentation),
      ),
    [authoredDocument, sharedPresentation],
  );
  const updateDocumentName = React.useCallback(
    (name: string) => {
      applyAuthoringCommands([{ kind: "rename_graph", name }]);
    },
    [applyAuthoringCommands],
  );
  const { annotations: selectedAnnotationLayer, nodes: viewerNodes } =
    artifactViewers;
  const selectedNodeIds = React.useMemo(
    () =>
      selectedCardIds(nodes, selectedAgentIds, {
        nodes: viewerNodes,
        annotations: selectedAnnotationLayer,
      }),
    [nodes, selectedAgentIds, selectedAnnotationLayer, viewerNodes],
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
    presentation: sharedPresentation,
    executionRunning,
    isExecutionRunning,
    replaceDocument,
    replacePresentation,
    updateDocumentName,
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses,
    clearPendingConnectionRoute,
    clearRunError,
    closeNodeLibrary,
    requestCanvasRefit,
    refreshNodeRegistry,
    applyAuthoringCommands,
    setArtifactViewers,
    authoredDocumentRef,
    setRunError,
    canEditProject,
    canCreateProject,
    canvasReady,
    selectedNodeIds,
    screenToCanvasPoint,
    cellToWorldOrigin,
    roomCommandSyncRef: membership.authoring,
    presentationRoomSyncRef: membership.presentation,
  });
  const {
    activeGraph,
    isDirty,
    projectRoom,
    openGraphId,
    projectEditsTrusted,
    localAuthoringEnabled,
    localAuthoringBlockedMessage,
    callTrail,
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
    projectId,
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
    openGraphId,
    callTrail,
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
      projectId,
      draftSessionRef.current,
    );
    draftSessionRef.current = draftSession;
    placementProjectIdRef.current = projectId;
    canvasTargetRef.current = canvasPlacementTarget({
      projectId,
      graphId: openGraphId,
      draftSessionId: String(draftSession),
    });
    localAuthoringBlockedMessageRef.current = localAuthoringBlockedMessage;
    executionRunningRef.current = run.isExecutionRunning;
    runErrorBridgeRef.current = {
      set: run.setRunError,
      clear: run.clearRunError,
    };
  }, [
    localAuthoringBlockedMessage,
    localAuthoringEnabled,
    openGraphId,
    projectId,
    run.clearRunError,
    run.isExecutionRunning,
    run.setRunError,
  ]);

  return {
    retryWindowSizes,
    windowSizes,
    projectId,
    registry,
    registryError,
    permissions,
    // Bridges and refs the canvas controller writes through.
    localAuthoringEnabledRef,
    canvasTargetRef,
    presentationRoomSyncRef,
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
    sceneArtifactViewers,
    nodes,
    edges,
    nodesRef,
    edgesRef,
    artifactViewers,
    setArtifactViewers,
    artifactViewersRef,
    storedPresentation,
    sharedPresentation,
    currentExecutionFingerprint,
    canvasSelection,
    selectedNodeIds,
    selectedNodeIdsRef,
    nodeTitles,
    artifactViewerActivities,
    setArtifactViewerActivities,
    viewerActivity,
    dismissLinkedView,
    viewerCommands,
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
