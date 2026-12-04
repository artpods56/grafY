"use client";

import * as React from "react";
import { useSWRConfig } from "swr";
import * as stylex from "@stylexjs/stylex";
import { Toast } from "@base-ui/react/toast";

import { ExecutionHistoryDrawer } from "../execution/ExecutionHistoryDrawer";
import { WorkbenchSidePanel } from "../artifacts/side-panel/WorkbenchSidePanel";
import {
  useWorkbenchSidePanel,
  type SidePanelViewId,
} from "../artifacts/side-panel/workbench-side-panel-state";
import { GraphRoomRecoveryNotice } from "../collaboration/GraphRoomRecoveryNotice";
import type { GlobalIssue } from "./GlobalIssueToastList";
import { useServiceEnginePrompt } from "./use-service-engine-prompt";
import {
  selectionLinkCapability,
  type SelectionLinkCard,
} from "../artifacts/selection-links/selection-links-reducer";
import { useSelectionLinks } from "../artifacts/selection-links/useSelectionLinks";
import { CanvasLabPanel } from "../cell-canvas/CanvasLabPanel";
import { EmptyCanvasStarter } from "./EmptyCanvasStarter";
import {
  advanceDraftSession,
  canvasPlacementTarget,
  type CanvasPlacementTarget,
} from "./initiatingGraphPlacement";
import { workbenchStyles as s } from "./Workbench.styles";
import { COMPACT_CANVAS_QUERY } from "./canvas-host/fit-obstacles";
import { CanvasHost } from "./canvas-host/CanvasHost";
import { useCanvasController } from "./canvas-host/useCanvasController";
import { useCanvasScene } from "./canvas-host/useCanvasScene";
import { DialogHost } from "./dialogs/DialogHost";
import { EmptyProjectPanel } from "./layout/EmptyProjectPanel";
import { NoticeHost } from "./notices/NoticeHost";
import { SelectionBar } from "./toolbar/SelectionBar";
import { ToolDock } from "./toolbar/ToolDock";
import {
  CanvasContextMenu,
  type CanvasMenuActions,
  type CanvasMenuSelection,
} from "./canvas-menu/CanvasContextMenu";
import type { CanvasMenuRequest } from "./canvas-menu/canvas-menu-target";
import { useCanvasMenuTrigger } from "./canvas-menu/useCanvasMenuTrigger";
import {
  NodeMenuRegistry,
  NodeMenuRegistryContext,
} from "./node-menu-registry";
import { type ContextualDiscoverySession } from "../cell-canvas/ContextualNodeDiscovery";
import { createUuid } from "@/features/workbench/authoring/uuid";
import { artifactGroupingDisabledReason } from "../artifacts/artifact-grouping";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import { usePublishWorkbenchChrome } from "./WorkbenchChromeContext";
import { useSharedViewLink } from "./useSharedViewLink";
import { renameProjectRemote } from "@/features/workspaces/graph-actions";
import type { SavedGraphSummary } from "@/lib/api";
import {
  CanvasLabProvider,
  useCanvasLab,
} from "../cell-canvas/CanvasLabProvider";
import { validateConfig } from "../config-ui/config-schema";
import { useNodeSecrets } from "../execution/useNodeSecrets";
import { useWorkbenchAuthoringReducer } from "../authoring/useWorkbenchAuthoringReducer";
import type { WorkbenchRoomCommandSync } from "../authoring/workbench-authoring-commands";
import { PresenceOverlay, toRoomRenameProjectCommand } from "../collaboration";
import {
  useWorkbenchSyncReducer,
  type PresentationRoomSync,
} from "../collaboration/useWorkbenchSyncReducer";
import { savedGraphRunBlockedReason } from "../execution/useRunExecution";
import { useWorkbenchRunReducer } from "../execution/useWorkbenchRunReducer";
import { nodeOverlaysFromNodes } from "../authoring/graph-document-adapter";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  artifactViewersFromPresentation,
  presentationFromArtifactViewers,
  type GraphPresentation,
} from "../artifacts/artifact-viewer";
import { artifactCardConnectionValue } from "../artifacts/artifact-connections";
import {
  collectArtifactCardRefs,
  originBelongsToCard,
  selectionCollectsIntoSequence,
} from "../artifacts/artifact-card";
import {
  hydrateAuthoredGraphDocument,
  savedGraphExecutionFingerprint,
} from "../authoring/saved-graph";
import { resolveGraphSemantics } from "../authoring/graph-semantics";
import { type ArtifactViewerActivity } from "../artifacts/artifact-interactions";
import {
  COLLECTION_PORT,
  collectDisabledReason,
  collectionsWithoutSpare,
  isCollectionSpec,
  type CollectionSource,
} from "../authoring/collection";
import {
  workflowNodeIsSupported,
  type CanvasFitViewOptions,
  type WorkflowEdge,
  type WorkflowNodeConfig,
  type XYPosition,
} from "../authoring/types";
import {
  createGraphDraft,
  type AuthoredGraphDocument,
} from "../authoring/graph-document";
import { type WorkflowNode } from "../execution/execution-plan";
import { workbenchProjectPath } from "../routes";
import { useNodeRegistry, useOperatorStatus } from "@/hooks/use-api";
import { useOptionalAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useMediaQuery } from "@/hooks/use-media-query";
import { GraphSwitcher } from "../authoring/GraphSwitcher";
import {
  useArtifactViewerCommands,
  useArtifactViewerState,
} from "./workbench-artifact-viewers";
import { useCanvasSelection } from "../authoring/workbench-canvas-selection";
import type { CellCanvasHandle } from "../cell-canvas/CellCanvas";
import { CanvasZoomControls } from "../cell-canvas/CanvasZoomControls";
import { cardWorldRect, cellToWorldOrigin } from "../cell-canvas/cell-model";
import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  partitionCellSelection,
} from "./workbench-cell-canvas";
import { useNodeCommands } from "../authoring/workbench-node-commands";
import { useArtifactCardCommands } from "./workbench-artifact-cards";
import {
  newNodeKind,
  registryWithProjectGraphs,
} from "../authoring/project-graphs";
import {
  copyNodeSettings,
  pasteSettingsReason,
  settingsPastePatch,
  type CopiedNodeSettings,
} from "../authoring/node-settings-clipboard";
import { type GraphDefinition } from "@/lib/api";

const WORKBENCH_FIT_VIEW: CanvasFitViewOptions = {
  padding: 0.25,
  maxZoom: 0.88,
};

interface WorkbenchProps {
  workspaceId: string;
  workspaceSlug: string;
  /**
   * The Project this address names, or null on the `/projects/new` route, where
   * the canvas holds a draft until the first save makes it a Project. The Graphs
   * the person can open are inside the Project, so the address never names one.
   */
  initialProjectId: string | null;
}

interface ActiveArtifactViewerActivity {
  activity: ArtifactViewerActivity;
  revision: number;
}

