"use client";

import * as React from "react";
import {
  PythonContext,
  usePythonAuthoring,
} from "../authoring/python-editor/use-python-authoring";
import useSWR, { useSWRConfig } from "swr";
import * as stylex from "@stylexjs/stylex";

import { ConfigNoticeContext } from "../config-ui/useDependentFields";
import { ConfigDraftTrackerContext } from "../config-ui/CommitOnBlur";
import { useServiceEnginePrompt } from "./use-service-engine-prompt";
import {
  selectionLinkCapability,
  type SelectionLinkCard,
} from "../artifacts/selection-links/selection-links-reducer";
import { useSelectionLinks } from "../artifacts/selection-links/useSelectionLinks";
import { CanvasLabPanel } from "../cell-canvas/CanvasLabPanel";
import { workbenchStyles as s } from "./Workbench.styles";
import { WorkbenchLayout, WorkbenchSkeleton } from "./layout/WorkbenchLayout";
import { useWorkbenchPanel } from "./panels/panel-state";
import { useKeepCanvasCentre } from "./layout/use-keep-canvas-centre";
import {
  useKeepGraphVisible,
  useRevealHeldCard,
} from "./layout/use-reveal-held-card";
import {
  graphReviewableOutputs,
  reviewableSteps,
} from "./review/reviewable-graph-model";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "./stage/stage-sources";
import {
  selectReviewEditing,
  selectStageOpen,
} from "./stage/stage-chrome-store";
import {
  useStageSeed,
  useStageChromeSelector,
  useStageChromeStore,
} from "./stage/useStageChromeStore";
import { RecognitionHistoryScope } from "../artifacts/recognition-history";
import { StageSessionOwner } from "./stage/StageSessionOwner";
import { StageModeContext } from "./stage/stage-mode";
import { UseViewFrame } from "./stage/UseViewFrame";
import type { ProjectViewMode, ProjectViewTarget } from "./project-views";
import {
  WorkbenchActivityBar,
  WorkbenchBottomBar,
  WorkbenchCanvasMenus,
  WorkbenchPanelHost,
  WorkbenchProjectBar,
} from "./WorkbenchChrome";
import type { PanelView } from "./panels/panel-views";
import { CanvasWorkspace } from "./canvas-host/CanvasWorkspace";
import { graphLoadState } from "./canvas-host/graph-load-model";
import { planStepPlacement } from "./canvas-host/placement";
import { useCanvasController } from "./canvas-host/useCanvasController";
import { useCanvasGraphs } from "./canvas-host/useCanvasGraphs";
import { useCanvasScene } from "./canvas-host/useCanvasScene";
import { canPickFolders } from "./dialogs/dropped-files";
import { libraryItemRef, useFilesDialogs } from "./dialogs/use-files-dialogs";
import { useGisLayerDialog } from "./dialogs/gis-layer/use-gis-layer-dialog";
import { WorkbenchDialogs } from "./dialogs/WorkbenchDialogs";
import { RenameDialog } from "./dialogs/RenameDialog";
import { useCanvasShellUi } from "./session/useCanvasShellUi";
import { useSelectionModel } from "./session/useSelectionModel";
import { useWorkbenchSession } from "./session/useWorkbenchSession";
import { createNoticeManager, NoticeHost } from "./notices/NoticeHost";
import { useWorkbenchNotices } from "./notices/useWorkbenchNotices";
import { RoomBanner, roomBannerShown } from "./notices/RoomBanner";
import { useWorkbenchCommandHandlers } from "./commands/useWorkbenchCommandHandlers";
import type { CanvasMenuRequest } from "./canvas-menu/canvas-menu-target";
import { useCanvasMenuTrigger } from "./canvas-menu/useCanvasMenuTrigger";
import { useSharedViewLink } from "./useSharedViewLink";
import { useRouter } from "next/navigation";
import {
  sessionDisplayName,
  sessionInitials,
} from "@/features/workspaces/WorkspaceLayout";
import { FlaskConical, SlidersHorizontal } from "lucide-react";
import { t } from "@/lib/i18n";
import { callTrailFromPath, useGraphMenu } from "./project-bar/use-graph-menu";
import { useWorkbenchProjectMeta } from "./project-bar/useWorkbenchProjectMeta";
import { workspaceCrumbLabel } from "./project-bar/WorkspaceCrumbMenu";
import { libraryFoldersApi, type CanvasGraph } from "@/lib/api";
import {
  CanvasLabProvider,
  useCanvasLab,
} from "../cell-canvas/CanvasLabProvider";
import { artifactCardConnectionValue } from "../artifacts/artifact-connections";
import { isProjectGraphCallSpec } from "../authoring/project-graphs";
import type { CanvasFitViewOptions } from "../authoring/types";
import { workspaceFeedbackReportsPath, workspaceProjectsPath } from "../routes";
import { useFeedback } from "@/features/feedback/FeedbackProvider";
import { useSettingsRouteActions } from "@/features/workspaces/settings-overlay/use-settings-route";
import { useMyWorkspaceInvitations, useOperatorStatus } from "@/hooks/use-api";
import {
  useAuthSession,
  useOptionalAuthSession,
} from "@/features/auth/AuthSessionBoundary";
import { useRunLaunch } from "./run/useRunLaunch";
import type { CanvasRunTarget } from "./run/run-launch-types";
import { isExpensiveStep } from "./run/run-freshness-model";
import { useSavedFreshness } from "./run/useSavedFreshness";
import {
  NodeProgressContext,
  type ItemsOf,
} from "../cell-canvas/use-node-progress";
import { nodeProgressSource } from "./run/item-progress";
import {
  TiffWindowContext,
  CropErrorsContext,
} from "../authoring/tiff-window-context";
import { useAreaCommit } from "./use-area-commit";
import { useTiffWindowActions } from "./use-tiff-window-actions";
import { useRunFlow } from "./run/use-run-flow";
import { useStepsPanel } from "./panels/steps/use-steps-panel";
import { useFilesPanel } from "./panels/files/use-files-panel";
import type { CommandId } from "./commands/registry";
import {
  cardWorldRect,
  type CellCardModel,
  type CellRect,
} from "../cell-canvas/cell-model";
import {
  EMPTY_FRAME_SIZE,
  frameCardId,
} from "../cell-canvas/graph-frame-cards";
import type { CellCardSurfaceData } from "../cell-canvas/cell-contracts";
import {
  activeRunForNode,
  partitionCellSelection,
} from "./workbench-cell-canvas";
import { useArtifactCardCommands } from "./workbench-artifact-cards";

const NO_CARDS: readonly CellCardModel[] = [];
const NO_SURFACES: Readonly<Record<string, CellCardSurfaceData>> = {};
const NO_GRAPHS: readonly CanvasGraph[] = [];

const WORKBENCH_FIT_VIEW: CanvasFitViewOptions = {
  padding: 0.25,
  maxZoom: 0.88,
  glide: true,
};

/**
 * The view a graph opens at: the same fit, but never below half zoom. A graph
 * too tall for that (a long chain of cards) would otherwise open at a
 * floor-clamped minimum zoom, where none of its cards can be read. Fit view
 * (Shift+1) still zooms out to show the whole graph.
 */
const WORKBENCH_OPEN_FIT_VIEW: CanvasFitViewOptions = {
  ...WORKBENCH_FIT_VIEW,
  minZoom: 0.5,
  glide: false,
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
    <React.Suspense fallback={<WorkbenchSkeleton />}>
      <CanvasLabProvider operator={operatorStatus?.is_operator === true}>
        <WorkbenchStageSeed
          {...props}
          // Layout settings and the Canvas lab: Operators, and every dev build.
          devTools={
            operatorStatus?.is_operator === true ||
            process.env.NODE_ENV !== "production"
          }
          operator={operatorStatus?.is_operator === true}
        />
      </CanvasLabProvider>
    </React.Suspense>
  );
}

/**
 * Narrow routing boundary above `React.memo(WorkbenchBody)` that reads the
 * initial Stage URL and passes only the project view destination. Paging
 * within a view still leaves the memoized Workbench untouched.
 */
function WorkbenchStageSeed(
  props: WorkbenchProps & { devTools: boolean; operator: boolean },
) {
  const seed = useStageSeed();
  return <WorkbenchBody {...props} {...seed} />;
}

