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
import { CanvasDock } from "./toolbar/CanvasDock";
import { CanvasContextMenu } from "./canvas-menu/CanvasContextMenu";
import { ShortcutsDialog } from "./commands/ShortcutsDialog";
import {
  useWorkbenchCommands,
  type CommandHandlers,
} from "./commands/useWorkbenchCommands";
import type { CanvasMenuRequest } from "./canvas-menu/canvas-menu-target";
import { useCanvasMenuTrigger } from "./canvas-menu/useCanvasMenuTrigger";
import { createUuid } from "@/features/workbench/authoring/uuid";
import { usePublishWorkbenchChrome } from "./WorkbenchChromeContext";
import { useSharedViewLink } from "./useSharedViewLink";
import { useRouter } from "next/navigation";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import { t } from "@/lib/i18n";
import { ConfirmDialog } from "./dialogs/ConfirmDialog";
import { CopyLinkDialog } from "./dialogs/CopyLinkDialog";
import { ProjectBar } from "./project-bar/ProjectBar";
import { downloadProjectFile } from "./project-bar/export-project-file";
import { syncStatus } from "./project-bar/sync-status-model";
import { useGraphMenu } from "./project-bar/use-graph-menu";
import { workspaceCrumbLabel } from "./project-bar/WorkspaceCrumbMenu";
import { renameProjectRemote } from "@/features/workspaces/graph-actions";
import { markProjectOpened, type SavedGraphSummary } from "@/lib/api";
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
import {
  isServiceProviderNode,
  type CanvasFitViewOptions,
} from "../authoring/types";
import { workbenchProjectPath } from "../routes";
import { useOperatorStatus, useWorkspaceProjects } from "@/hooks/use-api";
import { useOptionalAuthSession } from "@/features/auth/AuthSessionBoundary";
import { CanvasZoomControls } from "../cell-canvas/CanvasZoomControls";
import { cardWorldRect, type CellCardModel } from "../cell-canvas/cell-model";
import type { CellCardSurfaceData } from "../cell-canvas/cell-contracts";
import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  partitionCellSelection,
} from "./workbench-cell-canvas";
import { CanvasCleanupPopover } from "./CanvasCleanupPopover";
import { useArtifactCardCommands } from "./workbench-artifact-cards";

const NO_CARDS: readonly CellCardModel[] = [];
const NO_SURFACES: Readonly<Record<string, CellCardSurfaceData>> = {};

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
        <WorkbenchBody
          {...props}
          // Layout settings and the Canvas lab: Operators, and every dev build.
          devTools={
            operatorStatus?.is_operator === true ||
            process.env.NODE_ENV !== "production"
          }
        />
      </CanvasLabProvider>
    </React.Suspense>
  );
}

