"use client";

import * as React from "react";

import type {
  ArtifactRef,
  ArtifactTypeSpec,
  NodeRegistry,
  CanvasOrigin,
} from "@/lib/api";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import type {
  ArtifactCardInteractionContext,
  PaneSyncMode,
} from "../../artifacts/artifact-interactions";
import type {
  ArtifactCardEdge,
  ArtifactCardNode,
} from "../../artifacts/card-presentation";
import type {
  PaneLiveToolHost,
  ReplaceArtifactOptions,
  ReplaceArtifactResult,
} from "../../artifacts/presentation/types";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { RoomInstanceState } from "../../collaboration/protocol";
import type { StageFlowPaneContext } from "./StageFlowPane";
import { useStageMode } from "./stage-mode";
import type { LiveToolPatch, PaneSource, StagePane } from "./stage-types";

export interface StagePaneData extends Pick<
  PaneLiveToolHost,
  "canvas" | "secretStatusesRevision" | "secretStatuses"
> {
  readonly onUpdateLiveToolSource?: (
    paneId: string,
    patch: LiveToolPatch,
  ) => void;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly refreshToken: number;
  readonly artifactTypes: readonly ArtifactTypeSpec[];
  /** The catalog: artifact types for the config pane, conversions for live calls. */
  readonly registry: NodeRegistry | null;
  readonly cards: readonly ArtifactCardNode[];
  readonly cardEdges: readonly ArtifactCardEdge[];
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly CanvasOrigin[];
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
  readonly cancelForNode: (nodeId: string) => (() => void) | undefined;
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
  ) => ArtifactCardInteractionContext | undefined;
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
  readonly onSetPaneFilters?: (
    paneId: string,
    filters: NonNullable<StagePane["filters"]>,
  ) => void;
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
  readonly cancelForNode: (nodeId: string) => (() => void) | undefined;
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
  readonly onSetPaneFilters?: (
    paneId: string,
    filters: NonNullable<StagePane["filters"]>,
  ) => void;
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

export const StagePaneStateContext = React.createContext<StagePaneState | null>(
  null,
);
export const StagePaneActionsContext =
  React.createContext<StagePaneActions | null>(null);
/**
 * Live `Data flow` context. Only the flow tile's slot reads it, so hover and
 * selection churn there rerenders no other pane.
 */
export const StageFlowContext = React.createContext<
  StageFlowPaneContext | undefined
>(undefined);

export function StagePaneProvider({
  state,
  actions,
  flowContext,
  children,
}: {
  readonly state: StagePaneState;
  readonly actions: StagePaneActions;
  readonly flowContext?: StageFlowPaneContext;
  readonly children: React.ReactNode;
}) {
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
export function useStagePaneData(): StagePaneData {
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
      onSetPaneFilters: undefined,
    };
  }, [mode, state, actions]);
}