const WorkbenchBody = React.memo(function WorkbenchBody({
  workspaceId,
  workspaceSlug,
  initialProjectId,
  devTools,
  operator,
  initialStageOpen,
  requestedViewId,
  requestedGraphId,
  useMode,
}: WorkbenchProps & {
  devTools: boolean;
  operator: boolean;
  initialStageOpen: boolean;
  requestedViewId: string | null;
  requestedGraphId: string | null;
  useMode: boolean;
}) {
  const { mutate: mutateCache } = useSWRConfig();
  const [toastManager] = React.useState(createNoticeManager);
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
    projectId: initialProjectId,
    useMode,
  });
  const {
    // The address names a Project; the Graphs live inside it. It stays null
    // while the canvas holds back an address that would replace a draft.
    projectId,
    registry,
    registryError,
    permissions,
    localAuthoringEnabledRef,
    canvasTargetRef,
    setRunError,
    clearRunError,
    cleanupPanelOpen,
    setCleanupPanelOpen,
    closeGridPanel,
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
    canvasSelection,
    selectedNodeIds,
    selectedNodeIdsRef,
    nodeTitles,
    cardActivity,
    dismissLinkedView,
    cardLayerCommands,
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
    canSubmitDecisions,
    canManageSecrets,
    canStartRun,
    canCancelRun,
    canManagePacks,
    packsSettingsHref,
    credentialsSettingsHref,
  } = permissions;
  const {
    authoredDocument,
    authoredDocumentRef,
    selectedEdgeIdSet,
    applyAuthoringCommands,
    commitAuthoringCommands,
    fitRevision,
  } = authoring;
  const canvasShellUi = useCanvasShellUi(shellUiStore);
  const { collapsedAppendices, configSections } = canvasShellUi;
  const {
    setLibraryOpen,
    openContextMenu,
    openContextualDiscovery,
    closeContextualDiscovery,
    closeCanvasPopovers,
  } = shellUiStore.actions;
  const {
    nodeSecretStatuses,
    credentials,
    refreshCredentialRows,
    refreshCredentials,
    selectCredential,
    verifyCredential,
  } = secrets;
  const {
    removeArtifactCardBinding,
    saveArtifactCardBinding,
    updateArtifactCardActivity,
    commitCardLayer,
  } = cardLayerCommands;
  const {
    activeGraph,
    graphName,
    setGraphName,
    isDirty,
    saving,
    openingGraphId,
    persistenceError,
    dismissPersistenceError,
    refreshSavedGraphs,
    projectRoom,
    projectReadiness,
    localAuthoringEnabled,
    localAuthoringBlockedMessage,
    callPath,
    addProjectGraph,
    renameProjectGraph,
    duplicateProjectGraph,
    openCall,
    backFromCall,
    commitProjectBatch,
    onCanvasPointerMove,
    onCanvasPointerLeave,
    onDragCardsProgress,
    autosaveStatus,
    canManualSave: canSaveDraftNow,
    triggerManualSave,
    setAutosaveHold,
    leaveRequest,
    guardLeave,
    resolveLeave,
  } = sync;
  // A text field mid-edit holds the draft autosave until it commits on blur.
  const reportTextDraft = React.useCallback(
    (id: string, dirty: boolean) => {
      setAutosaveHold("textDraft", id, dirty);
    },
    [setAutosaveHold],
  );
  const canSubmitRoomCommands = !useMode && projectRoom.canSubmitCommands;
  const submitRoomBatch = projectRoom.submitCommands;
  const savedProjectName = projectRoom.head?.name ?? "";
  const {
    running,
    announcement: executionAnnouncement,
    runError,
    runErrorNodeId,
    dismissRunError,
    runWorkflow,
    resultByNodeId,
    nodeInstanceStates,
    activeRuns,
    cancellingRunIds: cancellingOtherRunIds,
    cancelGraphRun,
    cancelCurrentRun,
    stoppingRunIds,
    outcome: runOutcome,
    clearOutcome: clearRunOutcome,
    ownRuns,
  } = run;
  // Manual save of a draft: blur any active field first so a pending
  // CommitOnBlur edit commits, then trigger the save.
  const saveDraftNow = React.useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    triggerManualSave();
  }, [triggerManualSave]);
  const onSaveDraft = projectId === null ? saveDraftNow : null;
  const ownRunIds = React.useMemo(
    () => new Set(ownRuns.map((run) => run.runId)),
    [ownRuns],
  );
  const cancellingRunIds = React.useMemo(
    () => new Set([...cancellingOtherRunIds, ...stoppingRunIds]),
    [cancellingOtherRunIds, stoppingRunIds],
  );
  const stopRun = React.useCallback(
    (runId: string) => {
      if (ownRunIds.has(runId)) void cancelCurrentRun(runId);
      else if (canCancelRun) cancelGraphRun(runId);
    },
    [cancelCurrentRun, cancelGraphRun, canCancelRun, ownRunIds],
  );
  const cleanupWrapRef = React.useRef<HTMLDivElement | null>(null);
  const canvasSectionRef = React.useRef<HTMLElement>(null);
  const panel = useWorkbenchPanel();

  const showToast = React.useCallback(
    (toast: {
      title: string;
      description?: string;
      type: string;
      data?: object;
    }) => toastManager.add(toast),
    [toastManager],
  );
  const router = useRouter();
  const settingsRoute = useSettingsRouteActions();
  const feedback = useFeedback();
  const stageChrome = useStageChromeStore(initialStageOpen);
  const stageOpen = useStageChromeSelector(stageChrome, selectStageOpen);
  const reviewEditing = useStageChromeSelector(
    stageChrome,
    selectReviewEditing,
  );
  const stageActions = stageChrome.actions;
  const navigateAway = React.useCallback(
    (href: string) => stageActions.requestLeave({ kind: "navigate", href }),
    [stageActions],
  );

  const projectMeta = useWorkbenchProjectMeta({
    workspaceId,
    workspaceSlug,
    projectId,
    graphName,
    savedProjectName,
    setGraphName,
    localAuthoringEnabled,
    canEditProject,
    canSubmitRoomCommands,
    submitRoomBatch,
    refreshSavedGraphs,
    setRunError,
    showToast,
    navigateAway,
    openSettingsSection: settingsRoute.open,
  });
  const {
    workspace,
    projectName,
    canRenameProject,
    renameProject,
    projectCrumb,
    exportProject,
    projectActions,
    projectActionDialogs,
    versionHistoryOpen,
    setVersionHistoryOpen,
  } = projectMeta;

  const [manualCopyHref, setManualCopyHref] = React.useState<string | null>(
    null,
  );
  const savedViews = cardLayer.views;
  const canSwitchGraph = !isDirty;
  const focusGraphRef = React.useRef<(graphId: string) => void>(() => {});
  // Declared after the refit above so a shared camera lands after it, not under it.
  const {
    copyViewLink,
    copyNamedGraphLink,
    namedGraphTarget,
    projectViews,
    viewStatus,
    viewTarget,
    projectViewHref,
    copyUseLink,
  } = useSharedViewLink({
    requestedViewId,
    requestedGraphId,
    useMode,
    savedViews,
    canvas: cellCanvasHandle,
    projectId,
    projectHead: projectRoom.head,
    canvasReady,
    loading: openingGraphId !== null,
    focusGraph: (graphId) => focusGraphRef.current(graphId),
    workspaceName: workspaceCrumbLabel(workspace),
    onManualCopy: setManualCopyHref,
    notify: showToast,
  });
  const openProjectView = React.useCallback(
    (target: ProjectViewTarget, mode: ProjectViewMode) => {
      navigateAway(projectViewHref(target, mode));
    },
    [navigateAway, projectViewHref],
  );

  const selection = useSelectionModel({
    registry,
    nodes,
    cardLayer,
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
    groupingDisabledReason,
    collectSpec,
    selectedCollectionSources,
    collectionDisabledReason,
    canCleanUpCanvas,
  } = selection;

  const cardCommands = useArtifactCardCommands({
    applyAuthoringCommands,
    cardLayer,
    cardLayerRef,
    canvasKey: `${workspaceId}\0${projectId ?? ""}`,
    authoredDocumentRef,
    commitCardLayer,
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
      artifactCardConnectionValue(node, cardLayer.edges, nodes),
    selection: canvasSelection,
  });
  const { collectSelectedArtifacts } = cardCommands;

  const engine = useServiceEnginePrompt({
    workspaceId,
    projectId,
    canEdit: canEditProject && localAuthoringEnabled,
    running,
    documentRef: authoredDocumentRef,
    nodes,
    artifactCards: cardLayer.nodes,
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

  const {
    notice: engineConnectNotice,
    dismissNotice: dismissEngineConnectNotice,
    undoNotice: undoEngineConnect,
    rememberCanvasCards,
  } = engine;

  const { track, updatingNodeId } = useAreaCommit({
    projectId,
    head: projectRoom.head,
    hasPendingCommands: projectRoom.hasPendingCommands,
    canStartRun,
    canRunSavedGraph,
    ownRuns,
    nodeInstanceStates,
    runWorkflow,
    showToast,
    nodes: sceneNodes,
    document: authoredDocument,
  });
  const scene = useCanvasScene({
    resultByNodeId,
    updatingNodeId,
    workspaceId,
    projectId,
    refreshToken: projectRoom.instancesRevision,
    registry,
    authoredDocument,
    graphSemantics,
    cardLayer: sceneCardLayer,
    nodes: sceneNodes,
    edges: sceneEdges,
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
    packsSettingsHref,
    activeGraph,
    callPath,
    canRunSavedGraph,
    running,
    runBlockedReason,
    nodeInstanceStates,
    activeRuns,
    cancellingRunIds,
    cancelGraphRun: stopRun,
    localAuthoringEnabled,
    updateConfigPatch,
  });
  const { cellScene } = scene;
  const fileDialogs = useFilesDialogs({
    nodes,
    edges,
    origins: authoredDocument.origins,
    registry: registry ?? null,
  });
  const libraryTree = useSWR(["library-tree", workspaceId], () =>
    libraryFoldersApi.listTree(workspaceId),
  );
  const gisLayerDialog = useGisLayerDialog({
    workspaceId,
    nodes,
    libraryItems: libraryTree.data?.items,
    mutateCache,
  });
  // --- Stage: the view over the canvas, including sequence review ----------
  const reviewOutputs = React.useMemo(
    () => graphReviewableOutputs(nodes, edges, registry?.artifact_types ?? []),
    [edges, nodes, registry],
  );
  // The open Graph's steps with the output Review opens, for the Runs
  // panel's "What changed" (B7).
  const historySteps = React.useMemo(
    () =>
      reviewableSteps(nodes, edges).map((step) => ({
        nodeId: step.id,
        typeId: step.outputs[0]?.type?.id,
        reviewPort:
          reviewOutputs.find((output) => output.nodeId === step.id)?.port ??
          null,
      })),
    [edges, nodes, reviewOutputs],
  );
  const isReviewable = React.useCallback(
    (nodeId: string, port: string) =>
      reviewOutputs.some(
        (output) => output.nodeId === nodeId && output.port === port,
      ),
    [reviewOutputs],
  );
  // A saved Project builds an empty cellScene as soon as the registry lands,
  // before the room or open request hydrates the Graph's nodes and cards.
  // Pruning a deep-linked Stage URL before that hydration drops valid targets.
  const documentLoaded =
    scene.cellScene !== null &&
    (projectId === null || (openingGraphId === null && activeGraph !== null));
  React.useEffect(() => {
    // Fit the loaded graph once, before following a named graph link. A fit
    // against the registry's empty scene would leave distant cards off-screen.
    if (!canvasReady || !documentLoaded) return;
    const frame = window.requestAnimationFrame(() =>
      fitCanvasView(WORKBENCH_OPEN_FIT_VIEW),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [canvasReady, documentLoaded, fitCanvasView, fitRevision]);

  const knownNodeIds = React.useMemo(
    () => new Set(nodes.map((node) => node.id)),
    [nodes],
  );
  const knownCardIds = React.useMemo(
    () => new Set(cardLayer.nodes.map((card) => card.id)),
    [cardLayer.nodes],
  );
  // Copies can reuse every node, frame and definition id. Local folds and
  // pending approvals belong to just one Project and one of its definitions.
  const definitionKey = JSON.stringify([projectId]);
  // The graph controls supply the active scope to Run, and their buttons
  // launch through that same controller without selecting or fitting a graph.
  const graphLauncher = React.useRef<
    ((target: CanvasRunTarget) => void) | null
  >(null);
  const runCanvasGraph = React.useCallback(
    (target: CanvasRunTarget) => graphLauncher.current?.(target),
    [],
  );
  const canvasCleanupRef = React.useRef<
    ((scope: { graphId: string }) => void) | null
  >(null);
  const canvasDeleteGraphRef = React.useRef<((graphId: string) => void) | null>(
    null,
  );
  const showStepRef = React.useRef<(nodeId: string) => void>(() => {});
  const {
    controls: graphs,
    activeGraph: activeCanvasGroup,
    namedGraphs,
    mutedCardIds,
    title: activeName,
    visibleGraph,
    scope: selectionScope,
    selectedIds: actionableIds,
    selectedPipeIds: actionablePipeIds,
    selectAll,
    reveal,
    showAll,
  } = useCanvasGraphs({
    definitionKey,
    document: authoredDocument,
    edges: sceneEdges,
    selection: canvasSelection,
    selectedIds: selectedNodeIds,
    selectedPipeIds: selectedEdgeIdSet,
    scene: cellScene?.graph,
    surfaces: cellScene?.surfaceById,
    artifactTypes: registry?.artifact_types,
    copyLink: copyNamedGraphLink,
    linkTarget: documentLoaded && canvasReady ? namedGraphTarget : null,
    onMissingGraph: () =>
      showToast({ title: t("steps.graph.missing"), type: "error" }),
    fit: fitCanvasView,
    canEdit: canEditProject && localAuthoringEnabled,
    canRun: canStartRun && canRunSavedGraph && Boolean(registry),
    ownRuns,
    runGraph: runCanvasGraph,
    applyAuthoringCommands,
    tidyGraph: (graphId) => {
      void canvasCleanupRef.current?.({ graphId });
    },
    deleteGraph: (graphId) => canvasDeleteGraphRef.current?.(graphId),
    showStep: (nodeId) => showStepRef.current(nodeId),
  });
  const activeGraphId =
    activeCanvasGroup?.kind === "named" ? activeCanvasGroup.id : null;
  const namedGroup = (graphId: string) =>
    graphs.groups.find(
      (group) => group.kind === "named" && group.id === graphId,
    );
  const runNamedGraph = (graphId: string) => {
    const group = namedGroup(graphId);
    if (group) graphs.onRun(group);
  };

  // The project bar (§4 F1–F3).
  const openGraphDirect = React.useCallback(
    (graphId: string): boolean => {
      if (
        !projectRoom.head?.document.graphs.some((graph) => graph.id === graphId)
      ) {
        return false;
      }
      focusGraphRef.current(graphId);
      return true;
    },
    [projectRoom.head],
  );
  const [creatingGraph, setCreatingGraph] = React.useState(false);
  const showEntireCanvas = () => {
    showAll?.();
    canvasSelection.selectOnly({});
    requestAnimationFrame(() => fitCanvasView(WORKBENCH_FIT_VIEW));
  };
  const graphMenu = useGraphMenu({
    activeName: stageOpen ? null : activeName,
    showGraphs: stageOpen ? undefined : () => panel.openView("steps"),
    showAll:
      !stageOpen && (activeName || showAll) ? showEntireCanvas : undefined,
    graphs: projectRoom.head?.document.graphs ?? authoredDocument.graphs,
    nodes: authoredDocument.nodes,
    openGraphId: graphs.activeId,
    canEdit: canSubmitRoomCommands,
    canSwitch: canSwitchGraph,
    selectedCall,
    callTrail: callTrailFromPath(
      authoredDocument.nodes,
      authoredDocument.graphs,
      callPath,
    ),
    addGraph: () => stageActions.requestLeave({ kind: "addGraph" }),
    renameGraph: renameProjectGraph,
    duplicateGraph: (graphId) =>
      stageActions.requestLeave({ kind: "duplicateGraph", graphId }),
    removeGraph: (graphId) => {
      stageActions.requestLeave({ kind: "deleteGraph", graphId });
    },
    openGraph: (graphId) => focusGraphRef.current(graphId),
    openCall: (nodeId) => {
      openCall(nodeId);
      const call = authoredDocument.nodes.find((node) => node.id === nodeId);
      if (call?.kind === "call") focusGraphRef.current(call.operator_id);
    },
    backFromCall: () => stageActions.requestLeave({ kind: "backFromCall" }),
  });
  const isDecisionStep = React.useCallback(
    (nodeId: string) =>
      nodes.some(
        (node) =>
          node.id === nodeId &&
          node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      ),
    [nodes],
  );
  const graphTitleName = graphMenu.openGraph?.name ?? t("mode.canvas");

  const python = usePythonAuthoring(
    workspaceId,
    projectId,
    projectRoom,
    !useMode && canEditProject && localAuthoringEnabled,
    registry,
    sync.refreshProjectHead,
    setRunError,
  );
  const canvas = useCanvasController({
    addPythonInput: python?.editable ? python.addInput : undefined,
    workspaceId,
    projectId,
    projectName,
    requestAddFiles: fileDialogs.openAddFiles,
    registry,
    mutateCache,
    toastManager,
    authoring,
    shellUi: canvasShellUi,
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
    cardLayer: cardLayer,
    cardLayerRef,
    cardLayerCommands,
    cardCommands,
    nodeCommands,
    canvasSelection,
    canvasSectionRef,
    cellCanvasHandle,
    setCellCanvasHandle,
    screenToCanvasPoint,
    canvasReady,
    selectedNodeIds: actionableIds,
    selectedEdgeIdSet: actionablePipeIds,
    selectionScope,
    running,
    runWorkflow,
    nodeInstanceStates,
    engine,
    projectRoom,
    onDragCardsProgress,
    setAutosaveHold,
    closeGridPanel,
    cleanupPanelOpen,
    setCleanupPanelOpen,
    cleanupWrapRef,
    scene,
    look: cellLook,
    routing: cellRouting,
    updateConfig,
    onOutputPortClick: stageActions.openOutputInStage,
    revealCanvasCard: reveal,
    visibleCards: visibleGraph?.cards,
    openReviewToEdit: stageActions.openOutputToEditInReview,
    onOpenInStage: stageActions.openInStage,
  });
  const {
    addCatalogNode,
    addTaskAssembly,
    cleanup,
    uploadFilesOntoCanvas,
    addFilesFrom,
  } = canvas;

  const presenceCards = cellScene?.graph.cards ?? NO_CARDS;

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
    bindings: cardLayer.bindings,
    editable: localAuthoringEnabled,
    saveBinding: saveArtifactCardBinding,
    removeBinding: removeArtifactCardBinding,
    onActivityChange: updateArtifactCardActivity,
  });

  // --- The canvas right-click menu --------------------------------------------

  const openCanvasMenu = React.useCallback(
    (request: CanvasMenuRequest) => {
      closeGridPanel();
      let { target } = request;
      if (target.kind === "edge") {
        // The menu lists the commands for what is held: hold this pipe.
        const alreadyHeld =
          selectedNodeIdsRef.current.length === 0 &&
          selectedEdgeIdSet.size === 1 &&
          selectedEdgeIdSet.has(target.edgeId);
        if (!alreadyHeld) {
          canvasSelection.selectOnly(
            partitionCellSelection(
              { cardIds: new Set(), pipeIds: new Set([target.edgeId]) },
              authoredDocumentRef.current,
            ),
          );
        }
      }
      if (target.kind === "node") {
        const nodeId = target.nodeId;
        const selection = selectedNodeIdsRef.current;
        if (selection.length > 1 && selection.includes(nodeId)) {
          target = { kind: "selection" };
        } else if (
          selection.length !== 1 ||
          selection[0] !== nodeId ||
          selectedEdgeIdSet.size > 0
        ) {
          canvasSelection.selectOnly(
            partitionCellSelection(
              { cardIds: new Set([nodeId]), pipeIds: new Set() },
              authoredDocumentRef.current,
            ),
          );
        }
      }
      // A long press opens an action sheet, which must not sit under
      // contextual discovery on a phone (§10.8).
      if (request.touch) closeContextualDiscovery();
      const focused = document.activeElement;
      openContextMenu({
        ...request,
        target,
        returnFocus: focused instanceof HTMLElement ? focused : null,
      });
    },
    [
      authoredDocumentRef,
      canvasSelection,
      closeContextualDiscovery,
      closeGridPanel,
      openContextMenu,
      selectedEdgeIdSet,
      selectedNodeIdsRef,
    ],
  );
  const canvasMenuTrigger = useCanvasMenuTrigger(openCanvasMenu);

  // --- Commands: one registry for the dock, the menu and the keys (§6) ------

  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  /** The Hand tool: a primary press pans the canvas (H on, V off). */
  const [handTool, setHandTool] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const fileDropAtRef = React.useRef<{ x: number; y: number } | null>(null);
  const folderInputRef = React.useRef<HTMLInputElement | null>(null);
  const cardProps = canvas.canvasProps;
  const visibleCanvasProps = React.useMemo(
    () =>
      cardProps &&
      visibleGraph &&
      (visibleGraph !== cardProps.graph ||
        namedGraphs.size ||
        mutedCardIds.size)
        ? {
            ...cardProps,
            graph: visibleGraph,
            namedGraphs,
            mutedCardIds,
            wholePipeIds: selectionScope.wholePipeIds,
          }
        : cardProps,
    [
      cardProps,
      visibleGraph,
      namedGraphs,
      mutedCardIds,
      selectionScope.wholePipeIds,
    ],
  );
  const closeFloating = () => {
    setLibraryOpen(false);
    setLabPanelOpen(false);
  };
  const compact = panel.tier === "compact";
  const [addSheetOpen, setAddSheetOpen] = React.useState(false);
  const [moreSheetIds, setMoreSheetIds] = React.useState<
    readonly CommandId[] | null
  >(null);
  const [projectSheetOpen, setProjectSheetOpen] = React.useState(false);
  /**
   * On a phone, contextual discovery paints at 85, above every sheet and
   * dialog, so any sheet or dialog opened from a compact surface closes it
   * first (§10.8).
   */
  const openFromCompact = (open: () => void) => {
    if (compact) closeContextualDiscovery();
    open();
  };
  const togglePanelView = (view: PanelView) => {
    closeFloating();
    openFromCompact(() => panel.toggleView(view));
  };
  const [runsAllRequest, setRunsAllRequest] = React.useState(0);
  const showRuns = () => {
    if (activeRuns.some((run) => run.scope_graph_id !== activeGraphId)) {
      setRunsAllRequest((count) => count + 1);
    }
    closeFloating();
    openFromCompact(() => panel.openView("runs"));
  };
  // --- Run (§7.1–7.4) ---------------------------------------------------------

  const runCallPath = React.useMemo(() => callPath, [callPath]);
  const progressSource = React.useMemo(
    () => nodeProgressSource(projectRoom.nodeProgressStore, nodeInstanceStates),
    [projectRoom.nodeProgressStore, nodeInstanceStates],
  );
  // The Runs panel's per-step bars: each working mapped step under its Run.
  const itemsByRun = React.useCallback(
    (itemsOf: ItemsOf) => {
      const out = new Map<
        string,
        { nodeId: string; step: string; done: number; total: number }[]
      >();
      for (const node of nodes) {
        if (nodeInstanceStates[node.id]?.state !== "running") continue;
        const items = itemsOf(node.id);
        if (!items) continue;
        const active = activeRunForNode(activeRuns, node.id, runCallPath);
        if (!active) continue;
        const rows = out.get(active.run_id) ?? [];
        rows.push({ nodeId: node.id, step: node.data.spec.title, ...items });
        out.set(active.run_id, rows);
      }
      return out;
    },
    [activeRuns, nodeInstanceStates, nodes, runCallPath],
  );

  const runFlow = useRunFlow({
    windowSizes: session.windowSizes,
    activeGraph: stageOpen ? null : activeCanvasGroup,
    canvas: { definitionKey, groups: graphs.groups },
    nodes: sceneNodes,
    edges: sceneEdges,
    origins: authoredDocument.origins,
    savedNodes: activeGraph?.nodes ?? null,
    nodeSecretStatuses,
    instanceStates: nodeInstanceStates,
    surfaceById: cellScene?.surfaceById ?? NO_SURFACES,
    activeRuns,
    ownRuns,
    ownRunsOnOpenGraph: ownRuns,
    stoppingRunIds,
    canStart: canStartRun,
    draft: projectId === null,
    canRunNow: canRunSavedGraph && Boolean(registry),
  });
  const runStates = runFlow.states;
  const savedFreshness = useSavedFreshness({
    graphId: projectId,
    states: runStates,
  });
  const savedStale = savedFreshness.saved;
  const expensiveSteps = React.useMemo(
    () =>
      new Set(
        nodes
          .filter(
            (node) =>
              isProjectGraphCallSpec(node.data.spec) ||
              isExpensiveStep(node.data.spec.inputs, {
                hasHttpEgress: node.data.spec.has_http_egress,
              }),
          )
          .map((node) => node.id),
      ),
    [nodes],
  );
  const revealAndFit = React.useCallback(
    (id: string) => {
      reveal(id);
      requestAnimationFrame(() =>
        fitCanvasView({
          nodes: [{ id }],
          padding: 0.3,
          maxZoom: 1.2,
          glide: true,
        }),
      );
    },
    [fitCanvasView, reveal],
  );
  const showStep = React.useCallback(
    (nodeId: string) => {
      canvasSelection.selectOnly({ nodeIds: [nodeId] });
      revealAndFit(nodeId);
    },
    [canvasSelection, revealAndFit],
  );
  /** Where a frame of this size fits, nearest the middle of the view. */
  const freeFramePosition = (
    size: Pick<CellRect, "widthCells" | "heightCells">,
  ) =>
    planStepPlacement({
      centre: canvas.visibleCanvasPoint(),
      cards: cellScene?.graph.cards ?? [],
      selectedCardId: null,
      footprint: size,
    });
  const showNewGraph = (graphId: string) => {
    canvasSelection.selectOnly({ graphIds: [graphId] });
    revealAndFit(frameCardId(graphId));
  };
  // A new Graph is named first, unlike a named group on the open canvas.
  const createGraph = (name: string) => {
    if (!canSubmitRoomCommands) return;
    const position = freeFramePosition(EMPTY_FRAME_SIZE);
    showNewGraph(addProjectGraph({ position }, name));
  };
  const duplicateGraph = (graphId: string) => {
    const frame = cellScene?.graph.cards.find(
      (card) => card.id === frameCardId(graphId),
    );
    const position = freeFramePosition(frame ?? EMPTY_FRAME_SIZE);
    const copyId = duplicateProjectGraph(graphId, position);
    if (copyId !== null) showNewGraph(copyId);
  };
  // Callbacks handed to hooks that run before the ones that provide them.
  React.useLayoutEffect(() => {
    focusGraphRef.current = (graphId) => {
      const group = namedGroup(graphId);
      if (group) graphs.onFocus(group);
    };
    canvasCleanupRef.current = (scope) => {
      void canvas.cleanup.run(scope);
    };
    canvasDeleteGraphRef.current = canvas.deleteGraph;
    showStepRef.current = showStep;
  });
  const showCard = (cardId: string) => {
    canvasSelection.selectOnly({ cardIds: [cardId] });
    revealAndFit(cardId);
  };
  const pickEngineFor = (nodeId: string, portName?: string) => {
    let port = portName;
    if (!port) {
      const surface = cellScene?.surfaceById[nodeId];
      if (surface?.kind === "operator") {
        port = Object.entries(surface.servicePortPrompts ?? {}).find(
          ([, prompt]) => prompt.mode === "pick",
        )?.[0];
      }
    }
    if (!port) return;
    canvasSelection.selectOnly({ nodeIds: [nodeId] });
    cardProps?.onPickServiceEngine?.(nodeId, port);
  };
  const runSteps = React.useCallback(
    (ids: readonly string[]) => runWorkflow("selected", ids),
    [runWorkflow],
  );
  const runLaunch = useRunLaunch({
    definitionKey,
    graphId: runFlow.graphId,
    targetNodeIds: runFlow.targetNodeIds,
    allRun: runFlow.allRun,
    planForGraph: runFlow.planForGraph,
    nodes,
    keys: runFlow.keys,
    model: runFlow.model,
    preflight: runFlow.preflight,
    largeRun: runFlow.largeRun,
    compact,
    closeDiscovery: closeContextualDiscovery,
    runAll: () => runWorkflow("all"),
    runGraph: (graphId) => runWorkflow("all", undefined, { graphId }),
    runSelected: runSteps,
    focusStep: showStep,
    pickEngine: pickEngineFor,
  });
  const { startRunFlow, openAddKey } = runLaunch;
  React.useLayoutEffect(() => {
    graphLauncher.current = runLaunch.startGraph;
    return () => {
      graphLauncher.current = null;
    };
  }, [runLaunch.startGraph]);
  const stepsPanel = useStepsPanel({
    workspaceId,
    document: authoredDocument,
    nodes,
    edges,
    origins: authoredDocument.origins,
    artifactCards: cardLayer.nodes,
    instanceStates: nodeInstanceStates,
    statesLoaded:
      projectRoom.status === "ready" ||
      Object.keys(nodeInstanceStates).length > 0,
    keys: runFlow.keys,
    blocked: runFlow.allRun.preflight.blocked,
    graphNames: Object.fromEntries(
      (projectRoom.head?.document.graphs ?? []).map((graph) => [
        graph.id,
        graph.name,
      ]),
    ),
    canEdit: canEditProject && localAuthoringEnabled,
    canStart: canStartRun,
    canSave: canEditProject,
    toastManager,
    mutateCache,
    showStep,
    openAddKey,
    pickEngineFor,
    runSteps,
    openLarge: (nodeId) => stageActions.openInStage([nodeId]),
    showRuns,
    openCall: (nodeId, calleeGraphId) =>
      stageActions.requestLeave({ kind: "openCall", nodeId, calleeGraphId }),
    placeOutput: (nodeId, port) => {
      const surface = cellScene?.surfaceById[nodeId];
      const output =
        surface?.kind === "operator"
          ? surface.appendix?.outputs?.find((row) => row.port === port)
          : undefined;
      cardProps?.onPlaceOutputPort?.(
        nodeId,
        output ?? {
          port,
          label: port,
          count: 0,
          kind: "single",
          typeLabel: null,
          artifactIds: [],
        },
      );
    },
    canReview: isReviewable,
    canReviewDecisions: isDecisionStep,
    reviewDecisions: stageActions.openDecisionQueue,
    reviewOutput: (nodeId, port, options) => {
      if (isDecisionStep(nodeId)) {
        stageActions.openDecisionQueue(nodeId);
        return;
      }
      const output = port
        ? { nodeId, port }
        : reviewOutputs.find((candidate) => candidate.nodeId === nodeId);
      if (!output || !isReviewable(output.nodeId, output.port)) return;
      stageActions.openReviewAt(output.nodeId, output.port, {
        filter: options?.failed ? "failed" : "all",
      });
    },
    updateArtifactCardRefs: cardCommands.updateArtifactCardRefs,
    applyAuthoringCommands,
    runCommand: (id) => commands.run(id),
  });
  const filesPanel = useFilesPanel({
    workspaceId,
    projectId,
    projectName,
    openGraphId: projectId,
    graphs: projectRoom.head?.document.graphs ?? NO_GRAPHS,
    openNodes: nodes,
    openOrigins: authoredDocument.origins,
    openCards: cardLayer.nodes,
    openLinks: cardLayer.edges,
    onNameResult: cardProps?.onArtifactRename,
    instanceStates: nodeInstanceStates,
    statesLoaded:
      projectRoom.status === "ready" ||
      Object.keys(nodeInstanceStates).length > 0,
    registry: registry ?? null,
    refreshToken: projectRoom.instancesRevision,
    canEdit: canEditProject && localAuthoringEnabled,
    uploading: null,
    offline:
      projectRoom.status === "reconnecting" || projectRoom.status === "stopped",
    placeItems: canvas.placeLibraryItems,
    showCard,
    showStep,
    openGraph: openGraphDirect,
    requestCrossGraphUse: (use) =>
      stageActions.requestLeave({
        kind: "showFileUse",
        graphId: use.graphId,
        cardId: use.cardId ?? null,
        nodeId: use.nodeId ?? null,
      }),
    addFiles: () => commands.run("canvas.addFiles"),
    addFolder: canPickFolders()
      ? () => {
          closeFloating();
          folderInputRef.current?.click();
        }
      : null,
    useInStep: (items, sourceCardId) =>
      fileDialogs.openUseInStep({
        refs: items.map(libraryItemRef),
        sourceCardId: sourceCardId ?? null,
      }),
  });
  const { session: authSession, logout } = useAuthSession();
  const tiffActions = useTiffWindowActions({
    graph: projectId,
    enabled: !useMode && localAuthoringEnabled && canEditProject,
    registry,
    cards: sceneCardLayer,
    nodes: sceneNodes,
    nodeInstanceStates,
    document: authoredDocument,
    place: canvas.placeTiffWindow,
    track,
    leave: stageActions.requestLeave,
    open: stageOpen,
  });
  const { commands, holding, onlyHeldCardId, heldCardName } =
    useWorkbenchCommandHandlers({
      areaEdits: tiffActions?.edit,
      keyboard: !useMode,
      projectId,
      registry,
      nodes,
      actionableCards: selectionScope.cards,
      selectAll,
      cardLayer,
      selectedNodeIds: actionableIds,
      selectedEdgeIdSet: actionablePipeIds,
      cellScene,
      cellCanvasHandle,
      canvasReady,
      canvasSelection,
      canvas,
      selection,
      runFlow,
      callTrail: callTrailFromPath(
        authoredDocument.nodes,
        authoredDocument.graphs,
        callPath,
      ),
      stageOpen,
      reviewEditing,
      stageActions,
      reviewOutputs,
      isDecisionStep,
      isReviewable,
      canEditProject,
      localAuthoringEnabled,
      canStartRun,
      running,
      canSwitchGraph,
      devTools,
      canvasLabEnabled,
      copyViewLink,
      revealAndFit,
      fitViewOptions: WORKBENCH_FIT_VIEW,
      fitCanvasView,
      fileDialogs,
      openGisLayerDialog: gisLayerDialog.open,
      fileInputRef,
      fileDropAtRef,
      collectSelectedArtifacts,
      pickEngineFor,
      startRunFlow,
      openAddKey,
      runWorkflow,
      cancelCurrentRun,
      setLabPanelOpen,
      setLibraryOpen,
      closeCanvasPopovers,
      setCleanupPanelOpen,
      setHandTool,
      closeFloating,
      togglePanelView,
      togglePanel: panel.toggle,
      openGraphMenu: () => panel.openView("steps"),
      openShortcuts: () => setShortcutsOpen(true),
      toggleSettings: () => settingsRoute.toggle(),
      saveDraftNow,
      canManualSaveDraft: canSaveDraftNow,
    });
  // On a phone the selection action bar covers the canvas bottom: lift the
  // card the person just picked above it (§4 F11).
  useRevealHeldCard(
    canvasSectionRef,
    cellCanvasHandle,
    compact && holding ? onlyHeldCardId : null,
  );
  useKeepGraphVisible(
    canvasSectionRef,
    cellCanvasHandle,
    !stageOpen && onlyHeldCardId && namedGraphs.has(onlyHeldCardId)
      ? onlyHeldCardId
      : null,
  );

  // Opening, closing or resizing a docked panel moves the canvas's left
  // edge. Keep the world point at the canvas centre where it was, so a panel
  // never pans the canvas (§10.7).
  useKeepCanvasCentre(
    canvasSectionRef,
    cellCanvasHandle,
    panel.docked && panel.open,
    panel.width,
    stageOpen,
  );

  const { data: invitations } = useMyWorkspaceInvitations(authSession.user_id);
  const helpExtraItems = [
    ...(commands.states["dev.canvasLab"].visible
      ? [
          {
            id: "dev.canvasLab",
            label: t("help.canvasLab"),
            icon: <FlaskConical size={13} />,
            onSelect: () => commands.run("dev.canvasLab"),
          },
        ]
      : []),
    ...(commands.states["dev.layoutSettings"].visible
      ? [
          {
            id: "dev.layoutSettings",
            label: t("help.layout"),
            icon: <SlidersHorizontal size={13} />,
            onSelect: () => commands.run("dev.layoutSettings"),
          },
        ]
      : []),
  ];

  // Settings opens over the mounted canvas (`?settings=`), never by leaving
  // the Project, so the viewport, selection, panel and room survive it.
  const openSettings = () => settingsRoute.open();
  const openReports = operator
    ? () => navigateAway(workspaceFeedbackReportsPath(workspaceSlug))
    : undefined;

  const activityBar = compact ? null : (
    <WorkbenchActivityBar
      shellUiStore={shellUiStore}
      open={panel.open}
      view={panel.view}
      onToggleView={togglePanelView}
      running={running}
      attention={stepsPanel.model.attention.length}
      onShortcuts={() => setShortcutsOpen(true)}
      onOpenReports={openReports}
      helpExtraItems={helpExtraItems}
      onOpenSettings={openSettings}
      invitationCount={invitations?.length ?? 0}
      account={{
        name: sessionDisplayName(authSession),
        email: authSession.email ?? null,
        initials: sessionInitials(authSession),
        onLogout: () => void logout(),
      }}
    />
  );

  const panelHost = (
    <WorkbenchPanelHost
      shellUiStore={shellUiStore}
      panel={panel}
      context={{
        workspaceId,
        projectId,
        graphId: activeGraphId,
        nodeTitles,
        registry: registry ?? null,
        canSave: canEditProject,
        // A stored output belongs to an instance, and the room is what says
        // one landed; that push is the panel's cue to read the list again.
        refreshToken: projectRoom.instancesRevision,
        files: filesPanel,
        nodes: {
          canInsert: localAuthoringEnabled,
          insertDisabledReason: localAuthoringBlockedMessage,
          onAddNode: (spec) => addCatalogNode(spec),
          onPlaceAssembly: (assembly) => addTaskAssembly(assembly),
          onManagePacks: canManagePacks
            ? () => settingsRoute.open("packs")
            : undefined,
        },
        steps: {
          ...stepsPanel,
          graphs,
          graphMenu,
          onRunOutOfDate: runLaunch.startRunAll,
          canRunAll:
            runFlow.allRun.model.kind === "run" && runFlow.allRun.model.enabled,
        },
        runs: {
          revision: projectRoom.runsRevision,
          live: projectRoom.status === "ready",
          offline:
            projectRoom.status === "reconnecting" ||
            projectRoom.status === "stopped",
          currentUserId: authSession.user_id ?? null,
          graphNames: Object.fromEntries(
            (projectRoom.head?.document.graphs ?? []).map((graph) => [
              graph.id,
              graph.name,
            ]),
          ),
          canStart: canStartRun,
          canRepeatAll:
            runFlow.allRun.model.kind === "run" && runFlow.allRun.model.enabled,
          canRepeatGraph: (graphId) => {
            const group = namedGroup(graphId);
            return group !== undefined && graphs.canRun(group);
          },
          canCancel: canCancelRun,
          ownRunIds,
          allGraphsRequest: runsAllRequest,
          cancellingRunIds,
          getItemsByRun: itemsByRun,
          onStop: stopRun,
          onRun: () => commands.run("run.outOfDate"),
          onRunAgain: (graphId, nodeIds) => {
            if (nodeIds.length > 0) runWorkflow("selected", nodeIds);
            else if (graphId === null) runLaunch.startRunAll();
            else runNamedGraph(graphId);
          },
          onFeedback: feedback ? () => feedback.start() : undefined,
          onFailureAction: ({ action, nodeId, engineNodeId }) => {
            if (action === "step.checkKey") {
              settingsRoute.open("keys");
              return;
            }
            const engineId =
              engineNodeId ??
              (nodeId ? runFlow.enginesOf(nodeId)[0]?.id : null);
            if (action === "step.addKey" && engineId) openAddKey(engineId);
            else if (action === "run.retryFailed" && nodeId)
              runWorkflow("selected", [nodeId]);
            else if (action === "step.pickEngine" && nodeId)
              pickEngineFor(nodeId);
            else if (nodeId) showStep(nodeId);
          },
          historySteps,
          onShowStep: showStep,
          onOpenOutput: (nodeId, port, entryId) =>
            stageActions.openReviewAt(nodeId, port, { history: entryId }),
          onCompareWithNow: (nodeId, port, entryId) =>
            stageActions.openReviewAt(nodeId, port, { compare: entryId }),
        },
      }}
    />
  );

  const graphLoad = graphLoadState({
    documentLoaded,
    catalogFailed: Boolean(registryError) && !registry,
    opening: openingGraphId !== null,
    openFailed: persistenceError !== null,
    roomStatus: projectId ? projectRoom.status : null,
  });
  const emptyGraph =
    documentLoaded && cellScene !== null && cellScene.graph.cards.length === 0;
  const showStarter = emptyGraph && canEditProject && localAuthoringEnabled;

  const canvasRegion = (
    <CanvasWorkspace
      canvasSectionRef={canvasSectionRef}
      stageOpen={stageOpen}
      compact={compact}
      holding={holding}
      devTools={devTools}
      projectHasNoGraph={false}
      canSubmitRoomCommands={canSubmitRoomCommands}
      onAddProjectGraph={() => setCreatingGraph(true)}
      canvasProps={visibleCanvasProps}
      handTool={handTool}
      selectionLinks={selectionLinks.context}
      discovery={canvas.discovery}
      pipeInspector={canvas.pipeInspector}
      graphLoad={graphLoad}
      onReload={() => window.location.reload()}
      showStarter={showStarter}
      showReadOnlyEmpty={emptyGraph && !canEditProject}
      shellUiStore={shellUiStore}
      stageChrome={stageChrome}
      openGraphId={projectId}
      graphMenu={graphMenu}
      isolatedTitle={
        graphs.isolatedId
          ? (graphs.groups.find((group) => group.id === graphs.isolatedId)
              ?.title ?? null)
          : null
      }
      hiddenCount={graphs.hiddenIds.size}
      onShowAll={showAll}
      canRunCalled={
        runFlow.allRun.model.kind === "run" && runFlow.allRun.model.enabled
      }
      onRunCalled={canStartRun ? runLaunch.startRunAll : undefined}
      presenceCards={presenceCards}
      savedViews={savedViews}
      commands={commands}
      cleanupWrapRef={cleanupWrapRef}
      cleanupPanelOpen={cleanupPanelOpen}
      setCleanupPanelOpen={setCleanupPanelOpen}
      cleanup={cleanup}
      selectedForegroundCount={selectedForegroundCount}
      canCleanUpCanvas={canCleanUpCanvas}
      canvasReady={canvasReady}
      onZoomIn={() => cellCanvasHandle?.zoomIn()}
      onZoomOut={() => cellCanvasHandle?.zoomOut()}
      onResetZoom={() => cellCanvasHandle?.resetZoom()}
      onFitView={() => fitCanvasView(WORKBENCH_FIT_VIEW)}
      onAddFiles={(entries) => addFilesFrom(entries)}
      onChooseFromLibrary={() => {
        closeFloating();
        panel.openView("files");
      }}
      onAddStep={() => commands.run("canvas.addStep")}
      onPointerDownCapture={canvasMenuTrigger.onPointerDownCapture}
      onContextMenu={canvasMenuTrigger.onContextMenu}
      onKeyDown={canvasMenuTrigger.onKeyDown}
      onPointerMove={onCanvasPointerMove}
      onPointerLeave={onCanvasPointerLeave}
    />
  );

  const bottomBar =
    compact && !stageOpen ? (
      <WorkbenchBottomBar
        shellUiStore={shellUiStore}
        holding={holding}
        commands={commands}
        heldCardName={heldCardName}
        onMore={(ids) => openFromCompact(() => setMoreSheetIds(ids))}
        panelOpen={panel.open}
        panelView={panel.view}
        onToggleView={togglePanelView}
        onAdd={
          canEditProject && localAuthoringEnabled
            ? () =>
                openFromCompact(() => {
                  closeFloating();
                  setAddSheetOpen(true);
                })
            : undefined
        }
        addOpen={addSheetOpen}
        onReview={stageActions.openStageDefault}
        running={running}
        attention={stepsPanel.model.attention.length}
        workingStep={runFlow.workingStep}
        runModel={runFlow.activity}
        onStopRun={cancelCurrentRun}
        onShowRuns={showRuns}
      />
    ) : null;

  // The graph overlay owns the initial wait and failure. Keep the room's
  // recovery actions for a stale session or an incompatible client.
  const showRoomStatus =
    projectId !== null &&
    (graphLoad === "ready" ||
      projectReadiness.state !== "unavailable" ||
      projectRoom.terminalReason === "protocol_incompatible");
  const bannerShown = showRoomStatus && roomBannerShown(projectReadiness.state);
  const { notices } = useWorkbenchNotices({
    panel,
    runOutcome: runOutcome
      ? {
          quiet: runOutcome.quiet,
          runId: runOutcome.runId,
          scopeGraphId: runOutcome.scopeGraphId,
          progressSnapshot: runOutcome.progressSnapshot,
          status: runOutcome.status,
          documentMoved: runOutcome.documentMoved,
          skippedNodeIds: runOutcome.skippedNodeIds,
        }
      : null,
    clearRunOutcome,
    isDecisionStep,
    reviewOutputs,
    workspaceId,
    projectId,
    nodeInstanceStates,
    runStates: runFlow.states,
    nodes,
    enginesOf: runFlow.enginesOf,
    canStartRun,
    openDecisionQueue: stageActions.openDecisionQueue,
    openReviewAt: stageActions.openReviewAt,
    onRunAgain: (graphId) => {
      if (graphId === null) commands.run("run.outOfDate");
      else runNamedGraph(graphId);
    },
    openAddKey,
    openSettings: settingsRoute.open,
    pickEngineFor,
    runWorkflow,
    showStep,
    registryError,
    persistenceError,
    runError,
    runErrorNodeId,
    dismissPersistenceError,
    dismissRunError,
    cardActivity,
    onRetrySave: autosaveStatus === "failed" ? triggerManualSave : undefined,
    dismissLinkedView,
    engineConnectNotice,
    undoEngineConnect,
    dismissEngineConnectNotice,
    cleanupToast: cleanup.toast,
    undoCleanup: cleanup.undo,
    dismissCleanupToast: cleanup.dismissToast,
    deleteNotices: canvas.deleteUndo.notices,
    undoDelete: canvas.deleteUndo.undo,
    dismissDelete: canvas.deleteUndo.dismiss,
  });

  const commandsRef = React.useRef(commands);
  const pickEngineForRef = React.useRef(pickEngineFor);
  const revealCrossGraphUseRef = React.useRef(filesPanel.revealCrossGraphUse);
  React.useLayoutEffect(() => {
    commandsRef.current = commands;
    pickEngineForRef.current = pickEngineFor;
    revealCrossGraphUseRef.current = filesPanel.revealCrossGraphUse;
  });

  const selectCanvasNodes = React.useCallback(
    (nodeIds: readonly string[]) => canvasSelection.selectOnly({ nodeIds }),
    [canvasSelection],
  );
  const clearCanvasSelection = React.useCallback(
    () => canvasSelection.selectOnly({}),
    [canvasSelection],
  );
  const navigateGuarded = React.useCallback(
    (href: string) => guardLeave(() => router.push(href)),
    [guardLeave, router],
  );
  const runOutOfDate = React.useCallback(() => {
    commandsRef.current.run("run.outOfDate");
  }, []);
  const pickEngineForStage = React.useCallback(
    (nodeId: string, portName?: string) => {
      pickEngineForRef.current(nodeId, portName);
    },
    [],
  );
  const revealCrossGraphFileUse = React.useCallback(
    (use: {
      readonly graphId: string;
      readonly cardId: string | null;
      readonly nodeId: string | null;
    }) => {
      revealCrossGraphUseRef.current(use);
    },
    [],
  );
  const openCredentialSettings = React.useCallback(
    () => settingsRoute.open("keys"),
    [settingsRoute],
  );

  const canViewHistory =
    projectRoom.capabilities.includes("view_runs") &&
    projectRoom.capabilities.includes("view_artifacts");
  const historyScope = React.useMemo(
    () =>
      projectId && canViewHistory
        ? {
            workspaceId,
            projectId,
            callPath: runCallPath,
          }
        : null,
    [canViewHistory, projectId, runCallPath, workspaceId],
  );
  const cropChecks = React.useMemo(
    () => ({
      errors: runFlow.cropErrors,
      retry: session.retryWindowSizes,
    }),
    [runFlow.cropErrors, session.retryWindowSizes],
  );
  const stage = (
    <StageModeContext.Provider value={useMode ? "use" : "edit"}>
      <StageSessionOwner
        store={stageChrome}
        canSubmitDecisions={
          canSubmitDecisions &&
          projectRoom.capabilities.includes("submit_decisions")
        }
        viewStatus={viewStatus}
        workspaceId={workspaceId}
        projectId={projectId}
        projectName={projectName}
        graphTitleName={graphTitleName}
        openGraphId={projectId}
        documentLoaded={documentLoaded}
        compact={compact}
        projectRoom={projectRoom}
        commitProjectBatch={commitProjectBatch}
        refreshSavedGraphs={refreshSavedGraphs}
        refreshCredentials={refreshCredentials}
        knownNodeIds={knownNodeIds}
        knownCardIds={knownCardIds}
        savedViews={savedViews}
        nodes={nodes}
        edges={edges}
        authoredDocument={authoredDocument}
        cardLayer={cardLayer}
        commitCardLayer={commitCardLayer}
        applyAuthoringCommands={applyAuthoringCommands}
        commitAuthoringCommands={commitAuthoringCommands}
        registry={registry}
        nodeInstanceStates={nodeInstanceStates}
        runStates={runStates}
        savedStale={savedStale}
        recordSavedFreshness={savedFreshness.recordSaved}
        surfaces={cellScene?.surfaceById}
        selectionInteractionForCard={selectionLinks.context.interactionFor}
        camera={cellCanvasHandle}
        canvasSectionRef={canvasSectionRef}
        presenceCards={presenceCards}
        selectCanvasNodes={selectCanvasNodes}
        clearCanvasSelection={clearCanvasSelection}
        newStepBeside={canvas.newStepBeside}
        replaceArtifactCardRef={canvas.replaceArtifactCardRef}
        reviewOutputs={reviewOutputs}
        isReviewable={isReviewable}
        isDecisionStep={isDecisionStep}
        canEditProject={canEditProject}
        canSubmitRoomCommands={canSubmitRoomCommands}
        localAuthoringEnabled={localAuthoringEnabled}
        canStartRun={canStartRun}
        canRunSavedGraph={canRunSavedGraph}
        ownRunsOnOpenGraph={ownRuns}
        currentUserId={authSession.user_id ?? null}
        credentials={credentials}
        nodeSecretStatuses={nodeSecretStatuses}
        updateConfig={updateConfig}
        updateConfigPatch={updateConfigPatch}
        pickEngineFor={pickEngineForStage}
        runWorkflow={runWorkflow}
        runOutOfDate={runOutOfDate}
        cancelForNode={scene.cancelForNode}
        setRunError={setRunError}
        showStep={showStep}
        showToast={showToast}
        toastManager={toastManager}
        openProjectGraph={openGraphDirect}
        addProjectGraph={() => setCreatingGraph(true)}
        duplicateProjectGraph={duplicateGraph}
        deleteGraph={canvas.deleteGraph}
        openCall={openCall}
        backFromCall={backFromCall}
        navigateGuarded={navigateGuarded}
        revealCrossGraphFileUse={revealCrossGraphFileUse}
        openCredentialSettings={openCredentialSettings}
      />
    </StageModeContext.Provider>
  );
  const stageHost = (
    <RecognitionHistoryScope.Provider value={historyScope}>
      <TiffWindowContext.Provider value={tiffActions}>
        {stage}
      </TiffWindowContext.Provider>
    </RecognitionHistoryScope.Provider>
  );

  if (useMode) {
    const status =
      !projectId || registryError
        ? "missing"
        : viewStatus === "ready" && !documentLoaded
          ? "pending"
          : viewStatus;
    return (
      <UseViewFrame
        projectName={projectName}
        title={viewTarget?.title}
        status={status}
        disconnected={
          projectRoom.status === "reconnecting" ||
          projectRoom.status === "unsynchronized" ||
          projectRoom.status === "stopped"
        }
        onRetry={projectRoom.retry}
        onEdit={
          projectRoom.capabilities.includes("edit_project") && viewTarget
            ? () => openProjectView(viewTarget, "edit")
            : undefined
        }
      >
        <NodeProgressContext.Provider value={progressSource}>
          {stageHost}
        </NodeProgressContext.Provider>
      </UseViewFrame>
    );
  }

  const projectBar = (
    <WorkbenchProjectBar
      stageChrome={stageChrome}
      projectViews={projectViews}
      onOpenProjectView={openProjectView}
      onCopyUseLink={copyUseLink}
      projectId={projectId}
      openGraphId={projectId}
      homeHref={workspaceProjectsPath(workspaceSlug)}
      crumb={projectCrumb}
      graphLoad={graphLoad}
      projectName={
        projectId !== null && graphLoad !== "ready" && !savedProjectName
          ? t("project.bar")
          : projectName
      }
      canRename={canRenameProject}
      onRename={renameProject}
      onCopyLink={copyViewLink}
      onExport={exportProject}
      projectActions={projectActions}
      onSaveDraft={onSaveDraft}
      canSaveDraft={canSaveDraftNow}
      saveFailed={autosaveStatus === "failed"}
      graphMenu={graphMenu}
      saving={saving}
      canEditProject={canEditProject}
      roomStatus={projectRoom.status}
      pendingCommandCount={projectRoom.pendingCommandCount}
      hasPendingCommands={projectRoom.hasPendingCommands}
      presenceStore={projectRoom.presenceStore}
      presenceCards={presenceCards}
      savedViews={savedViews}
      onNavigate={navigateAway}
      compact={compact}
      projectSheetOpen={projectSheetOpen}
      onOpenProjectSheet={() =>
        openFromCompact(() => setProjectSheetOpen(true))
      }
      runModel={runFlow.activity}
      freshnessInput={{
        run: runFlow.allRun.model,
        steps: runFlow.steps,
        states: runStates,
        expensive: expensiveSteps,
        saved: savedStale,
      }}
      onUpdate={runOutOfDate}
      onStopRun={cancelCurrentRun}
      onShowRuns={showRuns}
    />
  );

  const layout = (
    <WorkbenchLayout
      bar={projectBar}
      banner={
        showRoomStatus ? (
          <RoomBanner
            readiness={projectReadiness.state}
            status={projectRoom.status}
            terminalReason={projectRoom.terminalReason}
            onRetry={projectRoom.retry}
            onReload={() => window.location.reload()}
          />
        ) : null
      }
      activityBar={activityBar}
      bottomBar={bottomBar}
      panel={panelHost}
      canvas={
        <RecognitionHistoryScope.Provider value={historyScope}>
          <CropErrorsContext.Provider value={cropChecks}>
            <TiffWindowContext.Provider value={tiffActions}>
              <PythonContext.Provider value={python}>
                {canvasRegion}
              </PythonContext.Provider>
            </TiffWindowContext.Provider>
          </CropErrorsContext.Provider>
        </RecognitionHistoryScope.Provider>
      }
      stageHost={stageHost}
    >
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        {...stylex.props(s.visuallyHidden)}
      >
        {executionAnnouncement}
      </span>

      <RenameDialog
        open={creatingGraph}
        title={t("graph.addTitle")}
        label={t("graph.name.label")}
        initialName=""
        submitLabel={t("graph.create")}
        onOpenChange={setCreatingGraph}
        onRename={createGraph}
      />
      {canvasLabEnabled && labPanelOpen && (
        <CanvasLabPanel
          close={() => setLabPanelOpen(false)}
          xstyle={s.canvasLabDock}
        />
      )}

      <NoticeHost
        toastManager={toastManager}
        notices={notices}
        bannerShown={bannerShown}
      />

      <WorkbenchCanvasMenus
        shellUiStore={shellUiStore}
        commands={commands}
        registry={registry ?? null}
        activeGraphId={projectId}
        screenToCanvasPoint={screenToCanvasPoint}
        onAddNode={addCatalogNode}
      />

      <WorkbenchDialogs
        stageChrome={stageChrome}
        projectViews={projectViews}
        onOpenProjectView={openProjectView}
        onCopyUseLink={copyUseLink}
        workspaceId={workspaceId}
        workspaceName={workspaceCrumbLabel(workspace)}
        workspaceCapabilities={workspace.capabilities}
        projectId={projectId}
        openGraphId={projectId}
        projectName={projectName}
        canRenameProject={canRenameProject}
        onRenameProject={renameProject}
        registry={registry}
        projectHead={projectRoom.head}
        presenceStore={projectRoom.presenceStore}
        activeRunCount={projectRoom.activeRuns?.length ?? 0}
        running={running}
        canEditProject={canEditProject}
        canManageSecrets={canManageSecrets}
        canManagePacks={canManagePacks}
        localAuthoringEnabled={localAuthoringEnabled}
        localAuthoringBlockedMessage={localAuthoringBlockedMessage}
        compact={compact}
        holding={holding}
        commands={commands}
        graphMenu={graphMenu}
        copyViewLink={copyViewLink}
        exportProject={exportProject}
        projectActions={projectActions}
        onSaveDraft={onSaveDraft}
        canSaveDraft={canSaveDraftNow}
        projectActionDialogs={projectActionDialogs}
        projectCrumb={projectCrumb}
        onNavigateAway={navigateAway}
        onOpenSettings={openSettings}
        onOpenPacksSettings={() => {
          setLibraryOpen(false);
          settingsRoute.open("packs");
        }}
        onOpenReports={openReports}
        onOpenFilesPanel={() => panel.openView("files")}
        helpExtraItems={helpExtraItems}
        account={{
          name: sessionDisplayName(authSession),
          email: authSession.email ?? null,
          onLogout: () => void logout(),
        }}
        addSheetOpen={addSheetOpen}
        onAddSheetOpenChange={setAddSheetOpen}
        moreSheetIds={moreSheetIds}
        onCloseMoreSheet={() => setMoreSheetIds(null)}
        projectSheetOpen={projectSheetOpen}
        onProjectSheetOpenChange={setProjectSheetOpen}
        shortcutsOpen={shortcutsOpen}
        onShortcutsOpenChange={setShortcutsOpen}
        versionHistoryOpen={versionHistoryOpen}
        onVersionHistoryOpenChange={setVersionHistoryOpen}
        manualCopyHref={manualCopyHref}
        onCloseManualCopy={() => setManualCopyHref(null)}
        leaveRequest={leaveRequest}
        onResolveLeave={resolveLeave}
        runLaunch={runLaunch}
        preflight={runLaunch.preflight}
        credentials={credentials}
        refreshCredentialRows={refreshCredentialRows}
        selectCredential={selectCredential}
        fileInputRef={fileInputRef}
        fileDropAtRef={fileDropAtRef}
        folderInputRef={folderInputRef}
        fileDialogs={fileDialogs}
        gisLayerDialog={gisLayerDialog}
        addGisLayer={canvas.addGisLayer}
        libraryFolders={libraryTree.data?.folders}
        addFilesFrom={addFilesFrom}
        uploadFilesOntoCanvas={uploadFilesOntoCanvas}
        putFilesInStep={canvas.putFilesInStep}
        addCatalogNode={(spec) => addCatalogNode(spec)}
        runWorkflow={runWorkflow}
        showToast={showToast}
        toastManager={toastManager}
        shellUiStore={shellUiStore}
        artifactEditor={canvas.artifactEditor}
        schemaBuilderConversion={canvas.schemaBuilderConversion}
        selectionLinks={selectionLinks}
        livePreview={canvas.livePreview}
        placeFolderDropGroups={canvas.placeFolderDropGroups}
        updateEdge={canvas.updateEdge}
        addWorkflowEdge={canvas.addWorkflowEdge}
      />
    </WorkbenchLayout>
  );
  return (
    <NodeProgressContext.Provider value={progressSource}>
      <ConfigDraftTrackerContext.Provider value={reportTextDraft}>
        <ConfigNoticeContext.Provider value={showToast}>
          {layout}
        </ConfigNoticeContext.Provider>
      </ConfigDraftTrackerContext.Provider>
    </NodeProgressContext.Provider>
  );
});
