"use client";

import * as React from "react";
import { isAreaOutput } from "../review/reviewable-graph-model";
import type { OwnRunState } from "../../execution/useRunExecution";
import * as stylex from "@stylexjs/stylex";

import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import {
  type ArtifactRef,
  type Credential,
  type GraphDefinition,
  type NodeRegistry,
} from "@/lib/api";
import { t } from "@/lib/i18n";

import type {
  ArtifactViewerInteractionContext,
  PaneSyncMode,
} from "../../artifacts/artifact-interactions";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type {
  PaneLiveToolGraph,
  ReplaceArtifactOptions,
  ReplaceArtifactResult,
} from "../../artifacts/presentation/types";
import { clearSchemaDraftsForProject } from "../../artifacts/presentation/entries/schema-entry-reducer";
import { useLiveToolCredentials } from "../../artifacts/presentation/useLiveToolCredentials";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type { WorkflowNodeSecretStatuses } from "../../authoring/node-secrets";
import {
  geoNamesDeploymentDefaults,
  isGeoNamesLookupSpec,
  isSgkpLookupSpec,
} from "../../authoring/place-lookup-graph";
import { isProjectGraphCallSpec } from "../../authoring/project-graphs";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createUuid } from "../../authoring/uuid";
import type { AuthoringCommitResult } from "../../authoring/workbench-authoring-commands";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import type { RoomInstanceState } from "../../collaboration";
import type { useWorkbenchSyncReducer } from "../../collaboration/useWorkbenchSyncReducer";
import { DialogBoundary } from "../dialogs/DialogBoundary";
import { layoutStyles } from "../layout/layout.styles";
import type { ProjectViewStatus } from "../project-views";
import { useStageMode } from "./stage-mode";
import { hasNewerSources } from "./view-source-freshness";
import {
  NewSourceDataNotice,
  ViewLoading,
  ViewUnavailable,
} from "./UseViewFrame";
import { noticeTone } from "../notices/notice-model";
import type { WorkbenchToastManager } from "../notices/NoticeHost";
import { usePresenceFollow } from "../presence/usePresenceFollow";
import { useViewFollow } from "../presence/useViewFollow";
import { StageObservation } from "../presence/view-session-context";
import type { LeaveIntent } from "../review/decision-leave-reducer";
import type { ReviewFilter } from "../review/review-reducer";
import type { ReviewableOutput } from "../review/reviewable";
import type { ReviewTarget } from "../review/use-review-route";
import { useDecisionLeave } from "../review/useDecisionLeave";
import { useDecisionRefresh } from "../review/useDecisionRefresh";
import { useReviewSession } from "../review/useReviewSession";
import type {
  RunButtonModel,
  RunInstanceFacts,
  RunStepFacts,
} from "../run/run-button-model";
import {
  isExpensiveStep,
  runFreshness,
  staleReason,
  staleReasonText,
  type SavedCause,
} from "../run/run-freshness-model";
import { StageFreshnessBar } from "./StageFreshnessBar";
import { usePlaceLookupProvisioning } from "../use-place-lookup-provisioning";
import { useStageLineageLinks } from "../../artifacts/selection-links/useStageLineageLinks";
import { cheapDownstreamTargets } from "./decision-queue-model";
import { StageBoundary } from "./StageBoundary";
import type { OpenReviewOptions, StageChromeStore } from "./stage-chrome-store";
import {
  decisionQueueNodeIdOf,
  openFlowPaneIdOf,
  resolveDefaultStageEntry,
  stageFreshnessPanes,
} from "./stage-entry-model";
import {
  incomingLineageBadge,
  selectionLineageBadge,
} from "./stage-lineage-labels";
import type { StageFlowPaneContext } from "./StageFlowPane";
import { listLeafPaneIds } from "./stage-layout-reducer";
import {
  StagePaneProvider,
  type PaneSync,
  type StagePaneActions,
  type StagePaneState,
} from "./stage-pane-context";
import { stagePaneTitle } from "./stage-pane-title";
import {
  findCompanionMapSourceForDecisionNode,
  isMapPaneSource,
  resolveStagePaneArtifactId,
  resolveStagePaneLineage,
  stageGraphArtifactIds,
  stageSourceOptions,
} from "./stage-sources";
import { MAX_STAGE_PANES, type PaneSource } from "./stage-types";
import {
  canSaveStageView,
  type SavedPresentationView,
} from "./stage-views-adapter";
import { useDecisionQueueInputs } from "./useDecisionQueueInputs";
import { useSavedViews } from "./useSavedViews";
import {
  useStageSession,
  type UseStageSessionOptions,
} from "./useStageSession";
import {
  useStartTableReview,
  type UseStartTableReviewInput,
} from "./useStartTableReview";

