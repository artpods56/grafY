"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, GitBranch } from "lucide-react";

import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type {
  ArtifactLineageIncoming,
  ArtifactLineageSelection,
} from "../../artifacts/artifact-interactions";
import { PaneShell } from "../../artifacts/presentation/PaneShell";
import type { PaneWindowControlActions } from "../../artifacts/presentation/pane-window-controls";

import { flowStepsToggleLabel, LineageFlowGraph } from "./LineageFlowGraph";
import {
  PaneSourcePicker,
  samePaneSource,
  type PaneSourceOption,
} from "./PaneSourcePicker";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import {
  buildStageFlowLayout,
  stageFlowOpenPanes,
  type StageFlowGraphData,
  type StageFlowNode,
  type StageFlowOpenPane,
} from "./stage-flow-model";
import { selectionLineageBadge } from "./stage-lineage-labels";
import { listLeafPaneIds } from "./stage-layout-reducer";
import {
  MAX_STAGE_PANES,
  type PaneSource,
  type StagePane,
  type StageView,
} from "./stage-types";

/** What a click inside the Data flow tile does to the Stage. */
export type FlowTileAction =
  | { readonly kind: "activate"; readonly paneId: string }
  | {
      readonly kind: "split";
      readonly paneId: string;
      readonly source: PaneSource;
    }
  | {
      readonly kind: "set";
      readonly paneId: string;
      readonly source: PaneSource;
    };

/**
 * A click focuses the pane already showing that source (or, on a node's body,
 * any pane showing the node); otherwise it opens the source beside a data pane
 * (leaving the Data flow tile itself intact when another pane exists), or
 * replaces that data pane once the Stage is full.
 */
export function flowTileAction(input: {
  readonly source: PaneSource;
  readonly node: Pick<StageFlowNode, "openPaneIds">;
  readonly target: "node" | "port";
  readonly openPanes: readonly StageFlowOpenPane[];
  readonly paneCount: number;
  readonly activePaneId: string;
  readonly flowPaneId: string;
}): FlowTileAction {
  const exact = input.openPanes.find((pane) =>
    samePaneSource(pane.source, input.source),
  );
  if (exact) return { kind: "activate", paneId: exact.paneId };
  const shown = input.node.openPaneIds[0];
  if (input.target === "node" && shown) {
    return { kind: "activate", paneId: shown };
  }
  const preferredTarget =
    input.activePaneId !== input.flowPaneId
      ? input.activePaneId
      : (input.openPanes.find((pane) => pane.paneId !== input.flowPaneId)
          ?.paneId ?? input.flowPaneId);
  if (input.paneCount < MAX_STAGE_PANES) {
    return { kind: "split", paneId: preferredTarget, source: input.source };
  }
  return { kind: "set", paneId: preferredTarget, source: input.source };
}

export interface StageFlowPaneContext {
  readonly view: StageView;
  readonly activeSourcePaneId: string | null;
  readonly activeSelection: ArtifactLineageSelection | null;
  readonly resolvedByArtifactId: Readonly<
    Record<string, ArtifactLineageIncoming>
  >;
  readonly paneTitle: (paneId: string) => string;
  readonly paneArtifactId?: (pane: StagePane) => string | null;
  readonly onActivatePane: (paneId: string) => void;
  readonly onClearSelection: () => void;
  readonly onOpenCanvas: () => void;
  readonly onHoverPane?: (paneId: string | null) => void;
}

export interface StageFlowPaneProps {
  readonly pane: StagePane;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly graph: StageFlowGraphData;
  readonly flow: StageFlowPaneContext;
  readonly windowControls: PaneWindowControlActions;
  readonly onSplitBeside: (paneId: string, source: PaneSource) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
}

const s = stylex.create({
  titleRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
  },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    color: tokens.colorAccent,
  },
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  status: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  statusActive: {
    color: tokens.colorText,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    backgroundColor: tokens.colorSurface,
  },
});

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * First-class `Data flow` Stage tile: renders the live Lineage Flow Graph
 * inside a standard `PaneShell` so it can be split, resized, dragged, docked
 * across any edge, and saved in Named Views.
 */
