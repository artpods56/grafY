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
import { workbenchStyles as s } from "./Workbench.styles";
import { COMPACT_CANVAS_QUERY } from "./canvas-host/fit-obstacles";
import { CanvasHost } from "./canvas-host/CanvasHost";
import { useCanvasController } from "./canvas-host/useCanvasController";
import { useCanvasScene } from "./canvas-host/useCanvasScene";
import { DialogHost } from "./dialogs/DialogHost";
import { collectMenuEntry } from "./session/selection-model";
import { useSelectionModel } from "./session/useSelectionModel";
import {
  useWorkbenchSession,
  type ActiveArtifactViewerActivity,
} from "./session/useWorkbenchSession";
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
import { createUuid } from "@/features/workbench/authoring/uuid";
import { usePublishWorkbenchChrome } from "./WorkbenchChromeContext";
import { useSharedViewLink } from "./useSharedViewLink";
import { renameProjectRemote } from "@/features/workspaces/graph-actions";
import type { SavedGraphSummary } from "@/lib/api";
import {
  CanvasLabProvider,
  useCanvasLab,
} from "../cell-canvas/CanvasLabProvider";
import { PresenceOverlay, toRoomRenameProjectCommand } from "../collaboration";
import { artifactCardConnectionValue } from "../artifacts/artifact-connections";
import {
  COLLECTION_PORT,
  collectionsWithoutSpare,
} from "../authoring/collection";
import { type CanvasFitViewOptions } from "../authoring/types";
import { workbenchProjectPath } from "../routes";
import { useOperatorStatus } from "@/hooks/use-api";
import { useOptionalAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useMediaQuery } from "@/hooks/use-media-query";
import { GraphSwitcher } from "../authoring/GraphSwitcher";
import { CanvasZoomControls } from "../cell-canvas/CanvasZoomControls";
import { cardWorldRect } from "../cell-canvas/cell-model";
import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  partitionCellSelection,
} from "./workbench-cell-canvas";
import { useArtifactCardCommands } from "./workbench-artifact-cards";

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
    enabled: canvasLabEnabled,
    settings: cellLook,
    routing: cellRouting,
    panelOpen: labPanelOpen,
    setPanelOpen: setLabPanelOpen,
  } = useCanvasLab();
  const session = useWorkbenchSession({
    workspaceId,
    workspaceSlug,
    projectId,
  });
  const {
    registry,
    registryError,
    permissions,
    localAuthoringEnabledRef,
    canvasTargetRef,
    presentationRoomSyncRef,
    setRunError,
    clearRunError,
    cleanupPanelOpen,
    setCleanupPanelOpen,
    closeGridPanel,
    authoring,
    shellUi,
    graphSemantics,
    nodes,
    edges,
    nodesRef,
    edgesRef,
    artifactViewers,
    setArtifactViewers,
    artifactViewersRef,
    sharedPresentation,
    canvasSelection,
    selectedNodeIds,
    selectedNodeIdsRef,
    nodeTitles,
    artifactViewerActivities,
    setArtifactViewerActivities,
    viewerCommands,
    nodeCommands,
    updateConfig,
    updateConfigPatch,
    secrets,
    cellCanvasHandle,
    setCellCanvasHandle,
    canvasReady,
    screenToCanvasPoint,
    fitCanvasView,
    sync,
    run,
    canRunSavedGraph,
    runBlockedReason,
  } = session;
  const {
    canEditProject,
    canManageSecrets,
    canStartRun,
    canCancelRun,
    canDeleteProject,
    managePacksHref,
    credentialsSettingsHref,
  } = permissions;
  const {
    authoredDocument,
    authoredDocumentRef,
    selectedEdgeIdSet,
    selectedAgentIds,
    applyAuthoringCommands,
    fitRevision,
  } = authoring;
  const {
    canvasUpload,
    collapsedAppendices,
    configSections,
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
    runsTarget,
    openRuns,
    closeRuns,
  } = shellUi;
  const {
    nodeSecretStatuses,
    credentials,
    refreshCredentialRows,
    refreshCredentials,
    selectCredential,
    verifyCredential,
  } = secrets;
  const {
    removeArtifactViewerBinding,
    saveArtifactViewerBinding,
    updateArtifactViewerActivity,
    commitArtifactViewers,
  } = viewerCommands;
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
    refreshSavedGraphs,
    saveCurrentGraph,
    removeSavedGraph,
    projectRoom,
    openGraphId,
    projectReadiness,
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
  } = sync;
  const canSubmitRoomCommands = projectRoom.canSubmitCommands;
  const submitRoomBatch = projectRoom.submitCommands;
  const savedProjectName = projectRoom.head?.name ?? "";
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
  } = run;
  const cleanupWrapRef = React.useRef<HTMLDivElement | null>(null);
  const canvasSectionRef = React.useRef<HTMLElement>(null);
  const [viewportZoom, setViewportZoom] = React.useState(1);
  const sidePanel = useWorkbenchSidePanel();
  const executionHistoryReturnFocusRef = React.useRef<HTMLElement | null>(null);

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

  const selection = useSelectionModel({
    registry,
    nodes,
    artifactViewers,
    selectedAgentIds,
    selectedNodeIds,
    authoredDocument,
    authoredDocumentRef,
    localAuthoringEnabled,
    canvasReady,
    running,
    canRunSavedGraph,
    updateConfigPatch,
  });
  const {
    selectedCall,
    selectedNodeCount,
    selectedWorkflowCount,
    selectedViewerCount,
    selectedForegroundCount,
    foregroundCardCount,
    selectedArtifactCards,
    collectedArtifactRefs,
    collectsIntoSequence,
    groupingDisabledReason,
    collectSpec,
    selectedCollectionSources,
    collectionDisabledReason,
    canCleanUpCanvas,
    canTidySelection,
  } = selection;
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
    artifactCards: artifactViewers.nodes,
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
    artifactViewers: artifactViewers,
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
    shellUi,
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
    artifactViewers: artifactViewers,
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
    bindings: artifactViewers.bindings,
    editable: localAuthoringEnabled,
    saveBinding: saveArtifactViewerBinding,
    removeBinding: removeArtifactViewerBinding,
    onActivityChange: updateArtifactViewerActivity,
  });

  // --- The canvas right-click menu --------------------------------------------

  const openCanvasMenu = React.useCallback(
    (request: CanvasMenuRequest) => {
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
      openContextMenu,
      selectedNodeIdsRef,
    ],
  );
  const canvasMenuTrigger = useCanvasMenuTrigger(openCanvasMenu);
  const canvasMenuPoint = canvasMenu
    ? (screenToCanvasPoint(canvasMenu.point) ?? null)
    : null;
  const canvasMenuSelection: CanvasMenuSelection = {
    count: selectedNodeCount,
    workflowCount: selectedWorkflowCount,
    canRun: !selection.runSelectedDisabled,
    canDuplicate:
      Boolean(selectedWorkflowCount || selectedViewerCount) &&
      localAuthoringEnabled,
    canDelete: canvasReady && selectedNodeCount > 0 && localAuthoringEnabled,
    collect: collectMenuEntry({
      collectSpec,
      collectionSourceCount: selectedCollectionSources.length,
      collectionDisabledReason,
      collectsIntoSequence,
      sequenceValuesKnown: Boolean(collectedArtifactRefs),
      sequenceArtifactCount: selectedArtifactCards.length,
      groupingDisabledReason,
      localAuthoringEnabled,
    }),
    canTidy: canTidySelection,
    canCleanUpCanvas,
    settings: selection.settingsMenu,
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
    copySettings: selection.copySettings,
    pasteSettings: selection.pasteSettings,
    remove: canvas.deleteSelectedNodes,
    fitSelection: () =>
      fitCanvasView({
        nodes: selectedNodeIds.map((id) => ({ id })),
        padding: 0.3,
        maxZoom: 1.2,
      }),
    deleteEdge: (edgeId) => {
      if (!canvasReady || !localAuthoringEnabled || running) return;
      canvas.removeWithUndo([], [edgeId]);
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
              onConnect={(cardId) => cellCanvasHandle?.openPortChooser(cardId)}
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
              setLabPanelOpen(false);
              toggleLibrary();
            }}
            onCreateArtifact={() => {
              setLibraryOpen(false);
              setLabPanelOpen(false);
              canvas.artifactEditor.openCreate();
            }}
            shapesMenuOpen={shapesMenuOpen}
            onToggleShapesMenu={() => {
              setLibraryOpen(false);
              setLabPanelOpen(false);
              toggleShapesMenu();
            }}
            onAddAnnotation={(kind) => addAnnotation(kind)}
            onOpenRuns={(button) => {
              setLibraryOpen(false);
              setLabPanelOpen(false);
              executionHistoryReturnFocusRef.current = button;
              openRuns({ nodeId: null, executionId: null });
            }}
            cleanupWrapRef={cleanupWrapRef}
            cleanupPanelOpen={cleanupPanelOpen}
            canCleanUpCanvas={canCleanUpCanvas}
            foregroundCardCount={foregroundCardCount}
            onToggleCleanupPanel={() => {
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
        deleteNotice={canvas.deleteUndo.notice}
        onUndoDelete={canvas.deleteUndo.undo}
        onDismissDelete={canvas.deleteUndo.dismiss}
      />

      {runsTarget ? (
        <ExecutionHistoryDrawer
          key={`${projectId ?? "unsaved"}:${runsTarget.nodeId ?? "all"}:${runsTarget.executionId ?? "latest"}`}
          workspaceId={workspaceId}
          // A Run is a demand inside a Project: without this the drawer's read key
          // never resolves and it can only ever say "open a saved project", which
          // made the way to see Runs unreachable from the product while its own
          // tests kept passing a projectId the caller never sent.
          projectId={projectId}
          graphId={openGraphId}
          returnFocusRef={executionHistoryReturnFocusRef}
          onClose={closeRuns}
        />
      ) : null}

      <CanvasContextMenu
        request={canvasMenu}
        registry={registry ?? null}
        activeGraphId={openGraphId}
        canEdit={localAuthoringEnabled}
        managePacksHref={managePacksHref}
        selection={canvasMenuSelection}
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
          openRuns({ nodeId: null, executionId: null });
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