// The session keeps listening to view URLs, presence and commands while the
// canvas is open. Only a visible Stage needs its panes and review editors.
const CanvasStage = React.lazy(() =>
  import("./CanvasStage").then(({ CanvasStage }) => ({ default: CanvasStage })),
);
const DecisionQueueBridge = React.lazy(() =>
  import("./DecisionQueueBridge").then(({ DecisionQueueBridge }) => ({
    default: DecisionQueueBridge,
  })),
);
const SequenceReviewBridge = React.lazy(() =>
  import("./SequenceReviewBridge").then(({ SequenceReviewBridge }) => ({
    default: SequenceReviewBridge,
  })),
);
const ReviewStageEmpty = React.lazy(() =>
  import("./SequenceReviewBridge").then(({ ReviewStageEmpty }) => ({
    default: ReviewStageEmpty,
  })),
);

type SyncState = ReturnType<typeof useWorkbenchSyncReducer>;

const NO_GRAPHS: readonly GraphDefinition[] = [];
const NO_SURFACES: Readonly<Record<string, CellCardSurfaceData>> = {};
const NO_ARTIFACT_TYPES: NonNullable<NodeRegistry["artifact_types"]> = [];

export interface StageSessionOwnerProps {
  readonly requestedViewGraphId: string | null;
  readonly viewStatus: ProjectViewStatus;
  readonly canSubmitDecisions: boolean;
  readonly store: StageChromeStore;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly projectName: string;
  readonly graphTitleName: string;
  readonly openGraphId: string | null;
  readonly documentLoaded: boolean;
  readonly compact: boolean;
  readonly projectRoom: SyncState["projectRoom"];
  readonly submitRoomBatch: SyncState["projectRoom"]["submitCommands"];
  readonly refreshSavedGraphs: SyncState["refreshSavedGraphs"];
  readonly knownNodeIds: ReadonlySet<string>;
  readonly knownCardIds: ReadonlySet<string>;
  readonly savedViews: readonly SavedPresentationView[];
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly authoredDocument: AuthoredGraphDocument;
  readonly artifactViewers: ArtifactViewerCanvasState;
  readonly commitArtifactViewers: (
    updater: (current: ArtifactViewerCanvasState) => ArtifactViewerCanvasState,
  ) => boolean;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly commitAuthoringCommands: (
    commands: GraphCommand[],
  ) => Promise<AuthoringCommitResult>;
  readonly registry: NodeRegistry | undefined;
  readonly nodeInstanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly runModel?: RunButtonModel;
  readonly runSteps?: readonly RunStepFacts[];
  readonly expensiveSteps?: ReadonlySet<string>;
  readonly runStates: Readonly<Record<string, RunInstanceFacts>>;
  readonly savedStale: ReadonlyMap<string, SavedCause>;
  readonly recordSavedFreshness: (
    graphId: string | null,
    cause: SavedCause,
    nodeIds: readonly string[],
  ) => void;
  readonly surfaces: Readonly<Record<string, CellCardSurfaceData>> | undefined;
  readonly selectionInteractionForCard: (
    cardId: string,
  ) => ArtifactViewerInteractionContext | undefined;
  readonly camera: CellCanvasHandle | null;
  readonly canvasSectionRef: React.RefObject<HTMLElement | null>;
  readonly presenceCards: readonly CellCardModel[];
  readonly switchGraphFromPresence: (graphId: string) => void;
  readonly selectCanvasNodes: (nodeIds: readonly string[]) => void;
  readonly clearCanvasSelection: () => void;
  readonly newStepBeside: UseStartTableReviewInput["newStepBeside"];
  readonly replaceArtifactCardRef: (
    cardId: string,
    ref: ArtifactRef,
    options?: ReplaceArtifactOptions,
  ) => ReplaceArtifactResult;
  readonly reviewOutputs: readonly ReviewableOutput[];
  readonly isReviewable: (nodeId: string, port: string) => boolean;
  readonly isDecisionStep: (nodeId: string) => boolean;
  readonly canEditProject: boolean;
  readonly canSubmitRoomCommands: boolean;
  readonly localAuthoringEnabled: boolean;
  readonly canStartRun: boolean;
  readonly canRunSavedGraph: boolean;
  readonly ownRunsOnOpenGraph: readonly OwnRunState[];
  readonly currentUserId: string | null;
  readonly credentials: readonly Credential[];
  readonly nodeSecretStatuses: Readonly<
    Record<string, WorkflowNodeSecretStatuses>
  >;
  readonly itemsOf: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null;
  readonly updateConfig: (
    nodeId: string,
    field: string,
    value: unknown,
  ) => void;
  readonly updateConfigPatch: (
    nodeId: string,
    patch: Record<string, unknown>,
  ) => void;
  readonly pickEngineFor: (nodeId: string, portName?: string) => void;
  readonly runWorkflow: (
    scope: "selected" | "all",
    nodeIds?: readonly string[],
  ) => void | Promise<unknown>;
  readonly runOutOfDate: () => void;
  readonly cancelForNode: StagePaneActions["cancelForNode"];
  readonly setRunError: (error: string | null) => void;
  readonly showStep: (nodeId: string) => void;
  readonly showToast: (toast: {
    title: string;
    description?: string;
    type: string;
  }) => void;
  readonly toastManager: WorkbenchToastManager;
  readonly openGraphDirect: (graphId: string) => boolean;
  readonly openProjectGraph: (graphId: string) => void;
  readonly addProjectGraph: () => void;
  readonly duplicateProjectGraph: (graphId: string) => void;
  readonly removeProjectGraph: (graphId: string) => void;
  readonly openCall: (nodeId: string, calleeGraphId: string) => void;
  readonly backFromCall: () => void;
  readonly navigateGuarded: (href: string) => void;
  readonly revealCrossGraphFileUse: (use: {
    readonly graphId: string;
    readonly cardId: string | null;
    readonly nodeId: string | null;
  }) => void;
  readonly openCredentialSettings: () => void;
}

