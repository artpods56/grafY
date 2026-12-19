"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ListChecks, RefreshCw } from "lucide-react";
import useSWR from "swr";

import { ErrorBoundary } from "@/components/error-boundary";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import {
  type ArtifactPreviewKind,
  type ArtifactRef,
  type ArtifactTypeSpec,
  type NodeRegistry,
  type RelatedLineageArtifact,
  type SavedGraphOrigin,
} from "@/lib/api";
import {
  getArtifactTableSchema,
  getRelatedArtifactLineage,
} from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { MAX_GRAPH_ARTIFACT_IDS } from "../../artifacts/selection-links/useStageLineageLinks";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import { artifactCardConnectionValue } from "../../artifacts/artifact-connections";
import type {
  ArtifactViewerInteractionContext,
  PaneSyncMode,
} from "../../artifacts/artifact-interactions";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import { defaultPresentationRegistry } from "../../artifacts/presentation/registry";
import type { GeoMapEditOverlay } from "../../artifacts/geo-map/edit-overlay";
import { PaneShell } from "../../artifacts/presentation/PaneShell";
import { useViewSessionPane } from "../../artifacts/presentation/view-session-context";
import {
  paneWindowControls,
  type PaneWindowControlActions,
} from "../../artifacts/presentation/pane-window-controls";
import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import { PaneLiveToolDock } from "../../artifacts/presentation/pane-live-tools";
import { liveToolTitle } from "../../artifacts/presentation/selection-tools";
import { liveToolSourceKey, type LiveToolPatch } from "./stage-types";
import type {
  LiveToolResult,
  PaneSelection,
  PaneToolResultPreview,
} from "../../artifacts/presentation/selection-tools";
import { useLiveNodeTool } from "../../artifacts/presentation/useLiveNodeTool";
import type {
  ArtifactPaneEditScope,
  PaneLiveToolHost,
  ReplaceArtifactOptions,
  ReplaceArtifactResult,
} from "../../artifacts/presentation/types";
import {
  LiveToolCandidatesPane,
  type LiveToolPaneModel,
} from "./LiveToolCandidatesPane";
import { sharedLiveToolModel } from "./shared-candidates-model";
import type { PaneChromeSlots } from "../../artifacts/presentation/chrome-types";
import {
  useInstanceOutputs,
  type StoredOutput,
} from "../../artifacts/use-graph-outputs";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import {
  portsReferencedBySchema,
  resolvePortTableSources,
  type TableColumnFetchScope,
} from "../../config-ui/table-columns";
import type { RoomInstanceState } from "../../collaboration/protocol";
import { readFailureCopy } from "../run/read-failure";
import { outputItems } from "../review/review-pairing";
import { previewKindOfType } from "../review/reviewable";
import { useOutputHistory } from "../review/use-output-history";

import {
  NodeConfigPane,
  type NodeConfigInputSource,
  type NodeConfigOutputState,
} from "./NodeConfigPane";
import {
  PaneRunStatusControl,
  type PaneRunProgress,
  type PaneRunState,
} from "./PaneRunStatusControl";
import { PaneSourcePicker, type PaneSourceOption } from "./PaneSourcePicker";
import { PaneSyncControl } from "./PaneSyncControl";
import {
  SplitChooserPane,
  type SplitChooserFlowGraph,
} from "./SplitChooserPane";
import { StageFlowPane, type StageFlowPaneContext } from "./StageFlowPane";
import type { StageFlowGraphData } from "./stage-flow-model";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import { StageUnavailable } from "./StageBoundary";
import { UseTableChrome } from "./UseTableChrome";
import { useStageMode } from "./stage-mode";
import { canDisplayInUse } from "./stage-use-view";
import {
  DECISION_DECISIONS_PORT,
  findDecisionNodeForTableSource,
  resolveStagePaneArtifactId,
  resolveStagePaneArtifactRef,
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
} from "./stage-sources";
import {
  MAX_STAGE_PANES,
  type PaneSource,
  type SplitAxis,
  type StagePane,
} from "./stage-types";

const s = stylex.create({
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  notice: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    margin: 0,
    padding: tokens.space4,
    textAlign: "center",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  failure: {
    minWidth: 0,
  },
});

/** Latest or historic output the host should draw instead of reading it. */
export function stageOutputKey(
  nodeId: string,
  port: string,
  historyId?: string | null,
): string {
  return `${nodeId}\0${port}\0${historyId ?? ""}`;
}

export interface StagePaneData extends Pick<
  PaneLiveToolHost,
  "projectGraphs" | "secretStatusesRevision" | "secretStatusesByGraph"