export function Workbench(props: WorkbenchProps) {
  // An Operator gets the Canvas lab in production too, to try appearance
  // and routing on real graphs; it only changes their own view.
  const userId = useOptionalAuthSession()?.session?.user_id;
  const { data: operatorStatus } = useOperatorStatus(userId);
  return (
    <React.Suspense fallback={null}>
      <CanvasLabProvider operator={operatorStatus?.is_operator === true}>
        <WorkbenchBody {...props} />
      </CanvasLabProvider>
    </React.Suspense>
  );
}

function WorkbenchBody({
  workspaceId,
  workspaceSlug,
  initialProjectId,
}: WorkbenchProps) {
  // The address names a Project; the Graphs live inside it.
  const projectId = initialProjectId;
  const { mutate: mutateCache } = useSWRConfig();
  const [toastManager] = React.useState(() => Toast.createToastManager());
  const {
    data: apiRegistry,
    error: registryError,
    mutate: refreshNodeRegistry,
  } = useNodeRegistry(workspaceId);
  /**
   * What the open Project adds to the node catalog: its boundary operators and
   * one call node per sibling Graph. Nothing here is a registered operator, so
   * the registry the canvas hydrates against is the API's plus this. It is held
   * as state because the Project head is read further down, and it only moves
   * when the catalog entries move, not on every accepted command.
   */
  const [projectCatalog, setProjectCatalog] = React.useState<{
    key: string;
    graphs: readonly GraphDefinition[];
    openGraphId: string | null;
  }>({ key: "", graphs: [], openGraphId: null });
  const registry = React.useMemo(
    () =>
      apiRegistry
        ? registryWithProjectGraphs(
            apiRegistry,
            projectCatalog.graphs,
            projectCatalog.openGraphId,
          )
        : apiRegistry,
    [apiRegistry, projectCatalog],
  );
  const {
    enabled: canvasLabEnabled,
    settings: cellLook,
    routing: cellRouting,
    panelOpen: labPanelOpen,
    setPanelOpen: setLabPanelOpen,
  } = useCanvasLab();
  const { workspace } = useWorkspaceContext();
  const canCreateProject = workspace.capabilities.includes("create_project");
  const managePacksHref = workspace.capabilities.includes("manage_packs")
    ? `/workspaces/${encodeURIComponent(workspaceSlug)}/settings#tool-packs`
    : undefined;
  const credentialsSettingsHref = `/workspaces/${encodeURIComponent(workspaceSlug)}/settings#credentials`;
  const canManageSecrets = workspace.capabilities.includes("manage_secrets");
  const canEditProject = workspace.capabilities.includes("edit_project");
  const canStartRun = workspace.capabilities.includes("start_run");
  const canCancelRun = workspace.capabilities.includes("cancel_run");
  const canDeleteProject = workspace.capabilities.includes("delete_project");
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
  const presentationRoomSyncRef = React.useRef<PresentationRoomSync>({
    submitReplace: () => undefined,
    submitMove: () => undefined,
    submitMoveAnnotations: () => undefined,
  });
  const closeGraphBrowserRef = React.useRef(() => {});
  const onCloseGraphBrowser = React.useCallback(
    () => closeGraphBrowserRef.current(),
    [],
  );
  const [cleanupPanelOpen, setCleanupPanelOpen] = React.useState(false);
  const cleanupWrapRef = React.useRef<HTMLDivElement | null>(null);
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

  const [artifactViewers, setArtifactViewers, artifactViewersRef] =
    useArtifactViewerState({
      nodes: [],
      edges: [],
      bindings: [],
      annotations: [],
    });
  const authoring = useWorkbenchAuthoringReducer<
    ContextualDiscoverySession,
    CanvasMenuRequest
  >({
    localAuthoringEnabledRef,
    localAuthoringBlockedMessageRef,
    nodeRegistry: registry ?? null,
    roomCommandSyncRef,
    setArtifactViewers,
    setRunError,
    onCloseGraphBrowser,
    onCloseGridPanel: closeGridPanel,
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
    canvasUpload,
    collapsedAppendices,
    configSections,
    fitRevision,
    libraryOpen,
    libraryInsertAt,
    setLibraryOpen,
    toggleLibrary,
    shapesMenuOpen,
    toggleShapesMenu,
    canvasMenu,
    openContextMenu,
    closeContextMenu,
    openContextualDiscovery,
    closeContextualDiscovery,
    closeCanvasPopovers,
    pendingConnectionRoute,
    setPendingConnectionRoute,
    pendingFolderDrop,
    setPendingFolderDrop,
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
  const nodes = React.useMemo<WorkflowNode[]>(
    () =>
      hydratedDocument.nodes.map((node) => {
        return {
          ...node,
          position: positionOverrides[node.id] ?? node.position,
          selected: selectedNodeIdSet.has(node.id),
          data: {
            ...node.data,
            ...(nodeOverlays[node.id] ?? {}),
            mappedInputPorts:
              graphSemantics?.nodes.get(node.id)?.mappedInputPorts ?? [],
          },
        };
      }),
    [
      graphSemantics,
      hydratedDocument.nodes,
      nodeOverlays,
      positionOverrides,
      selectedNodeIdSet,
    ],
  );
  const edges = React.useMemo<WorkflowEdge[]>(
    () =>
      hydratedDocument.edges.map((edge) => ({
        ...edge,
        selected: selectedEdgeIdSet.has(edge.id),
      })),
    [hydratedDocument.edges, selectedEdgeIdSet],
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
  const [nodeMenus] = React.useState(() => new NodeMenuRegistry());
  const canvasSectionRef = React.useRef<HTMLElement>(null);
  const [artifactViewerActivities, setArtifactViewerActivities] =
    React.useState<Record<string, ActiveArtifactViewerActivity>>({});
  const artifactViewerActivityRevisionRef = React.useRef(0);
  const {
    nodeSecretStatuses,
    credentials,
    refreshCredentialRows,
    refreshCredentials,
    selectCredential,
    verifyCredential,
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses,
    forgetNodeSecretStatuses,
  } = useNodeSecrets(workspaceId, nodes);
  const [cellCanvasHandle, setCellCanvasHandle] =
    React.useState<CellCanvasHandle | null>(null);
  const [viewportZoom, setViewportZoom] = React.useState(1);
  const canvasReady = cellCanvasHandle !== null;
  const screenToCanvasPoint = React.useCallback(
    (point: XYPosition) =>
      cellCanvasHandle?.viewportHandle.screenToWorld(point.x, point.y),
    [cellCanvasHandle],
  );
  const fitCanvasView = React.useCallback(
    ({ nodes, padding, maxZoom }: CanvasFitViewOptions) => {
      if (nodes) {
        cellCanvasHandle?.fitCards(
          nodes.map(({ id }) => id),
          padding,
          maxZoom,
        );
      } else {
        cellCanvasHandle?.fitGraph(padding, maxZoom);
      }
    },
    [cellCanvasHandle],
  );
  const sidePanel = useWorkbenchSidePanel();
  const executionHistoryReturnFocusRef = React.useRef<HTMLElement | null>(null);
  const updateConfigPatch = React.useCallback(
    (nodeId: string, patch: WorkflowNodeConfig) => {
      applyAuthoringCommands(
        Object.entries(patch).map(([field, value]) => ({
          kind: "update_node_configuration",
          node_id: nodeId,
          field,
          value,
        })),
      );
    },
    [applyAuthoringCommands],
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
  const {
    commitArtifactViewers,
    removeArtifactViewerBinding,
    saveArtifactViewerBinding,
    updateArtifactViewerActivity,
  } = viewerCommands;

  const nodeCommands = useNodeCommands({
    applyAuthoringCommands,
    edges,
    forgetNodeSecretStatuses,
    nodes,
    setPendingConnectionRoute,
    setRunError,
  });

  const openProjectInNewTab = React.useCallback(() => {
    if (!projectId) return;
    // Internal route: workbenchProjectPath() returns a same-origin path from encoded params.
    // pi-lens-ignore: no-open-redirect
    window.open(
      workbenchProjectPath(workspaceSlug, projectId),
      "_blank",
      "noopener,noreferrer",
    );
  }, [projectId, workspaceSlug]);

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
      setArtifactViewers(artifactViewersFromPresentation(presentation));
    },
    [setArtifactViewers],
  );
  /**
   * The artifact-card layer is replaced whole whenever the active graph changes, and both
   * the canvas and the save body read this one value, so they cannot disagree about whose
   * cards are current and a graph opened earlier in the session cannot ride into this
   * save. A presentation that still reached the request holding references the document
   * dropped is filtered in `createGraphDraft`.
   */
  const activeArtifactViewers = artifactViewers;
  const sharedPresentation = React.useMemo(
    () => presentationFromArtifactViewers(activeArtifactViewers),
    [activeArtifactViewers],
  );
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
  const selectedNodeIds = React.useMemo(
    () => [
      ...nodes.flatMap((node) => (node.selected ? [node.id] : [])),
      ...selectedAgentIds,
      ...artifactViewers.nodes.flatMap((node) =>
        node.selected ? [node.id] : [],
      ),
      ...artifactViewers.annotations.flatMap((node) =>
        node.selected ? [node.id] : [],
      ),
    ],
    [
      artifactViewers.annotations,
      artifactViewers.nodes,

      nodes,
      selectedAgentIds,
    ],
  );
  const selectedNodeIdsRef = React.useRef(selectedNodeIds);
  React.useLayoutEffect(() => {
    selectedNodeIdsRef.current = selectedNodeIds;
  }, [selectedNodeIds]);
  const nodeTitles = React.useMemo(
    () =>
      Object.fromEntries(nodes.map((node) => [node.id, node.data.spec.title])),
    [nodes],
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
    roomCommandSyncRef,
    presentationRoomSyncRef,
  });
  const {
    activeGraph,
    graphName,
    setGraphName,
    isDirty,
    saving,
    openingGraphId,
    deletingGraphId,
    persistenceError,
    dismissPersistenceError,
    closeGraphBrowser,
    refreshSavedGraphs,
    saveCurrentGraph,
    removeSavedGraph,
    projectRoom,
    openGraphId,
    projectReadiness,
    projectEditsTrusted,
    projectHasNoGraph,
    localAuthoringEnabled,
    localAuthoringBlockedMessage,
    callTrail,
    addProjectGraph,
    renameProjectGraph,
    duplicateProjectGraph,
    removeProjectGraph,
    openProjectGraph,
    openCall,
    backFromCall,
    onCanvasPointerMove,
    onCanvasPointerLeave,
    onDragCardsProgress,
    unsyncedRoomEdits,
  } = sync;
  const canSubmitRoomCommands = projectRoom.canSubmitCommands;
  const submitRoomBatch = projectRoom.submitCommands;
  const savedProjectName = projectRoom.head?.name ?? "";
  const canRunSavedGraph =
    activeGraph !== null && canStartRun && projectEditsTrusted && !isDirty;
  const runBlockedReason = savedGraphRunBlockedReason({
    activeGraph: activeGraph !== null,
    canStartRun,
    projectEditsTrusted,
    hasUnsyncedRoomEdits: unsyncedRoomEdits,
    isDirty,
  });

  const run = useWorkbenchRunReducer({
    workspaceId,
    registryAvailable: Boolean(registry),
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
    onCloseGraphBrowser,
  });
  const {
    running,
    announcement: executionAnnouncement,
    runError,
    dismissRunError,
    runWorkflow,
    nodeInstanceStates,
    openGraphRuns,
    cancellingRunIds,
    cancelGraphRun,
    executionHistoryTarget,
    openExecutionHistory,
    closeExecutionHistory,
  } = run;

  if (sync.projectCatalog.key !== projectCatalog.key) {
    setProjectCatalog(sync.projectCatalog);
  }
  if (running !== executionRunning) {
    setExecutionRunning(running);
  }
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
    closeGraphBrowserRef.current = closeGraphBrowser;
    runErrorBridgeRef.current = {
      set: run.setRunError,
      clear: run.clearRunError,
    };
  }, [
    closeGraphBrowser,
    localAuthoringBlockedMessage,
    localAuthoringEnabled,
    openGraphId,
    projectId,
    run.clearRunError,
    run.isExecutionRunning,
    run.setRunError,
  ]);

  React.useEffect(() => {
    // Refit when the graph or canvas changes, leaving the camera alone during edits.
    if (!canvasReady) return;
    const frame = window.requestAnimationFrame(() =>
      fitCanvasView(WORKBENCH_FIT_VIEW),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [canvasReady, fitCanvasView, fitRevision]);

  const showToast = React.useCallback(
    (toast: { title: string; description?: string; type: string }) =>
      toastManager.add(toast),
    [toastManager],
  );
  // Declared after the refit above so a shared camera lands after it, not under it.
  const { copyViewLink } = useSharedViewLink({
    canvas: cellCanvasHandle,
    projectId,
    projectHead: projectRoom.head,
    openGraphId,
    loading: openingGraphId !== null,
    openGraph: openProjectGraph,
    notify: showToast,
  });

  /** The call node a person could step into: exactly one node is selected and it is a call. */
  const selectedCall = React.useMemo(() => {
    const chosen = nodes.filter((node) => node.selected);
    const [only] = chosen;
    if (chosen.length !== 1 || !only) return null;
    if (newNodeKind(only.data.spec) !== "call") return null;
    return {
      nodeId: only.id,
      calleeGraphId: only.data.spec.operator_id,
      calleeName: only.data.spec.title,
    };
  }, [nodes]);

  // Settings a person copied, held until the page goes: it survives switching
  // Graphs, which is the whole point, and never leaves the browser.
  const [copiedSettings, setCopiedSettings] =
    React.useState<CopiedNodeSettings | null>(null);
  /** The one workflow node a settings copy or paste would act on, if any. */
  const heldSettingsNode = React.useMemo(() => {
    if (selectedNodeIds.length !== 1) return null;
    const [only] = nodes.filter((node) => node.selected);
    return only ?? null;
  }, [nodes, selectedNodeIds.length]);
  /** What the menu may do with the held node's settings, or null when it may not see them. */
  const settingsMenu = React.useMemo(() => {
    const held = heldSettingsNode;
    if (held === null) return null;
    const authored = authoredDocument.nodes.find(
      (candidate) => candidate.id === held.id,
    );
    // A call node places a sibling Graph and owns no settings to move.
    if (!authored || authored.kind === "call") return null;
    const reason = pasteSettingsReason(copiedSettings, authored);
    const patch =
      copiedSettings === null
        ? null
        : settingsPastePatch(copiedSettings, authored, held.data.spec);
    return {
      canCopy: true,
      canPaste: localAuthoringEnabled && reason === null && patch !== null,
      pasteTitle:
        reason ??
        (patch === null
          ? "Nothing in the copied settings fits this node."
          : ""),
    };
  }, [
    authoredDocument.nodes,
    copiedSettings,
    heldSettingsNode,
    localAuthoringEnabled,
  ]);

  const selectedNodeCount = selectedNodeIds.length;
  // What the selection permits is a walk over the graph, and a drag re-renders
  // this body sixty times a second without moving the selection. Each derivation
  // below is cached against what it actually reads, so a gesture costs a
  // dependency check instead of a validation pass over every node.
  const selectedNodesAreRunnable = React.useMemo(
    () =>
      nodes.every(
        (node) =>
          !node.selected ||
          (workflowNodeIsSupported(node.data) &&
            validateConfig(node.data.spec.config_schema, node.data.config)
              .length === 0),
      ),
    [nodes],
  );
  const selectedWorkflowCount = React.useMemo(
    () => nodes.filter((node) => node.selected).length,
    [nodes],
  );
  const selectedViewerCount = React.useMemo(
    () => artifactViewers.nodes.filter((node) => node.selected).length,
    [artifactViewers.nodes],
  );
  const selectedArtifactCards = React.useMemo(
    () =>
      artifactViewers.nodes.flatMap((node) => {
        if (!node.selected) return [];
        const value = artifactCardConnectionValue(
          node,
          artifactViewers.edges,
          nodes,
        );
        return value ? [{ node, value }] : [];
      }),
    [artifactViewers.edges, artifactViewers.nodes, nodes],
  );
  const collectedArtifactRefs = React.useMemo(
    () =>
      collectArtifactCardRefs(
        selectedArtifactCards.map(({ node, value }) => ({
          position: node.position,
          value,
        })),
      ),
    [selectedArtifactCards],
  );
  const selectedViewerCards = React.useMemo(
    () => artifactViewers.nodes.filter((node) => node.selected),
    [artifactViewers.nodes],
  );
  const collectCardValues = React.useMemo(
    () =>
      Object.fromEntries(
        selectedArtifactCards.map(({ node, value }) => [node.id, value]),
      ),
    [selectedArtifactCards],
  );
  const collectsIntoSequence = React.useMemo(
    () =>
      selectionCollectsIntoSequence(
        selectedArtifactCards.map(({ value }) => value),
      ),
    [selectedArtifactCards],
  );
  const groupingDisabledReason = React.useMemo(
    () =>
      selectedNodeCount !== selectedViewerCards.length
        ? "Select only artifacts to collect."
        : selectedViewerCards.length > 0 &&
            selectedArtifactCards.length !== selectedViewerCards.length
          ? "Run the producing node first, so its artifact is known."
          : artifactGroupingDisabledReason({
              cards: selectedArtifactCards.map(({ node }) => node),
              state: artifactViewers,
              origins: authoredDocument.origins,
              values: collectCardValues,
              allowProducerFeeds: true,
            }),
    [
      artifactViewers,
      authoredDocument.origins,
      collectCardValues,
      selectedArtifactCards,
      selectedNodeCount,
      selectedViewerCards,
    ],
  );
  // With the collection operator available, "Collect" makes a collection: it
  // can gather Library cards and cards on a node's output alike.
  const collectSpec = React.useMemo(
    () => registry?.nodes.find((spec) => isCollectionSpec(spec)) ?? null,
    [registry],
  );
  const selectedCollectionSources = React.useMemo(
    () =>
      artifactViewers.nodes.flatMap((node): CollectionSource[] => {
        if (!node.selected) return [];
        const feed = artifactViewers.edges.find(
          (edge) =>
            edge.type === ARTIFACT_VIEWER_EDGE_TYPE &&
            edge.target === node.id &&
            edge.targetHandle === ARTIFACT_VIEWER_INPUT_HANDLE,
        );
        if (feed && node.data.mode === "artifact") {
          return [
            {
              kind: "output",
              cardId: node.id,
              position: node.position,
              sourceNodeId: feed.source,
              sourcePortName: feed.data?.sourcePortName ?? "",
            },
          ];
        }
        if (!feed && node.data.artifactRef) {
          return [
            {
              kind: "library",
              cardId: node.id,
              position: node.position,
              value: node.data.artifactRef,
            },
          ];
        }
        return [];
      }),
    [artifactViewers.edges, artifactViewers.nodes],
  );
  const collectionDisabledReason = (() => {
    if (!collectSpec) return null;
    if (selectedNodeCount !== selectedCollectionSources.length) {
      return "Select only artifacts to collect.";
    }
    const cardIds = new Set(
      selectedCollectionSources.map((source) => source.cardId),
    );
    const carried = authoredDocument.origins.some((origin) =>
      selectedCollectionSources.some(
        (source) =>
          source.kind === "library" &&
          originBelongsToCard(origin, source.cardId, source.value),
      ),
    );
    if (
      carried ||
      artifactViewers.bindings.some(
        (binding) =>
          cardIds.has(binding.sourceViewerId) ||
          cardIds.has(binding.targetViewerId),
      )
    ) {
      return "Disconnect what these artifacts feed before collecting them.";
    }
    return collectDisabledReason(selectedCollectionSources, nodes);
  })();

  const runSelectionBusy = !registry || running || selectedWorkflowCount === 0;
  const runSelectedDisabled =
    !canRunSavedGraph || runSelectionBusy || !selectedNodesAreRunnable;
  const globalIssues = React.useMemo<GlobalIssue[]>(() => {
    const issues: GlobalIssue[] = [];
    if (registryError) {
      issues.push({
        id: "registry",
        title: "Registry",
        message:
          registryError instanceof Error
            ? registryError.message
            : "The live node registry is unavailable.",
      });
    }
    if (persistenceError) {
      issues.push({
        // The id is the toast's, whose owner still names this channel "graph".
        id: "graph",
        title: "Save",
        message: persistenceError,
      });
    }
    if (runError) {
      issues.push({
        id: "run",
        title: "Run",
        message: runError,
      });
    }
    return issues;
  }, [persistenceError, registryError, runError]);
  const dismissGlobalIssue = React.useCallback(
    (issue: GlobalIssue) => {
      if (issue.id === "graph") {
        dismissPersistenceError(issue.message);
      }
      if (issue.id === "run") {
        dismissRunError(issue.message);
      }
    },
    [dismissPersistenceError, dismissRunError],
  );
  const cardCommands = useArtifactCardCommands({
    applyAuthoringCommands,
    artifactViewers,
    authoredDocumentRef,
    commitArtifactViewers,
    collection: {
      spec: collectSpec,
      disabledReason: collectionDisabledReason,
      sources: selectedCollectionSources,
      nodes,
      edges,
      onCollected: (collectionId) => {
        canvasSelection.selectOnly({ nodeIds: [collectionId] });
      },
    },
    groupingDisabledReason,
    localAuthoringEnabled,
    resolveCardValue: (node) =>
      artifactCardConnectionValue(node, artifactViewers.edges, nodes),
    selection: canvasSelection,
  });
  const { collectSelectedArtifacts } = cardCommands;

  // A collection always keeps one spare plug, the one its next member lands
  // on. Filling it (a wire, a card, a Library drop) is followed by a new spare.
  React.useEffect(() => {
    if (!localAuthoringEnabled) return;
    const missing = collectionsWithoutSpare(
      nodes,
      edges,
      authoredDocument.origins,
    );
    if (!missing.length) return;
    applyAuthoringCommands(
      missing.map((nodeId) => ({
        kind: "add_input_plug" as const,
        node_id: nodeId,
        plug: { id: createUuid(), port: COLLECTION_PORT },
      })),
    );
  }, [
    applyAuthoringCommands,
    authoredDocument.origins,
    edges,
    localAuthoringEnabled,
    nodes,
  ]);

  const engine = useServiceEnginePrompt({
    workspaceId,
    projectId,
    graphId: openGraphId,
    canEdit: canEditProject && localAuthoringEnabled,
    running,
    documentRef: authoredDocumentRef,
    nodes,
    artifactCards: activeArtifactViewers.nodes,
    savedNodes: activeGraph?.nodes ?? null,
    edges,
    origins: authoredDocument.origins,
    registry,
    credentials,
    refreshCredentialRows,
    nodeSecretStatuses,
    canEditProject,
    applyAuthoringCommands,
    selectNode: (nodeId) => {
      canvasSelection.selectOnly({ nodeIds: [nodeId] });
    },
    refreshCredentials,
    openDiscovery: openContextualDiscovery,
    closeDiscovery: closeContextualDiscovery,
    onRejected: setRunError,
    clearError: clearRunError,
  });

  const latestArtifactViewerActivity = React.useMemo(() => {
    let latest: {
      nodeId: string;
      value: ActiveArtifactViewerActivity;
    } | null = null;
    for (const [nodeId, value] of Object.entries(artifactViewerActivities)) {
      if (!latest || value.revision > latest.value.revision) {
        latest = { nodeId, value };
      }
    }
    return latest;
  }, [artifactViewerActivities]);

  const dismissArtifactViewerActivity = React.useCallback(
    (nodeId: string, revision: number) => {
      setArtifactViewerActivities((current) => {
        if (current[nodeId]?.revision !== revision) return current;
        const next = { ...current };
        delete next[nodeId];
        return next;
      });
    },
    [setArtifactViewerActivities],
  );

  React.useEffect(() => {
    if (
      !latestArtifactViewerActivity ||
      latestArtifactViewerActivity.value.activity.state !== "success"
    ) {
      return;
    }
    const { nodeId, value } = latestArtifactViewerActivity;
    const timeout = window.setTimeout(
      () => dismissArtifactViewerActivity(nodeId, value.revision),
      4000,
    );
    return () => window.clearTimeout(timeout);
  }, [dismissArtifactViewerActivity, latestArtifactViewerActivity]);

  const viewerActivity = latestArtifactViewerActivity?.value.activity ?? null;
  const dismissLinkedView = React.useCallback(() => {
    if (!latestArtifactViewerActivity) return;
    dismissArtifactViewerActivity(
      latestArtifactViewerActivity.nodeId,
      latestArtifactViewerActivity.value.revision,
    );
  }, [dismissArtifactViewerActivity, latestArtifactViewerActivity]);

  const {
    notice: engineConnectNotice,
    dismissNotice: dismissEngineConnectNotice,
    undoNotice: undoEngineConnect,
    rememberCanvasCards,
  } = engine;

  const scene = useCanvasScene({
    workspaceId,
    projectId,
    openGraphId,
    registry,
    authoredDocument,
    graphSemantics,
    sharedPresentation,
    artifactViewers: activeArtifactViewers,
    nodes,
    edges,
    selectedEdgeIdSet,
    collapsedAppendices,
    configSections,
    nodeSecretStatuses,
    credentials,
    refreshCredentials,
    selectCredential,
    verifyCredential,
    canManageSecrets,
    canEditProject,
    canStartRun,
    canCancelRun,
    credentialsSettingsHref,
    managePacksHref,
    activeGraph,
    callTrail,
    nodeProgress: projectRoom.nodeProgress,
    canRunSavedGraph,
    running,
    runBlockedReason,
    nodeInstanceStates,
    openGraphRuns,
    cancellingRunIds,
    cancelGraphRun,
    localAuthoringEnabled,
    updateConfigPatch,
  });
  const { cellScene } = scene;
  const canvas = useCanvasController({
    workspaceId,
    projectId,
    openGraphId,
    registry,
    mutateCache,
    toastManager,
    authoring,
    authoredDocument,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    localAuthoringBlockedMessage,
    canvasTargetRef,
    canEditProject,
    setRunError,
    clearRunError,
    nodes,
    edges,
    nodesRef,
    edgesRef,
    artifactViewers: activeArtifactViewers,
    artifactViewersRef,
    setArtifactViewers,
    viewerCommands,
    cardCommands,
    nodeCommands,
    canvasSelection,
    presentationRoomSyncRef,
    canvasSectionRef,
    cellCanvasHandle,
    setCellCanvasHandle,
    setViewportZoom,
    screenToCanvasPoint,
    canvasReady,
    selectedNodeIds,
    running,
    runWorkflow,
    nodeInstanceStates,
    engine,
    projectRoom,
    onDragCardsProgress,
    closeGraphBrowser,
    onCloseGraphBrowser,
    closeGridPanel,
    cleanupPanelOpen,
    setCleanupPanelOpen,
    cleanupWrapRef,
    scene,
    look: cellLook,
    routing: cellRouting,
    updateConfig,
  });
  const {
    addAnnotation,
    addCatalogNode,
    canvasCenter,
    cleanup,
    removeCellElements,
    uploadFilesOntoCanvas,
  } = canvas;

  rememberCanvasCards(
    cellScene
      ? cellScene.graph.cards.map((card) => ({
          id: card.id,
          ...cardWorldRect(card),
        }))
      : null,
  );

  const selectionLinkCards = React.useMemo<SelectionLinkCard[]>(() => {
    if (!cellScene) return [];
    return cellScene.graph.cards.flatMap((card) => {
      const surface = cellScene.surfaceById[card.id];
      if (
        surface?.kind !== "artifact" ||
        !surface.artifact ||
        (surface.itemCount ?? 1) > 1
      ) {
        return [];
      }
      const capability = selectionLinkCapability(surface.previewKind);
      if (!capability.source && capability.effects.length === 0) return [];
      // Name the card the way its header does, type then file, so two
      // tables on the canvas read as different targets in the link editor.
      const name =
        surface.filename ?? surface.dimensionsLabel ?? surface.byteSizeLabel;
      return [
        {
          id: card.id,
          title: name ? `${card.title} · ${name}` : card.title,
          capability,
        },
      ];
    });
  }, [cellScene]);
  const selectionLinks = useSelectionLinks({
    cards: selectionLinkCards,
    bindings: activeArtifactViewers.bindings,
    editable: localAuthoringEnabled,
    saveBinding: saveArtifactViewerBinding,
    removeBinding: removeArtifactViewerBinding,
    onActivityChange: updateArtifactViewerActivity,
  });

  const selectedForegroundCount =
    selectedWorkflowCount + selectedViewerCount + selectedAgentIds.size;
  const foregroundCardCount =
    authoredDocument.nodes.length +
    authoredDocument.agents.length +
    artifactViewers.nodes.length;
  const canCleanUpCanvas =
    Boolean(registry) &&
    canvasReady &&
    localAuthoringEnabled &&
    !running &&
    foregroundCardCount > 0;
  const canTidySelection =
    Boolean(registry) &&
    canvasReady &&
    localAuthoringEnabled &&
    !running &&
    selectedForegroundCount > 1;

  // --- The canvas right-click menu --------------------------------------------

  const openCanvasMenu = React.useCallback(
    (request: CanvasMenuRequest) => {
      onCloseGraphBrowser();
      closeGridPanel();
      let { target } = request;
      if (target.kind === "node") {
        const nodeId = target.nodeId;
        const selection = selectedNodeIdsRef.current;
        if (selection.length > 1 && selection.includes(nodeId)) {
          target = { kind: "selection" };
        } else {
          canvasSelection.selectOnly(
            partitionCellSelection(
              { cardIds: new Set([nodeId]), pipeIds: new Set() },
              authoredDocumentRef.current,
              artifactViewers,
            ),
          );
        }
      }
      const focused = document.activeElement;
      openContextMenu({
        ...request,
        target,
        returnFocus: focused instanceof HTMLElement ? focused : null,
      });
    },
    [
      artifactViewers,
      authoredDocumentRef,
      canvasSelection,
      closeGridPanel,
      onCloseGraphBrowser,
      openContextMenu,
    ],
  );
  const canvasMenuTrigger = useCanvasMenuTrigger(openCanvasMenu);
  const canvasMenuPoint = canvasMenu
    ? (screenToCanvasPoint(canvasMenu.point) ?? null)
    : null;
  const canvasMenuSelection: CanvasMenuSelection = {
    count: selectedNodeCount,
    workflowCount: selectedWorkflowCount,
    canRun: !runSelectedDisabled,
    canDuplicate:
      Boolean(selectedWorkflowCount || selectedViewerCount) &&
      localAuthoringEnabled,
    canDelete: canvasReady && selectedNodeCount > 0 && localAuthoringEnabled,
    collect: collectSpec
      ? selectedCollectionSources.length > 1
        ? {
            disabled:
              !localAuthoringEnabled || Boolean(collectionDisabledReason),
            title: collectionDisabledReason ?? undefined,
          }
        : null
      : collectsIntoSequence
        ? {
            disabled:
              !collectedArtifactRefs ||
              !localAuthoringEnabled ||
              Boolean(groupingDisabledReason),
            title:
              groupingDisabledReason ??
              (collectedArtifactRefs
                ? selectedArtifactCards.length === 1
                  ? "Put this artifact in a sequence"
                  : `Collect ${selectedArtifactCards.length} selected artifacts into an ordered sequence`
                : "Select artifacts of the same type to collect"),
          }
        : null,
    canTidy: canTidySelection,
    canCleanUpCanvas,
    settings: settingsMenu,
  };
  const canvasMenuActions: CanvasMenuActions = {
    searchNodes: () => setLibraryOpen(true, canvasMenuPoint),
    addNodeHere: (spec) => addCatalogNode(spec, canvasMenuPoint ?? undefined),
    addAnnotationHere: (kind) =>
      addAnnotation(kind, canvasMenuPoint ?? undefined),
    createArtifactHere: () =>
      canvas.artifactEditor.openCreate(canvasMenuPoint ?? undefined),
    selectAll: () => {
      if (!cellScene) return;
      canvasSelection.selectOnly(
        partitionCellSelection(
          {
            cardIds: new Set(cellScene.graph.cards.map(({ id }) => id)),
            pipeIds: selectedEdgeIdSet,
          },
          authoredDocumentRef.current,
          artifactViewers,
        ),
      );
    },
    cleanUpCanvas: () => cleanup.run("all"),
    fitView: () => fitCanvasView(WORKBENCH_FIT_VIEW),
    copyViewLink: copyViewLink ?? undefined,
    openCanvasLab: canvasLabEnabled ? () => setLabPanelOpen(true) : undefined,
    runSelection: () => void runWorkflow("selected"),
    collect: collectSelectedArtifacts,
    tidy: () => cleanup.run("selected"),
    duplicate: canvas.duplicateSelectedNodes,
    copySettings: () => {
      const held = heldSettingsNode;
      if (held === null) return;
      const authored = authoredDocumentRef.current.nodes.find(
        (candidate) => candidate.id === held.id,
      );
      if (!authored) return;
      setCopiedSettings(copyNodeSettings(authored));
    },
    pasteSettings: () => {
      const held = heldSettingsNode;
      if (held === null || copiedSettings === null) return;
      const authored = authoredDocumentRef.current.nodes.find(
        (candidate) => candidate.id === held.id,
      );
      if (!authored) return;
      const patch = settingsPastePatch(
        copiedSettings,
        authored,
        held.data.spec,
      );
      if (patch) updateConfigPatch(held.id, patch);
    },
    remove: canvas.deleteSelectedNodes,
    fitSelection: () =>
      fitCanvasView({
        nodes: selectedNodeIds.map((id) => ({ id })),
        padding: 0.3,
        maxZoom: 1.2,
      }),
    deleteEdge: (edgeId) => {
      if (!canvasReady || !localAuthoringEnabled || running) return;
      removeCellElements([], [edgeId]);
    },
  };

  const sidePanelView = sidePanel.view;
  const setSidePanelOpen = sidePanel.setOpen;
  const setSidePanelView = sidePanel.setView;
  const sidePanelIsOpen = sidePanel.open;
  const chromeValue = React.useMemo(() => {
    // The rail's item opens its view, or closes the panel when that view is
    // already the one showing.
    const toggleSidePanelView = (view: SidePanelViewId) => {
      closeGraphBrowser();
      setLibraryOpen(false);
      setLabPanelOpen(false);
      if (sidePanelIsOpen && sidePanelView === view) {
        setSidePanelOpen(false);
        return;
      }
      setSidePanelView(view);
      setSidePanelOpen(true);
    };
    return {
      sidePanelOpen: sidePanelIsOpen && sidePanelView === "artifacts",
      toggleSidePanel: () => toggleSidePanelView("artifacts"),
      generatedPanelOpen: sidePanelIsOpen && sidePanelView === "generated",
      toggleGeneratedPanel: () => toggleSidePanelView("generated"),
      activeGraphId: projectId,
      graphName,
      isDirty,
      saving: saving || projectRoom.hasPendingCommands,
      canSave:
        projectId === null &&
        activeGraph === null &&
        localAuthoringEnabled &&
        !saving &&
        !running &&
        !openingGraphId &&
        !deletingGraphId,
      save: async () => {
        if (projectId !== null || activeGraph !== null) return;
        let name = graphName.trim();
        if (!name || name === "Untitled workflow") {
          const next = window.prompt("Name this graph", name || "");
          if (!next?.trim()) return;
          name = next.trim().slice(0, 160);
          setGraphName(name);
        }
        await saveCurrentGraph(name);
      },
      renameGraph: async (graph: SavedGraphSummary, name: string) => {
        // A row in the rail or the browser is a Project. Renaming it is a
        // different act from naming the Graph the canvas shows, which the name
        // field above does with the document.
        if (!canEditProject) {
          throw new Error("You do not have permission to rename Projects.");
        }
        if (graph.id !== projectId || !canSubmitRoomCommands) {
          await renameProjectRemote(workspaceId, graph, name);
          void refreshSavedGraphs();
          return;
        }
        await submitRoomBatch([
          toRoomRenameProjectCommand(name, savedProjectName),
        ]);
        void refreshSavedGraphs();
      },
      deleteGraph: async (graph: SavedGraphSummary) => {
        if (!canDeleteProject) {
          throw new Error("You do not have permission to delete Projects.");
        }
        await removeSavedGraph(graph);
      },
    };
  }, [
    activeGraph,
    canDeleteProject,
    canEditProject,
    canSubmitRoomCommands,
    closeGraphBrowser,
    deletingGraphId,
    graphName,
    isDirty,
    localAuthoringEnabled,
    openingGraphId,
    projectId,
    projectRoom.hasPendingCommands,
    refreshSavedGraphs,
    removeSavedGraph,
    running,
    saveCurrentGraph,
    savedProjectName,
    saving,
    setGraphName,
    setLabPanelOpen,
    setLibraryOpen,
    setSidePanelOpen,
    setSidePanelView,
    sidePanelIsOpen,
    sidePanelView,
    submitRoomBatch,
    workspaceId,
  ]);
  usePublishWorkbenchChrome(chromeValue);

  // On a phone a port is a few pixels wide: one selected card with ports gets
  // a "Connect" button here, at the dock's breakpoints (`dockTouch` in
  // `toolbar/toolbar.styles.ts`: 720px wide, or a phone on its side), which
  // opens the canvas's port chooser. A desktop keeps the card's "⋯ → Connect…".
  const phoneCanvas = useMediaQuery(COMPACT_CANVAS_QUERY);
  const [onlySelectedCardId] = selectedNodeIds;
  const connectCardId =
    phoneCanvas &&
    localAuthoringEnabled &&
    selectedNodeIds.length === 1 &&
    onlySelectedCardId !== undefined &&
    cellScene?.graph.cards.some(
      (card) => card.id === onlySelectedCardId && card.ports.length > 0,
    )
      ? onlySelectedCardId
      : null;
  return (
    <main {...stylex.props(s.shell)}>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        {...stylex.props(s.visuallyHidden)}
      >
        {executionAnnouncement}
      </span>
      {projectId ? (
        <GraphRoomRecoveryNotice
          readiness={projectReadiness.state}
          status={projectRoom.status}
          failure={projectRoom.failure}
          terminalReason={projectRoom.terminalReason}
          onRetry={projectRoom.retry}
          onReload={() => window.location.reload()}
        />
      ) : null}
      <section
        ref={canvasSectionRef}
        {...stylex.props(s.canvas)}
        aria-label="Workflow canvas"
        onPointerDownCapture={canvasMenuTrigger.onPointerDownCapture}
        onContextMenu={canvasMenuTrigger.onContextMenu}
        onKeyDown={canvasMenuTrigger.onKeyDown}
        onPointerMove={onCanvasPointerMove}
        onPointerLeave={onCanvasPointerLeave}
      >
        {projectHasNoGraph ? (
          <EmptyProjectPanel
            canAdd={canSubmitRoomCommands}
            onAddGraph={addProjectGraph}
          />
        ) : null}
        {projectRoom.head && projectRoom.head.document.graphs.length > 0 ? (
          <GraphSwitcher
            graphs={projectRoom.head.document.graphs}
            openGraphId={openGraphId}
            canEdit={canSubmitRoomCommands && !running}
            onOpen={openProjectGraph}
            onAdd={addProjectGraph}
            onDuplicate={duplicateProjectGraph}
            onRename={renameProjectGraph}
            onDelete={removeProjectGraph}
            selectedCall={selectedCall}
            onOpenCall={openCall}
            callTrail={callTrail}
            onBackFromCall={backFromCall}
          />
        ) : null}
        <NodeMenuRegistryContext.Provider value={nodeMenus}>
          <CanvasHost
            canvas={canvas.canvasProps}
            selectionLinks={selectionLinks.context}
            discovery={canvas.discovery}
            pipeInspector={canvas.pipeInspector}
            overlays={
              <SelectionBar
                selectedNodeCount={selectedNodeCount}
                authoringEnabled={localAuthoringEnabled}
                collectionMode={collectSpec !== null}
                collectionSourceCount={selectedCollectionSources.length}
                collectionDisabledReason={collectionDisabledReason}
                collectsIntoSequence={collectsIntoSequence}
                sequenceValuesKnown={Boolean(collectedArtifactRefs)}
                sequenceArtifactCount={selectedArtifactCards.length}
                groupingDisabledReason={groupingDisabledReason}
                onCollect={collectSelectedArtifacts}
                connectCardId={connectCardId}
                onConnect={(cardId) =>
                  cellCanvasHandle?.openPortChooser(cardId)
                }
                selectedForegroundCount={selectedForegroundCount}
                canTidySelection={canTidySelection}
                onTidySelection={() => cleanup.run("selected")}
              />
            }
          >
            {canEditProject &&
            localAuthoringEnabled &&
            cellScene &&
            cellScene.graph.cards.length === 0 ? (
              <div {...stylex.props(s.emptyCanvas)}>
                <EmptyCanvasStarter
                  status={canvasUpload}
                  onFiles={(files) => {
                    void uploadFilesOntoCanvas(
                      files,
                      canvasCenter({ x: 80, y: 80 }),
                    );
                  }}
                  onBrowseSteps={() => setLibraryOpen(true)}
                  onCreateArtifact={() => canvas.artifactEditor.openCreate()}
                />
              </div>
            ) : canvasUpload ? (
              <div {...stylex.props(s.emptyCanvas)} role="status">
                {canvasUpload}
              </div>
            ) : null}
            <ToolDock
              registryReady={Boolean(registry)}
              authoringEnabled={localAuthoringEnabled}
              canvasReady={canvasReady}
              projectId={projectId}
              libraryOpen={libraryOpen}
              onAddNode={() => {
                closeGraphBrowser();
                setLabPanelOpen(false);
                toggleLibrary();
              }}
              onCreateArtifact={() => {
                closeGraphBrowser();
                setLibraryOpen(false);
                setLabPanelOpen(false);
                canvas.artifactEditor.openCreate();
              }}
              shapesMenuOpen={shapesMenuOpen}
              onToggleShapesMenu={() => {
                closeGraphBrowser();
                setLibraryOpen(false);
                setLabPanelOpen(false);
                toggleShapesMenu();
              }}
              onAddAnnotation={(kind) => addAnnotation(kind)}
              onOpenRuns={(button) => {
                setLibraryOpen(false);
                setLabPanelOpen(false);
                executionHistoryReturnFocusRef.current = button;
                openExecutionHistory({ nodeId: null, executionId: null });
              }}
              cleanupWrapRef={cleanupWrapRef}
              cleanupPanelOpen={cleanupPanelOpen}
              canCleanUpCanvas={canCleanUpCanvas}
              foregroundCardCount={foregroundCardCount}
              onToggleCleanupPanel={() => {
                closeGraphBrowser();
                setLibraryOpen(false);
                setLabPanelOpen(false);
                closeCanvasPopovers(false);
                setCleanupPanelOpen((open) => !open);
              }}
              cleanup={{
                params: cleanup.params,
                onChange: cleanup.setParams,
                onReset: () => cleanup.setParams(DEFAULT_CELL_CLEANUP_PARAMS),
                onApply: (scope) => cleanup.run(scope),
                onUndo: cleanup.undo,
                onRevertInitial: cleanup.revertToInitial,
                onClose: () => setCleanupPanelOpen(false),
                selectedCount: selectedForegroundCount,
                undoCount: cleanup.undoCount,
              }}
              duplicateCount={selectedWorkflowCount + selectedViewerCount}
              onDuplicate={canvas.duplicateSelectedNodes}
              selectedNodeCount={selectedNodeCount}
              selectedPipeCount={selectedEdgeIdSet.size}
              onDelete={canvas.deleteSelection}
            />
            <CanvasZoomControls
              zoom={viewportZoom}
              disabled={!canvasReady}
              onZoomIn={() => cellCanvasHandle?.zoomIn()}
              onZoomOut={() => cellCanvasHandle?.zoomOut()}
              onResetZoom={() => cellCanvasHandle?.resetZoom()}
              onFitView={() => fitCanvasView(WORKBENCH_FIT_VIEW)}
            />
          </CanvasHost>
          <PresenceOverlay
            store={projectRoom.presenceStore}
            graphId={openGraphId}
          />
        </NodeMenuRegistryContext.Provider>
      </section>

      {canvasLabEnabled && labPanelOpen && (
        <CanvasLabPanel
          close={() => setLabPanelOpen(false)}
          xstyle={s.canvasLabDock}
        />
      )}

      <NoticeHost
        viewerActivity={viewerActivity}
        onDismissViewerActivity={
          viewerActivity &&
          (viewerActivity.state === "warning" ||
            viewerActivity.state === "error")
            ? dismissLinkedView
            : undefined
        }
        toastManager={toastManager}
        globalIssues={globalIssues}
        onDismissGlobalIssue={dismissGlobalIssue}
        engineConnectLead={engineConnectNotice?.lead ?? null}
        onUndoEngineConnect={undoEngineConnect}
        onDismissEngineConnect={dismissEngineConnectNotice}
        cleanupNotice={cleanup.toast}
        onUndoCleanup={cleanup.undo}
        onDismissCleanup={cleanup.dismissToast}
      />

      {executionHistoryTarget ? (
        <ExecutionHistoryDrawer
          key={`${projectId ?? "unsaved"}:${executionHistoryTarget.nodeId ?? "all"}:${executionHistoryTarget.executionId ?? "latest"}`}
          workspaceId={workspaceId}
          // A Run is a demand inside a Project: without this the drawer's read key
          // never resolves and it can only ever say "open a saved project", which
          // made the way to see Runs unreachable from the product while its own
          // tests kept passing a projectId the caller never sent.
          projectId={projectId}
          graphId={openGraphId}
          returnFocusRef={executionHistoryReturnFocusRef}
          onClose={closeExecutionHistory}
        />
      ) : null}

      <CanvasContextMenu
        request={canvasMenu}
        registry={registry ?? null}
        activeGraphId={openGraphId}
        canEdit={localAuthoringEnabled}
        managePacksHref={managePacksHref}
        selection={canvasMenuSelection}
        nodeMenus={nodeMenus}
        actions={canvasMenuActions}
        onClose={closeContextMenu}
      />

      <WorkbenchSidePanel
        workspaceId={workspaceId}
        sidePanel={sidePanel}
        projectId={projectId}
        graphId={openGraphId}
        nodeTitles={nodeTitles}
        registry={registry ?? null}
        canSave={canEditProject}
        // A stored result belongs to an instance, and the room is what says one
        // landed; that push is the panel's cue to read the list again.
        generatedRefreshToken={projectRoom.instancesRevision}
        onOpenInstance={(graphId) => {
          if (graphId !== openGraphId) {
            // A saved artifact can come from another Graph, and every Graph of
            // this Project lives behind this address.
            openProjectInNewTab();
            return;
          }
          executionHistoryReturnFocusRef.current = null;
          openExecutionHistory({ nodeId: null, executionId: null });
        }}
      />

      <DialogHost
        workspaceId={workspaceId}
        projectId={projectId}
        graphId={openGraphId}
        registry={registry ?? null}
        canInsert={localAuthoringEnabled}
        insertDisabledReason={localAuthoringBlockedMessage}
        managePacksHref={managePacksHref}
        libraryOpen={libraryOpen}
        onLibraryOpenChange={(open) => setLibraryOpen(open, libraryInsertAt)}
        onAddCatalogNode={(spec) => addCatalogNode(spec)}
        artifactEditor={canvas.artifactEditor.session}
        onArtifactEditorSaved={canvas.artifactEditor.onSaved}
        onCloseArtifactEditor={canvas.artifactEditor.close}
        selectionLinks={selectionLinks}
        livePreviewTarget={canvas.livePreview.target}
        onCloseLivePreview={canvas.livePreview.close}
        folderDrop={pendingFolderDrop?.drop ?? null}
        onPlaceFolderDropGroups={canvas.placeFolderDropGroups}
        onCloseFolderDrop={() => setPendingFolderDrop(null)}
        pendingConnectionRoute={pendingConnectionRoute}
        onUpdateEdge={canvas.updateEdge}
        onAddWorkflowEdge={canvas.addWorkflowEdge}
        onCloseConnectionRoute={() => setPendingConnectionRoute(null)}
      />
    </main>
  );
}