/**
 * Persistent Stage session owner rendered as a sibling of the canvas inside
 * `WorkbenchLayout`. Owns all Stage, Sequence Review, Decision Queue, lineage,
 * Saved Views, view-follow, and leave-guard hooks so Stage-internal churn
 * (Flow hover, Sequence Review paging, split resizing, decision edits) never
 * re-renders `WorkbenchBody` or `CanvasHost`.
 */
export const StageSessionOwner = React.memo(function StageSessionOwner(
  props: StageSessionOwnerProps,
) {
  const useMode = useStageMode() === "use";
  const {
    requestedViewGraphId,
    viewStatus,
    canSubmitDecisions,
    store,
    workspaceId,
    projectId,
    projectName,
    graphTitleName,
    openGraphId,
    documentLoaded,
    compact,
    projectRoom,
    submitRoomBatch,
    refreshSavedGraphs,
    knownNodeIds,
    knownCardIds,
    savedViews,
    nodes,
    edges,
    authoredDocument,
    artifactViewers,
    commitArtifactViewers,
    applyAuthoringCommands,
    commitAuthoringCommands,
    registry,
    nodeInstanceStates,
    runModel,
    runSteps,
    expensiveSteps,
    runStates,
    savedStale,
    recordSavedFreshness,
    surfaces,
    selectionInteractionForCard,
    camera,
    canvasSectionRef,
    presenceCards,
    switchGraphFromPresence,
    selectCanvasNodes,
    clearCanvasSelection,
    newStepBeside,
    replaceArtifactCardRef,
    reviewOutputs,
    isReviewable,
    isDecisionStep,
    canEditProject,
    canSubmitRoomCommands,
    localAuthoringEnabled,
    canStartRun,
    canRunSavedGraph,
    ownRunsOnOpenGraph,
    currentUserId,
    credentials,
    nodeSecretStatuses,
    itemsOf,
    updateConfig,
    updateConfigPatch,
    pickEngineFor,
    runWorkflow,
    runOutOfDate,
    cancelForNode,
    setRunError,
    showStep,
    showToast,
    toastManager,
    openGraphDirect,
    openProjectGraph,
    addProjectGraph,
    duplicateProjectGraph,
    removeProjectGraph,
    openCall,
    backFromCall,
    navigateGuarded,
    revealCrossGraphFileUse,
    openCredentialSettings,
  } = props;

  const resolveLegacyFocusKind = React.useCallback(
    (id: string): "card" | "node" => (knownNodeIds.has(id) ? "node" : "card"),
    [knownNodeIds],
  );
  React.useEffect(() => {
    return () => {
      clearSchemaDraftsForProject(workspaceId, projectId);
    };
  }, [workspaceId, projectId]);
  const onMissingStageTarget = React.useCallback(() => {
    toastManager.add({ title: t("review.missing"), type: "info" });
  }, [toastManager]);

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

  const singleOutputs = React.useMemo(
    () =>
      new Set(
        nodes.flatMap(({ id, data: { spec } }) =>
          spec.outputs
            .filter((port) => isAreaOutput(spec, port.name))
            .map((port) => `${id}:${port.name}`),
        ),
      ),
    [nodes],
  );
  const stageSession = useStageSession({
    singleOutputs,
    graphId: openGraphId,
    projectGraphs,
    knownNodeIds,
    knownCardIds,
    graphReady: documentLoaded && viewStatus !== "pending",
    resolveLegacyFocusKind,
    onMissingTarget: onMissingStageTarget,
    savedViews:
      viewStatus === "ambiguous" || viewStatus === "missing"
        ? undefined
        : savedViews,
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
  const setEmptyReviewOpen = React.useCallback(
    (open: boolean) => setEmptyReviewGraph(open ? openGraphId : null),
    [openGraphId],
  );
  const clearEmptyReview = React.useCallback(
    () => setEmptyReviewGraph(null),
    [],
  );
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
    if (
      previous !== null &&
      viewStatus !== "pending" &&
      requestedViewGraphId !== openGraphId
    )
      dismissStage();
  }, [dismissStage, openGraphId, requestedViewGraphId, viewStatus]);

  const {
    setReviewIndex,
    setReviewCompare,
    openSequenceReview,
    closeStage,
    openCardsOrNodes,
    openDecisionQueue: openStageDecisionQueue,
    openSavedView,
    splitPane,
    setPaneSource,
  } = stageSession;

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

  const openReviewNow = React.useCallback(
    (nodeId: string, port: string, options: OpenReviewOptions = {}) => {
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
    (nodeId: string, port: string, options: OpenReviewOptions = {}) => {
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
  const openOutputInStage = React.useCallback(
    (stepId: string, output: { readonly port: string }) => {
      if (isDecisionStep(stepId)) return openDecisionQueue(stepId);
      if (isReviewable(stepId, output.port))
        return openReviewAt(stepId, output.port);
      decisionLeave.request({
        kind: "openSources",
        sources: [{ kind: "output", nodeId: stepId, port: output.port }],
      });
    },
    [
      decisionLeave,
      isDecisionStep,
      isReviewable,
      openDecisionQueue,
      openReviewAt,
    ],
  );
  const openOutputToEditInReview = React.useCallback(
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
  const leaveReview = React.useCallback(() => {
    decisionLeave.request({ kind: "closeStage" });
  }, [decisionLeave]);
  const openInStage = React.useCallback(
    (ids: readonly string[]) => {
      const sources: PaneSource[] = ids.map((id) => {
        if (knownNodeIds.has(id)) return { kind: "node", nodeId: id };
        const feed = artifactViewers.edges.find((edge) => edge.target === id);
        if (
          feed?.data?.sourcePortName === "window" &&
          singleOutputs.has(`${feed.source}:window`)
        )
          return { kind: "output", nodeId: feed.source, port: "window" };
        return { kind: "card", cardId: id };
      });
      decisionLeave.request({ kind: "openSources", sources });
    },
    [decisionLeave, knownNodeIds, artifactViewers.edges, singleOutputs],
  );

  // Document title reflects Review output when reviewing (§2.3).
  const reviewOutputTitle = reviewTarget
    ? (nodes
        .find((node) => node.id === reviewTarget.nodeId)
        ?.data.spec.outputs.find((port) => port.name === reviewTarget.port)
        ?.title ?? reviewTarget.port)
    : null;
  React.useEffect(() => {
    const previous = document.title;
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

  const canvasPresence = usePresenceFollow({
    store: projectRoom.presenceStore,
    openGraphId,
    camera,
    canvasRef: canvasSectionRef,
    cards: presenceCards,
    openGraph: switchGraphFromPresence,
    visible: !stageOpen,
  });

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
    closeEmpty: clearEmptyReview,
  });

  const openStageDefault = React.useCallback(() => {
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
  }, [
    artifactViewers.nodes,
    nodeInstanceStates,
    nodes,
    openGraphId,
    openReviewAt,
    reviewOutputs,
    setEmptyReviewOpen,
    stageSession,
  ]);

  const reviewStepAddedRef = React.useRef<string | null>(null);
  const reviewView = useReviewSession({
    workspaceId,
    projectId,
    graphId: openGraphId,
    target: reviewTarget,
    setIndex: setReviewIndex,
    setCompare: setReviewCompare,
    currentUserId,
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
    runStep: canStartRun
      ? (nodeId) => {
          void runWorkflow("selected", [nodeId]);
        }
      : undefined,
    runAll: canStartRun ? runOutOfDate : undefined,
    showStep: (nodeId) => {
      closeReview();
      showStep(nodeId);
    },
    initialEdit: !useMode && reviewEdit,
    onInitialEditDone: () => setReviewEdit(false),
    canCheck: canEditProject,
    corrections: {
      document: authoredDocument,
      canEdit: canEditProject && localAuthoringEnabled,
      offline:
        projectRoom.status === "reconnecting" ||
        projectRoom.status === "stopped",
      apply: (commands) => commitAuthoringCommands([...commands]),
      newStepBeside,
      onStepAdded: (nodeId) => {
        reviewStepAddedRef.current = nodeId;
      },
      onSaved: (outOfDate) => {
        recordSavedFreshness(openGraphId, "corrections", outOfDate);
        toastManager.add({
          title: t("review.saved"),
          type: "success",
          data: {
            channel: null,
            kind: "success",
            tone: noticeTone("success"),
            actions:
              canStartRun && !stageOpen && outOfDate.length > 0
                ? [
                    {
                      label: t("review.run"),
                      onClick: runOutOfDate,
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
  React.useEffect(() => {
    if (stageOpen) {
      clearCanvasSelection();
      return;
    }
    const added = reviewStepAddedRef.current;
    if (added) {
      reviewStepAddedRef.current = null;
      selectCanvasNodes([added]);
    }
  }, [clearCanvasSelection, selectCanvasNodes, stageOpen]);

  const reviewEditing =
    stageOpen &&
    (reviewView.state.phase.kind === "editing" ||
      reviewView.state.phase.kind === "saving" ||
      reviewView.state.phase.kind === "confirmStep" ||
      reviewView.state.phase.kind === "conflict");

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

  const stagePaneGraph = React.useMemo(
    () => ({
      nodes,
      viewers: artifactViewers.nodes,
      viewerEdges: artifactViewers.edges,
    }),
    [artifactViewers.edges, artifactViewers.nodes, nodes],
  );
  const stageLineagePanes = React.useMemo(() => {
    if (!stageView) return [];
    return Object.values(stageView.panes).map(({ id, source }) => {
      if (
        source.kind === "decision-queue" &&
        source.nodeId === decisionQueueNodeId
      ) {
        return {
          paneId: id,
          artifactId: decisionQueueInputs.itemsArtifactRef?.artifact_id ?? null,
        };
      }
      return {
        paneId: id,
        ...resolveStagePaneLineage(
          source,
          stagePaneGraph,
          registry?.artifact_types,
        ),
      };
    });
  }, [
    decisionQueueInputs.itemsArtifactRef?.artifact_id,
    decisionQueueNodeId,
    registry?.artifact_types,
    stagePaneGraph,
    stageView,
  ]);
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

  const boundCardIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const binding of artifactViewers.bindings) {
      ids.add(binding.sourceViewerId);
      ids.add(binding.targetViewerId);
    }
    return ids;
  }, [artifactViewers.bindings]);

  const selectionInteractionFor = React.useCallback(
    (source: PaneSource, paneId?: string, artifactId?: string | null) => {
      let manual: ArtifactViewerInteractionContext | undefined;
      if (source.kind === "card") {
        // Only cards participating in a manual selection link bridge back into
        // WorkbenchBody's `useSelectionLinks`; unbound cards stay Stage-local
        // so row brushing never re-renders the canvas shell.
        if (boundCardIds.has(source.cardId)) {
          manual = selectionInteractionForCard(source.cardId);
        }
      } else if (source.kind === "output") {
        const feed = artifactViewers.edges.find(
          (edge) =>
            edge.source === source.nodeId &&
            edge.data?.sourcePortName === source.port,
        );
        if (feed && boundCardIds.has(feed.target)) {
          manual = selectionInteractionForCard(feed.target);
        }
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
      boundCardIds,
      selectionInteractionForCard,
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
      } else if (incoming?.status === "no_match") {
        provenanceSummary = `No matches from ${stagePaneTitleById(incoming.sourcePaneId)}`;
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
            lineagePanes: stageLineagePanes,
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
      stageLineagePanes,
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

  const { startTableReview } = useStartTableReview({
    workspaceId,
    projectId,
    openGraphId,
    canEditProject,
    localAuthoringEnabled,
    nodes,
    edges,
    artifactViewers,
    registry: registry ?? null,
    openMapPaneInStage,
    newStepBeside,
    applyAuthoringCommands,
    toastManager,
    openStageDecisionQueue,
    clearEmptyReview,
  });
  const requestStartTableReview = React.useCallback(
    (source: PaneSource, artifact: ArtifactRef) => {
      decisionLeave.request({ kind: "startTableReview", source, artifact });
    },
    [decisionLeave],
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

  const artifactTypes = registry?.artifact_types ?? NO_ARTIFACT_TYPES;
  const resolvedSurfaces = surfaces ?? NO_SURFACES;
  const canEditStage = canEditProject && localAuthoringEnabled;

  const onRunStageNode = React.useCallback(
    (nodeId: string) => {
      void runWorkflow("selected", [nodeId]);
    },
    [runWorkflow],
  );
  const onShowStageNodeOnCanvas = React.useCallback(
    (nodeId: string) => {
      decisionLeave.request({ kind: "showStep", nodeId });
    },
    [decisionLeave],
  );
  const progressFor = React.useCallback(
    (nodeId: string) => {
      const items = itemsOf(nodeId);
      return items ? { current: items.done, total: items.total } : null;
    },
    [itemsOf],
  );
  const staleReasonFor = React.useCallback(
    (nodeId: string) =>
      staleReasonText(staleReason(runStates[nodeId], savedStale.get(nodeId))),
    [runStates, savedStale],
  );

  const stagePaneActions = React.useMemo<StagePaneActions>(
    () => ({
      onUpdateLiveToolSource: stageSession.patchLiveToolSource,
      onConfigChange: updateConfig,
      onConfigPatch: updateConfigPatch,
      onRunNode: onRunStageNode,
      cancelForNode,
      onShowOnCanvas: onShowStageNodeOnCanvas,
      onOpenDecisionQueue: openDecisionQueue,
      onStartTableReview: requestStartTableReview,
      onSplitBeside: splitBeside,
      onAdoptPaneArtifact: adoptPaneArtifact,
      onReplaceCardArtifact: replaceArtifactCardRef,
      onPickServiceEngine: pickEngineFor,
      onSetPaneColumns: stageSession.setPaneColumns,
    }),
    [
      adoptPaneArtifact,
      cancelForNode,
      onRunStageNode,
      onShowStageNodeOnCanvas,
      openDecisionQueue,
      pickEngineFor,
      replaceArtifactCardRef,
      requestStartTableReview,
      splitBeside,
      stageSession.patchLiveToolSource,
      stageSession.setPaneColumns,
      updateConfig,
      updateConfigPatch,
    ],
  );

  const stagePaneState = React.useMemo<StagePaneState>(
    () => ({
      projectGraphs,
      secretStatusesRevision,
      secretStatusesByGraph,
      workspaceId,
      projectId,
      graphId: openGraphId,
      refreshToken: projectRoom.instancesRevision,
      artifactTypes,
      registry: registry ?? null,
      viewers: artifactViewers.nodes,
      viewerEdges: artifactViewers.edges,
      nodes,
      edges,
      origins: authoredDocument.origins,
      instanceStates: nodeInstanceStates,
      surfaces: resolvedSurfaces,
      canEdit: canEditStage,
      canStartRun,
      selectionInteractionFor,
      paneSyncFor,
      progressFor,
      stagePanes: stageView?.panes,
      staleReasonFor,
    }),
    [
      artifactTypes,
      artifactViewers.edges,
      artifactViewers.nodes,
      authoredDocument.origins,
      canEditStage,
      canStartRun,
      edges,
      nodeInstanceStates,
      nodes,
      openGraphId,
      paneSyncFor,
      progressFor,
      projectGraphs,
      projectId,
      projectRoom.instancesRevision,
      registry,
      resolvedSurfaces,
      secretStatusesByGraph,
      secretStatusesRevision,
      selectionInteractionFor,
      stageView?.panes,
      staleReasonFor,
      workspaceId,
    ],
  );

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
      canStartRun,
    }),
    [
      canStartRun,
      edges,
      nodes,
      openGraphId,
      projectGraphs,
      projectId,
      registry,
      secretStatusesByGraph,
      secretStatusesRevision,
    ],
  );
  const openSources = React.useMemo(
    () =>
      stageView
        ? Object.values(stageView.panes).map((pane) => pane.source)
        : [],
    [stageView],
  );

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

  const decisionRefresh = useDecisionRefresh({
    projectId,
    graphId: openGraphId,
    activeQueueNodeId: decisionQueueNodeId,
    head: projectRoom.head,
    localDecisionsArtifactId:
      decisionQueueInputs.decisionsOrigin?.artifactRef?.artifact_id ?? null,
    hasPendingCommands: projectRoom.hasPendingCommands,
    canRunSavedGraph: canStartRun && canRunSavedGraph,
    ownRunsOnOpenGraph,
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

  const {
    activeSavedView,
    activeViewDirty,
    canEditViews,
    suggestedSaveTitle,
    selectSavedView,
    saveNewView,
    updateActiveView,
    resetActiveView,
    renameView,
    duplicateView,
    duplicateViewNow,
    deleteView,
    deleteViewNow,
    newBlankView,
  } = useSavedViews({
    stageView,
    artifactViewers,
    savedViews,
    paneModes,
    stageOptions,
    canEditProject,
    localAuthoringEnabled,
    decisionQueueNodeId,
    commitArtifactViewers,
    session: stageSession,
    clearEmptyReview,
    requestLeave: decisionLeave.request,
  });

  React.useLayoutEffect(() => {
    executeLeaveIntentRef.current = (intent: LeaveIntent) => {
      switch (intent.kind) {
        case "closeStage":
          closeReview();
          return;
        case "openGraph":
          dismissStage();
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
          dismissStage();
          openCall(intent.nodeId, intent.calleeGraphId);
          return;
        case "backFromCall":
          dismissStage();
          backFromCall();
          return;
        case "navigate":
          navigateGuarded(intent.href);
          return;
        case "showStep":
          closeReview();
          showStep(intent.nodeId);
          return;
        case "showFileUse":
          revealCrossGraphFileUse({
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
        case "startTableReview":
          startTableReview(intent.source, intent.artifact);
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

  const freshnessPanes = stageFreshnessPanes(
    stageView,
    artifactViewers.edges,
    stageOptions,
  );
  const freshness =
    !useMode && stageView && runModel && runSteps && expensiveSteps
      ? runFreshness({
          run: runModel,
          steps: runSteps,
          states: runStates,
          expensive: expensiveSteps,
          panes: freshnessPanes,
          saved: savedStale,
        })
      : null;
  const freshnessBanner =
    !useMode && runModel && freshness && freshness.steps.length > 0 ? (
      <StageFreshnessBar
        runModel={runModel}
        freshness={freshness}
        compact={compact}
        onUpdate={runOutOfDate}
      />
    ) : null;
  const canSaveCurrent = canSaveStageView(stageView);
  const observationFollowing = Boolean(viewFollow.observation?.following);
  const observationLocal = Boolean(
    viewFollow.observation && !viewFollow.observation.following,
  );

  React.useLayoutEffect(() => {
    const dispose = store.registerActions({
      requestLeave: decisionLeave.request,
      openStageDefault,
      openReviewAt,
      openDecisionQueue,
      openOutputInStage,
      openOutputToEditInReview,
      openInStage,
      leaveReview,
      closeReview,
      selectSavedView,
      saveNewView,
      updateActiveView,
      resetActiveView,
      renameView,
      duplicateView,
      deleteView,
      newBlankView,
      clearInspection: viewFollow.clearInspection,
      followPresence: viewFollow.presence.follow,
      jumpToPresence: viewFollow.presence.jumpTo,
      stopPresence: viewFollow.presence.stop,
    });
    store.publish({
      stageOpen,
      reviewEditing,
      unsavedDecisionCount: decisionLeave.unsavedCount,
      activeSavedViewId: activeSavedView?.id ?? null,
      activeViewDirty,
      canEditViews,
      canSaveCurrent,
      suggestedSaveTitle,
      freshnessPanes,
      presencePeople: viewFollow.presence.people,
      presenceFollowing: viewFollow.presence.following,
      observationFollowing,
      observationLocal,
    });
    return dispose;
  });

  const stageReview =
    stageView && decisionQueueNodeId && decisionQueueNode ? (
      <StagePaneProvider
        state={stagePaneState}
        actions={stagePaneActions}
        flowContext={flowContext}
      >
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
          useMode={useMode}
          canEdit={Boolean(
            projectId &&
            openGraphId &&
            canSubmitDecisions &&
            (useMode || (canEditProject && localAuthoringEnabled)),
          )}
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
            canStartRun && decisionDownstream?.allCheap,
          )}
          onSaved={(receipt) => {
            if (useMode || !openGraphId || !projectId) return;
            recordSavedFreshness(
              openGraphId,
              "decisions",
              decisionDownstream?.closureIds ?? [decisionQueueNodeId],
            );
            if (decisionDownstream?.allCheap && canStartRun) {
              decisionRefresh.onCommitConfirmed({
                projectId,
                nodeId: decisionQueueNodeId,
                graphId: openGraphId,
                targets: decisionDownstream.leafTargetIds,
                receipt,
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
          onOpenCredentialSettings={openCredentialSettings}
          banners={freshnessBanner}
        />
      </StagePaneProvider>
    ) : reviewCoordinator && stageView ? (
      <StagePaneProvider
        state={stagePaneState}
        actions={stagePaneActions}
        flowContext={flowContext}
      >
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
          topBanners={freshnessBanner}
        />
      </StagePaneProvider>
    ) : stageView ? (
      <StagePaneProvider
        state={stagePaneState}
        actions={stagePaneActions}
        flowContext={flowContext}
      >
        <CanvasStage
          view={stageView}
          compact={compact}
          banners={freshnessBanner}
          highlightedPaneId={highlightedFlowPaneId}
          onMovePane={stageSession.movePane}
          onCloseStage={closeReview}
          onToggleMaximize={stageSession.toggleMaximize}
          onActivatePane={stageSession.activatePane}
          onResizeSplit={stageSession.setSplitRatio}
          options={stageOptions}
          openSources={openSources}
          onSplit={stageSession.splitPane}
          onClosePane={stageSession.closePane}
          onSetSource={setStagePaneSource}
        />
      </StagePaneProvider>
    ) : emptyReviewOpen ? (
      <ReviewStageEmpty
        view={reviewView}
        compact={compact}
        onBack={closeReview}
      />
    ) : null;

  return (
    <>
      {useMode &&
        stageView &&
        hasNewerSources(
          stageView,
          edges,
          artifactViewers.edges,
          runStates,
          savedStale,
        ) && <NewSourceDataNotice />}
      {stageReview ? (
        <div
          data-review-region=""
          {...stylex.props(
            useMode ? layoutStyles.reviewInUse : layoutStyles.review,
          )}
        >
          <StageBoundary onClose={closeReview}>
            <StageObservation.Provider value={viewFollow.observation}>
              <React.Suspense fallback={<ViewLoading />}>
                {stageReview}
              </React.Suspense>
            </StageObservation.Provider>
          </StageBoundary>
        </div>
      ) : useMode ? (
        <ViewUnavailable />
      ) : null}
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
    </>
  );
});