> {
  readonly onUpdateLiveToolSource?: (
    paneId: string,
    patch: LiveToolPatch,
  ) => void;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly refreshToken: number;
  readonly artifactTypes: readonly ArtifactTypeSpec[];
  /** The catalog: artifact types for the config pane, conversions for live calls. */
  readonly registry: NodeRegistry | null;
  readonly viewers: readonly ArtifactViewerNode[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly surfaces: Readonly<Record<string, CellCardSurfaceData>>;
  readonly canEdit: boolean;
  readonly canStartRun: boolean;
  readonly onConfigChange: (
    nodeId: string,
    field: string,
    value: unknown,
  ) => void;
  readonly onConfigPatch?: (
    nodeId: string,
    patch: Record<string, unknown>,
  ) => void;
  readonly onRunNode: (nodeId: string) => void;
  readonly onCancelRun: (nodeId: string) => void;
  readonly onShowOnCanvas: (nodeId: string) => void;
  /**
   * Opens the decision queue of a `table.apply_decisions` step from its own
   * config pane or a table pane that feeds it.
   */
  readonly onOpenDecisionQueue?: (nodeId: string) => void;
  /**
   * Door A from a `table.data@1` pane when no downstream `table.apply_decisions`
   * step exists yet: inserts and wires one, auto-filling detected columns, and
   * opens the decision queue.
   */
  readonly onStartTableReview?: (
    source: PaneSource,
    artifact: ArtifactRef,
  ) => void;
  /**
   * Resolves the interaction context for a Stage pane: its manual selection
   * link (a card, or an output whose producer feeds a linked card) merged with
   * record-lineage brushing across panes (ADR 0031). `artifactId` is the
   * artifact the pane draws, which the body knows once it has read it.
   */
  readonly selectionInteractionFor?: (
    source: PaneSource,
    paneId?: string,
    artifactId?: string | null,
  ) => ArtifactViewerInteractionContext | undefined;
  /**
   * The pane's linked-selection mode and how to change it, or null for a pane
   * that draws no artifact. Session state only.
   */
  readonly paneSyncFor?: (
    paneId: string,
    source: PaneSource,
  ) => PaneSync | null;
  /** Split `paneId` to the right, showing `source`. */
  readonly onSplitBeside: (paneId: string, source: PaneSource) => void;
  /**
   * Makes `paneId` show an artifact the pane just wrote, so a save in a pane
   * lands on what it saved instead of leaving the pane on the older artifact.
   */
  readonly onAdoptPaneArtifact?: (
    paneId: string,
    ref: ArtifactRef,
    title?: string,
  ) => void;
  /** Puts an artifact saved in a card's pane on the card. Its wires stay. */
  readonly onReplaceCardArtifact?: (
    cardId: string,
    ref: ArtifactRef,
    options?: ReplaceArtifactOptions,
  ) => ReplaceArtifactResult;
  readonly onPickServiceEngine?: (nodeId: string, portName: string) => void;
  /**
   * When set, an output pane draws this artifact and skips the instance read.
   * A missing key still reads the stored output.
   */
  readonly outputOverride?: Readonly<Record<string, ArtifactRef | null>>;
  readonly progressFor?: (nodeId: string) => PaneRunProgress | null;
  /**
   * Why a step's result is out of date, when known ("Out of date: from before
   * your saved decisions"), for the result pane's header mark.
   */
  readonly staleReasonFor?: (nodeId: string) => string | null;
  /**
   * Every pane of the open Stage, so a chooser pane reads the pane it was
   * split from as it is now: its title, its source and the artifact it draws.
   */
  readonly stagePanes?: Readonly<Record<string, StagePane>>;
  /** Live Stage context for any `Data flow` tile (`kind: "flow"`). */
  readonly flowContext?: StageFlowPaneContext;
  /** Saves a table pane's ordered visible columns on the open Stage view. */
  readonly onSetPaneColumns?: (
    paneId: string,
    visibleColumns: readonly string[] | null,
  ) => void;
}

export interface PaneSync {
  readonly mode: PaneSyncMode;
  readonly onModeChange: (mode: PaneSyncMode) => void;
  /** The pane is showing another pane's linked items right now. */
  readonly receiving?: boolean;
  /** The pane's selection is the one the other panes follow. */
  readonly driving?: boolean;
  /** `Follows P1: 1 row, 2 hops`, `Drives linked panes: 1 row selected`, or null. */
  readonly provenanceSummary?: string | null;
  /** Opens the Stage's data-flow drawer. */
  readonly onInspectFlow?: () => void;
}

/** The Stage pane's callbacks, split from its data so each half rerenders on its own. */
export interface StagePaneActions {
  readonly onUpdateLiveToolSource?: (
    paneId: string,
    patch: LiveToolPatch,
  ) => void;
  readonly onConfigChange: (
    nodeId: string,
    field: string,
    value: unknown,
  ) => void;
  readonly onConfigPatch?: (
    nodeId: string,
    patch: Record<string, unknown>,
  ) => void;
  readonly onRunNode: (nodeId: string) => void;
  readonly onCancelRun: (nodeId: string) => void;
  readonly onShowOnCanvas: (nodeId: string) => void;
  readonly onOpenDecisionQueue?: (nodeId: string) => void;
  readonly onStartTableReview?: (
    source: PaneSource,
    artifact: ArtifactRef,
  ) => void;
  readonly onSplitBeside: (paneId: string, source: PaneSource) => void;
  readonly onAdoptPaneArtifact?: (
    paneId: string,
    ref: ArtifactRef,
    title?: string,
  ) => void;
  readonly onReplaceCardArtifact?: (
    cardId: string,
    ref: ArtifactRef,
    options?: ReplaceArtifactOptions,
  ) => ReplaceArtifactResult;
  readonly onPickServiceEngine?: (nodeId: string, portName: string) => void;
  readonly onSetPaneColumns?: (
    paneId: string,
    visibleColumns: readonly string[] | null,
  ) => void;
}

/**
 * The non-action, non-flow Stage/Graph data: everything `StagePaneData` holds
 * except the `StagePaneActions` callbacks and `flowContext`.
 */
export type StagePaneState = Omit<
  StagePaneData,
  keyof StagePaneActions | "flowContext"
>;

// Compile-time guard: the split re-composes `StagePaneData` exactly, so the
// legacy `value` form and the isolated `state`/`actions`/`flowContext` form
// stay interchangeable for every existing caller.
type Extends<A, B> = A extends B ? true : false;
type AssertTrue<T extends true> = T;
type _StagePaneDataSplitCheck = AssertTrue<
  Extends<
    StagePaneData,
    StagePaneState &
      StagePaneActions & { readonly flowContext?: StageFlowPaneContext }
  > extends true
    ? Extends<
        StagePaneState &
          StagePaneActions & { readonly flowContext?: StageFlowPaneContext },
        StagePaneData
      >
    : false
>;

const StagePaneStateContext = React.createContext<StagePaneState | null>(null);
const StagePaneActionsContext = React.createContext<StagePaneActions | null>(
  null,
);
/**
 * Live `Data flow` context. Only the flow tile's slot reads it, so hover and
 * selection churn there rerenders no other pane.
 */
const StageFlowContext = React.createContext<StageFlowPaneContext | undefined>(
  undefined,
);

type StagePaneProviderProps =
  | {
      /** Legacy form: one `StagePaneData`, split into the three contexts. */
      readonly value: StagePaneData;
      readonly children: React.ReactNode;
    }
  | {
      /**
       * Isolated form: each half goes straight into its own context, with no
       * wrapper object allocated around them.
       */
      readonly state: StagePaneState;
      readonly actions: StagePaneActions;
      readonly flowContext?: StageFlowPaneContext;
      readonly children: React.ReactNode;
    };

export function StagePaneProvider(props: StagePaneProviderProps) {
  if ("value" in props) {
    return (
      <LegacyStagePaneProvider value={props.value}>
        {props.children}
      </LegacyStagePaneProvider>
    );
  }
  const { state, actions, flowContext, children } = props;
  return (
    <StagePaneStateContext.Provider value={state}>
      <StagePaneActionsContext.Provider value={actions}>
        <StageFlowContext.Provider value={flowContext}>
          {children}
        </StageFlowContext.Provider>
      </StagePaneActionsContext.Provider>
    </StagePaneStateContext.Provider>
  );
}

const STAGE_PANE_ACTION_KEYS: readonly (keyof StagePaneActions)[] = [
  "onUpdateLiveToolSource",
  "onConfigChange",
  "onConfigPatch",
  "onRunNode",
  "onCancelRun",
  "onShowOnCanvas",
  "onOpenDecisionQueue",
  "onStartTableReview",
  "onSplitBeside",
  "onAdoptPaneArtifact",
  "onReplaceCardArtifact",
  "onPickServiceEngine",
  "onSetPaneColumns",
];

interface SplitStagePaneData {
  readonly state: StagePaneState;
  readonly actions: StagePaneActions;
  readonly flowContext: StageFlowPaneContext | undefined;
}

function splitStagePaneData(value: StagePaneData): SplitStagePaneData {
  const state: Record<string, unknown> = {};
  const actions: Record<string, unknown> = {};
  for (const key of Object.keys(value) as (keyof StagePaneData)[]) {
    if (key === "flowContext") continue;
    if ((STAGE_PANE_ACTION_KEYS as readonly string[]).includes(key)) {
      actions[key] = value[key];
    } else {
      state[key] = value[key];
    }
  }
  return {
    state: state as unknown as StagePaneState,
    actions: actions as unknown as StagePaneActions,
    flowContext: value.flowContext,
  };
}

function sameRecordFields(a: object, b: object): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (aRecord[key] !== bRecord[key]) return false;
  }
  return true;
}

/**
 * The legacy `value` form, split into the three contexts. While every field of
 * a new `value` still matches the previous one, the previous `state`/`actions`
 * objects keep their identity, so a new `flowContext` (hover, selection) moves
 * only the flow context.
 */
function LegacyStagePaneProvider({
  value,
  children,
}: {
  readonly value: StagePaneData;
  readonly children: React.ReactNode;
}) {
  const [cached, setCached] = React.useState<SplitStagePaneData>(() =>
    splitStagePaneData(value),
  );
  const next = splitStagePaneData(value);
  // Keep the previous state/actions object while every field still matches,
  // so a new flowContext (hover, selection) moves only the flow context.
  const state = sameRecordFields(cached.state, next.state)
    ? cached.state
    : next.state;
  const actions = sameRecordFields(cached.actions, next.actions)
    ? cached.actions
    : next.actions;
  const split: SplitStagePaneData = {
    state,
    actions,
    flowContext: next.flowContext,
  };
  if (cached.state !== state || cached.actions !== actions) {
    // Adjusting state during render from the new `value`, so the next pass
    // compares against this split and converges.
    setCached(split);
  }
  return (
    <StagePaneStateContext.Provider value={state}>
      <StagePaneActionsContext.Provider value={actions}>
        <StageFlowContext.Provider value={next.flowContext}>
          {children}
        </StageFlowContext.Provider>
      </StagePaneActionsContext.Provider>
    </StagePaneStateContext.Provider>
  );
}

export function useStagePaneState(): StagePaneState {
  const state = React.useContext(StagePaneStateContext);
  if (!state) {
    throw new Error("StagePaneHost must render inside StagePaneProvider");
  }
  return state;
}

export function useStagePaneActions(): StagePaneActions {
  const actions = React.useContext(StagePaneActionsContext);
  if (!actions) {
    throw new Error("StagePaneHost must render inside StagePaneProvider");
  }
  return actions;
}

/**
 * State and actions together: every pane body needs both, and neither is the
 * flow context, so a pane still skips rerenders when only flow hover changes.
 */
function useStagePaneData(): StagePaneData {
  const state = useStagePaneState();
  const actions = useStagePaneActions();
  const mode = useStageMode();
  return React.useMemo<StagePaneData>(() => {
    if (mode === "edit") return { ...state, ...actions };
    return {
      ...state,
      ...actions,
      canEdit: false,
      canStartRun: false,
      onAdoptPaneArtifact: undefined,
      onReplaceCardArtifact: undefined,
      // The table reads its saved column list only while controlled. Keep
      // that list authoritative without changing the authored layout.
      onSetPaneColumns: () => undefined,
    };
  }, [mode, state, actions]);
}

