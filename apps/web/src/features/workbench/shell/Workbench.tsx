"use client";

import * as React from "react";
import useSWR, { useSWRConfig } from "swr";
import * as stylex from "@stylexjs/stylex";

import { useLiveToolCredentials } from "../artifacts/presentation/useLiveToolCredentials";
import { useServiceEnginePrompt } from "./use-service-engine-prompt";
import { usePlaceLookupProvisioning } from "./use-place-lookup-provisioning";
import {
  geoNamesDeploymentDefaults,
  isGeoNamesLookupSpec,
  isSgkpLookupSpec,
} from "../authoring/place-lookup-graph";
import {
  selectionLinkCapability,
  type SelectionLinkCard,
} from "../artifacts/selection-links/selection-links-reducer";
import { useSelectionLinks } from "../artifacts/selection-links/useSelectionLinks";
import { useStageLineageLinks } from "../artifacts/selection-links/useStageLineageLinks";
import type {
  ArtifactViewerInteractionContext,
  PaneSyncMode,
} from "../artifacts/artifact-interactions";
import { CanvasLabPanel } from "../cell-canvas/CanvasLabPanel";
import { EmptyCanvasStarter } from "./EmptyCanvasStarter";
import { workbenchStyles as s } from "./Workbench.styles";
import { ActivityBar } from "./activity-bar/ActivityBar";
import { WorkbenchLayout, WorkbenchSkeleton } from "./layout/WorkbenchLayout";
import { layoutStyles } from "./layout/layout.styles";
import { PanelHost } from "./panels/PanelHost";
import { useWorkbenchPanel } from "./panels/panel-state";
import { useKeepCanvasCentre } from "./layout/use-keep-canvas-centre";
import { ViewBar } from "./project-bar/ViewBar";
import type { ReviewFilter } from "./review/review-reducer";
import type { ReviewTarget } from "./review/use-review-route";
import { COMPARE_PREVIOUS, canCompare } from "./review/compare-model";
import { useOutputHistory } from "./review/use-output-history";
import type { LeaveIntent } from "./review/decision-leave-reducer";
import { useDecisionLeave } from "./review/useDecisionLeave";
import { useDecisionRefresh } from "./review/useDecisionRefresh";
import {
  graphReviewableOutputs,
  reviewableSteps,
  useReviewSession,
} from "./review/useReviewSession";
import {
  SequenceReviewBridge,
  ReviewStageEmpty,
} from "./stage/SequenceReviewBridge";
import { samePaneSource } from "./stage/PaneSourcePicker";
import { StageBoundary } from "./stage/StageBoundary";
import { StageHost } from "./stage/StageHost";
import { DecisionQueueBridge } from "./stage/DecisionQueueBridge";
import {
  StagePaneHost,
  StagePaneProvider,
  stagePaneTitle,
} from "./stage/StagePaneHost";
import type { StageFlowPaneContext } from "./stage/StageFlowPane";
import {
  incomingLineageBadge,
  selectionLineageBadge,
} from "./stage/stage-flow-model";
import type { PaneSync, StagePaneData } from "./stage/StagePaneHost";
import {
  DECISION_ITEMS_PORT,
  findCompanionMapSourceForDecisionNode,
  isMapPaneSource,
  resolveStagePaneArtifactId,
  stageGraphArtifactIds,
  stageSourceOptions,
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
} from "./stage/stage-sources";
import {
  buildInlineDecisionInsertCommands,
  cheapDownstreamTargets,
  findSafeKeyColumn,
  suggestDecisionColumns,
} from "./stage/decision-queue-model";
import { useDecisionQueueInputs } from "./stage/useDecisionQueueInputs";
import { listLeafPaneIds } from "./stage/stage-layout-reducer";
import {
  decisionQueueNodeIdOf,
  openFlowPaneIdOf,
  resolveDefaultStageEntry,
  resolveSelectionReviewTarget,
  stageFreshnessPanes,
} from "./stage/stage-entry-model";
import { MAX_STAGE_PANES, type PaneSource } from "./stage/stage-types";
import {
  useStageSession,
  type UseStageSessionOptions,
} from "./stage/useStageSession";
import {
  MAX_SAVED_VIEWS,
  SAVED_VIEW_ID_PREFIX,
  SAVED_VIEW_TITLE_MAX_LENGTH,
  canSaveStageView,
  defaultSavedViewTitle,
  isSavedViewId,
  presentationToStageView,
  savedViewHasUnsavedChanges,
  stageViewToPresentation,
  uniqueSavedViewTitle,
  type SavedPresentationView,
} from "./stage/stage-views-adapter";
import type { PanelView } from "./panels/panel-views";
import { CanvasHost } from "./canvas-host/CanvasHost";
import { useCanvasController } from "./canvas-host/useCanvasController";
import { useCanvasScene } from "./canvas-host/useCanvasScene";
import { AddFilesDialog } from "./dialogs/AddFilesDialog";
import { DialogHost } from "./dialogs/DialogHost";
import { canPickFolders, entriesFromFileList } from "./dialogs/dropped-files";
import { UseInStepDialog } from "./dialogs/UseInStepDialog";
import { libraryItemRef, useFilesDialogs } from "./dialogs/use-files-dialogs";
import { collectMenuEntry } from "./session/selection-model";
import { useSelectionModel } from "./session/useSelectionModel";
import {
  useWorkbenchSession,
  type ActiveArtifactViewerActivity,
} from "./session/useWorkbenchSession";
import { EmptyProjectPanel } from "./layout/EmptyProjectPanel";
import { createNoticeManager, NoticeHost } from "./notices/NoticeHost";
import {
  issueNotices,
  linkedViewNotice,
  noticeKey,
  noticeToast,
  type NoticeAction,
  runOutcomeInView,
  undoNotice,
  type Notice,
  noticeTone,
} from "./notices/notice-model";
import { RoomBanner, roomBannerShown } from "./notices/RoomBanner";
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
import { useSharedViewLink } from "./useSharedViewLink";
import { useRouter } from "next/navigation";
import {
  sessionDisplayName,
  sessionInitials,
  useWorkspaceContext,
} from "@/features/workspaces/WorkspaceLayout";
import { FeedbackControl } from "@/features/workspaces/FeedbackControl";
import { FlaskConical, SlidersHorizontal } from "lucide-react";
import { t } from "@/lib/i18n";
import { ConfirmDialog } from "./dialogs/ConfirmDialog";
import { DialogBoundary } from "./dialogs/DialogBoundary";
import { CopyLinkDialog } from "./dialogs/CopyLinkDialog";
import { ProjectBar } from "./project-bar/ProjectBar";
import { VersionHistoryDialog } from "./project-bar/VersionHistoryDialog";
import { syncStatus } from "./project-bar/sync-status-model";
import { useGraphMenu } from "./project-bar/use-graph-menu";
import { workspaceCrumbLabel } from "./project-bar/WorkspaceCrumbMenu";
import {
  getArtifactTablePage,
  getArtifactTableSchema,
  libraryFoldersApi,
  markProjectOpened,
  type ArtifactRef,
  type GraphDefinition,
  type LibraryFolder,
} from "@/lib/api";
import type { PaneLiveToolGraph } from "../artifacts/presentation/types";
import {
  CanvasLabProvider,
  useCanvasLab,
} from "../cell-canvas/CanvasLabProvider";
import { toRoomRenameProjectCommand } from "../collaboration";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import { artifactCardConnectionValue } from "../artifacts/artifact-connections";
import {
  COLLECTION_PORT,
  collectionsWithoutSpare,
} from "../authoring/collection";
import { isProjectGraphCallSpec } from "../authoring/project-graphs";
import {
  isServiceProviderNode,
  type CanvasFitViewOptions,
} from "../authoring/types";
import {
  workbenchProjectPath,
  workspaceFeedbackReportsPath,
  workspaceProjectsPath,
} from "../routes";
import { useSettingsRouteActions } from "@/features/workspaces/settings-overlay/use-settings-route";
import {
  useMyProjects,
  useMyWorkspaceInvitations,
  useOperatorStatus,
  useProjectSummaryRefresh,
  useWorkspaceProjects,
} from "@/hooks/use-api";
import { useProjectActions } from "@/features/workspaces/project-action-dialogs";
import {
  downloadProjectFile,
  projectActionPermissions,
} from "@/features/workspaces/project-actions";
import {
  useAuthSession,
  useOptionalAuthSession,
} from "@/features/auth/AuthSessionBoundary";
import { CanvasZoomControls } from "./canvas-host/CanvasZoomControls";
import { PresenceCorner } from "./presence/PresenceCorner";
import { usePresenceFollow } from "./presence/usePresenceFollow";
import { useViewFollow } from "./presence/useViewFollow";
import { StageObservation } from "./presence/view-session-context";
import {
  fitObstacles,
  revealShift,
  visibleBand,
} from "./canvas-host/fit-obstacles";
import { CanvasActionSheet } from "./canvas-menu/CanvasActionSheet";
import { AddSheet } from "./compact/AddSheet";
import { CompactTabBar } from "./compact/CompactTabBar";
import { MoreSheet } from "./compact/MoreSheet";
import { ProjectSheet } from "./compact/ProjectSheet";
import { SelectionActionBar } from "./compact/SelectionActionBar";
import { compactStyles } from "./compact/compact.styles";
import { RunButton } from "./run/RunButton";
import { RunLaunchDialogs } from "./run/RunLaunchDialogs";
import { useRunLaunch } from "./run/useRunLaunch";
import {
  isExpensiveStep,
  runFreshness,
  staleReason,
  staleReasonText,
} from "./run/run-freshness-model";
import { useSavedFreshness } from "./run/useSavedFreshness";
import { RunProgressLine } from "./run/RunProgressLine";
import { RunStrip } from "./run/RunStrip";
import { itemsProgressFor } from "./run/item-progress";
import { readFailureCopy } from "./run/read-failure";
import { failureSettingsSection } from "./run/failure-copy";
import { useRunFlow } from "./run/use-run-flow";
import { useStepsPanel } from "./panels/steps/use-steps-panel";
import { useFilesPanel } from "./panels/files/use-files-panel";
import type { CommandId } from "./commands/registry";
import type { CellCanvasHandle } from "../cell-canvas/CellCanvas";
import { cardWorldRect, type CellCardModel } from "../cell-canvas/cell-model";
import type { CellCardSurfaceData } from "../cell-canvas/cell-contracts";
import {
  activeRunForNode,
  DEFAULT_CELL_CLEANUP_PARAMS,
  partitionCellSelection,
} from "./workbench-cell-canvas";
import { CanvasCleanupPopover } from "./CanvasCleanupPopover";
import { useArtifactCardCommands } from "./workbench-artifact-cards";

const NO_CARDS: readonly CellCardModel[] = [];
const NO_SURFACES: Readonly<Record<string, CellCardSurfaceData>> = {};
const NO_GRAPHS: readonly GraphDefinition[] = [];
const NO_FOLDERS: readonly LibraryFolder[] = [];