export function StageFlowPane({
  pane,
  meta,
  options,
  graph,
  flow,
  windowControls,
  onSplitBeside,
  onSetSource,
}: StageFlowPaneProps) {
  const [showAllSteps, setShowAllSteps] = React.useState(false);
  const { view, activeSourcePaneId, activeSelection, resolvedByArtifactId } =
    flow;
  const { onHoverPane } = flow;

  React.useEffect(() => {
    return () => {
      onHoverPane?.(null);
    };
  }, [onHoverPane]);

  const leafIds = React.useMemo(() => listLeafPaneIds(view.root), [view.root]);
  const openPanes = React.useMemo(
    () =>
      stageFlowOpenPanes(
        leafIds.flatMap((paneId) => {
          const item = view.panes[paneId];
          return item ? [item] : [];
        }),
        graph,
        flow.paneArtifactId
          ? (item) => {
              const full = view.panes[item.id];
              return full ? (flow.paneArtifactId?.(full) ?? null) : null;
            }
          : undefined,
      ),
    [flow, graph, leafIds, view.panes],
  );

  const brushing = activeSelection !== null && activeSourcePaneId !== null;
  const layout = React.useMemo(
    () =>
      buildStageFlowLayout({
        ...graph,
        openPanes,
        activePaneId: view.activePaneId,
        mode: "drawer",
        showAllSteps,
        activeSourcePaneId: brushing ? activeSourcePaneId : null,
        activeSelection: brushing ? activeSelection : null,
        resolvedByArtifactId,
      }),
    [
      activeSelection,
      activeSourcePaneId,
      brushing,
      graph,
      openPanes,
      resolvedByArtifactId,
      showAllSteps,
      view.activePaneId,
    ],
  );

  const linkedPaneCount = openPanes.filter(
    (item) =>
      item.paneId !== activeSourcePaneId &&
      item.artifactId !== null &&
      resolvedByArtifactId[item.artifactId]?.status === "resolved",
  ).length;
  const status =
    brushing && activeSelection
      ? `Path: ${flow.paneTitle(activeSourcePaneId)} (${selectionLineageBadge(activeSelection)}) → ${plural(linkedPaneCount, "linked pane", "linked panes")}`
      : "Click a step to open or focus";
  const toggleLabel = flowStepsToggleLabel(layout, showAllSteps);

  const onSelectSource = (
    source: PaneSource,
    node: StageFlowNode,
    target: "node" | "port",
  ) => {
    const action = flowTileAction({
      source,
      node,
      target,
      openPanes,
      paneCount: leafIds.length,
      activePaneId: view.activePaneId,
      flowPaneId: pane.id,
    });
    if (action.kind === "activate") flow.onActivatePane(action.paneId);
    else if (action.kind === "split")
      onSplitBeside(action.paneId, action.source);
    else onSetSource(action.paneId, action.source);
  };

  return (
    <PaneShell
      ariaLabel="Data flow"
      paneId={pane.id}
      markers={{ "stage-pane": "flow" }}
      active={meta.isActive && meta.paneCount > 1}
      onHeaderDragStart={meta.onHeaderDragStart}
      headerLeading={
        <PaneSourcePicker
          trigger={
            <Button variant="ghost" size="xs" aria-label="Data flow">
              <span {...stylex.props(s.titleRow)}>
                <span aria-hidden="true" {...stylex.props(s.icon)}>
                  <GitBranch size={13} />
                </span>
                <span {...stylex.props(s.title)}>Data flow</span>
              </span>
              <ChevronDown size={12} aria-hidden="true" />
            </Button>
          }
          options={options}
          currentSource={pane.source}
          onSelect={(source) => onSetSource(pane.id, source)}
        />
      }
      headerMeta={
        <span
          role="status"
          title={status}
          data-stage-flow-status={brushing ? "brushing" : "idle"}
          {...stylex.props(s.status, brushing && s.statusActive)}
        >
          {status}
        </span>
      }
      headerActions={
        <>
          {brushing ? (
            <Button
              size="xs"
              variant="ghost"
              data-stage-flow-clear=""
              onClick={flow.onClearSelection}
            >
              Clear
            </Button>
          ) : null}
          {toggleLabel ? (
            <Button
              size="xs"
              variant="ghost"
              pressed={showAllSteps}
              data-flow-steps-toggle=""
              onClick={() => setShowAllSteps((shown) => !shown)}
            >
              {toggleLabel}
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            data-stage-flow-canvas=""
            onClick={flow.onOpenCanvas}
          >
            Canvas
          </Button>
        </>
      }
      {...windowControls}
    >
      <div data-stage-flow-pane="" {...stylex.props(s.body)}>
        <LineageFlowGraph
          layout={layout}
          mode="drawer"
          showAllSteps={showAllSteps}
          onSelectSource={onSelectSource}
          onHoverNode={(node) => onHoverPane?.(node?.openPaneIds[0] ?? null)}
        />
      </div>
    </PaneShell>
  );
}