export interface StagePaneHostProps {
  readonly pane: StagePane;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly openSources: readonly PaneSource[];
  /** Per-map editing callbacks, camera policy and targeted lookup pins. */
  readonly mapEditOverlay?: GeoMapEditOverlay;
  /** Only the result owned by this pane id, validated against its current target. */
  readonly liveToolPane?: LiveToolPaneModel | null;
  readonly onSplit: (
    paneId: string,
    axis: SplitAxis,
    source: PaneSource,
  ) => void;
  readonly onClosePane: (paneId: string) => void;
  readonly onToggleMaximize: (paneId: string) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
  /**
   * Review's source and output panes already own a `PaneShell`. The bridge
   * draws them here and receives the same window controls every other pane has.
   */
  readonly renderReviewSlot?: (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: React.ReactNode,
  ) => React.ReactNode;
  /**
   * The decision queue's own list pane, drawn by `DecisionQueueBridge`. It owns
   * its `PaneShell` and spreads these window actions onto it, so the queue's
   * own `⋯` items (auto-advance) share one menu with Split and Close.
   */
  readonly renderDecisionQueueSlot?: (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: PaneWindowControlActions,
  ) => React.ReactNode;
}

/** Where a node's run stands, in the words the pane header uses. */
export function paneRunState(
  instance: RoomInstanceState | undefined,
  fallback?: string,
): PaneRunState {
  switch (instance?.state ?? fallback) {
    case "running":
    case "cancelling":
      return "running";
    case "queued":
      return "queued";
    case "failed":
      return "failed";
    case "succeeded":
    case "fresh":
      return "fresh";
    case "stale":
      return instance && instance.last_result_fingerprint === null
        ? "idle"
        : "stale";
    default:
      return "idle";
  }
}

function failureSentence(
  instance: RoomInstanceState | undefined,
  step: string,
): string | null {
  if (!instance || instance.state !== "failed") return null;
  return readFailureCopy(
    {
      code: instance.error_code,
      detail: instance.error_detail,
      message: instance.error,
    },
    { step, nodeId: instance.node_id },
  ).sentence;
}