const WORKBENCH_FIT_VIEW: CanvasFitViewOptions = {
  padding: 0.25,
  maxZoom: 0.88,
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
        <WorkbenchBody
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

function WorkbenchBody({
  workspaceId,
  workspaceSlug,
  initialProjectId,
  devTools,
  operator,
}: WorkbenchProps & { devTools: boolean; operator: boolean }) {
  // The address names a Project; the Graphs live inside it.
  const projectId = initialProjectId;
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
    canManagePacks,
    packsSettingsHref,
    credentialsSettingsHref,
  } = permissions;
  const {
    authoredDocument,
    authoredDocumentRef,
    selectedEdgeIdSet,
    selectedAgentIds,
    applyAuthoringCommands,
    commitAuthoringCommands,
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
    persistenceError,
    dismissPersistenceError,
    refreshSavedGraphs,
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
    runErrorNodeId,
    dismissRunError,
    runWorkflow,
    nodeInstanceStates,
    openGraphRuns,
    cancellingRunIds,
    cancelGraphRun,
    cancelCurrentRun,
    stopping,
    progressSnapshot,
    outcome: runOutcome,
    clearOutcome: clearRunOutcome,
    ownRun,
    activeRuns,
  } = run;
  const cleanupWrapRef = React.useRef<HTMLDivElement | null>(null);
  const canvasSectionRef = React.useRef<HTMLElement>(null);
  const [viewportZoom, setViewportZoom] = React.useState(1);
  const panel = useWorkbenchPanel();

  React.useEffect(() => {
    // Refit when the graph or canvas changes, leaving the camera alone during edits.
    if (!canvasReady) return;
    const frame = window.requestAnimationFrame(() =>
      fitCanvasView(WORKBENCH_OPEN_FIT_VIEW),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [canvasReady, fitCanvasView, fitRevision]);

  const showToast = React.useCallback(
    (toast: { title: string; description?: string; type: string }) =>
      toastManager.add(toast),
    [toastManager],
  );
  const router = useRouter();
  const settingsRoute = useSettingsRouteActions();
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
  const { data: workspaceProjects } = useWorkspaceProjects(workspace.id);
  const recentProjects = React.useMemo(
    () =>
      [...(workspaceProjects?.projects ?? [])]
        .filter((project) => project.id !== projectId)
        .sort(
          (left, right) =>
            Date.parse(right.updated_at) - Date.parse(left.updated_at),
        )
        .slice(0, 8)
        .map((project) => ({
          id: project.id,
          name: project.name,
          href: workbenchProjectPath(workspaceSlug, project.id),
        })),
    [projectId, workspaceProjects, workspaceSlug],
  );
  // Projects sorts by when each was last opened.
  React.useEffect(() => {
    if (projectId === null) return;
    markProjectOpened(workspaceId, projectId).catch(() => undefined);
  }, [projectId, workspaceId]);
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
    refreshToken: projectRoom.instancesRevision,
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
    packsSettingsHref,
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
  const fileDialogs = useFilesDialogs({
    nodes,
    edges,
    origins: authoredDocument.origins,
    registry: registry ?? null,
  });
  const libraryTree = useSWR(["library-tree", workspaceId], () =>
    libraryFoldersApi.listTree(workspaceId),
  );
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
    (projectId === null ||
      (openingGraphId === null &&
        (projectHasNoGraph ||
          (openGraphId !== null && activeGraph?.id === projectId))));
  const knownNodeIds = React.useMemo(
    () => new Set(nodes.map((node) => node.id)),
    [nodes],
  );
  const knownCardIds = React.useMemo(
    () => new Set(artifactViewers.nodes.map((card) => card.id)),
    [artifactViewers.nodes],
  );
  const resolveLegacyFocusKind = React.useCallback(
    (id: string): "card" | "node" => (knownNodeIds.has(id) ? "node" : "card"),
    [knownNodeIds],
  );
  const onMissingStageTarget = React.useCallback(() => {
    toastManager.add({ title: t("review.missing"), type: "info" });
  }, [toastManager]);
  const savedViews = artifactViewers.views;
  // The lineage links are set up further down, beside the panes they link; a
  // saved view opened from the URL reaches them through this ref.
  const applySyncModesRef = React.useRef<
    (modes: Readonly<Record<string, PaneSyncMode>>) => void
  >(() => {});
  const onSavedViewOpened = React.useCallback(
    (
      _saved: SavedPresentationView,
      syncModes: Readonly<Record<string, PaneSyncMode>>,
    ) => applySyncModesRef.current(syncModes),
    [],
  );
  const projectGraphs = projectRoom.head?.document.graphs;
  const guardStageUrlChangeRef = React.useRef<
    NonNullable<UseStageSessionOptions["guardUrlChange"]>
  >(() => false);
  const guardStageUrlChange = React.useCallback<
    NonNullable<UseStageSessionOptions["guardUrlChange"]>
  >((transition) => guardStageUrlChangeRef.current(transition), []);
  const stageSession = useStageSession({
    projectGraphs,
    knownNodeIds,
    knownCardIds,
    graphReady: documentLoaded,
    resolveLegacyFocusKind,
    onMissingTarget: onMissingStageTarget,
    savedViews,
    onSavedViewOpened,
    guardUrlChange: guardStageUrlChange,
  });
  const stageView = stageSession.view;
  const reviewCoordinator =
    stageView?.coordinator?.kind === "sequence-review"
      ? stageView.coordinator
      : null;
  const reviewTarget = React.useMemo<ReviewTarget | null>(() => {
    if (!reviewCoordinator) return null;
    return {
      nodeId: reviewCoordinator.nodeId,
      port: reviewCoordinator.port,
      index: reviewCoordinator.itemIndex,
      compare: reviewCoordinator.compare,
      history: reviewCoordinator.history,
    };
  }, [reviewCoordinator]);
  // The empty Review is held for the Graph it opened in, so switching Graph
  // closes it without an effect.
  const [emptyReviewGraph, setEmptyReviewGraph] = React.useState<string | null>(
    null,
  );
  const emptyReviewOpen =
    emptyReviewGraph !== null && emptyReviewGraph === openGraphId;
  const setEmptyReviewOpen = (open: boolean) =>
    setEmptyReviewGraph(open ? openGraphId : null);
  const [reviewFilter, setReviewFilter] = React.useState<ReviewFilter>("all");
  // Duplicate & Edit on an output card opens Review in the editor (§8.1).
  const [reviewEdit, setReviewEdit] = React.useState(false);
  const stageOpen = stageSession.isOpen || emptyReviewOpen;
  // The last output reviewed in each Graph: where the mode switch returns.
  const lastReviewedRef = React.useRef(
    new Map<string, { nodeId: string; port: string }>(),
  );
  React.useEffect(() => {
    if (!reviewTarget || !openGraphId) return;
    lastReviewedRef.current.set(openGraphId, {
      nodeId: reviewTarget.nodeId,
      port: reviewTarget.port,
    });
  }, [openGraphId, reviewTarget]);
  // Switching Graph closes the Stage and drops the view it would reopen.
  const reviewGraphRef = React.useRef(openGraphId);
  const dismissStage = stageSession.dismissStage;
  React.useEffect(() => {
    if (reviewGraphRef.current === openGraphId) return;
    const previous = reviewGraphRef.current;
    reviewGraphRef.current = openGraphId;
    // The open Graph arriving on load is not a switch: a reloaded view stays.
    if (previous !== null) dismissStage();
  }, [dismissStage, openGraphId]);
  const setReviewIndex = stageSession.setReviewIndex;
  const setReviewCompare = stageSession.setReviewCompare;
  const openSequenceReview = stageSession.openSequenceReview;
  const closeStage = stageSession.closeStage;
  const openCardsOrNodes = stageSession.openCardsOrNodes;
  // A queue opens as a coordinator, and a pane switched to "Review decisions"
  // names the same thing without one. Either way the bridge draws it; a view
  // that holds no queue pane draws none, so the header never floats over nothing.
  const decisionQueueNodeId = React.useMemo(
    () => decisionQueueNodeIdOf(stageView),
    [stageView],
  );
  const decisionQueueInputs = useDecisionQueueInputs({
    workspaceId,
    projectId,
    graphId: openGraphId,
    refreshToken: projectRoom.instancesRevision,
    nodeId: decisionQueueNodeId,
    edges,
    origins: authoredDocument.origins,
    instanceStates: nodeInstanceStates,
  });

  // Review decisions live only in the open review until Save. Every exit or
  // pane change that would take an unsaved queue off the Stage routes through
  // `useDecisionLeave` as a typed `LeaveIntent` (kept separate from
  // `useSavedGraphLifecycle.leaveRequest`, which guards local draft unload).
  const executeLeaveIntentRef = React.useRef<(intent: LeaveIntent) => void>(
    () => {},
  );
  const decisionScope = React.useMemo(
    () => ({
      projectId,
      graphId: openGraphId,
      nodeId: decisionQueueNodeId,
    }),
    [decisionQueueNodeId, openGraphId, projectId],
  );
  const decisionLeave = useDecisionLeave({
    scope: decisionScope,
    onExecute: (intent) => executeLeaveIntentRef.current(intent),
  });
  const pendingViewFollowRef = React.useRef<Map<string, () => void>>(new Map());
  const pendingUrlAdoptRef = React.useRef<Map<string, () => void>>(new Map());
  React.useEffect(() => {
    if (decisionLeave.state.kind === "idle") {
      pendingViewFollowRef.current.clear();
      pendingUrlAdoptRef.current.clear();
    }
  }, [decisionLeave.state.kind]);
  const decisionLeaveStateRef = React.useRef(decisionLeave.state.kind);
  React.useLayoutEffect(() => {
    decisionLeaveStateRef.current = decisionLeave.state.kind;
    guardStageUrlChangeRef.current = ({ nextView, proceed }) => {
      if (decisionQueueNodeId === null || decisionLeave.unsavedCount <= 0) {
        return false;
      }
      const targetQueueNodeId = decisionQueueNodeIdOf(nextView);
      if (targetQueueNodeId === decisionQueueNodeId) return false;
      if (decisionLeave.state.kind !== "idle") return true;
      const key = createUuid();
      pendingUrlAdoptRef.current.set(key, proceed);
      decisionLeave.request({
        kind: "adoptStageUrl",
        requestId: key,
        targetQueueNodeId,
      });
      return true;
    };
  }, [decisionLeave, decisionQueueNodeId]);
  const guardViewFollow = React.useCallback(
    (proceed: () => void) => {
      if (decisionLeaveStateRef.current !== "idle") return;
      const key = createUuid();
      pendingViewFollowRef.current.set(key, proceed);
      decisionLeave.request({ kind: "followView", sessionId: key });
    },
    [decisionLeave],
  );

  // The project bar (§4 F1–F3).
  const canSwitchGraph = !running && !isDirty;
  const openGraphDirect = React.useCallback(
    (graphId: string): boolean => {
      if (
        !canSwitchGraph ||
        !projectRoom.head?.document.graphs.some((graph) => graph.id === graphId)
      ) {
        return false;
      }
      openProjectGraph(graphId);
      return true;
    },
    [canSwitchGraph, openProjectGraph, projectRoom.head],
  );
  const graphMenu = useGraphMenu({
    graphs: projectRoom.head?.document.graphs ?? [],
    openGraphId,
    canEdit: canSubmitRoomCommands && !running,
    canSwitch: canSwitchGraph,
    selectedCall,
    callTrail,
    addGraph: () => decisionLeave.request({ kind: "addGraph" }),
    renameGraph: renameProjectGraph,
    duplicateGraph: (graphId) =>
      decisionLeave.request({ kind: "duplicateGraph", graphId }),
    removeGraph: (graphId) => {
      if (graphId === openGraphId) {
        decisionLeave.request({ kind: "deleteGraph", graphId });
        return;
      }
      removeProjectGraph(graphId);
    },
    // Another Graph takes the review off the Stage.
    openGraph: (graphId) =>
      decisionLeave.request({ kind: "openGraph", graphId }),
    openCall: (nodeId, calleeGraphId) =>
      decisionLeave.request({ kind: "openCall", nodeId, calleeGraphId }),
    backFromCall: () => decisionLeave.request({ kind: "backFromCall" }),
  });
  const projectSyncStatus = syncStatus({
    draft: projectId === null,
    saving,
    viewer: projectId !== null && !canEditProject,
    roomStatus: projectRoom.status,
    pendingCount: projectRoom.pendingCommandCount,
    hasPending: projectRoom.hasPendingCommands,
    unsavedDecisions: decisionLeave.unsavedCount,
  });
  const navigateAway = React.useCallback(
    (href: string) => decisionLeave.request({ kind: "navigate", href }),
    [decisionLeave],
  );

  const openReviewNow = React.useCallback(
    (
      nodeId: string,
      port: string,
      options: {
        filter?: ReviewFilter;
        edit?: boolean;
        index?: number;
        /** `previous` or a history entry: open in Compare (§7.6). */
        compare?: string;
        /** A history entry, shown read-only (Runs' Open output). */
        history?: string;
      } = {},
    ) => {
      setReviewFilter(options.filter ?? "all");
      setReviewEdit(options.edit ?? false);
      setEmptyReviewGraph(null);
      openSequenceReview({
        nodeId,
        port,
        itemIndex: options.index ?? 0,
        compare: options.history ? null : (options.compare ?? null),
        history: options.history ?? null,
      });
    },
    [openSequenceReview],
  );
  const openReviewAt = React.useCallback(
    (
      nodeId: string,
      port: string,
      options: {
        filter?: ReviewFilter;
        edit?: boolean;
        index?: number;
        compare?: string;
        history?: string;
      } = {},
    ) => {
      decisionLeave.request({
        kind: "openReview",
        nodeId,
        port,
        filter: options.filter,
        edit: options.edit,
        index: options.index,
        compare: options.compare,
        history: options.history,
      });
    },
    [decisionLeave],
  );
  const isDecisionStep = React.useCallback(
    (nodeId: string) =>
      nodes.some(
        (node) =>
          node.id === nodeId &&
          node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      ),
    [nodes],
  );
  const openStageDecisionQueue = stageSession.openDecisionQueue;
  const openDecisionQueueNow = React.useCallback(
    (nodeId: string) => {
      setEmptyReviewGraph(null);
      openStageDecisionQueue(
        nodeId,
        findCompanionMapSourceForDecisionNode({
          nodeId,
          nodes,
          edges,
          viewers: artifactViewers.nodes,
          viewerEdges: artifactViewers.edges,
          registry: registry
            ? { artifact_types: registry.artifact_types }
            : null,
        }),
      );
    },
    [
      artifactViewers.edges,
      artifactViewers.nodes,
      edges,
      nodes,
      openStageDecisionQueue,
      registry,
    ],
  );
  const openDecisionQueue = React.useCallback(
    (nodeId: string) => {
      decisionLeave.request({ kind: "openDecisionQueue", nodeId });
    },
    [decisionLeave],
  );
  const openReviewFromCard = React.useCallback(
    (stepId: string, output: { readonly port: string }) => {
      if (isDecisionStep(stepId)) {
        openDecisionQueue(stepId);
        return true;
      }
      if (!isReviewable(stepId, output.port)) return false;
      openReviewAt(stepId, output.port);
      return true;
    },
    [isDecisionStep, isReviewable, openDecisionQueue, openReviewAt],
  );
  const openReviewToEdit = React.useCallback(
    (stepId: string, port: string, index: number) => {
      if (!isReviewable(stepId, port)) return false;
      openReviewAt(stepId, port, { edit: true, index });
      return true;
    },
    [isReviewable, openReviewAt],
  );

  const closeReview = React.useCallback(() => {
    setEmptyReviewGraph(null);
    closeStage();
  }, [closeStage]);
  /** Closes the Stage, asking first while review decisions are unsaved. */
  const leaveReview = React.useCallback(() => {
    decisionLeave.request({ kind: "closeStage" });
  }, [decisionLeave]);
  const openInStage = React.useCallback(
    (ids: readonly string[]) => {
      const sources: PaneSource[] = ids.map((id) =>
        knownNodeIds.has(id)
          ? { kind: "node", nodeId: id }
          : { kind: "card", cardId: id },
      );
      decisionLeave.request({ kind: "openSources", sources });
    },
    [decisionLeave, knownNodeIds],
  );
  const reviewOutputTitle = reviewTarget
    ? (nodes
        .find((node) => node.id === reviewTarget.nodeId)
        ?.data.spec.outputs.find((port) => port.name === reviewTarget.port)
        ?.title ?? reviewTarget.port)
    : null;
  const graphTitleName = graphMenu.openGraph?.name ?? t("graph.main");
  React.useEffect(() => {
    const previous = document.title;
    // In Review: "Review · {output} · {Project} — Grafy" (§2.3).
    const title = reviewOutputTitle
      ? t("review.title", { output: reviewOutputTitle, project: projectName })
      : t("app.title.project", {
          project: projectName,
          graph: graphTitleName,
        });
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    // The router writes the route's metadata title on every navigation,
    // including the `?graph=` replace after a save; keep ours on top.
    const observer = new MutationObserver(apply);
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      document.title = previous;
    };
  }, [graphTitleName, projectName, reviewOutputTitle]);

  const canvas = useCanvasController({
    workspaceId,
    projectId,
    projectName,
    requestAddFiles: fileDialogs.openAddFiles,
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
    openReview: openReviewFromCard,
    openReviewToEdit: openReviewToEdit,
    onOpenInStage: openInStage,
  });
  const {
    addAnnotation,
    addCatalogNode,
    addTaskAssembly,
    cleanup,
    uploadFilesOntoCanvas,
    addFilesFrom,
  } = canvas;

  const presenceCards = cellScene?.graph.cards ?? NO_CARDS;
  const canvasPresence = usePresenceFollow({
    store: projectRoom.presenceStore,
    openGraphId,
    camera: cellCanvasHandle,
    canvasRef: canvasSectionRef,
    cards: presenceCards,
    openGraph: graphMenu.switchTo,
    visible: !stageOpen,
  });
  // A participant's `view_session` pointer is followed through the Stage:
  // the saved View opens, panes track the session, and Take over keeps the
  // last snapshot local when the follow ends.
  const viewFollow = useViewFollow({
    workspaceId,
    projectId,
    graphId: openGraphId,
    graphReady: documentLoaded,
    canvas: canvasPresence,
    stage: stageSession,
    views: savedViews,
    switchGraph: openGraphDirect,
    guard: guardViewFollow,
    notify: showToast,
    closeEmpty: () => setEmptyReviewOpen(false),
  });
  const presence = viewFollow.presence;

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
      artifactViewers,
      authoredDocumentRef,
      canvasSelection,
      closeContextualDiscovery,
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
  /** The Hand tool: a primary press pans the canvas (H on, V off). */
  const [handTool, setHandTool] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const fileDropAtRef = React.useRef<{ x: number; y: number } | null>(null);
  const folderInputRef = React.useRef<HTMLInputElement | null>(null);
  const [onlySelectedCardId] = selectedNodeIds;
  const [onlySelectedPipeId] = selectedEdgeIdSet;
  const cardProps = canvas.canvasProps;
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
  // --- Run (§7.1–7.4) ---------------------------------------------------------

  const runCallPath = React.useMemo(
    () => callTrail.map((entry) => entry.nodeId),
    [callTrail],
  );
  const nodeProgress = projectRoom.nodeProgress;
  // A mapped step's own count (§7.2), read only from its pinned items frame.
  const itemsOf = React.useCallback(
    (nodeId: string) =>
      projectId && openGraphId
        ? itemsProgressFor(
            nodeProgress,
            { projectId, graphId: openGraphId, callPath: runCallPath },
            nodeId,
            nodeInstanceStates[nodeId]?.fingerprint,
          )
        : null,
    [nodeInstanceStates, nodeProgress, openGraphId, projectId, runCallPath],
  );
  // The Runs panel's per-step bars: each working mapped step under its Run.
  const itemsByRun = React.useMemo(() => {
    const out = new Map<
      string,
      { nodeId: string; step: string; done: number; total: number }[]
    >();
    for (const node of nodes) {
      if (nodeInstanceStates[node.id]?.state !== "running") continue;
      const items = itemsOf(node.id);
      if (!items) continue;
      const active = activeRunForNode(openGraphRuns, node.id, runCallPath);
      if (!active) continue;
      const rows = out.get(active.run_id) ?? [];
      rows.push({ nodeId: node.id, step: node.data.spec.title, ...items });
      out.set(active.run_id, rows);
    }
    return out;
  }, [itemsOf, nodeInstanceStates, nodes, openGraphRuns, runCallPath]);

  const runFlow = useRunFlow({
    nodes,
    edges,
    origins: authoredDocument.origins,
    savedNodes: activeGraph?.nodes ?? null,
    nodeSecretStatuses,
    instanceStates: nodeInstanceStates,
    surfaceById: cellScene?.surfaceById ?? NO_SURFACES,
    activeRuns,
    ownRunId: ownRun?.runId ?? null,
    running,
    stopping,
    progressSnapshot,
    canStart: canStartRun,
    draft: projectId === null,
    canRunNow: canRunSavedGraph && Boolean(registry),
    itemsOf,
  });
  const runStates = runFlow.states;
  const savedFreshness = useSavedFreshness({
    graphId: openGraphId,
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
  const showStep = React.useCallback(
    (nodeId: string) => {
      canvasSelection.selectOnly({ nodeIds: [nodeId] });
      fitCanvasView({ nodes: [{ id: nodeId }], padding: 0.3, maxZoom: 1.2 });
    },
    [canvasSelection, fitCanvasView],
  );
  const showCard = (cardId: string) => {
    canvasSelection.selectOnly({ viewerIds: [cardId] });
    fitCanvasView({ nodes: [{ id: cardId }], padding: 0.3, maxZoom: 1.2 });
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
  const runLaunch = useRunLaunch({
    nodes,
    keys: runFlow.keys,
    model: runFlow.model,
    preflight: runFlow.preflight,
    largeRun: runFlow.largeRun,
    compact,
    closeDiscovery: closeContextualDiscovery,
    runAll: () => runWorkflow("all"),
    runSelected: (nodeIds) => runWorkflow("selected", nodeIds),
    focusStep: showStep,
    pickEngine: pickEngineFor,
  });
  const { startRunFlow, openAddKey } = runLaunch;
  const stepsPanel = useStepsPanel({
    workspaceId,
    document: authoredDocument,
    nodes,
    edges,
    origins: authoredDocument.origins,
    artifactCards: artifactViewers.nodes,
    instanceStates: nodeInstanceStates,
    statesLoaded:
      projectRoom.status === "ready" ||
      Object.keys(nodeInstanceStates).length > 0,
    keys: runFlow.keys,
    blocked: runFlow.preflight.blocked,
    itemsOf,
    graphNames: Object.fromEntries(
      (projectRoom.head?.document.graphs ?? []).map((graph) => [
        graph.id,
        graph.name,
      ]),
    ),
    canEdit: canEditProject && localAuthoringEnabled,
    canStart: canStartRun && !running,
    canSave: canEditProject,
    toastManager,
    mutateCache,
    showStep,
    openAddKey,
    pickEngineFor,
    runSteps: (ids) => runWorkflow("selected", ids),
    openLarge: (nodeId) => openInStage([nodeId]),
    showRuns: () => panel.openView("runs"),
    openCall: (nodeId, calleeGraphId) =>
      decisionLeave.request({ kind: "openCall", nodeId, calleeGraphId }),
    placeOutput: (nodeId, port) =>
      cardProps?.onOutputPortClick?.(nodeId, {
        port,
        label: port,
        count: 0,
        kind: "single",
        typeLabel: null,
        artifactIds: [],
      }),
    canReview: isReviewable,
    canReviewDecisions: isDecisionStep,
    reviewDecisions: openDecisionQueue,
    reviewOutput: (nodeId, port, options) => {
      if (isDecisionStep(nodeId)) {
        openDecisionQueue(nodeId);
        return;
      }
      const output = port
        ? { nodeId, port }
        : reviewOutputs.find((candidate) => candidate.nodeId === nodeId);
      if (!output || !isReviewable(output.nodeId, output.port)) return;
      openReviewAt(output.nodeId, output.port, {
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
    openGraphId,
    graphs: projectRoom.head?.document.graphs ?? NO_GRAPHS,
    openNodes: nodes,
    openOrigins: authoredDocument.origins,
    openCards: artifactViewers.nodes,
    instanceStates: nodeInstanceStates,
    statesLoaded:
      projectRoom.status === "ready" ||
      Object.keys(nodeInstanceStates).length > 0,
    itemsOf,
    registry: registry ?? null,
    refreshToken: projectRoom.instancesRevision,
    canEdit: canEditProject && localAuthoringEnabled,
    uploading: canvasUpload,
    offline:
      projectRoom.status === "reconnecting" || projectRoom.status === "stopped",
    placeItems: canvas.placeLibraryItems,
    showCard,
    showStep,
    openGraph: openGraphDirect,
    requestCrossGraphUse: (use) =>
      decisionLeave.request({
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
  const heldOnly =
    selectedNodeIds.length === 1 ? onlySelectedCardId : undefined;
  const heldEngineMissingKey = (() => {
    if (!heldOnly) return null;
    const own = runFlow.keys[heldOnly];
    if (own && own.kind === "missing") return heldOnly;
    return (
      runFlow
        .enginesOf(heldOnly)
        .find((engine) => runFlow.keys[engine.id]?.kind === "missing")?.id ??
      null
    );
  })();

  // The View switch: the last stage, else a reviewable output, else a card
  // or a step, else the empty review.
  const openStageDefault = () => {
    if (stageSession.reopenLast()) {
      setEmptyReviewGraph(null);
      return;
    }
    const entry = resolveDefaultStageEntry({
      reviewOutputs,
      lastReviewed: openGraphId
        ? (lastReviewedRef.current.get(openGraphId) ?? null)
        : null,
      hasStoredResult: (id) =>
        Boolean(nodeInstanceStates[id]?.last_result_fingerprint),
      viewers: artifactViewers.nodes,
      nodes,
    });
    if (entry.kind === "sequence-review") {
      openReviewAt(entry.nodeId, entry.port);
      return;
    }
    if (entry.kind === "single") {
      setEmptyReviewGraph(null);
      stageSession.openSingle(entry.source);
      return;
    }
    setEmptyReviewOpen(true);
  };
  const selectionReviewTarget = resolveSelectionReviewTarget({
    selectedNodeIds,
    isDecisionStep,
    reviewOutputs,
    viewerEdges: artifactViewers.edges,
    isReviewable,
  });

  const commandHandlers: CommandHandlers = {
    "mode.review": () => (stageOpen ? leaveReview() : openStageDefault()),
    "canvas.review": () => {
      if (!selectionReviewTarget) return;
      if (selectionReviewTarget.kind === "decision-queue") {
        openDecisionQueue(selectionReviewTarget.nodeId);
        return;
      }
      openReviewAt(selectionReviewTarget.nodeId, selectionReviewTarget.port);
    },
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
    "files.useInStep": () => {
      const card = artifactViewers.nodes.find(
        (candidate) => candidate.id === onlySelectedCardId,
      );
      if (!card) return;
      fileDialogs.openUseInStep({
        refs: cardArtifactRefs(card.data.artifactRef),
        sourceCardId: card.id,
      });
    },
    "canvas.addNote": ({ at }) => addAnnotation("text", at),
    "canvas.addSection": ({ at }) => addAnnotation("section", at),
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
    "canvas.selectTool": () => setHandTool(false),
    "canvas.handTool": () => setHandTool(true),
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
    "panel.files": () => togglePanelView("files"),
    "panel.nodes": () => togglePanelView("nodes"),
    "panel.steps": () => togglePanelView("steps"),
    "panel.runs": () => togglePanelView("runs"),
    "panel.toggle": () => {
      closeFloating();
      panel.toggle();
    },
    "dev.layoutSettings": () => {
      closeFloating();
      closeCanvasPopovers(false);
      setCleanupPanelOpen(true);
    },
    "dev.canvasLab": () => setLabPanelOpen(true),
    "run.selected": () => void runWorkflow("selected"),
    "run.outOfDate": startRunFlow,
    "run.stop": () => void cancelCurrentRun(),
    "run.retryFailed": () => {
      if (runFlow.model.retryFailed.length > 0) {
        runWorkflow("selected", runFlow.model.retryFailed);
      }
    },
    "step.addKey": () => {
      if (heldEngineMissingKey) openAddKey(heldEngineMissingKey);
    },
    "canvas.openLarge": () => openInStage(selectedNodeIds.slice(0, 2)),
    "canvas.connect": () => {
      if (onlySelectedCardId)
        cellCanvasHandle?.openPortChooser(onlySelectedCardId);
    },
    "step.pickEngine": () => {
      if (onlySelectedCardId) pickEngineFor(onlySelectedCardId);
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
      if (selectedCall) {
        decisionLeave.request({
          kind: "openCall",
          nodeId: selectedCall.nodeId,
          calleeGraphId: selectedCall.calleeGraphId,
        });
      }
    },
    "graph.back": () => decisionLeave.request({ kind: "backFromCall" }),
    "graph.switch": () => graphMenu.setOpen(true),
    "app.help.shortcuts": () => setShortcutsOpen(true),
    "app.settings": () => settingsRoute.toggle(),
  };
  const isEngine = React.useCallback(
    (cardId: string) => {
      const node = nodes.find((candidate) => candidate.id === cardId);
      return node ? isServiceProviderNode(node.data.spec) : false;
    },
    [nodes],
  );
  const { session: authSession, logout } = useAuthSession();
  const reviewView = useReviewSession({
    workspaceId,
    projectId,
    graphId: openGraphId,
    target: reviewTarget,
    setIndex: setReviewIndex,
    setCompare: setReviewCompare,
    currentUserId: authSession.user_id ?? null,
    close: closeReview,
    openOutput: (output) => openReviewAt(output.nodeId, output.port),
    nodes,
    edges,
    origins: authoredDocument.origins,
    instanceStates: nodeInstanceStates,
    statesLoaded:
      projectRoom.status === "ready" ||
      Object.keys(nodeInstanceStates).length > 0,
    registry: registry ?? null,
    refreshToken: projectRoom.instancesRevision,
    initialFilter: reviewFilter,
    runStep:
      canStartRun && !running
        ? (nodeId) => runWorkflow("selected", [nodeId])
        : undefined,
    runAll:
      canStartRun && !running ? () => commands.run("run.outOfDate") : undefined,
    showStep: (nodeId) => {
      closeReview();
      showStep(nodeId);
    },
    initialEdit: reviewEdit,
    onInitialEditDone: () => setReviewEdit(false),
    canCheck: canEditProject,
    corrections: {
      document: authoredDocument,
      canEdit: canEditProject && localAuthoringEnabled,
      offline:
        projectRoom.status === "reconnecting" ||
        projectRoom.status === "stopped",
      apply: (commands) => commitAuthoringCommands([...commands]),
      newStepBeside: canvas.newStepBeside,
      onStepAdded: (nodeId) => {
        reviewStepAddedRef.current = nodeId;
      },
      // The Run status names what the correction put out of date, so the
      // notice only confirms the save; off the Stage it keeps its Run.
      onSaved: (outOfDate) => {
        savedFreshness.recordSaved(openGraphId, "corrections", outOfDate);
        toastManager.add({
          title: t("review.saved"),
          type: "success",
          data: {
            channel: null,
            kind: "success",
            tone: noticeTone("success"),
            actions:
              canStartRun && !running && !stageOpen && outOfDate.length > 0
                ? [
                    {
                      label: t("review.run"),
                      onClick: () => commands.run("run.outOfDate"),
                    },
                  ]
                : [],
          },
        });
      },
      onError: (message) =>
        toastManager.add({ title: message, type: "error", priority: "high" }),
    },
  });
  // Review never leaves a held card behind on the hidden canvas (§8.2); a
  // Corrections step it added is held once the canvas shows again (S1).
  const reviewStepAddedRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (stageOpen) {
      canvasSelection.selectOnly({});
      return;
    }
    const added = reviewStepAddedRef.current;
    if (added) {
      reviewStepAddedRef.current = null;
      canvasSelection.selectOnly({ nodeIds: [added] });
    }
  }, [canvasSelection, stageOpen]);
  const reviewEditing =
    stageOpen &&
    (reviewView.state.phase.kind === "editing" ||
      reviewView.state.phase.kind === "saving" ||
      reviewView.state.phase.kind === "confirmStep" ||
      reviewView.state.phase.kind === "conflict");

  const commands = useWorkbenchCommands({
    context: {
      cardCount: cellScene?.graph.cards.length ?? 0,
      authoring: localAuthoringEnabled,
      registryReady: Boolean(registry),
      canvasReady,
      running,
      runSelectedDisabled: selection.runSelectedDisabled,
      run: {
        canStart: canStartRun,
        outOfDate: runFlow.model.kind === "run" && runFlow.model.enabled,
        ownRunActive: running,
        reasonKey: runFlow.model.reasonKey,
        selectedNeedsKey: heldEngineMissingKey !== null,
        retryFailed: runFlow.model.retryFailed.length > 0,
      },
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
      review: {
        open: stageOpen,
        selection: selectionReviewTarget !== null,
        editing: reviewEditing,
      },
    },
    selectedCardIds: selectedNodeIds,
    selectedPipeCount: selectedEdgeIdSet.size,
    cards: cellScene?.graph.cards ?? NO_CARDS,
    surfaceById: cellScene?.surfaceById ?? NO_SURFACES,
    isEngine,
    handlers: commandHandlers,
  });
  const holding =
    commands.layout.primary.length > 0 || commands.layout.more.length > 0;
  const onlyHeldCardId =
    selectedNodeIds.length === 1 ? (onlySelectedCardId ?? null) : null;
  const heldCardName = onlyHeldCardId
    ? (cellScene?.graph.cards.find((card) => card.id === onlyHeldCardId)
        ?.title ?? null)
    : null;
  // On a phone the selection action bar covers the canvas bottom: lift the
  // card the person just picked above it (§4 F11).
  useRevealHeldCard(
    canvasSectionRef,
    cellCanvasHandle,
    compact && holding ? onlyHeldCardId : null,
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

  const projectCrumb = {
    workspace,
    workspaces,
    recent: recentProjects,
    projectsHref: workspaceProjectsPath,
    onOpenTeams: () => settingsRoute.open("teams"),
  };
  const exportProject =
    projectId === null
      ? null
      : () => {
          void downloadProjectFile(workspaceId, projectId, projectName).catch(
            (error: unknown) =>
              setRunError(
                error instanceof Error
                  ? error.message
                  : "The project could not be exported.",
              ),
          );
        };
  // The rest of the Project menu (F2): the same actions and dialogs as a
  // Projects row. Deleting the open Project replaces this page with the list
  // (R7), so Back does not land on a Project that is gone.
  const [versionHistoryOpen, setVersionHistoryOpen] = React.useState(false);
  const { data: myProjects } = useMyProjects(projectId !== null);
  const refreshProjectLists = useProjectSummaryRefresh();
  const openProjectEntry =
    projectId === null
      ? null
      : (myProjects?.projects.find((entry) => entry.id === projectId) ?? null);
  const { act: actOnProject, dialogs: projectActionDialogs } =
    useProjectActions({
      workspace,
      workspaces,
      onChanged: () => refreshProjectLists(workspace.id),
      notify: (notice) =>
        showToast({
          title: notice.message,
          type: notice.tone === "error" ? "error" : "success",
          ...(notice.action
            ? {
                data: {
                  channel: null,
                  kind: "success",
                  tone: "success",
                  actions: [
                    {
                      label: notice.action.label,
                      onClick: notice.action.onSelect,
                    },
                  ],
                },
              }
            : {}),
        }),
      onOpen: (slug, id) => navigateAway(workbenchProjectPath(slug, id)),
      openProjectId: projectId,
      onDeleted: () => router.replace(workspaceProjectsPath(workspaceSlug)),
      onRename: renameProject,
    });
  const projectActions =
    projectId === null
      ? null
      : {
          act: (action: Parameters<typeof actOnProject>[0]) =>
            actOnProject(action, {
              id: projectId,
              name: projectName,
              starred: openProjectEntry?.starred ?? false,
              archived: openProjectEntry?.archived ?? false,
              folderId: openProjectEntry?.folder?.id ?? null,
            }),
          actOn: (action: Parameters<typeof actOnProject>[0], id: string) => {
            const entry = myProjects?.projects.find(
              (candidate) => candidate.id === id,
            );
            const summary = workspaceProjects?.projects.find(
              (candidate) => candidate.id === id,
            );
            actOnProject(action, {
              id,
              name: entry?.name ?? summary?.name ?? "",
              starred: entry?.starred ?? false,
              archived: entry?.archived ?? false,
              folderId: entry?.folder?.id ?? null,
            });
          },
          archivedOf: (id: string) =>
            myProjects?.projects.find((candidate) => candidate.id === id)
              ?.archived ?? false,
          permissions: projectActionPermissions(workspace.capabilities),
          archived: openProjectEntry?.archived ?? false,
          onVersionHistory: () => setVersionHistoryOpen(true),
        };
  // Settings opens over the mounted canvas (`?settings=`), never by leaving
  // the Project, so the viewport, selection, panel and room survive it.
  const openSettings = () => settingsRoute.open();
  const openReports = operator
    ? () => navigateAway(workspaceFeedbackReportsPath(workspaceSlug))
    : undefined;

  const activityBar = compact ? null : (
    <ActivityBar
      open={panel.open}
      view={panel.view}
      onToggleView={togglePanelView}
      badgeState={{
        running,
        attention: stepsPanel.model.attention.length,
        uploading: canvasUpload !== null,
      }}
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
    <PanelHost
      panel={panel}
      context={{
        workspaceId,
        projectId,
        graphId: openGraphId,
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
        steps: stepsPanel,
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
          canCancel: canCancelRun,
          ownRunId: ownRun?.runId ?? null,
          cancellingRunIds,
          itemsByRun,
          onStop: (runId) => {
            if (runId === ownRun?.runId) void cancelCurrentRun();
            else cancelGraphRun(runId);
          },
          onRun: () => commands.run("run.outOfDate"),
          onRunAgain: (graphId, nodeIds) => {
            if (graphId !== openGraphId) return;
            if (nodeIds.length === 0) commands.run("run.outOfDate");
            else runWorkflow("selected", nodeIds);
          },
          onFailureAction: ({ action, graphId, nodeId, engineNodeId }) => {
            if (graphId !== openGraphId) return;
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
            openReviewAt(nodeId, port, { history: entryId }),
          onCompareWithNow: (nodeId, port, entryId) =>
            openReviewAt(nodeId, port, { compare: entryId }),
        },
      }}
    />
  );

  const showStarter =
    canEditProject &&
    localAuthoringEnabled &&
    cellScene !== null &&
    cellScene.graph.cards.length === 0;

  const canvasRegion = (
    <section
      ref={canvasSectionRef}
      // Under Review the canvas keeps its box, hidden and inert (§8.2).
      inert={stageOpen}
      {...stylex.props(
        layoutStyles.canvas,
        stageOpen && layoutStyles.canvasHidden,
      )}
      aria-label={t("canvas.region")}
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
        canvas={
          canvas.canvasProps
            ? {
                ...canvas.canvasProps,
                ...(stageOpen ? { editable: false } : null),
                // The phone frame has no dock to show or leave the tool.
                handTool: handTool && !compact,
              }
            : null
        }
        selectionLinks={selectionLinks.context}
        discovery={canvas.discovery}
        pipeInspector={canvas.pipeInspector}
      >
        {showStarter ? (
          <div {...stylex.props(s.emptyCanvas)}>
            <EmptyCanvasStarter
              status={canvasUpload}
              onFiles={(files) => addFilesFrom(entriesFromFileList(files))}
              onChooseFromLibrary={() => {
                closeFloating();
                panel.openView("files");
              }}
              onAddStep={() => commands.run("canvas.addStep")}
            />
          </div>
        ) : canvasUpload ? (
          <div {...stylex.props(s.emptyCanvas)} role="status">
            {canvasUpload}
          </div>
        ) : null}
        {compact ? null : (
          <CanvasDock
            commands={commands}
            handTool={handTool}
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
        )}
        <CanvasZoomControls
          zoom={viewportZoom}
          disabled={!canvasReady}
          compact={compact}
          raised={compact && holding}
          onZoomIn={() => cellCanvasHandle?.zoomIn()}
          onZoomOut={() => cellCanvasHandle?.zoomOut()}
          onResetZoom={() => cellCanvasHandle?.resetZoom()}
          onFitView={() => fitCanvasView(WORKBENCH_FIT_VIEW)}
        />
        <PresenceCorner
          presence={presence}
          openGraphId={openGraphId}
          graphName={(graphId) =>
            graphMenu.graphs.find((graph) => graph.id === graphId)?.name ?? null
          }
          nodeName={(nodeId) =>
            presenceCards.find((card) => card.id === nodeId)?.title ?? null
          }
          viewTitle={(viewId) =>
            savedViews.find((view) => view.id === viewId)?.title ?? null
          }
          switchBlocked={graphMenu.blockedReason}
          compact={compact}
        />
      </CanvasHost>
    </section>
  );

  const runStrip =
    compact && runFlow.model.progress ? (
      <div {...stylex.props(compactStyles.runStrip)}>
        <RunStrip
          workingStep={runFlow.workingStep}
          progress={runFlow.model.progress}
          stopping={stopping}
          onStop={() => commands.run("run.stop")}
        />
      </div>
    ) : null;
  const tabOrSelectionBar =
    !compact || stageOpen ? null : holding ? (
      <SelectionActionBar
        commands={commands}
        name={heldCardName}
        onMore={(ids) => openFromCompact(() => setMoreSheetIds(ids))}
      />
    ) : (
      <CompactTabBar
        open={panel.open}
        view={panel.view}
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
        onReview={openStageDefault}
        badgeState={{
          running,
          attention: stepsPanel.model.attention.length,
          uploading: canvasUpload !== null,
        }}
      />
    );
  const bottomBar =
    compact && !stageOpen ? (
      <>
        {holding ? null : runStrip}
        {tabOrSelectionBar}
      </>
    ) : null;

  // The run outcome notice (§7.1 Finished, §7.4): only for your own Run, and
  // not while Steps or Runs, which show the same thing, is open.
  const runsInView = runOutcomeInView(panel);
  React.useEffect(() => {
    if (runOutcome && runsInView) clearRunOutcome();
  }, [clearRunOutcome, runOutcome, runsInView]);
  // Run finished: Review the last target's output (or decision queue), or
  // compare it with the one before (§7.1, §8.1), when B7 has an earlier one.
  const runDecisionTarget = (() => {
    if (runOutcome?.status !== "succeeded") return null;
    const lastId = [...progressSnapshot]
      .reverse()
      .find((id) => isDecisionStep(id));
    return lastId ?? null;
  })();
  const runReviewTarget = (() => {
    if (runOutcome?.status !== "succeeded") return null;
    // The last step of the Run that has something to review, and its first
    // reviewable output (as the selection's Review picks).
    const last = [...reviewOutputs]
      .reverse()
      .find((output) => progressSnapshot.includes(output.nodeId));
    return last
      ? (reviewOutputs.find((output) => output.nodeId === last.nodeId) ?? null)
      : null;
  })();
  const runTargetHistory = useOutputHistory({
    workspaceId,
    projectId,
    graphId: openGraphId,
    nodeId: runReviewTarget?.nodeId ?? null,
    fingerprint: runReviewTarget
      ? (nodeInstanceStates[runReviewTarget.nodeId]?.last_result_fingerprint ??
        null)
      : null,
  });
  const runCanCompare =
    runReviewTarget !== null &&
    canCompare(runTargetHistory.data?.entries ?? [], runReviewTarget.port);
  const runNotice: Notice | null = (() => {
    if (!runOutcome || running || runsInView || runOutcome.documentMoved) {
      return null;
    }
    const key = noticeKey("run", runOutcome.runId);
    const dismiss = {
      dismissLabel: t("notice.dismiss"),
      onDismiss: clearRunOutcome,
    };
    if (runOutcome.status === "succeeded") {
      const done = progressSnapshot.filter(
        (id) => runFlow.states[id]?.state === "fresh",
      ).length;
      return {
        key,
        channel: "run",
        kind: "success",
        title: t("notice.run.done", { count: done }),
        actions: runDecisionTarget
          ? [
              {
                label: t("steps.action.reviewDecisions"),
                onClick: () => {
                  clearRunOutcome();
                  openDecisionQueue(runDecisionTarget);
                },
              },
            ]
          : runReviewTarget
            ? [
                {
                  label: t("notice.run.review"),
                  onClick: () => {
                    clearRunOutcome();
                    openReviewAt(runReviewTarget.nodeId, runReviewTarget.port);
                  },
                },
                ...(runCanCompare
                  ? [
                      {
                        label: t("notice.run.compare"),
                        onClick: () => {
                          clearRunOutcome();
                          openReviewAt(
                            runReviewTarget.nodeId,
                            runReviewTarget.port,
                            { compare: COMPARE_PREVIOUS },
                          );
                        },
                      },
                    ]
                  : []),
              ]
            : undefined,
        ...dismiss,
      };
    }
    if (runOutcome.status === "cancelled") {
      return {
        key,
        channel: "run",
        kind: "info",
        title: t("run.stopped"),
        ...dismiss,
      };
    }
    if (runOutcome.status === "interrupted") {
      return {
        key,
        channel: "run",
        kind: "error",
        title: t("failure.interruptedRun"),
        actions: [
          {
            label: t("failure.action.runAgain"),
            onClick: () => {
              clearRunOutcome();
              commands.run("run.outOfDate");
            },
          },
        ],
        ...dismiss,
      };
    }
    const failedId =
      progressSnapshot.find((id) => runFlow.states[id]?.state === "failed") ??
      nodes.find((node) => nodeInstanceStates[node.id]?.state === "failed")?.id;
    const failedNode = nodes.find((node) => node.id === failedId);
    const copy = failedNode
      ? readFailureCopy(
          {
            code: nodeInstanceStates[failedNode.id]?.error_code,
            detail: nodeInstanceStates[failedNode.id]?.error_detail,
            message: nodeInstanceStates[failedNode.id]?.error,
          },
          {
            step: failedNode.data.spec.title,
            nodeId: failedNode.id,
            titleOf: (id) =>
              nodes.find((node) => node.id === id)?.data.spec.title,
            inputTitleOf: (id, portName) =>
              nodes
                .find((node) => node.id === id)
                ?.data.spec.inputs.find((port) => port.name === portName)
                ?.title ?? undefined,
            engines: runFlow.enginesOf(failedNode.id),
          },
        )
      : null;
    const actions: NoticeAction[] = [];
    const settingsSection = failureSettingsSection(copy?.action ?? null);
    if (copy && failedNode) {
      if (copy.action === "step.addKey") {
        const engineId =
          copy.engineNodeId ?? runFlow.enginesOf(failedNode.id)[0]?.id;
        if (engineId)
          actions.push({
            label: t("failure.action.addKey"),
            onClick: () => openAddKey(engineId),
          });
      } else if (settingsSection) {
        actions.push({
          label: copy.actionLabel ?? t("failure.action.checkKey"),
          onClick: () => settingsRoute.open(settingsSection),
        });
      } else if (copy.action === "step.pickEngine") {
        actions.push({
          label: t("failure.action.pickEngine"),
          onClick: () => pickEngineFor(failedNode.id),
        });
      } else if (copy.action === "run.retryFailed" && canStartRun) {
        actions.push({
          label: t("failure.action.retryFailed"),
          onClick: () => runWorkflow("selected", [failedNode.id]),
        });
      }
      actions.push({
        label: t("failure.action.showStep"),
        onClick: () => showStep(failedNode.id),
      });
    }
    return {
      key,
      channel: "run",
      kind: "error",
      title: copy?.sentence ?? t("notice.run.failed", { count: 1 }),
      actions,
      ...dismiss,
    };
  })();
  const standingIssues = React.useMemo(
    () =>
      issueNotices(
        { registryError, persistenceError, runError, runErrorNodeId },
        {
          onDismissSave: dismissPersistenceError,
          onDismissRun: dismissRunError,
          onShowStep: showStep,
        },
      ),
    [
      dismissPersistenceError,
      dismissRunError,
      persistenceError,
      registryError,
      runError,
      runErrorNodeId,
      showStep,
    ],
  );
  const bannerShown = roomBannerShown(projectReadiness.state);
  const deleteNotice = canvas.deleteUndo.notice;
  const notices: Notice[] = [
    ...(viewerActivity
      ? [
          linkedViewNotice(viewerActivity, {
            onRetry: viewerActivity.retry,
            onDismiss:
              viewerActivity.state === "warning" ||
              viewerActivity.state === "error"
                ? dismissLinkedView
                : undefined,
          }),
        ]
      : []),
    ...standingIssues,
    ...(runNotice ? [runNotice] : []),
    ...(engineConnectNotice
      ? [
          undoNotice({
            undo: "engineConnect",
            key: engineConnectNotice.undoNodeId,
            title: engineConnectNotice.lead,
            onUndo: undoEngineConnect,
            onDismiss: dismissEngineConnectNotice,
          }),
        ]
      : []),
    ...(cleanup.toast
      ? [
          undoNotice({
            undo: "tidyUp",
            key: cleanup.toast.key,
            title: cleanup.toast.lead,
            onUndo: cleanup.undo,
            onDismiss: cleanup.dismissToast,
          }),
        ]
      : []),
    ...(deleteNotice
      ? [
          undoNotice({
            undo: "delete",
            key: deleteNotice.key,
            title: deleteNotice.lead,
            onUndo: canvas.deleteUndo.undo,
            onDismiss: canvas.deleteUndo.dismiss,
          }),
        ]
      : []),
  ];

  const stageOptions = React.useMemo(
    () =>
      stageSourceOptions({
        graphId: openGraphId,
        projectGraphs,
        registry,
        nodes,
        edges,
        viewers: artifactViewers.nodes,
        origins: authoredDocument.origins,
      }),
    [
      openGraphId,
      projectGraphs,
      registry,
      nodes,
      edges,
      artifactViewers.nodes,
      authoredDocument.origins,
    ],
  );
  // Stable identities, because a pane remembers its live tool calls by them: a
  // new function every render would re-match every Graph node on every room tick.
  const { splitPane, setPaneSource } = stageSession;
  const splitBeside = React.useCallback(
    (paneId: string, source: PaneSource) => {
      splitPane(paneId, "row", source);
    },
    [splitPane],
  );
  const adoptPaneArtifact = React.useCallback(
    (paneId: string, ref: ArtifactRef, title?: string) => {
      setPaneSource(paneId, { kind: "artifact", ref, title });
    },
    [setPaneSource],
  );
  // Brushing and linking across Stage panes through record lineage (ADR 0031).
  // Sync modes live here, in the session, never in the graph document.
  const stagePaneGraph = React.useMemo(
    () => ({
      nodes,
      viewers: artifactViewers.nodes,
      viewerEdges: artifactViewers.edges,
    }),
    [artifactViewers.edges, artifactViewers.nodes, nodes],
  );
  const stagePaneArtifactIdFor = React.useCallback(
    (pane: { readonly source: PaneSource }): string | null =>
      pane.source.kind === "decision-queue" &&
      pane.source.nodeId === decisionQueueNodeId
        ? (decisionQueueInputs.itemsArtifactRef?.artifact_id ?? null)
        : resolveStagePaneArtifactId(pane.source, stagePaneGraph),
    [
      decisionQueueInputs.itemsArtifactRef?.artifact_id,
      decisionQueueNodeId,
      stagePaneGraph,
    ],
  );
  const stageLineagePanes = React.useMemo(
    () =>
      stageView
        ? Object.values(stageView.panes).map((pane) => ({
            paneId: pane.id,
            artifactId: stagePaneArtifactIdFor(pane),
          }))
        : [],
    [stagePaneArtifactIdFor, stageView],
  );
  const stageGraphIds = React.useMemo(() => {
    const ids = stageGraphArtifactIds(stagePaneGraph);
    const itemsId = decisionQueueInputs.itemsArtifactRef?.artifact_id;
    return itemsId && !ids.includes(itemsId) ? [...ids, itemsId] : ids;
  }, [decisionQueueInputs.itemsArtifactRef?.artifact_id, stagePaneGraph]);
  const stageLineage = useStageLineageLinks({
    workspaceId,
    openPanes: stageLineagePanes,
    graphArtifactIds: stageGraphIds,
  });
  const { applySyncModes, paneModes } = stageLineage;
  React.useLayoutEffect(() => {
    applySyncModesRef.current = applySyncModes;
  }, [applySyncModes]);
  const selectionInteractionFor = React.useCallback(
    (source: PaneSource, paneId?: string, artifactId?: string | null) => {
      let manual: ArtifactViewerInteractionContext | undefined;
      if (source.kind === "card") {
        manual = selectionLinks.context.interactionFor(source.cardId);
      } else if (source.kind === "output") {
        const feed = artifactViewers.edges.find(
          (edge) =>
            edge.source === source.nodeId &&
            edge.data?.sourcePortName === source.port,
        );
        if (feed) manual = selectionLinks.context.interactionFor(feed.target);
      }
      if (paneId === undefined) return manual;
      return stageLineage.mergeInteraction(
        paneId,
        artifactId ?? resolveStagePaneArtifactId(source, stagePaneGraph),
        manual,
      );
    },
    [
      artifactViewers.edges,
      selectionLinks.context,
      stageLineage,
      stagePaneGraph,
    ],
  );
  // A Data flow tile highlights the open Stage pane under the pointer.
  const [hoveredFlowPaneId, setHoveredFlowPaneId] = React.useState<
    string | null
  >(null);
  const openFlowPaneId = React.useMemo(
    () => openFlowPaneIdOf(stageView),
    [stageView],
  );
  const openOrFocusFlowTile = React.useCallback(() => {
    if (!stageView) return;
    if (openFlowPaneId) {
      stageSession.activatePane(openFlowPaneId);
      return;
    }
    if (listLeafPaneIds(stageView.root).length < MAX_STAGE_PANES) {
      stageSession.splitRoot("bottom", { kind: "flow" }, 0.68);
      return;
    }
    stageSession.setPaneSource(stageView.activePaneId, { kind: "flow" });
  }, [openFlowPaneId, stageSession, stageView]);
  const stagePaneTitleById = React.useCallback(
    (paneId: string): string => {
      const pane = stageView?.panes[paneId];
      return pane ? stagePaneTitle(pane, stagePaneGraph) : "another pane";
    },
    [stagePaneGraph, stageView],
  );
  const paneSyncFor = React.useCallback(
    (paneId: string, source: PaneSource): PaneSync | null => {
      if (
        source.kind !== "card" &&
        source.kind !== "output" &&
        source.kind !== "artifact"
      ) {
        return null;
      }
      const incoming = stageLineage.incomingFor(
        paneId,
        resolveStagePaneArtifactId(source, stagePaneGraph),
      );
      const mode = stageLineage.syncModeFor(paneId);
      const selection = stageLineage.activeSelection;
      let provenanceSummary: string | null = null;
      const driving = Boolean(
        selection && paneId === stageLineage.activeSourcePaneId,
      );
      if (selection && driving) {
        provenanceSummary = `Drives linked panes: ${selectionLineageBadge(selection)} selected`;
      } else if (incoming?.status === "resolved") {
        const verb = mode === "filter" ? "Filtered by" : "Follows";
        const details = [incomingLineageBadge(incoming)];
        if (typeof incoming.hops === "number") {
          details.push(
            `${incoming.hops} ${incoming.hops === 1 ? "hop" : "hops"}`,
          );
        }
        provenanceSummary = `${verb} ${stagePaneTitleById(incoming.sourcePaneId)}: ${details.join(", ")}`;
      } else if (incoming?.status === "artifact_only") {
        provenanceSummary = `No record lineage from ${stagePaneTitleById(incoming.sourcePaneId)}`;
      }
      return {
        mode,
        onModeChange: (next) => stageLineage.setSyncMode(paneId, next),
        receiving: incoming?.status === "resolved",
        driving,
        provenanceSummary,
        onInspectFlow: openOrFocusFlowTile,
      };
    },
    [openOrFocusFlowTile, stageLineage, stagePaneGraph, stagePaneTitleById],
  );
  const flowContext = React.useMemo<StageFlowPaneContext | undefined>(
    () =>
      stageView
        ? {
            view: stageView,
            activeSourcePaneId: stageLineage.activeSourcePaneId,
            activeSelection: stageLineage.activeSelection,
            resolvedByArtifactId: stageLineage.resolvedByArtifactId,
            paneTitle: stagePaneTitleById,
            paneArtifactId: stagePaneArtifactIdFor,
            onActivatePane: stageSession.activatePane,
            onClearSelection: stageLineage.clearSelection,
            onOpenCanvas: () => leaveReview(),
            onHoverPane: setHoveredFlowPaneId,
          }
        : undefined,
    [
      leaveReview,
      stageLineage.activeSelection,
      stageLineage.activeSourcePaneId,
      stageLineage.clearSelection,
      stageLineage.resolvedByArtifactId,
      stagePaneArtifactIdFor,
      stagePaneTitleById,
      stageSession.activatePane,
      stageView,
    ],
  );
  const openMapPanes = React.useMemo(() => {
    if (!stageView) return [];
    const artifactTypes = registry?.artifact_types ?? [];
    return Object.values(stageView.panes).filter((pane) =>
      isMapPaneSource(pane.source, {
        nodes,
        viewers: artifactViewers.nodes,
        viewerEdges: artifactViewers.edges,
        artifactTypes,
      }),
    );
  }, [
    artifactViewers.edges,
    artifactViewers.nodes,
    nodes,
    registry?.artifact_types,
    stageView,
  ]);
  const openMapPaneInStage = openMapPanes[0]?.source ?? null;
  const setStagePaneSourceNow = React.useCallback(
    (paneId: string, source: PaneSource) => {
      if (
        source.kind === "decision-queue" &&
        stageView &&
        Object.keys(stageView.panes).length === 1 &&
        !openMapPaneInStage
      ) {
        openDecisionQueueNow(source.nodeId);
        return;
      }
      setPaneSource(paneId, source);
    },
    [openDecisionQueueNow, openMapPaneInStage, setPaneSource, stageView],
  );
  const setStagePaneSource = React.useCallback(
    (paneId: string, source: PaneSource) => {
      const simulatedView =
        stageView && stageView.panes[paneId]
          ? {
              ...stageView,
              panes: {
                ...stageView.panes,
                [paneId]: { ...stageView.panes[paneId], source },
              },
            }
          : null;
      const keepsDecisionQueue =
        decisionQueueNodeId !== null &&
        decisionQueueNodeIdOf(simulatedView) === decisionQueueNodeId;
      decisionLeave.request({
        kind: "replacePane",
        paneId,
        source,
        isDecisionPane:
          decisionQueueNodeId !== null &&
          stageView?.panes[paneId]?.source.kind === "decision-queue",
        keepsDecisionQueue,
      });
    },
    [decisionLeave, decisionQueueNodeId, stageView],
  );
  const startingTableReviewRef = React.useRef(false);
  const startTableReview = React.useCallback(
    (source: PaneSource, artifact: ArtifactRef) => {
      if (
        startingTableReviewRef.current ||
        !canEditProject ||
        !localAuthoringEnabled
      ) {
        return;
      }
      const decisionSpec = registry?.nodes.find(
        (spec) => spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      );
      if (!decisionSpec) return;
      const anchorId =
        source.kind === "output"
          ? source.nodeId
          : source.kind === "card"
            ? (artifactViewers.edges.find(
                (edge) => edge.target === source.cardId,
              )?.source ?? source.cardId)
            : null;
      if (!anchorId) return;
      startingTableReviewRef.current = true;
      void (async () => {
        try {
          let suggestedConfig: Record<string, unknown> = {};
          try {
            const schema = await getArtifactTableSchema(
              workspaceId,
              artifact.artifact_id,
            );
            const samplePage = await getArtifactTablePage(
              workspaceId,
              artifact.artifact_id,
              0,
              200,
              schema.columns.map((column) => column.id),
              128,
            ).catch(() => null);
            const sampleRows = samplePage
              ? samplePage.rows.map((row) =>
                  Object.fromEntries(
                    Object.entries(row).map(([colId, cell]) => [
                      colId,
                      cell.display,
                    ]),
                  ),
                )
              : undefined;
            const suggested = suggestDecisionColumns(schema.columns);
            const safeKey = findSafeKeyColumn(schema.columns, sampleRows);
            suggestedConfig = { ...suggested };
            if (safeKey) {
              suggestedConfig.key_column = safeKey;
            } else {
              delete suggestedConfig.key_column;
            }
          } catch {
            // Schema lookup is best-effort; the inline key prompt lets the user pick a column.
          }
          const created = canvas.newStepBeside(decisionSpec, anchorId, {});
          if (!created) return;
          const nodeWithConfig = {
            ...created,
            config: { ...created.config, ...suggestedConfig },
          };
          let itemsSourceNodeId: string | null = null;
          let itemsSourcePort: string | null = null;
          let sourceCardId: string | null = null;
          if (source.kind === "output") {
            itemsSourceNodeId = source.nodeId;
            itemsSourcePort = source.port;
          } else if (source.kind === "card") {
            sourceCardId = source.cardId;
            const feed = artifactViewers.edges.find(
              (edge) => edge.target === source.cardId,
            );
            if (feed?.data?.sourcePortName) {
              itemsSourceNodeId = feed.source;
              itemsSourcePort = feed.data.sourcePortName;
            }
          }
          const operatorIdByNodeId = new Map(
            nodes.map((node) => [node.id, node.data.spec.operator_id]),
          );
          // Older materialized matches lack a durable join key and a ranking.
          const producer = nodes.find((node) => node.id === itemsSourceNodeId)
            ?.data.spec;
          const includeRanking =
            producer?.operator_id === "table.match_places" &&
            itemsSourcePort === "matched" &&
            suggestedConfig.key_column === "reference_id" &&
            producer.outputs.some((port) => port.name === "alternatives");
          const commands = buildInlineDecisionInsertCommands({
            candidatesPort: includeRanking ? "alternatives" : undefined,
            newNode: nodeWithConfig,
            sourceNodeId: itemsSourceNodeId,
            sourcePort: itemsSourcePort,
            sourceCardId,
            sourceArtifactRef: artifact,
            existingEdges: edges.map((edge) => ({
              id: edge.id,
              source: edge.source,
              sourcePort: edge.sourcePort,
              target: edge.target,
              targetPort: edge.targetPort,
              targetPlug: edge.targetPlug ?? null,
              enabled: edge.data?.enabled,
              collectionMode: edge.data?.collectionMode,
              projection: edge.data?.projection ?? null,
              conversionPath: edge.data?.conversionPath,
              routeOffset: edge.data?.routeOffset ?? null,
              targetOperatorId: operatorIdByNodeId.get(edge.target) ?? null,
            })),
            createId: createUuid,
          });
          applyAuthoringCommands(commands);
          toastManager.add({
            title: "Review decisions added",
            description:
              "Edits update downstream steps while the original output stays untouched.",
            type: "info",
          });
          const companion =
            openMapPaneInStage ??
            findCompanionMapSourceForDecisionNode({
              nodeId: nodeWithConfig.id,
              nodes,
              edges:
                itemsSourceNodeId && itemsSourcePort
                  ? [
                      ...edges,
                      {
                        id: "pending-items-edge",
                        source: itemsSourceNodeId,
                        sourcePort: itemsSourcePort,
                        target: nodeWithConfig.id,
                        targetPort: DECISION_ITEMS_PORT,
                        data: {
                          enabled: true,
                          collectionMode: "direct",
                          conversionPath: [],
                        },
                      },
                    ]
                  : edges,
              viewers: artifactViewers.nodes,
              viewerEdges: artifactViewers.edges,
              registry: registry
                ? { artifact_types: registry.artifact_types }
                : null,
            });
          setEmptyReviewGraph(null);
          openStageDecisionQueue(nodeWithConfig.id, companion);
        } finally {
          startingTableReviewRef.current = false;
        }
      })();
    },
    [
      applyAuthoringCommands,
      artifactViewers.edges,
      artifactViewers.nodes,
      canEditProject,
      canvas,
      edges,
      localAuthoringEnabled,
      nodes,
      openMapPaneInStage,
      openStageDecisionQueue,
      registry,
      toastManager,
      workspaceId,
    ],
  );
  const { secretStatusesRevision, secretStatusesByGraph } =
    useLiveToolCredentials({
      workspaceId,
      projectId,
      graphId: openGraphId,
      projectGraphs,
      registry: registry ?? null,
      credentials,
      nodeSecretStatuses,
      active: !!decisionQueueNodeId,
      sequence: projectRoom.head?.collaboration_sequence,
    });
  // Review's Look up places: the GeoNames and SGKP catalog entries, the
  // accounts a new GeoNames Graph can bind, and the Graph it adds beside the
  // one under review.
  const geonamesSpec = React.useMemo(
    () => registry?.nodes.find(isGeoNamesLookupSpec) ?? null,
    [registry],
  );
  const sgkpSpec = React.useMemo(
    () => registry?.nodes.find(isSgkpLookupSpec) ?? null,
    [registry],
  );
  const placeLookupDefaults = React.useMemo(
    () =>
      geoNamesDeploymentDefaults(
        projectGraphs ?? NO_GRAPHS,
        secretStatusesByGraph,
      ),
    [projectGraphs, secretStatusesByGraph],
  );
  const provisionPlaceLookupGraph = usePlaceLookupProvisioning({
    workspaceId,
    projectId,
    graphs: projectGraphs ?? NO_GRAPHS,
    geonamesSpec,
    sgkpSpec,
    submitRoomBatch,
    refreshSavedGraphs,
    onBindingFailed: setRunError,
  });
  const stagePaneData: StagePaneData = {
    projectGraphs,
    secretStatusesRevision,
    secretStatusesByGraph,
    onUpdateLiveToolSource: stageSession.patchLiveToolSource,
    workspaceId,
    projectId,
    graphId: openGraphId,
    refreshToken: projectRoom.instancesRevision,
    artifactTypes: registry?.artifact_types ?? [],
    registry: registry ?? null,
    viewers: artifactViewers.nodes,
    viewerEdges: artifactViewers.edges,
    nodes,
    edges,
    origins: authoredDocument.origins,
    instanceStates: nodeInstanceStates,
    surfaces: cellScene?.surfaceById ?? NO_SURFACES,
    canEdit: canEditProject && localAuthoringEnabled,
    canStartRun: canStartRun && !running,
    onConfigChange: updateConfig,
    onConfigPatch: updateConfigPatch,
    onRunNode: (nodeId) => {
      void runWorkflow("selected", [nodeId]);
    },
    onCancelRun: () => {
      void cancelCurrentRun();
    },
    onShowOnCanvas: (nodeId) => {
      decisionLeave.request({ kind: "showStep", nodeId });
    },
    onOpenDecisionQueue: openDecisionQueue,
    onStartTableReview: startTableReview,
    selectionInteractionFor,
    paneSyncFor,
    onSplitBeside: splitBeside,
    onAdoptPaneArtifact: adoptPaneArtifact,
    onPickServiceEngine: pickEngineFor,
    progressFor: (nodeId) => {
      const items = itemsOf(nodeId);
      return items ? { current: items.done, total: items.total } : null;
    },
    stagePanes: stageView?.panes,
    flowContext,
    onSetPaneColumns: stageSession.setPaneColumns,
    staleReasonFor: (nodeId) =>
      staleReasonText(staleReason(runStates[nodeId], savedStale.get(nodeId))),
  };
  // The queue runs a place-name lookup of its own, and picks the pane to open
  // the answer in itself, so it takes the Graph without a pane callback.
  const liveToolGraph: PaneLiveToolGraph = React.useMemo(
    () => ({
      projectGraphs,
      secretStatusesRevision,
      secretStatusesByGraph,
      projectId,
      graphId: openGraphId,
      nodes,
      edges,
      registry: registry ?? null,
      canStartRun: canStartRun && !running,
    }),
    [
      canStartRun,
      edges,
      nodes,
      openGraphId,
      projectId,
      registry,
      running,
      projectGraphs,
      secretStatusesRevision,
      secretStatusesByGraph,
    ],
  );
  const openSources = stageView
    ? Object.values(stageView.panes).map((pane) => pane.source)
    : [];
  // The queue is its own coordinator, so it takes the same slot Review holds
  // and keeps the Stage's split, maximize and close under it.
  const decisionQueueNode = decisionQueueNodeId
    ? nodes.find((node) => node.id === decisionQueueNodeId)
    : undefined;
  const decisionQueueCompanionMap = React.useMemo(() => {
    if (!decisionQueueNodeId) return null;
    return findCompanionMapSourceForDecisionNode({
      nodeId: decisionQueueNodeId,
      nodes,
      edges,
      viewers: artifactViewers.nodes,
      viewerEdges: artifactViewers.edges,
      registry: registry ? { artifact_types: registry.artifact_types } : null,
    });
  }, [
    artifactViewers.edges,
    artifactViewers.nodes,
    decisionQueueNodeId,
    edges,
    nodes,
    registry,
  ]);
  const decisionDownstream = React.useMemo(() => {
    if (!decisionQueueNodeId) return null;
    return cheapDownstreamTargets(
      decisionQueueNodeId,
      nodes.map((node) => ({
        id: node.id,
        hasRequiredServiceInput: isExpensiveStep(node.data.spec.inputs),
        hasHttpEgress: node.data.spec.has_http_egress !== false,
        callsGraph: isProjectGraphCallSpec(node.data.spec),
      })),
      edges.map((edge) => ({
        source: edge.source,
        target: edge.target,
        enabled: edge.data?.enabled,
      })),
    );
  }, [decisionQueueNodeId, edges, nodes]);
  const decisionDownstreamTargets = React.useMemo(
    () => decisionDownstream?.leafTargetIds ?? [],
    [decisionDownstream],
  );
  const openGraphIdRef = React.useRef(openGraphId);
  React.useLayoutEffect(() => {
    openGraphIdRef.current = openGraphId;
  });
  const commitDecisionCommands = React.useCallback(
    (commands: Parameters<typeof commitAuthoringCommands>[0]) => {
      if (openGraphIdRef.current !== openGraphId) {
        return Promise.reject(
          new Error("Graph changed before decisions could be saved."),
        );
      }
      return commitAuthoringCommands(commands);
    },
    [commitAuthoringCommands, openGraphId],
  );
  const decisionRefresh = useDecisionRefresh({
    projectId,
    graphId: openGraphId,
    activeQueueNodeId: decisionQueueNodeId,
    head: projectRoom.head,
    localDecisionsArtifactId:
      decisionQueueInputs.decisionsOrigin?.artifactRef?.artifact_id ?? null,
    hasPendingCommands: projectRoom.hasPendingCommands,
    canRunSavedGraph,
    running,
    downstreamAllCheap: Boolean(decisionDownstream?.allCheap),
    downstreamTargets: decisionDownstreamTargets,
    runSelected: (nodeIds) => runWorkflow("selected", [...nodeIds]),
  });
  const decisionQueuePaneId = React.useMemo(() => {
    if (!stageView || !decisionQueueNodeId) return null;
    return (
      Object.values(stageView.panes).find(
        (pane) =>
          pane.source.kind === "decision-queue" &&
          pane.source.nodeId === decisionQueueNodeId,
      )?.id ?? null
    );
  }, [decisionQueueNodeId, stageView]);
  const decisionIncomingLineage =
    decisionQueuePaneId && decisionQueueInputs.itemsArtifactRef
      ? stageLineage.incomingFor(
          decisionQueuePaneId,
          decisionQueueInputs.itemsArtifactRef.artifact_id,
        )
      : null;
  const decisionIncomingRowIndex =
    decisionIncomingLineage?.status === "resolved"
      ? (decisionIncomingLineage.rowIndices[0] ?? null)
      : null;
  const decisionIncomingKey =
    decisionIncomingLineage?.status === "resolved" &&
    decisionIncomingRowIndex !== null
      ? `${decisionIncomingLineage.sourcePaneId}\u0000${decisionIncomingLineage.rowIndices.join(",")}`
      : null;
  const highlightedFlowPaneId = openFlowPaneId ? hoveredFlowPaneId : null;
  const stageReview =
    stageView && decisionQueueNodeId && decisionQueueNode ? (
      <StagePaneProvider value={stagePaneData}>
        <DecisionQueueBridge
          stageView={stageView}
          compact={compact}
          workspaceId={workspaceId}
          projectId={projectId}
          graphId={openGraphId}
          nodeId={decisionQueueNodeId}
          nodeTitle={decisionQueueNode.data.spec.title}
          nodeConfig={decisionQueueNode.data.config}
          itemsArtifactRef={decisionQueueInputs.itemsArtifactRef}
          candidatesArtifactRef={decisionQueueInputs.candidatesArtifactRef}
          decisionsOrigin={decisionQueueInputs.decisionsOrigin}
          canEdit={canEditProject && localAuthoringEnabled}
          actorName={sessionDisplayName(authSession)}
          commitCommands={commitDecisionCommands}
          options={stageOptions}
          onBack={leaveReview}
          onShowOnCanvas={() =>
            decisionLeave.request({
              kind: "showStep",
              nodeId: decisionQueueNodeId,
            })
          }
          onOpenNodeSettings={() => openInStage([decisionQueueNodeId])}
          onPickKeyColumn={(columnId) =>
            updateConfigPatch(decisionQueueNodeId, { key_column: columnId })
          }
          canAutoUpdateDownstream={Boolean(
            canStartRun && !running && decisionDownstream?.allCheap,
          )}
          onSaved={(artifactRef, commit) => {
            const savedGraphId =
              commit?.kind === "confirmed"
                ? commit.graphId
                : commit?.kind === "local"
                  ? (commit.graphId ?? openGraphId)
                  : openGraphId;
            savedFreshness.recordSaved(
              savedGraphId,
              "decisions",
              decisionDownstream?.closureIds ?? [decisionQueueNodeId],
            );
            if (decisionDownstream?.allCheap && canStartRun) {
              decisionRefresh.onCommitConfirmed({
                projectId,
                nodeId: decisionQueueNodeId,
                artifactId: artifactRef.artifact_id,
                targets: decisionDownstream.leafTargetIds,
                commit,
              });
            }
          }}
          companionMapSource={decisionQueueCompanionMap}
          hasOpenMapPane={openMapPaneInStage !== null}
          liveGraph={liveToolGraph}
          mapPaneIds={openMapPanes.map((pane) => pane.id)}
          onUpdateLiveToolSource={stageSession.patchLiveToolSource}
          onPublishLineageSelection={stageLineage.publishSelection}
          incomingLineageRowIndex={decisionIncomingRowIndex}
          incomingLineageKey={decisionIncomingKey}
          onReopenInspection={viewFollow.restoreContext}
          onUnsavedCountChange={decisionLeave.reportUnsavedCount}
          onToggleMaximize={stageSession.toggleMaximize}
          onActivatePane={stageSession.activatePane}
          onResizeSplit={stageSession.setSplitRatio}
          onSplitPane={stageSession.splitPane}
          onSplitRoot={stageSession.splitRoot}
          onSetPaneColumns={stageSession.setPaneColumns}
          onClosePane={(paneId) =>
            decisionLeave.request({
              kind: "closePane",
              paneId,
              isDecisionPane: paneId === decisionQueuePaneId,
            })
          }
          onSetSource={setStagePaneSource}
          highlightedPaneId={highlightedFlowPaneId}
          onMovePane={stageSession.movePane}
          workspaceCredentials={credentials}
          deploymentDefaults={placeLookupDefaults}
          canEditProject={canEditProject && canSubmitRoomCommands}
          openMapPaneOptions={openMapPanes.map((pane) => ({
            id: pane.id,
            title: stagePaneTitleById(pane.id),
          }))}
          geonamesSpec={geonamesSpec}
          sgkpSpec={sgkpSpec}
          onProvisionPlaceLookupGraph={
            projectId ? provisionPlaceLookupGraph : undefined
          }
          onOpenGraphInCanvas={(graphId) =>
            decisionLeave.request({ kind: "openGraphInCanvas", graphId })
          }
          onOpenCredentialSettings={() => settingsRoute.open("keys")}
        />
      </StagePaneProvider>
    ) : reviewCoordinator && stageView ? (
      <StagePaneProvider value={stagePaneData}>
        <SequenceReviewBridge
          reviewView={reviewView}
          stageView={stageView}
          compact={compact}
          options={stageOptions}
          onBack={closeReview}
          onToggleMaximize={stageSession.toggleMaximize}
          onActivatePane={stageSession.activatePane}
          onResizeSplit={stageSession.setSplitRatio}
          onSplitPane={stageSession.splitPane}
          onClosePane={stageSession.closePane}
          onSetSource={setStagePaneSource}
          highlightedPaneId={highlightedFlowPaneId}
          onMovePane={stageSession.movePane}
        />
      </StagePaneProvider>
    ) : stageView ? (
      <StagePaneProvider value={stagePaneData}>
        <StageHost
          view={stageView}
          compact={compact}
          highlightedPaneId={highlightedFlowPaneId}
          onMovePane={stageSession.movePane}
          onCloseStage={closeReview}
          onToggleMaximize={stageSession.toggleMaximize}
          onActivatePane={stageSession.activatePane}
          onResizeSplit={stageSession.setSplitRatio}
          paneLabel={(pane, index) =>
            pane.source.kind === "chooser"
              ? "Open in pane"
              : (stageOptions.find((option) =>
                  samePaneSource(option.source, pane.source),
                )?.label ?? `Pane ${index + 1}`)
          }
          renderPane={(pane, meta) => (
            <StagePaneHost
              pane={pane}
              meta={meta}
              options={stageOptions}
              openSources={openSources}
              onSplit={stageSession.splitPane}
              onClosePane={stageSession.closePane}
              onToggleMaximize={stageSession.toggleMaximize}
              onSetSource={setStagePaneSource}
            />
          )}
        />
      </StagePaneProvider>
    ) : emptyReviewOpen ? (
      <ReviewStageEmpty
        view={reviewView}
        compact={compact}
        onBack={closeReview}
      />
    ) : null;

  // Saved Named Views (`presentation.views`): shared through the presentation,
  // so every write is one `commitArtifactViewers` the room hears.
  const activeSavedView =
    stageView && isSavedViewId(stageView.id)
      ? (savedViews.find((view) => view.id === stageView.id) ?? null)
      : null;
  const activeViewDirty =
    activeSavedView !== null &&
    stageView !== null &&
    savedViewHasUnsavedChanges(activeSavedView, stageView, paneModes);
  const canEditViews = canEditProject && localAuthoringEnabled;
  const savedViewTitles = savedViews.map((view) => view.title);
  const suggestedSaveTitle = stageView
    ? defaultSavedViewTitle(stageView, stageOptions, savedViewTitles)
    : "";
  const { openSavedView, dismissStage: dismissSavedStage } = stageSession;
  const viewKeepsActiveDecisions = (saved: SavedPresentationView): boolean =>
    decisionQueueNodeId !== null &&
    decisionQueueNodeIdOf(presentationToStageView(saved).view) ===
      decisionQueueNodeId;
  const selectSavedView = (viewId: string) => {
    const saved = savedViews.find((view) => view.id === viewId);
    if (!saved) return;
    // The open view's own tab keeps the person's tweaks; Reset drops them.
    if (activeSavedView?.id === viewId) {
      setEmptyReviewGraph(null);
      return;
    }
    decisionLeave.request({
      kind: "openSavedView",
      viewId,
      keepsDecisionQueue: viewKeepsActiveDecisions(saved),
    });
  };
  const saveNewView = (title: string) => {
    if (!stageView || savedViews.length >= MAX_SAVED_VIEWS) return;
    const saved = stageViewToPresentation(stageView, title, {
      id: `${SAVED_VIEW_ID_PREFIX}${createUuid()}`,
      syncModes: paneModes,
    });
    if (!saved) return;
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: [...current.views, saved],
    }));
    if (committed) openSavedView(saved);
  };
  const updateActiveView = () => {
    if (!activeSavedView || !stageView) return;
    const next = stageViewToPresentation(stageView, activeSavedView.title, {
      id: activeSavedView.id,
      syncModes: paneModes,
    });
    if (!next) return;
    commitArtifactViewers((current) => ({
      ...current,
      views: current.views.map((view) => (view.id === next.id ? next : view)),
    }));
  };
  const resetActiveView = () => {
    if (!activeSavedView) return;
    decisionLeave.request({
      kind: "resetSavedView",
      viewId: activeSavedView.id,
      keepsDecisionQueue: viewKeepsActiveDecisions(activeSavedView),
    });
  };
  const renameView = (viewId: string, title: string) => {
    const trimmed = title.trim().slice(0, SAVED_VIEW_TITLE_MAX_LENGTH).trim();
    if (!trimmed) return;
    commitArtifactViewers((current) => ({
      ...current,
      views: current.views.map((view) =>
        view.id === viewId ? { ...view, title: trimmed } : view,
      ),
    }));
  };
  const duplicateViewNow = (viewId: string) => {
    const source = savedViews.find((view) => view.id === viewId);
    if (!source || savedViews.length >= MAX_SAVED_VIEWS) return;
    const copy: SavedPresentationView = {
      ...source,
      id: `${SAVED_VIEW_ID_PREFIX}${createUuid()}`,
      title: uniqueSavedViewTitle(
        t("mode.views.copyTitle", { title: source.title }),
        savedViewTitles,
      ),
    };
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: [...current.views, copy],
    }));
    if (committed) {
      setEmptyReviewGraph(null);
      openSavedView(copy);
    }
  };
  const duplicateView = (viewId: string) => {
    const source = savedViews.find((view) => view.id === viewId);
    if (!source || savedViews.length >= MAX_SAVED_VIEWS) return;
    decisionLeave.request({
      kind: "duplicateSavedView",
      viewId,
      keepsDecisionQueue: viewKeepsActiveDecisions(source),
    });
  };
  const deleteViewNow = (viewId: string) => {
    const committed = commitArtifactViewers((current) => ({
      ...current,
      views: current.views.filter((view) => view.id !== viewId),
    }));
    // Closing forgets the view too: a Stage reopened on a deleted view would
    // keep a `?view=` that no longer opens anything.
    if (committed && activeSavedView?.id === viewId) dismissSavedStage();
  };
  const deleteView = (viewId: string) => {
    decisionLeave.request({
      kind: "deleteSavedView",
      viewId,
      isActive: activeSavedView?.id === viewId,
    });
  };
  const newBlankView = () => {
    decisionLeave.request({ kind: "openBlankView" });
  };

  React.useLayoutEffect(() => {
    executeLeaveIntentRef.current = (intent: LeaveIntent) => {
      switch (intent.kind) {
        case "closeStage":
          closeReview();
          return;
        case "openGraph":
          openProjectGraph(intent.graphId);
          return;
        case "openGraphInCanvas":
          closeReview();
          openProjectGraph(intent.graphId);
          return;
        case "addGraph":
          dismissStage();
          addProjectGraph();
          return;
        case "duplicateGraph":
          dismissStage();
          duplicateProjectGraph(intent.graphId);
          return;
        case "deleteGraph":
          dismissStage();
          removeProjectGraph(intent.graphId);
          return;
        case "openCall":
          openCall(intent.nodeId, intent.calleeGraphId);
          return;
        case "backFromCall":
          backFromCall();
          return;
        case "navigate":
          guardLeave(() => router.push(intent.href));
          return;
        case "showStep":
          closeReview();
          showStep(intent.nodeId);
          return;
        case "showFileUse":
          filesPanel.revealCrossGraphUse({
            graphId: intent.graphId,
            cardId: intent.cardId ?? null,
            nodeId: intent.nodeId ?? null,
          });
          return;
        case "openSources":
          setEmptyReviewGraph(null);
          openCardsOrNodes(intent.sources);
          return;
        case "openReview":
          openReviewNow(intent.nodeId, intent.port, {
            filter: intent.filter,
            edit: intent.edit,
            index: intent.index,
            compare: intent.compare,
            history: intent.history,
          });
          return;
        case "openDecisionQueue":
          openDecisionQueueNow(intent.nodeId);
          return;
        case "openSavedView": {
          const saved = savedViews.find((view) => view.id === intent.viewId);
          if (saved) {
            setEmptyReviewGraph(null);
            openSavedView(saved);
          }
          return;
        }
        case "resetSavedView": {
          const saved = savedViews.find((view) => view.id === intent.viewId);
          if (saved) openSavedView(saved);
          return;
        }
        case "deleteSavedView":
          deleteViewNow(intent.viewId);
          return;
        case "duplicateSavedView":
          duplicateViewNow(intent.viewId);
          return;
        case "openBlankView":
          setEmptyReviewGraph(null);
          stageSession.openSingle({ kind: "chooser" });
          return;
        case "closePane":
          stageSession.closePane(intent.paneId);
          return;
        case "replacePane":
          setStagePaneSourceNow(intent.paneId, intent.source);
          return;
        case "followView": {
          const proceed = pendingViewFollowRef.current.get(intent.sessionId);
          pendingViewFollowRef.current.delete(intent.sessionId);
          proceed?.();
          return;
        }
        case "adoptStageUrl": {
          const proceed = pendingUrlAdoptRef.current.get(intent.requestId);
          pendingUrlAdoptRef.current.delete(intent.requestId);
          proceed?.();
          return;
        }
        default: {
          const unreachable: never = intent;
          return unreachable;
        }
      }
    };
  });

  // In a View, Run reads as what is out of date (#454), naming the open panes
  // whose result it is first.
  const freshnessPanes = stageFreshnessPanes(
    stageView,
    artifactViewers.edges,
    stageOptions,
  );
  const freshness = stageOpen
    ? runFreshness({
        run: runFlow.model,
        steps: runFlow.steps,
        states: runStates,
        expensive: expensiveSteps,
        panes: freshnessPanes,
        saved: savedStale,
      })
    : null;

  const projectBar = (
    <ProjectBar
      homeHref={workspaceProjectsPath(workspaceSlug)}
      crumb={projectCrumb}
      projectName={projectName}
      canRename={canRenameProject}
      onRename={renameProject}
      onCopyLink={copyViewLink}
      onExport={exportProject}
      projectActions={projectActions}
      graphMenu={graphMenu}
      sync={projectSyncStatus}
      // On the canvas its own corner shows who is here; Review covers that.
      presenceStore={
        projectId !== null && stageOpen ? projectRoom.presenceStore : null
      }
      // While the Stage is open, the bar carries the presence UI instead:
      // the roster to follow or switch targets, and Take over when following
      // a shared View session.
      presenceBar={
        projectId !== null && stageOpen
          ? {
              presence,
              openGraphId,
              graphName: (graphId) =>
                graphMenu.graphs.find((graph) => graph.id === graphId)?.name ??
                null,
              nodeName: (nodeId) =>
                presenceCards.find((card) => card.id === nodeId)?.title ?? null,
              viewTitle: (viewId) =>
                savedViews.find((view) => view.id === viewId)?.title ?? null,
              switchBlocked: graphMenu.blockedReason,
              onClearInspection:
                viewFollow.observation && !viewFollow.observation.following
                  ? viewFollow.clearInspection
                  : null,
              onTakeOver: viewFollow.observation?.following
                ? presence.stop
                : null,
            }
          : null
      }
      onNavigate={navigateAway}
      compact={compact}
      projectSheetOpen={projectSheetOpen}
      onOpenProjectSheet={() =>
        openFromCompact(() => setProjectSheetOpen(true))
      }
      modeSwitch={
        compact ? null : (
          <ViewBar
            savedViews={savedViews}
            activeSavedViewId={activeSavedView?.id ?? null}
            stageOpen={stageOpen}
            activeViewDirty={activeViewDirty}
            canEdit={canEditViews}
            canSaveCurrent={canSaveStageView(stageView)}
            suggestedSaveTitle={suggestedSaveTitle}
            onSelectCanvas={() => {
              if (stageOpen) leaveReview();
            }}
            onSelectAdHocView={() => {
              if (!stageOpen) openStageDefault();
            }}
            onSelectSavedView={selectSavedView}
            onSaveNewView={saveNewView}
            onUpdateActiveView={updateActiveView}
            onResetActiveView={resetActiveView}
            onRenameView={renameView}
            onDuplicateView={duplicateView}
            onDeleteView={deleteView}
            onNewBlankView={newBlankView}
          />
        )
      }
      run={
        <RunButton
          model={runFlow.model}
          freshness={freshness}
          compact={compact}
          commands={commands}
          onRun={() => commands.run("run.outOfDate")}
          onStop={() => commands.run("run.stop")}
          onShowStep={showStep}
          onShowRuns={() => togglePanelView("runs")}
        />
      }
      progress={
        compact ? null : <RunProgressLine progress={runFlow.model.progress} />
      }
    />
  );

  return (
    <WorkbenchLayout
      bar={projectBar}
      banner={
        projectId ? (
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
      canvas={canvasRegion}
      review={
        stageReview ? (
          <StageBoundary onClose={closeReview}>
            <StageObservation.Provider value={viewFollow.observation}>
              {stageReview}
            </StageObservation.Provider>
          </StageBoundary>
        ) : null
      }
    >
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        {...stylex.props(s.visuallyHidden)}
      >
        {executionAnnouncement}
      </span>

      {canvasLabEnabled && labPanelOpen && (
        <CanvasLabPanel
          close={() => setLabPanelOpen(false)}
          xstyle={s.canvasLabDock}
        />
      )}

      <NoticeHost
        toastManager={toastManager}
        notices={notices}
        bannerShown={projectId !== null && bannerShown}
      />

      <CanvasContextMenu
        request={canvasMenu?.touch ? null : canvasMenu}
        commands={commands}
        registry={registry ?? null}
        activeGraphId={openGraphId}
        at={canvasMenuPoint}
        onAddNode={addCatalogNode}
        onClose={closeContextMenu}
      />
      <CanvasActionSheet
        request={canvasMenu?.touch ? canvasMenu : null}
        commands={commands}
        at={canvasMenuPoint}
        onClose={closeContextMenu}
      />

      {compact ? (
        <>
          <AddSheet
            open={addSheetOpen}
            onOpenChange={setAddSheetOpen}
            commands={commands}
            onChooseFromLibrary={() => panel.openView("files")}
          />
          <MoreSheet
            ids={holding ? moreSheetIds : null}
            onClose={() => setMoreSheetIds(null)}
            commands={commands}
          />
          <ProjectSheet
            open={projectSheetOpen}
            onOpenChange={setProjectSheetOpen}
            projectName={projectName}
            canRename={canRenameProject}
            onRename={renameProject}
            graphMenu={graphMenu}
            onCopyLink={copyViewLink}
            onExport={exportProject}
            projectActions={projectActions}
            crumb={projectCrumb}
            onNavigate={navigateAway}
            presenceStore={
              projectId === null ? null : projectRoom.presenceStore
            }
            onOpenSettings={openSettings}
            onShortcuts={() => setShortcutsOpen(true)}
            onOpenReports={openReports}
            helpExtraItems={helpExtraItems}
            account={{
              name: sessionDisplayName(authSession),
              email: authSession.email ?? null,
              onLogout: () => void logout(),
            }}
          />
        </>
      ) : null}

      <DialogBoundary
        name="shortcuts dialog"
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      >
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      </DialogBoundary>
      {projectActionDialogs}
      {projectId !== null ? (
        <DialogBoundary
          name="version history dialog"
          open={versionHistoryOpen}
          onClose={() => setVersionHistoryOpen(false)}
        >
          <VersionHistoryDialog
            open={versionHistoryOpen}
            onOpenChange={setVersionHistoryOpen}
            workspaceId={workspaceId}
            projectId={projectId}
            projectName={projectName}
            head={projectRoom.head}
            canRestore={
              canEditProject &&
              workspace.capabilities.includes("checkpoint_project")
            }
            runActive={running || (projectRoom.activeRuns?.length ?? 0) > 0}
            onRestored={(message) =>
              showToast({ title: message, type: "success" })
            }
          />
        </DialogBoundary>
      ) : null}

      <RunLaunchDialogs
        state={runLaunch.state}
        preflight={runFlow.preflight}
        compact={compact}
        workspaceId={workspaceId}
        workspaceName={workspaceCrumbLabel(workspace)}
        credentials={credentials}
        canManageSecrets={canManageSecrets}
        onDismiss={runLaunch.dismiss}
        onFixBlocker={runLaunch.fixBlocker}
        onRunReady={runLaunch.runReady}
        onConfirmLargeRun={runLaunch.confirmLargeRun}
        onKeySaved={async (target, saved) => {
          await refreshCredentialRows();
          await selectCredential(target.engineNodeId, target.secretName, {
            mode: "credential",
            credential_id: saved.id,
          });
          showToast({
            title: t("key.saved", { engine: target.engineTitle }),
            type: "success",
          });
        }}
      />

      <DialogBoundary
        name="copy link dialog"
        open={manualCopyHref !== null}
        onClose={() => setManualCopyHref(null)}
      >
        <CopyLinkDialog
          href={manualCopyHref}
          workspaceName={workspaceCrumbLabel(workspace)}
          onClose={() => setManualCopyHref(null)}
        />
      </DialogBoundary>
      <DialogBoundary
        name="unsaved decisions confirmation"
        open={decisionLeave.state.kind === "confirming"}
        onClose={decisionLeave.cancel}
      >
        <ConfirmDialog
          open={decisionLeave.state.kind === "confirming"}
          title={t("project.leaveDecisions.title")}
          message={t("project.leaveDecisions.message", {
            count:
              decisionLeave.state.kind === "confirming"
                ? decisionLeave.state.count
                : 0,
          })}
          confirmLabel={t("project.leaveDecisions.leave")}
          cancelLabel={t("project.leave.stay")}
          danger
          onConfirm={decisionLeave.confirm}
          onOpenChange={(open) => {
            if (!open) decisionLeave.cancel();
          }}
        />
      </DialogBoundary>
      {/* Separate from `useDecisionLeave`: guards unsaved local draft unload. */}
      <DialogBoundary
        name="leave confirmation"
        open={leaveRequest !== null}
        onClose={() => resolveLeave(false)}
      >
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
      </DialogBoundary>

      <FeedbackControl workspaceId={workspaceId} />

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
          addFilesFrom(entriesFromFileList(files), fileDropAtRef.current);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length === 0) return;
          addFilesFrom(entriesFromFileList(files));
        }}
      />

      <DialogBoundary
        name="add files dialog"
        open={fileDialogs.addFiles !== null}
        onClose={fileDialogs.closeAddFiles}
      >
        <AddFilesDialog
          request={fileDialogs.addFiles}
          projectName={projectName}
          folders={libraryTree.data?.folders ?? NO_FOLDERS}
          onClose={fileDialogs.closeAddFiles}
          onAdd={(choice) => {
            void uploadFilesOntoCanvas(
              choice.files,
              fileDialogs.addFiles?.point ?? null,
              { layout: choice.layout, folder: choice.folder },
            );
          }}
        />
      </DialogBoundary>
      <DialogBoundary
        name="use in step dialog"
        open={fileDialogs.useInStep !== null}
        onClose={fileDialogs.closeUseInStep}
      >
        <UseInStepDialog
          request={fileDialogs.useInStep}
          context={fileDialogs.useInStepContext}
          onClose={fileDialogs.closeUseInStep}
          onUse={(choice) => {
            const stepId = canvas.putFilesInStep(choice);
            if (!stepId) return;
            toastManager.add(
              noticeToast({
                key: noticeKey("authoring", "useInStep", stepId),
                channel: "authoring",
                kind: "info",
                title: t("useIn.done", {
                  step: choice.target.stepTitle,
                  count: choice.added,
                }),
                actions: [
                  {
                    label: t("run.button.plain"),
                    onClick: () => runWorkflow("selected", [stepId]),
                  },
                ],
              }),
            );
          }}
        />
      </DialogBoundary>

      <DialogHost
        workspaceId={workspaceId}
        projectId={projectId}
        graphId={openGraphId}
        registry={registry ?? null}
        canInsert={localAuthoringEnabled}
        insertDisabledReason={localAuthoringBlockedMessage}
        onManagePacks={
          canManagePacks
            ? () => {
                setLibraryOpen(false);
                settingsRoute.open("packs");
              }
            : undefined
        }
        libraryOpen={libraryOpen}
        onLibraryOpenChange={(open) => setLibraryOpen(open, libraryInsertAt)}
        onAddCatalogNode={(spec) => addCatalogNode(spec)}
        artifactEditor={canvas.artifactEditor.session}
        onArtifactEditorSaved={canvas.artifactEditor.onSaved}
        onCloseArtifactEditor={canvas.artifactEditor.close}
        schemaBuilderConversion={canvas.schemaBuilderConversion}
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
    </WorkbenchLayout>
  );
}

/**
 * On a phone, picking a card brings it into the band above the selection
 * action bar and any open sheet (§4 F11, tour P1): once the bar has drawn,
 * the view moves by exactly as much as the card is hidden, at the same zoom.
 */
function useRevealHeldCard(
  sectionRef: React.RefObject<HTMLElement | null>,
  handle: CellCanvasHandle | null,
  cardId: string | null,
): void {
  React.useEffect(() => {
    if (!cardId || !handle) return;
    const frame = window.requestAnimationFrame(() => {
      const section = sectionRef.current;
      const card = section?.querySelector(
        `[data-card-id="${CSS.escape(cardId)}"]`,
      );
      if (!section || !card) return;
      const box = section.getBoundingClientRect();
      const band = visibleBand(
        {
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
        },
        fitObstacles(),
      );
      const shift = revealShift(card.getBoundingClientRect(), band);
      if (shift === 0) return;
      const centre = handle.viewCenter();
      handle.viewAt(centre.x, centre.y + shift / centre.zoom, centre.zoom);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [cardId, handle, sectionRef]);
}