function WorkbenchBody({
  workspaceId,
  workspaceSlug,
  initialProjectId,
  devTools,
}: WorkbenchProps & { devTools: boolean }) {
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
    leaveRequest,
    guardLeave,
    resolveLeave,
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
  const router = useRouter();
  const { workspace, workspaces } = useWorkspaceContext();
  const [manualCopyHref, setManualCopyHref] = React.useState<string | null>(
    null,
  );
  // Declared after the refit above so a shared camera lands after it, not under it.
  const { copyViewLink } = useSharedViewLink({
    canvas: cellCanvasHandle,
    projectId,
    projectHead: projectRoom.head,
    openGraphId,
    loading: openingGraphId !== null,
    openGraph: openProjectGraph,
    workspaceName: workspaceCrumbLabel(workspace),
    onManualCopy: setManualCopyHref,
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
    selectedForegroundCount,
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

  // The project bar (§4 F1–F3).
  const canSwitchGraph = !running && !isDirty;
  const graphMenu = useGraphMenu({
    graphs: projectRoom.head?.document.graphs ?? [],
    openGraphId,
    canEdit: canSubmitRoomCommands && !running,
    canSwitch: canSwitchGraph,
    selectedCall,
    callTrail,
    addGraph: addProjectGraph,
    renameGraph: renameProjectGraph,
    duplicateGraph: duplicateProjectGraph,
    removeGraph: removeProjectGraph,
    openGraph: openProjectGraph,
    openCall,
    backFromCall,
  });
  // A saved Project's name lives on the room head; the draft's is the canvas
  // document's, which the first save gives the new Project.
  const projectName =
    projectId === null ? graphName : savedProjectName || graphName;
  const canRenameProject =
    projectId === null
      ? localAuthoringEnabled
      : canEditProject && canSubmitRoomCommands;
  const renameProject = (name: string) => {
    if (projectId === null) {
      setGraphName(name);
      return;
    }
    if (!canSubmitRoomCommands) return;
    // F1: the room's own command, so every open tab sees the new name.
    void submitRoomBatch([
      toRoomRenameProjectCommand(name, savedProjectName),
    ]).then(
      () => refreshSavedGraphs(),
      (error: unknown) =>
        setRunError(
          error instanceof Error
            ? error.message
            : "The project could not be renamed.",
        ),
    );
  };
  const projectSyncStatus = syncStatus({
    draft: projectId === null,
    saving,
    viewer: projectId !== null && !canEditProject,
    roomStatus: projectRoom.status,
    pendingCount: projectRoom.pendingCommandCount,
    hasPending: projectRoom.hasPendingCommands,
  });
  const { data: workspaceProjects } = useWorkspaceProjects(workspace.id);
  const recentProjects = React.useMemo(
    () =>
      [...(workspaceProjects?.projects ?? [])]
        .filter((project) => project.id !== projectId)
        .sort(
          (left, right) =>
            Date.parse(right.updated_at) - Date.parse(left.updated_at),
        )
        .slice(0, 5)
        .map((project) => ({
          id: project.id,
          name: project.name,
          href: workbenchProjectPath(workspaceSlug, project.id),
        })),
    [projectId, workspaceProjects, workspaceSlug],
  );
  const navigateAway = React.useCallback(
    (href: string) => guardLeave(() => router.push(href)),
    [guardLeave, router],
  );
  const graphTitleName = graphMenu.openGraph?.name ?? t("graph.main");
  React.useEffect(() => {
    const previous = document.title;
    document.title = t("app.title.project", {
      project: projectName,
      graph: graphTitleName,
    });
    return () => {
      document.title = previous;
    };
  }, [graphTitleName, projectName]);
  // Projects sorts by when each was last opened.
  React.useEffect(() => {
    if (projectId === null) return;
    markProjectOpened(workspaceId, projectId).catch(() => undefined);
  }, [projectId, workspaceId]);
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
      if (target.kind === "edge") {
        // The menu lists the commands for what is held: hold this pipe.
        canvasSelection.selectOnly(
          partitionCellSelection(
            { cardIds: new Set(), pipeIds: new Set([target.edgeId]) },
            authoredDocumentRef.current,
            artifactViewers,
          ),
        );
      }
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

  // --- Commands: one registry for the dock, the menu and the keys (§6) ------

  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const fileDropAtRef = React.useRef<{ x: number; y: number } | null>(null);
  const [onlySelectedCardId] = selectedNodeIds;
  const [onlySelectedPipeId] = selectedEdgeIdSet;
  const cardProps = canvas.canvasProps;
  const closeFloating = () => {
    setLibraryOpen(false);
    setLabPanelOpen(false);
  };
  const commandHandlers: CommandHandlers = {
    "canvas.addStep": ({ at }) => {
      setLabPanelOpen(false);
      setLibraryOpen(true, at ?? null);
    },
    "canvas.addNextStep": () => {
      // With one card held the picker's step lands one cell to its right.
      setLabPanelOpen(false);
      setLibraryOpen(true, null);
    },
    "canvas.addFiles": ({ at }) => {
      closeFloating();
      fileDropAtRef.current = at ?? null;
      fileInputRef.current?.click();
    },
    "canvas.addNote": ({ at }) => addAnnotation("text", at),
    "canvas.addRectangle": ({ at }) => addAnnotation("rectangle", at),
    "canvas.addEllipse": ({ at }) => addAnnotation("ellipse", at),
    "canvas.writeValue": ({ at }) => {
      closeFloating();
      canvas.artifactEditor.openCreate(at);
    },
    "canvas.tidyUp": () =>
      cleanup.run(selectedForegroundCount > 1 ? "selected" : "all"),
    "canvas.selectAll": () => {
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
    "canvas.fit": () => fitCanvasView(WORKBENCH_FIT_VIEW),
    "canvas.zoomIn": () => cellCanvasHandle?.zoomIn(),
    "canvas.zoomOut": () => cellCanvasHandle?.zoomOut(),
    "canvas.zoomReset": () => cellCanvasHandle?.resetZoom(),
    "canvas.show": () =>
      fitCanvasView({
        nodes: selectedNodeIds.map((id) => ({ id })),
        padding: 0.3,
        maxZoom: 1.2,
      }),
    "project.copyLink": () => copyViewLink?.(),
    "canvas.runs": ({ source }) => {
      closeFloating();
      executionHistoryReturnFocusRef.current = source ?? null;
      openRuns({ nodeId: null, executionId: null });
    },
    "dev.layoutSettings": () => {
      closeFloating();
      closeCanvasPopovers(false);
      setCleanupPanelOpen(true);
    },
    "dev.canvasLab": () => setLabPanelOpen(true),
    "run.selected": () => void runWorkflow("selected"),
    "canvas.openLarge": () =>
      canvas.focus.setFocusedCardIds(selectedNodeIds.slice(0, 2)),
    "canvas.connect": () => {
      if (onlySelectedCardId)
        cellCanvasHandle?.openPortChooser(onlySelectedCardId);
    },
    "step.pickEngine": () => {
      if (!onlySelectedCardId || !cellScene) return;
      const surface = cellScene.surfaceById[onlySelectedCardId];
      if (surface?.kind !== "operator") return;
      const port = Object.entries(surface.servicePortPrompts ?? {}).find(
        ([, prompt]) => prompt.mode === "pick",
      )?.[0];
      if (port) cardProps?.onPickServiceEngine?.(onlySelectedCardId, port);
    },
    "step.copySettings": selection.copySettings,
    "step.pasteSettings": selection.pasteSettings,
    "canvas.group": collectSelectedArtifacts,
    "canvas.ungroup": () => {
      if (onlySelectedCardId)
        cardProps?.onUngroupArtifactCard?.(onlySelectedCardId);
    },
    "output.download": () => {
      if (!onlySelectedCardId) return;
      const surface = cellScene?.surfaceById[onlySelectedCardId];
      const [format] =
        surface?.kind === "artifact" ? (surface.downloadFormats ?? []) : [];
      cardProps?.onArtifactDownload?.(
        onlySelectedCardId,
        format?.format ?? null,
      );
    },
    "output.saveToLibrary": () => {
      if (onlySelectedCardId)
        cardProps?.onArtifactSaveToLibrary?.(onlySelectedCardId);
    },
    "canvas.duplicate": canvas.duplicateSelectedNodes,
    "canvas.editConnection": () => {
      if (onlySelectedPipeId)
        cardProps?.onSelectEdgeAttachment?.(onlySelectedPipeId);
    },
    "canvas.removeConnection": () => {
      if (onlySelectedPipeId) canvas.removeWithUndo([], [onlySelectedPipeId]);
    },
    "canvas.delete": canvas.deleteSelection,
    "canvas.clearSelection": () => canvasSelection.selectOnly({}),
    "graph.openCall": () => {
      if (selectedCall)
        openCall(selectedCall.nodeId, selectedCall.calleeGraphId);
    },
    "graph.back": backFromCall,
    "graph.switch": () => graphMenu.setOpen(true),
    "app.help.shortcuts": () => setShortcutsOpen(true),
  };
  const isEngine = React.useCallback(
    (cardId: string) => {
      const node = nodes.find((candidate) => candidate.id === cardId);
      return node ? isServiceProviderNode(node.data.spec) : false;
    },
    [nodes],
  );
  const commands = useWorkbenchCommands({
    context: {
      cardCount: cellScene?.graph.cards.length ?? 0,
      authoring: localAuthoringEnabled,
      registryReady: Boolean(registry),
      canvasReady,
      running,
      runSelectedDisabled: selection.runSelectedDisabled,
      group: collectMenuEntry({
        collectSpec,
        collectionSourceCount: selectedCollectionSources.length,
        collectionDisabledReason,
        collectsIntoSequence,
        sequenceValuesKnown: Boolean(collectedArtifactRefs),
        sequenceArtifactCount: selectedArtifactCards.length,
        groupingDisabledReason,
        localAuthoringEnabled,
      }),
      canTidySelection,
      canCleanUpCanvas,
      settings: selection.settingsMenu,
      canEditProject,
      selectedIsCall: selectedCall !== null,
      callerName: callTrail.at(-1)?.name ?? null,
      canSwitchGraph,
      devTools,
      canvasLab: canvasLabEnabled,
      projectSaved: projectId !== null,
      canCopyLink: Boolean(copyViewLink),
    },
    selectedCardIds: selectedNodeIds,
    selectedPipeCount: selectedEdgeIdSet.size,
    cards: cellScene?.graph.cards ?? NO_CARDS,
    surfaceById: cellScene?.surfaceById ?? NO_SURFACES,
    isEngine,
    handlers: commandHandlers,
  });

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
      <ProjectBar
        homeHref={`/workspaces/${encodeURIComponent(workspaceSlug)}/projects`}
        crumb={{
          workspace,
          workspaces,
          recent: recentProjects,
          projectsHref: (slug) =>
            `/workspaces/${encodeURIComponent(slug)}/projects`,
          teamsHref: `/workspaces/${encodeURIComponent(workspaceSlug)}/settings`,
        }}
        projectName={projectName}
        canRename={canRenameProject}
        onRename={renameProject}
        onCopyLink={copyViewLink}
        onExport={
          projectId === null
            ? null
            : () => {
                void downloadProjectFile(
                  workspaceId,
                  projectId,
                  projectName,
                ).catch((error: unknown) =>
                  setRunError(
                    error instanceof Error
                      ? error.message
                      : "The project could not be exported.",
                  ),
                );
              }
        }
        graphMenu={graphMenu}
        sync={projectSyncStatus}
        presenceStore={projectId === null ? null : projectRoom.presenceStore}
        onNavigate={navigateAway}
      />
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
        {...stylex.props(s.canvas, s.canvasBelowBar)}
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
        <CanvasHost
          canvas={canvas.canvasProps}
          selectionLinks={selectionLinks.context}
          discovery={canvas.discovery}
          pipeInspector={canvas.pipeInspector}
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
          <CanvasDock
            commands={commands}
            pickerOpen={libraryOpen}
            cleanupWrapRef={cleanupWrapRef}
            cleanupPopover={
              cleanupPanelOpen && devTools ? (
                <CanvasCleanupPopover
                  params={cleanup.params}
                  onChange={cleanup.setParams}
                  onReset={() => cleanup.setParams(DEFAULT_CELL_CLEANUP_PARAMS)}
                  onApply={(scope) => cleanup.run(scope)}
                  onUndo={cleanup.undo}
                  onRevertInitial={cleanup.revertToInitial}
                  onClose={() => setCleanupPanelOpen(false)}
                  selectedCount={selectedForegroundCount}
                  canApply={canCleanUpCanvas}
                  undoCount={cleanup.undoCount}
                />
              ) : null
            }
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
        commands={commands}
        at={canvasMenuPoint}
        onClose={closeContextMenu}
      />

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

      <CopyLinkDialog
        href={manualCopyHref}
        workspaceName={workspaceCrumbLabel(workspace)}
        onClose={() => setManualCopyHref(null)}
      />
      <ConfirmDialog
        open={leaveRequest !== null}
        title={t("project.leave.leave")}
        message={t("project.leave.confirm")}
        confirmLabel={t("project.leave.leave")}
        cancelLabel={t("project.leave.stay")}
        onConfirm={() => resolveLeave(true)}
        onOpenChange={(open) => {
          if (!open) resolveLeave(false);
        }}
      />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length === 0) return;
          void uploadFilesOntoCanvas(
            files,
            fileDropAtRef.current ?? canvasCenter({ x: 80, y: 80 }),
          );
        }}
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