/** What a pane's header calls it: a card's title, `Step · Port`, and so on. */
export function stagePaneTitle(
  pane: StagePane,
  data: Pick<
    StagePaneData,
    "nodes" | "viewers" | "viewerEdges" | "projectGraphs"
  > &
    Partial<Pick<StagePaneData, "registry">>,
  mode: "edit" | "use" = "edit",
): string {
  const source = pane.source;
  switch (source.kind) {
    case "card": {
      const viewer = data.viewers.find((item) => item.id === source.cardId);
      const titled = viewer?.data.title?.trim();
      if (titled) return titled;
      const feed = data.viewerEdges.find(
        (edge) => edge.target === source.cardId,
      );
      const portName = feed?.data?.sourcePortName;
      const node = feed
        ? data.nodes.find((item) => item.id === feed.source)
        : undefined;
      const port = node?.data.spec.outputs.find(
        (item) => item.name === portName,
      );
      if (port?.title?.trim()) return port.title;
      if (mode === "use") return "Data";
      if (node) return node.data.spec.title;
      return "Card";
    }
    case "output": {
      const node = data.nodes.find((item) => item.id === source.nodeId);
      const port = node?.data.spec.outputs.find(
        (item) => item.name === source.port,
      );
      const portTitle = port?.title?.trim() || source.port;
      if (mode === "use") return port?.title?.trim() || "Data";
      return node ? `${node.data.spec.title} · ${portTitle}` : portTitle;
    }
    case "artifact":
      return source.title?.trim() || (mode === "use" ? "Data" : "Artifact");
    case "node": {
      const node = data.nodes.find((item) => item.id === source.nodeId);
      return node?.data.spec.title ?? "Step";
    }
    case "decision-queue":
      return "Decisions";
    case "live-tool":
      return liveToolTitle(
        { ...data, registry: data.registry ?? null },
        source,
      );
    case "review-slot":
      return source.role === "output" ? "Output" : "Source";
    case "flow":
      return FLOW_TITLE;
    case "chooser":
      return CHOOSER_TITLE;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

const CHOOSER_TITLE = "Open in pane";
const FLOW_TITLE = "Data flow";
/** How far the related-artifacts walk goes; the lineage service's own default. */
const RELATED_MAX_HOPS = 8;
const NO_RELATED: readonly RelatedLineageArtifact[] = [];

/** What a pane shows, as one string, so a boundary can tell a new source from a re-render. */
function paneSourceKey(source: PaneSource): string {
  switch (source.kind) {
    case "output":
      return `output:${source.nodeId}:${source.port}:${source.historyId ?? ""}`;
    case "card":
      return `card:${source.cardId}`;
    case "artifact":
      return `artifact:${source.ref.artifact_id}`;
    case "node":
    case "decision-queue":
      return `${source.kind}:${source.nodeId}`;
    case "live-tool":
      return liveToolSourceKey(source);
    case "review-slot":
      return `review-slot:${source.role}`;
    case "flow":
      return "flow";
    case "chooser":
      return `chooser:${source.originPaneId ?? ""}`;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

function PaneNotice({ children }: { readonly children: React.ReactNode }) {
  return (
    <p data-pane-notice="" {...stylex.props(s.notice)}>
      {children}
    </p>
  );
}

function Presented({
  workspaceId,
  artifact,
  previewKind,
  title,
  mode,
  interaction,
  canEdit,
  active,
  mapEditOverlay,
  liveTools,
  editing = false,
  onEditingChange,
  onSaveArtifact,
  editScope,
  onReplaceArtifact,
  visibleColumns,
  onVisibleColumnsChange,
}: {
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly previewKind: ArtifactPreviewKind | null;
  readonly title: string;
  readonly mode?: string | null;
  readonly interaction?: ArtifactViewerInteractionContext;
  readonly canEdit: boolean;
  readonly active: boolean;
  readonly mapEditOverlay?: GeoMapEditOverlay;
  readonly liveTools?: PaneLiveToolHost;
  readonly editing?: boolean;
  readonly onEditingChange?: (editing: boolean) => void;
  readonly onSaveArtifact?: (nextRef: ArtifactRef) => void;
  readonly editScope?: ArtifactPaneEditScope;
  readonly onReplaceArtifact?: (
    nextRef: ArtifactRef,
    expectedArtifactId: string,
  ) => ReplaceArtifactResult;
  readonly visibleColumns?: readonly string[] | null;
  readonly onVisibleColumnsChange?: (columns: readonly string[] | null) => void;
}) {
  const entry = defaultPresentationRegistry.resolve({ artifact, previewKind });
  const Renderer = entry.PaneRenderer;
  const Chrome =
    previewKind === "table" || artifact.artifact_type === "table.data"
      ? UseTableChrome
      : React.Fragment;
  const presentationRunsLiveTools =
    isTiffPreview(previewKind) || liveTools === undefined;
  return (
    <>
      <Chrome>
        <Renderer
          workspaceId={workspaceId}
          artifact={artifact}
          previewKind={previewKind ?? "file"}
          title={title}
          mode={mode}
          interaction={interaction}
          canEdit={canEdit}
          editing={editing}
          active={active}
          mapEditOverlay={mapEditOverlay}
          liveTools={liveTools}
          onEditingChange={onEditingChange}
          onSaveArtifact={onSaveArtifact}
          editScope={editScope}
          onReplaceArtifact={onReplaceArtifact}
          visibleColumns={visibleColumns}
          onVisibleColumnsChange={onVisibleColumnsChange}
        />
      </Chrome>
      {/* A TIFF decides for itself what a call's output means. Every other
          presentation gets the one thing that is always true of an output: it can
          be opened in a pane beside this one. */}
      {presentationRunsLiveTools ? null : (
        <DefaultPaneLiveTools
          artifact={artifact}
          workspaceId={workspaceId}
          liveTools={liveTools}
        />
      )}
    </>
  );
}

/** Kinds whose own presentation runs live tools, so the pane adds no second menu. */
function isTiffPreview(previewKind: ArtifactPreviewKind | null): boolean {
  return previewKind === "tiff" || previewKind === "tiff-text";
}

/**
 * The fallback every other artifact pane offers: run a Graph step that takes one
 * artifact of this type, and open whatever it answers with in a pane beside.
 *
 * It publishes only chrome, and the runner menu hides itself while no step
 * matches, so a pane whose Graph has nothing to run looks as it did before.
 */
function DefaultPaneLiveTools({
  artifact,
  workspaceId,
  liveTools,
}: {
  readonly artifact: ArtifactRef;
  readonly workspaceId: string;
  readonly liveTools: PaneLiveToolHost;
}) {
  const selection = React.useMemo<PaneSelection>(
    () => ({ kind: "artifact-value", ref: artifact }),
    [artifact],
  );
  const liveTool = useLiveNodeTool({
    workspaceId,
    projectId: liveTools.projectId,
    graphId: liveTools.graphId,
    selection,
    nodes: liveTools.nodes,
    edges: liveTools.edges,
    registry: liveTools.registry,
    canStartRun: liveTools.canStartRun,
    scopeKey: artifact.artifact_id,
  });
  const { result, dismiss } = liveTool;
  const preview = React.useMemo<PaneToolResultPreview | null>(() => {
    const primaryRef = result?.primaryRef;
    if (!result || !primaryRef) return null;
    return {
      summary: `${result.tool.title} finished`,
      actions: [
        {
          id: "open-beside",
          label: "Open beside",
          primary: true,
          onSelect: () => {
            liveTools.onOpenArtifactBeside(primaryRef, result.tool.title);
            dismiss();
          },
        },
      ],
      onDismiss: dismiss,
    };
  }, [dismiss, liveTools, result]);
  return (
    <PaneLiveToolDock
      liveTool={liveTool}
      canStartRun={liveTools.canStartRun}
      preview={preview}
    />
  );
}

/**
 * Door A from a `table.data@1` pane: jumps straight into an existing downstream
 * `table.apply_decisions@1` step, or offers a 1-click bridge to create & wire
 * one and open it in the decision queue.
 */
function TableReviewChrome({
  source,
  artifact,
}: {
  readonly source: PaneSource;
  readonly artifact: ArtifactRef;
}) {
  const data = useStagePaneData();
  const existingDecisionNodeId = React.useMemo(
    () =>
      findDecisionNodeForTableSource(source, {
        nodes: data.nodes,
        edges: data.edges,
        origins: data.origins,
        viewerEdges: data.viewerEdges,
      }),
    [data.edges, data.nodes, data.origins, data.viewerEdges, source],
  );
  const { onOpenDecisionQueue, onStartTableReview, canEdit } = data;
  const existingDecisionTitle = data.nodes.find(
    (node) => node.id === existingDecisionNodeId,
  )?.data.spec.title;
  const slots = React.useMemo<PaneChromeSlots | null>(() => {
    // The step's default title is also "Review decisions", so the button
    // alone reads as if it pointed at itself: the tooltip names where it goes.
    if (existingDecisionNodeId && onOpenDecisionQueue) {
      return {
        headerTools: (
          <Tooltip
            label={
              existingDecisionTitle
                ? `Opens "${existingDecisionTitle}", the review step reading this table`
                : "Opens the review step reading this table"
            }
          >
            <Button
              size="xs"
              variant="ghost"
              data-table-review-decisions=""
              onClick={() => onOpenDecisionQueue(existingDecisionNodeId)}
            >
              <ListChecks size={13} aria-hidden="true" />
              Review decisions
            </Button>
          </Tooltip>
        ),
      };
    }
    // Adding a review step changes the Graph, a building action, so it waits
    // in the pane's menu rather than beside the data.
    if (canEdit && onStartTableReview) {
      return {
        menuItems: [
          {
            id: "start-review",
            label: "Start reviewing rows…",
            icon: <ListChecks size={14} aria-hidden="true" />,
            description:
              "Adds a review step that reads this table and opens it",
            onSelect: () => onStartTableReview(source, artifact),
          },
        ],
      };
    }
    return null;
  }, [
    artifact,
    canEdit,
    existingDecisionNodeId,
    existingDecisionTitle,
    onOpenDecisionQueue,
    onStartTableReview,
    source,
  ]);
  usePaneChrome(slots);
  return null;
}

function CardBody({
  paneId,
  cardId,
  active,
  mapEditOverlay,
  liveTools,
  visibleColumns,
}: {
  readonly paneId: string;
  cardId: string;
  active: boolean;
  readonly mapEditOverlay?: GeoMapEditOverlay;
  readonly liveTools?: PaneLiveToolHost;
  readonly visibleColumns?: readonly string[] | null;
}) {
  const data = useStagePaneData();
  const useMode = useStageMode() === "use";
  const { onSetPaneColumns, onReplaceCardArtifact } = data;
  const onVisibleColumnsChange = React.useMemo(
    () =>
      onSetPaneColumns
        ? (columns: readonly string[] | null) =>
            onSetPaneColumns(paneId, columns)
        : undefined,
    [onSetPaneColumns, paneId],
  );
  const canvasKey = `${data.workspaceId}\0${data.projectId ?? ""}\0${data.graphId ?? ""}`;
  const editScope = React.useMemo<ArtifactPaneEditScope>(
    () => ({
      workspaceId: data.workspaceId,
      projectId: data.projectId,
      graphId: data.graphId,
      cardId,
    }),
    [cardId, data.graphId, data.projectId, data.workspaceId],
  );
  const onReplaceArtifact = React.useMemo(
    () =>
      onReplaceCardArtifact
        ? (ref: ArtifactRef, expectedArtifactId: string) =>
            onReplaceCardArtifact(cardId, ref, {
              expectedArtifactId,
              expectedCanvasKey: canvasKey,
            })
        : undefined,
    [canvasKey, cardId, onReplaceCardArtifact],
  );
  const viewer = data.viewers.find((item) => item.id === cardId);
  const source = React.useMemo<PaneSource>(
    () => ({ kind: "card", cardId }),
    [cardId],
  );
  if (!viewer)
    return useMode ? (
      <StageUnavailable />
    ) : (
      <PaneNotice>This card is no longer on the canvas.</PaneNotice>
    );
  // A card that follows a step's output keeps no ref of its own; like the
  // canvas, the pane reads the value the producer's run answers with.
  const value = artifactCardConnectionValue(
    viewer,
    data.viewerEdges,
    data.nodes,
  );
  const refs = cardArtifactRefs(value);
  const artifact = refs[0] ?? null;
  if (!artifact)
    return useMode ? (
      <StageUnavailable />
    ) : (
      <PaneNotice>
        Data is temporarily unavailable. Choose a different source or reconnect
        this card.
      </PaneNotice>
    );
  const previewKind = previewKindOfType(
    { id: artifact.artifact_type, schema_version: artifact.schema_version },
    data.artifactTypes,
  );
  const interaction = data.selectionInteractionFor?.(
    source,
    paneId,
    artifact.artifact_id,
  );
  const isTable =
    artifact.artifact_type === "table.data" && previewKind === "table";
  const title = viewer.data.title?.trim() || "Card";
  // A card that follows a step reads that step's result: it goes out of date
  // with it, and refreshes with it.
  const producerId = data.viewerEdges.find(
    (edge) => edge.target === cardId,
  )?.source;
  const producer = producerId
    ? data.nodes.find((node) => node.id === producerId)
    : undefined;
  const ownsArtifact =
    producerId === undefined &&
    value !== null &&
    value !== undefined &&
    !("item_refs" in value);
  return (
    <>
      {!useMode && producer ? (
        <NodeRunChrome nodeId={producer.id} name={title} />
      ) : null}
      {!useMode && isTable ? (
        <TableReviewChrome source={source} artifact={artifact} />
      ) : null}
      <Presented
        workspaceId={data.workspaceId}
        artifact={artifact}
        previewKind={previewKind}
        title={title}
        mode={viewer.data.mode}
        interaction={interaction}
        canEdit={data.canEdit}
        active={active}
        mapEditOverlay={mapEditOverlay}
        liveTools={liveTools}
        editScope={useMode ? undefined : editScope}
        onReplaceArtifact={
          data.canEdit && ownsArtifact ? onReplaceArtifact : undefined
        }
        visibleColumns={visibleColumns}
        onVisibleColumnsChange={onVisibleColumnsChange}
      />
    </>
  );
}

function ArtifactBody({
  paneId,
  artifact,
  title,
  mode,
  active,
  mapEditOverlay,
  liveTools,
  visibleColumns,
}: {
  readonly paneId: string;
  readonly artifact: ArtifactRef;
  readonly title?: string;
  readonly mode?: string | null;
  readonly active: boolean;
  readonly mapEditOverlay?: GeoMapEditOverlay;
  readonly liveTools?: PaneLiveToolHost;
  readonly visibleColumns?: readonly string[] | null;
}) {
  const data = useStagePaneData();
  const { onSetPaneColumns } = data;
  const onVisibleColumnsChange = React.useMemo(
    () =>
      onSetPaneColumns
        ? (columns: readonly string[] | null) =>
            onSetPaneColumns(paneId, columns)
        : undefined,
    [onSetPaneColumns, paneId],
  );
  const previewKind = previewKindOfType(
    { id: artifact.artifact_type, schema_version: artifact.schema_version },
    data.artifactTypes,
  );
  // A pane can hold an editor, so it owns the two things the card's host owns
  // there: whether it is being edited, and what the pane shows once a save has
  // written a new artifact over the one it was opened on.
  const [editing, setEditing] = React.useState(false);
  const source = React.useMemo<PaneSource>(
    () => ({ kind: "artifact", ref: artifact }),
    [artifact],
  );
  const interaction = data.selectionInteractionFor?.(
    source,
    paneId,
    artifact.artifact_id,
  );
  const canAdopt = data.canEdit && data.onAdoptPaneArtifact !== undefined;
  const onSaveArtifact =
    canAdopt && data.onAdoptPaneArtifact
      ? (nextRef: ArtifactRef) => {
          setEditing(false);
          data.onAdoptPaneArtifact?.(paneId, nextRef, title);
        }
      : undefined;
  return (
    <Presented
      workspaceId={data.workspaceId}
      artifact={artifact}
      previewKind={previewKind}
      title={title?.trim() || "Artifact"}
      mode={mode}
      interaction={interaction}
      canEdit={data.canEdit}
      active={active}
      mapEditOverlay={mapEditOverlay}
      liveTools={liveTools}
      editing={canAdopt && editing}
      onEditingChange={canAdopt ? setEditing : undefined}
      onSaveArtifact={onSaveArtifact}
      visibleColumns={visibleColumns}
      onVisibleColumnsChange={onVisibleColumnsChange}
    />
  );
}

function runProgress(
  data: StagePaneData,
  nodeId: string,
): PaneRunProgress | null {
  const surface = data.surfaces[nodeId];
  if (surface?.kind === "operator" && surface.progress) {
    return {
      current: surface.progress.current,
      total: surface.progress.total,
      latestMessage: surface.progress.latestMessage,
    };
  }
  return data.progressFor?.(nodeId) ?? null;
}

/**
 * A result pane's run chrome: the live state and Stop in the header, an
 * `Out of date` mark saying why, Retry after a failure, and the pane's local
 * refresh (`Refresh Map`) in its `⋯` menu, apart from the Graph's Update.
 */
function OutputChrome({
  name,
  runState,
  progress,
  canStartRun,
  canCancelRun,
  onRun,
  onCancel,
  failure,
  staleReason,
}: {
  readonly name: string;
  readonly runState: PaneRunState;
  readonly progress: PaneRunProgress | null;
  readonly canStartRun: boolean;
  readonly canCancelRun: boolean;
  readonly onRun?: () => void;
  readonly onCancel?: () => void;
  readonly failure: string | null;
  readonly staleReason: string | null;
}) {
  const refreshable = runState === "stale";
  const slots = React.useMemo<PaneChromeSlots>(
    () => ({
      headerTools:
        runState === "fresh" || runState === "idle" ? undefined : (
          <PaneRunStatusControl
            state={runState}
            progress={progress}
            canStartRun={canStartRun}
            canCancelRun={canCancelRun}
            onRunNode={onRun}
            onCancelRun={onCancel}
            staleReason={staleReason}
            runInMenu
          />
        ),
      subHeader: failure ? (
        <span data-pane-failure="" {...stylex.props(s.failure)}>
          {failure}
        </span>
      ) : undefined,
      menuItems:
        refreshable && onRun
          ? [
              {
                id: "refresh-result",
                label: t("run.pane.refresh", { name }),
                icon: <RefreshCw size={14} aria-hidden="true" />,
                description: t("run.pane.refreshHint"),
                disabled: !canStartRun,
                onSelect: onRun,
              },
            ]
          : undefined,
    }),
    [
      canCancelRun,
      canStartRun,
      failure,
      name,
      onCancel,
      onRun,
      progress,
      refreshable,
      runState,
      staleReason,
    ],
  );
  usePaneChrome(slots);
  return null;
}

/** The run chrome of the step whose result a pane draws. */
function NodeRunChrome({
  nodeId,
  name,
}: {
  readonly nodeId: string;
  readonly name: string;
}) {
  const data = useStagePaneData();
  const instance = data.instanceStates[nodeId];
  const node = data.nodes.find((item) => item.id === nodeId);
  const runState = paneRunState(instance, node?.data.execution.status);
  const failure = failureSentence(instance, node?.data.spec.title ?? "Step");
  const surface = data.surfaces[nodeId];
  const operator = surface?.kind === "operator" ? surface : null;
  const canCancel = operator
    ? Boolean(operator.canCancel)
    : runState === "running" || runState === "queued";
  const { canStartRun, onRunNode, onCancelRun } = data;
  const onRun = React.useMemo(
    () => (canStartRun ? () => onRunNode(nodeId) : undefined),
    [canStartRun, nodeId, onRunNode],
  );
  const operatorCancel = operator?.onCancelRun;
  const onCancel = React.useMemo(
    () => operatorCancel ?? (() => onCancelRun(nodeId)),
    [nodeId, onCancelRun, operatorCancel],
  );
  return (
    <OutputChrome
      name={name}
      runState={runState}
      progress={runProgress(data, nodeId)}
      canStartRun={canStartRun}
      canCancelRun={canCancel}
      onRun={onRun}
      onCancel={onCancel}
      failure={failure}
      staleReason={
        runState === "stale" ? (data.staleReasonFor?.(nodeId) ?? null) : null
      }
    />
  );
}

function storedArtifact(stored: StoredOutput | undefined): ArtifactRef | null {
  if (!stored) return null;
  if (stored.single) return stored.single;
  return outputItems(stored.value)[0] ?? null;
}

function OutputBody({
  paneId,
  nodeId,
  port,
  historyId,
  active,
  mapEditOverlay,
  liveTools,
  visibleColumns,
}: {
  readonly paneId: string;
  readonly nodeId: string;
  readonly port: string;
  readonly historyId?: string | null;
  readonly active: boolean;
  readonly mapEditOverlay?: GeoMapEditOverlay;
  readonly liveTools?: PaneLiveToolHost;
  readonly visibleColumns?: readonly string[] | null;
}) {
  const data = useStagePaneData();
  const useMode = useStageMode() === "use";
  const { onSetPaneColumns } = data;
  const onVisibleColumnsChange = React.useMemo(
    () =>
      onSetPaneColumns
        ? (columns: readonly string[] | null) =>
            onSetPaneColumns(paneId, columns)
        : undefined,
    [onSetPaneColumns, paneId],
  );
  const instance = data.instanceStates[nodeId];
  const key = stageOutputKey(nodeId, port, historyId);
  const hasOverride = data.outputOverride
    ? Object.prototype.hasOwnProperty.call(data.outputOverride, key)
    : false;
  const fetched = useInstanceOutputs({
    workspaceId: data.workspaceId,
    projectId: hasOverride ? null : data.projectId,
    graphId: data.graphId,
    nodeId,
    resultFingerprint: hasOverride
      ? null
      : (instance?.last_result_fingerprint ?? null),
    refreshToken: data.refreshToken,
  });
  const history = useOutputHistory({
    workspaceId: data.workspaceId,
    projectId: historyId && !hasOverride ? data.projectId : null,
    graphId: data.graphId,
    nodeId: historyId && !hasOverride ? nodeId : null,
    fingerprint: instance?.last_result_fingerprint ?? null,
  });
  const node = data.nodes.find((item) => item.id === nodeId);
  const failure = failureSentence(instance, node?.data.spec.title ?? "Step");

  let artifact: ArtifactRef | null = null;
  let loading = false;
  if (hasOverride) {
    artifact = data.outputOverride?.[key] ?? null;
  } else if (historyId) {
    loading = Boolean(history.isLoading);
    const entry = history.data?.entries.find((item) => item.id === historyId);
    const value = entry?.outputs?.[port];
    artifact = value ? (outputItems(value)[0] ?? null) : null;
  } else {
    loading = fetched.loading;
    artifact = storedArtifact(
      fetched.outputs.find((item) => item.port === port),
    );
  }
  const portTitle =
    node?.data.spec.outputs.find((item) => item.name === port)?.title?.trim() ||
    port;
  const source = React.useMemo<PaneSource>(
    () => ({ kind: "output", nodeId, port, historyId }),
    [historyId, nodeId, port],
  );
  const previewKind = artifact
    ? previewKindOfType(
        {
          id: artifact.artifact_type,
          schema_version: artifact.schema_version,
        },
        data.artifactTypes,
      )
    : null;
  const interaction = data.selectionInteractionFor?.(
    source,
    paneId,
    artifact?.artifact_id ?? null,
  );
  const isTable =
    artifact !== null &&
    artifact.artifact_type === "table.data" &&
    previewKind === "table" &&
    !historyId;

  return (
    <>
      {useMode ? null : <NodeRunChrome nodeId={nodeId} name={portTitle} />}
      {!useMode && isTable && artifact ? (
        <TableReviewChrome source={source} artifact={artifact} />
      ) : null}
      {artifact ? (
        <Presented
          workspaceId={data.workspaceId}
          artifact={artifact}
          previewKind={previewKind}
          title={portTitle}
          interaction={interaction}
          active={active}
          canEdit={data.canEdit}
          mapEditOverlay={mapEditOverlay}
          liveTools={liveTools}
          visibleColumns={visibleColumns}
          onVisibleColumnsChange={onVisibleColumnsChange}
        />
      ) : useMode && !loading ? (
        <StageUnavailable />
      ) : (
        <PaneNotice>
          {failure ??
            (loading ? "Loading…" : "This step has not made this output yet.")}
        </PaneNotice>
      )}
    </>
  );
}

function inputSourcesFor(
  nodeId: string,
  data: StagePaneData,
): Record<string, NodeConfigInputSource> {
  const sources: Record<string, NodeConfigInputSource> = {};
  for (const edge of data.edges) {
    if (edge.target !== nodeId || sources[edge.targetPort]) continue;
    const from = data.nodes.find((item) => item.id === edge.source);
    sources[edge.targetPort] = {
      kind: "step",
      title: from?.data.spec.title ?? "Step",
    };
  }
  for (const origin of data.origins) {
    if (origin.to_node !== nodeId || sources[origin.to_port]) continue;
    const cardId = origin.source_card_ids?.find(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    const card = cardId
      ? data.viewers.find((item) => item.id === cardId)
      : undefined;
    sources[origin.to_port] = {
      kind: card ? "card" : "origin",
      title: card?.data.title?.trim() || "Library file",
    };
  }
  return sources;
}

function firstOriginRef(origin: SavedGraphOrigin): ArtifactRef | null {
  const value = origin.value;
  return "item_refs" in value ? (value.item_refs[0] ?? null) : value;
}

function NodeBody({ paneId, nodeId }: { paneId: string; nodeId: string }) {
  const data = useStagePaneData();
  const node = data.nodes.find((item) => item.id === nodeId);
  const instance = data.instanceStates[nodeId];
  const stored = useInstanceOutputs({
    workspaceId: data.workspaceId,
    projectId: data.projectId,
    graphId: data.graphId,
    nodeId,
    resultFingerprint: instance?.last_result_fingerprint ?? null,
    refreshToken: data.refreshToken,
  });
  const portTableSources = React.useMemo(() => {
    if (
      !node ||
      portsReferencedBySchema(node.data.spec.config_schema).length === 0
    ) {
      return undefined;
    }
    const fingerprintsByNodeId: Record<string, string | null> = {};
    for (const [id, state] of Object.entries(data.instanceStates)) {
      fingerprintsByNodeId[id] = state.last_result_fingerprint ?? null;
    }
    const cardTitlesById: Record<string, string | undefined> = {};
    for (const card of data.viewers) {
      const cardTitle = card.data.title?.trim();
      if (cardTitle) cardTitlesById[card.id] = cardTitle;
    }
    return resolvePortTableSources({
      nodeId,
      spec: node.data.spec,
      nodes: data.nodes.map((item) => ({
        id: item.id,
        title: item.data.spec.title,
        outputs: item.data.spec.outputs,
      })),
      edges: data.edges.map((edge) => ({
        source: edge.source,
        sourcePort: edge.sourcePort,
        target: edge.target,
        targetPort: edge.targetPort,
        enabled: edge.data?.enabled !== false,
      })),
      origins: data.origins,
      fingerprintsByNodeId,
      cardTitlesById,
    });
  }, [
    data.edges,
    data.instanceStates,
    data.nodes,
    data.origins,
    data.viewers,
    node,
    nodeId,
  ]);
  const tableColumnScope = React.useMemo<TableColumnFetchScope>(
    () => ({
      workspaceId: data.workspaceId,
      projectId: data.projectId,
      graphId: data.graphId,
      refreshToken: data.refreshToken,
    }),
    [data.graphId, data.projectId, data.refreshToken, data.workspaceId],
  );
  const isDecisionNode =
    node?.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID;
  const decisionsOrigin = isDecisionNode
    ? data.origins.find(
        (origin) =>
          origin.to_node === nodeId &&
          origin.to_port === DECISION_DECISIONS_PORT &&
          (origin.source_card_ids?.filter(Boolean).length ?? 0) === 0,
      )
    : undefined;
  const decisionsArtifactId = decisionsOrigin
    ? (firstOriginRef(decisionsOrigin)?.artifact_id ?? null)
    : null;
  const decisionsSchema = useSWR(
    decisionsArtifactId
      ? ([
          "decision-origin-schema",
          data.workspaceId,
          decisionsArtifactId,
        ] as const)
      : null,
    ([, workspaceId, artifactId]) =>
      getArtifactTableSchema(workspaceId, artifactId),
    { revalidateOnFocus: false },
  );
  if (!node) {
    return <PaneNotice>This step is no longer on the canvas.</PaneNotice>;
  }
  const surface = data.surfaces[nodeId];
  const operator = surface?.kind === "operator" ? surface : null;
  const runState = paneRunState(instance, node.data.execution.status);
  const outputStates: Record<string, NodeConfigOutputState> = {};
  for (const port of node.data.spec.outputs) {
    const found = stored.outputs.find((item) => item.port === port.name);
    outputStates[port.name] = {
      available: Boolean(found && found.count > 0),
      summary: found
        ? found.isList
          ? `${found.count} items`
          : (port.title ?? port.name)
        : null,
    };
  }
  const canCancel = operator
    ? Boolean(operator.canCancel)
    : runState === "running" || runState === "queued";
  return (
    <NodeConfigPane
      spec={node.data.spec}
      title={node.data.spec.title}
      registry={data.registry}
      config={node.data.config}
      canEdit={data.canEdit}
      onConfigChange={(field, value) =>
        data.onConfigChange(nodeId, field, value)
      }
      onConfigPatch={
        data.onConfigPatch
          ? (patch) => data.onConfigPatch?.(nodeId, patch)
          : undefined
      }
      portTableSources={portTableSources}
      tableColumnScope={tableColumnScope}
      connectedConfigPorts={operator?.connectedInputPorts}
      inputSources={inputSourcesFor(nodeId, data)}
      onOpenInputBeside={(portName) => {
        const edge = data.edges.find(
          (item) => item.target === nodeId && item.targetPort === portName,
        );
        if (edge) {
          data.onSplitBeside(paneId, {
            kind: "output",
            nodeId: edge.source,
            port: edge.sourcePort,
          });
          return;
        }
        const origin = data.origins.find(
          (item) => item.to_node === nodeId && item.to_port === portName,
        );
        const cardId = origin?.source_card_ids?.find(
          (id): id is string => typeof id === "string" && id.length > 0,
        );
        if (cardId) {
          data.onSplitBeside(paneId, { kind: "card", cardId });
          return;
        }
        const ref = origin ? firstOriginRef(origin) : null;
        if (ref) {
          data.onSplitBeside(paneId, {
            kind: "artifact",
            ref,
            title: "Library file",
          });
        }
      }}
      servicePortPrompts={operator?.servicePortPrompts}
      onOpenDecisionQueue={
        isDecisionNode && data.onOpenDecisionQueue
          ? () => data.onOpenDecisionQueue?.(nodeId)
          : undefined
      }
      decisionsSavedCount={
        isDecisionNode ? (decisionsSchema.data?.total_rows ?? null) : null
      }
      onPickServiceEngine={
        data.onPickServiceEngine
          ? (portName) => data.onPickServiceEngine?.(nodeId, portName)
          : undefined
      }
      vaultCredentials={operator?.secretInputs}
      outputStates={outputStates}
      onOpenOutputBeside={(portName) =>
        data.onSplitBeside(paneId, {
          kind: "output",
          nodeId,
          port: portName,
        })
      }
      runState={runState}
      progress={runProgress(data, nodeId)}
      canStartRun={data.canStartRun}
      canCancelRun={canCancel}
      onRunNode={data.canStartRun ? () => data.onRunNode(nodeId) : undefined}
      onCancelRun={operator?.onCancelRun ?? (() => data.onCancelRun(nodeId))}
      failureMessage={failureSentence(instance, node.data.spec.title)}
      onShowOnCanvas={() => data.onShowOnCanvas(nodeId)}
    />
  );
}

function PaneBody({
  pane,
  title,
  active,
  mapEditOverlay,
  liveTools,
  liveToolPane,
}: {
  readonly pane: StagePane;
  readonly title: string;
  readonly active: boolean;
  readonly mapEditOverlay?: GeoMapEditOverlay;
  readonly liveTools?: PaneLiveToolHost;
  readonly liveToolPane?: LiveToolPaneModel | null;
}) {
  // A followed View session's pane data, when this pane is part of it.
  const sessionPane = useViewSessionPane();
  const source = pane.source;
  switch (source.kind) {
    case "card":
      return (
        <CardBody
          paneId={pane.id}
          cardId={source.cardId}
          active={active}
          mapEditOverlay={mapEditOverlay}
          liveTools={liveTools}
          visibleColumns={pane.visibleColumns}
        />
      );
    case "output":
      return (
        <OutputBody
          paneId={pane.id}
          nodeId={source.nodeId}
          port={source.port}
          historyId={source.historyId}
          active={active}
          mapEditOverlay={mapEditOverlay}
          liveTools={liveTools}
          visibleColumns={pane.visibleColumns}
        />
      );
    case "artifact":
      return (
        <ArtifactBody
          key={source.ref.artifact_id}
          paneId={pane.id}
          artifact={source.ref}
          title={source.title}
          mode={pane.mode}
          active={active}
          mapEditOverlay={mapEditOverlay}
          liveTools={liveTools}
          visibleColumns={pane.visibleColumns}
        />
      );
    case "node":
      return <NodeBody paneId={pane.id} nodeId={source.nodeId} />;
    case "decision-queue":
      return (
        <PaneNotice>This pane follows the open decision queue.</PaneNotice>
      );
    case "live-tool": {
      // A followed session's shared candidates win, and are read-only: the
      // live tool is never invoked from following.
      const shared = sessionPane?.candidates
        ? sharedLiveToolModel({
            toolNodeId: source.nodeId ?? null,
            targetKey: liveToolSourceKey(source),
            toolTitle: title,
            candidates: sessionPane.candidates,
            labels: {
              pending: t("project.presence.pending"),
              failed: t("project.presence.failed"),
              noResults: t("project.presence.noresults"),
              candidates: t("project.presence.candidates"),
            },
          })
        : null;
      if (shared) return <LiveToolCandidatesPane model={shared} />;
      return liveToolPane &&
        (liveToolPane.targetKey
          ? liveToolPane.targetKey === liveToolSourceKey(source)
          : source.graphId == null &&
            liveToolPane.toolNodeId === source.nodeId) ? (
        <LiveToolCandidatesPane model={liveToolPane} />
      ) : (
        <PaneNotice>
          {`${title} searches for the record in hand. Open Review decisions beside this pane to follow its records.`}
        </PaneNotice>
      );
    }
    case "review-slot":
    case "flow":
    case "chooser":
      return null;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

/**
 * One Stage pane: the source picker as its title, the split and close
 * controls, and the card, output, artifact, step, review slot or decision
 * queue that source names.
 */
export const StagePaneHost = React.memo(function StagePaneHost({
  pane,
  meta: renderMeta,
  options,
  openSources,
  mapEditOverlay,
  liveToolPane,
  onSplit,
  onClosePane,
  onToggleMaximize,
  onSetSource,
  renderReviewSlot,
  renderDecisionQueueSlot,
}: StagePaneHostProps) {
  // Read without the throwing hook: Review's and the queue's panes are drawn
  // before the provider is needed, and stand alone in a test. State only — the
  // flow context is read by the flow tile's slot alone.
  const state = React.useContext(StagePaneStateContext);
  const useMode = useStageMode() === "use";
  if (
    useMode &&
    (!canDisplayInUse(pane.source) ||
      (pane.source.kind === "decision-queue" && !renderDecisionQueueSlot) ||
      (pane.source.kind === "review-slot" && !renderReviewSlot))
  )
    return <StageUnavailable />;
  const meta = useMode
    ? {
        ...renderMeta,
        onHeaderDragStart: undefined,
        canSplit: false,
        canClose: false,
        isMaximized: false,
      }
    : renderMeta;
  // A split asks what to open beside this pane rather than guessing.
  const split = (axis: SplitAxis) =>
    onSplit(pane.id, axis, {
      kind: "chooser",
      originPaneId: pane.id,
      originArtifactId: state
        ? resolveStagePaneArtifactId(pane.source, state)
        : null,
    });
  // A chooser is already the question a split asks; splitting it again would
  // stack two questions. At the pane ceiling, Split stays visible but disabled
  // with a tooltip saying why, instead of vanishing silently.
  const isChooser = pane.source.kind === "chooser";
  const splitDisabled = !meta.canSplit;
  const splitDisabledReason = splitDisabled
    ? t("stage.splitLimit", { max: MAX_STAGE_PANES })
    : undefined;
  const windowControls: PaneWindowControlActions = useMode
    ? {}
    : {
        maximized: meta.isMaximized,
        onSplitRight: isChooser ? undefined : () => split("row"),
        onSplitDown: isChooser ? undefined : () => split("col"),
        splitDisabled,
        splitDisabledReason,
        // A lone pane already fills the Stage, so maximizing it would change
        // nothing; the control is only offered once there is a pane to collapse.
        onToggleMaximize:
          meta.paneCount > 1 ? () => onToggleMaximize(pane.id) : undefined,
        onClose: () => onClosePane(pane.id),
      };
  if (pane.source.kind === "review-slot") {
    const slotTitle = pane.source.role === "output" ? "Output" : "Source";
    return (
      <>
        {renderReviewSlot?.(pane, meta, paneWindowControls(windowControls)) ?? (
          <PaneShell
            ariaLabel={slotTitle}
            headerLeading={<span {...stylex.props(s.title)}>{slotTitle}</span>}
            active={meta.isActive && meta.paneCount > 1}
            onHeaderDragStart={meta.onHeaderDragStart}
            {...windowControls}
          >
            <PaneNotice>This pane follows the open review.</PaneNotice>
          </PaneShell>
        )}
      </>
    );
  }
  // The queue, like Review's panes, owns its `PaneShell` and needs no Graph
  // data, so it is drawn before the provider is read and stands alone in a test.
  if (pane.source.kind === "decision-queue" && renderDecisionQueueSlot) {
    return <>{renderDecisionQueueSlot(pane, meta, windowControls)}</>;
  }
  if (pane.source.kind === "flow") {
    return (
      <StageFlowPaneSlot
        pane={pane}
        meta={meta}
        options={options}
        windowControls={windowControls}
        onSetSource={onSetSource}
      />
    );
  }
  if (pane.source.kind === "chooser") {
    return (
      <StageChooserPaneHost
        pane={pane}
        source={pane.source}
        meta={meta}
        options={options}
        openSources={openSources}
        windowControls={windowControls}
        onSetSource={onSetSource}
        onClose={() => onClosePane(pane.id)}
      />
    );
  }
  return (
    <StageDataPaneHost
      pane={pane}
      meta={meta}
      options={options}
      mapEditOverlay={mapEditOverlay}
      liveToolPane={liveToolPane}
      windowControls={windowControls}
      onSetSource={onSetSource}
    />
  );
});

/**
 * The `Data flow` tile's slot: the only reader of the flow context, so hover
 * and selection churn in the flow pane rerenders no other pane.
 */
function StageFlowPaneSlot({
  pane,
  meta,
  options,
  windowControls,
  onSetSource,
}: {
  readonly pane: StagePane;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly windowControls: PaneWindowControlActions;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
}) {
  const state = React.useContext(StagePaneStateContext);
  const actions = React.useContext(StagePaneActionsContext);
  const flow = React.useContext(StageFlowContext);
  const graph = React.useMemo<StageFlowGraphData | null>(
    () =>
      state
        ? {
            nodes: state.nodes,
            edges: state.edges,
            origins: state.origins,
            viewers: state.viewers,
            viewerEdges: state.viewerEdges,
            instanceStates: state.instanceStates,
            artifactTypes: state.artifactTypes,
          }
        : null,
    [state],
  );
  if (!flow || !graph || !actions) {
    return (
      <PaneShell
        ariaLabel="Data flow"
        paneId={pane.id}
        markers={{ "stage-pane": "flow" }}
        active={meta.isActive && meta.paneCount > 1}
        onHeaderDragStart={meta.onHeaderDragStart}
        headerLeading={<span {...stylex.props(s.title)}>Data flow</span>}
        {...windowControls}
      >
        <PaneNotice>Open a graph to see its data flow.</PaneNotice>
      </PaneShell>
    );
  }
  return (
    <StageFlowPane
      pane={pane}
      meta={meta}
      options={options}
      graph={graph}
      flow={flow}
      windowControls={windowControls}
      onSplitBeside={actions.onSplitBeside}
      onSetSource={onSetSource}
    />
  );
}

/**
 * A chooser pane: what to open beside the pane it was split from. It reads
 * that pane live, asks the backend which Graph artifacts are related to what
 * it draws, offers the steps that can run on it, and turns into whatever is
 * picked — or into the artifact a tool run answers with.
 */
function StageChooserPaneHost({
  pane,
  source,
  meta,
  options,
  openSources,
  windowControls,
  onSetSource,
  onClose,
}: {
  readonly pane: StagePane;
  readonly source: Extract<PaneSource, { kind: "chooser" }>;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly openSources: readonly PaneSource[];
  readonly windowControls: Parameters<typeof paneWindowControls>[0];
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
  readonly onClose: () => void;
}) {
  const data = useStagePaneData();
  const { nodes, viewers, viewerEdges } = data;
  const originPane = source.originPaneId
    ? data.stagePanes?.[source.originPaneId]
    : undefined;
  const origin =
    originPane && originPane.source.kind !== "chooser" ? originPane : null;
  const originSource = origin?.source ?? null;
  const originTitle = origin ? stagePaneTitle(origin, data) : null;
  const originRef = originSource
    ? resolveStagePaneArtifactRef(
        originSource.kind === "decision-queue"
          ? { kind: "output", nodeId: originSource.nodeId, port: "resolved" }
          : originSource,
        { nodes, viewers, viewerEdges },
      )
    : null;
  // The live pane wins: it may have run again since Split was clicked. The id
  // taken at the click stands in only while that pane is still open.
  const originArtifactId =
    originRef?.artifact_id ??
    (origin ? (source.originArtifactId ?? null) : null);

  const artifactIdForOption = React.useCallback(
    (option: PaneSourceOption) =>
      resolveStagePaneArtifactId(option.source, {
        nodes,
        viewers,
        viewerEdges,
      }),
    [nodes, viewerEdges, viewers],
  );
  const candidateIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const option of options) {
      const id = artifactIdForOption(option);
      if (id !== null && id !== originArtifactId) ids.add(id);
    }
    return [...ids].sort().slice(0, MAX_GRAPH_ARTIFACT_IDS);
  }, [artifactIdForOption, options, originArtifactId]);
  const related = useSWR(
    originArtifactId && candidateIds.length > 0
      ? ([
          "stage-lineage-related",
          data.workspaceId,
          originArtifactId,
          candidateIds.join(","),
        ] as const)
      : null,
    ([, workspaceId, artifactId, candidates]) =>
      getRelatedArtifactLineage(workspaceId, {
        artifact_id: artifactId,
        candidate_artifact_ids: candidates.split(","),
        max_hops: RELATED_MAX_HOPS,
      }),
    { revalidateOnFocus: false },
  );

  const originRefKey = originRef
    ? `${originRef.artifact_id}\0${originRef.artifact_type}\0${originRef.schema_version}`
    : "";
  // One selection object per origin artifact: the card and output resolvers
  // build a fresh ref each render, and a new selection would re-match every
  // Graph step on every room tick.
  const [held, setHeld] = React.useState<{
    readonly key: string;
    readonly selection: PaneSelection | null;
  }>(() => ({
    key: originRefKey,
    selection: originRef ? { kind: "artifact-value", ref: originRef } : null,
  }));
  if (held.key !== originRefKey) {
    setHeld({
      key: originRefKey,
      selection: originRef ? { kind: "artifact-value", ref: originRef } : null,
    });
  }
  const selection = held.selection;
  const onResult = React.useCallback(
    (result: LiveToolResult) => {
      if (!result.primaryRef) return;
      onSetSource(pane.id, {
        kind: "artifact",
        ref: result.primaryRef,
        title: result.tool.title,
      });
    },
    [onSetSource, pane.id],
  );
  const liveTool = useLiveNodeTool({
    workspaceId: data.workspaceId,
    projectId: data.projectId,
    graphId: data.graphId,
    selection,
    nodes: data.nodes,
    edges: data.edges,
    registry: data.registry,
    canStartRun: data.canStartRun,
    scopeKey: `chooser:${pane.id}:${originRefKey}`,
    onResult,
  });
  const flowGraph = React.useMemo<SplitChooserFlowGraph>(
    () => ({
      nodes: data.nodes,
      edges: data.edges,
      origins: data.origins,
      viewers: data.viewers,
      viewerEdges: data.viewerEdges,
      instanceStates: data.instanceStates,
      artifactTypes: data.artifactTypes,
      stagePanes: data.stagePanes,
    }),
    [
      data.artifactTypes,
      data.edges,
      data.instanceStates,
      data.nodes,
      data.origins,
      data.stagePanes,
      data.viewerEdges,
      data.viewers,
    ],
  );
  const toolError =
    liveTool.error ??
    (liveTool.result && !liveTool.result.primaryRef
      ? `${liveTool.result.tool.title} finished without an output to open.`
      : null);

  return (
    <PaneShell
      ariaLabel={CHOOSER_TITLE}
      paneId={pane.id}
      markers={{ "stage-pane": "chooser" }}
      active={meta.isActive && meta.paneCount > 1}
      onHeaderDragStart={meta.onHeaderDragStart}
      headerLeading={<span {...stylex.props(s.title)}>{CHOOSER_TITLE}</span>}
      {...windowControls}
      onClose={onClose}
    >
      <ErrorBoundary boundary="pane" resetKeys={[pane.id, "chooser"]}>
        <SplitChooserPane
          originTitle={originTitle}
          originSource={originSource}
          originArtifactId={originArtifactId}
          options={options}
          openSources={openSources}
          artifactIdForOption={artifactIdForOption}
          relatedArtifacts={related.data?.related ?? NO_RELATED}
          relatedLoading={related.isLoading}
          matchingTools={liveTool.tools}
          canStartRun={data.canStartRun}
          runningTool={liveTool.runningTool}
          toolError={toolError}
          onSelectSource={(next) => onSetSource(pane.id, next)}
          onRunTool={(tool) => void liveTool.run(tool)}
          onCancelTool={liveTool.cancel}
          onCancel={onClose}
          flowGraph={flowGraph}
        />
      </ErrorBoundary>
    </PaneShell>
  );
}

function StageDataPaneHost({
  pane,
  meta,
  options,
  mapEditOverlay,
  liveToolPane,
  windowControls,
  onSetSource,
}: {
  readonly pane: StagePane;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly mapEditOverlay?: GeoMapEditOverlay;
  readonly liveToolPane?: LiveToolPaneModel | null;
  readonly windowControls: Parameters<typeof paneWindowControls>[0];
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
}) {
  const data = useStagePaneData();
  const mode = useStageMode();
  const useMode = mode === "use";
  const title = stagePaneTitle(pane, data, mode);
  const { onSplitBeside } = data;
  // Linking only means something once another pane is open to link to.
  const sync =
    !useMode && meta.paneCount > 1
      ? (data.paneSyncFor?.(pane.id, pane.source) ?? null)
      : null;
  // The Graph this pane may run a step of. It is one object per pane because the
  // pane, not the Graph, is what a result comes back to.
  const liveTools = React.useMemo<PaneLiveToolHost>(
    () => ({
      projectId: data.projectId,
      graphId: data.graphId,
      projectGraphs: data.projectGraphs,
      secretStatusesByGraph: data.secretStatusesByGraph,
      secretStatusesRevision: data.secretStatusesRevision,
      nodes: data.nodes,
      edges: data.edges,
      registry: data.registry,
      canStartRun: data.canStartRun,
      onOpenArtifactBeside: (ref, toolTitle) =>
        onSplitBeside(pane.id, {
          kind: "artifact",
          ref,
          title: toolTitle,
        }),
    }),
    [
      data.canStartRun,
      data.projectGraphs,
      data.secretStatusesByGraph,
      data.secretStatusesRevision,
      data.edges,
      data.graphId,
      data.nodes,
      data.projectId,
      data.registry,
      onSplitBeside,
      pane.id,
    ],
  );
  return (
    <PaneShell
      ariaLabel={title}
      paneId={pane.id}
      markers={{ "stage-pane": pane.source.kind }}
      active={meta.isActive && meta.paneCount > 1}
      onHeaderDragStart={meta.onHeaderDragStart}
      headerLeading={
        useMode ? (
          <span {...stylex.props(s.title)}>{title}</span>
        ) : (
          <PaneSourcePicker
            trigger={
              <Button variant="ghost" size="xs" aria-label={title}>
                <span {...stylex.props(s.title)}>{title}</span>
                <ChevronDown size={12} aria-hidden="true" />
              </Button>
            }
            options={options}
            currentSource={pane.source}
            onSelect={(source) => onSetSource(pane.id, source)}
          />
        )
      }
      headerActions={
        sync ? (
          <PaneSyncControl
            mode={sync.mode}
            onModeChange={sync.onModeChange}
            receiving={sync.receiving}
            driving={sync.driving}
            provenanceSummary={sync.provenanceSummary}
            onInspectFlow={sync.onInspectFlow}
          />
        ) : undefined
      }
      {...windowControls}
    >
      {/* The header and its window controls stay when the viewer throws, so
          the pane can still be closed or pointed at another source. */}
      <ErrorBoundary
        boundary="pane"
        resetKeys={[pane.id, paneSourceKey(pane.source), pane.mode, useMode]}
        fallback={
          useMode
            ? ({ reset }) => <StageUnavailable reset={reset} />
            : undefined
        }
      >
        <PaneBody
          pane={pane}
          title={title}
          active={meta.isActive}
          mapEditOverlay={mapEditOverlay}
          liveTools={useMode ? undefined : liveTools}
          liveToolPane={useMode ? undefined : liveToolPane}
        />
      </ErrorBoundary>
    </PaneShell>
  );
}
