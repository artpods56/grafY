"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type {
  ArtifactLineageIncoming,
  ArtifactLineageSelection,
} from "../../artifacts/artifact-interactions";

import { flowStepsToggleLabel, LineageFlowGraph } from "./LineageFlowGraph";
import { samePaneSource } from "./pane-source-options";
import {
  buildStageFlowLayout,
  selectionLineageBadge,
  stageFlowOpenPanes,
  type StageFlowGraphData,
  type StageFlowNode,
  type StageFlowOpenPane,
} from "./stage-flow-model";
import { listLeafPaneIds } from "./stage-layout-reducer";
import {
  MAX_STAGE_PANES,
  type PaneSource,
  type StagePane,
  type StageView,
} from "./stage-types";

/** What a click in the drawer does to the Stage. */
export type FlowDrawerAction =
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
 * any pane showing the node); otherwise it opens the source beside the active
 * pane, or in it once the Stage is full.
 */
export function flowDrawerAction(input: {
  readonly source: PaneSource;
  readonly node: Pick<StageFlowNode, "openPaneIds">;
  readonly target: "node" | "port";
  readonly openPanes: readonly StageFlowOpenPane[];
  readonly paneCount: number;
  readonly activePaneId: string;
}): FlowDrawerAction {
  const exact = input.openPanes.find((pane) =>
    samePaneSource(pane.source, input.source),
  );
  if (exact) return { kind: "activate", paneId: exact.paneId };
  const shown = input.node.openPaneIds[0];
  if (input.target === "node" && shown) {
    return { kind: "activate", paneId: shown };
  }
  if (input.paneCount < MAX_STAGE_PANES) {
    return { kind: "split", paneId: input.activePaneId, source: input.source };
  }
  return { kind: "set", paneId: input.activePaneId, source: input.source };
}

export interface StageFlowDrawerProps {
  readonly graph: StageFlowGraphData;
  readonly view: StageView;
  readonly activeSourcePaneId: string | null;
  readonly activeSelection: ArtifactLineageSelection | null;
  readonly resolvedByArtifactId: Readonly<
    Record<string, ArtifactLineageIncoming>
  >;
  readonly paneTitle: (paneId: string) => string;
  /** Optional artifact override per pane (e.g. a decision queue's upstream items table). */
  readonly paneArtifactId?: (pane: StagePane) => string | null;
  readonly onActivatePane: (paneId: string) => void;
  readonly onSplitBeside: (paneId: string, source: PaneSource) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
  readonly onClearSelection: () => void;
  readonly onOpenCanvas: () => void;
  readonly onClose: () => void;
  /** The first open pane of the node under the pointer, or null. */
  readonly onHoverPane?: (paneId: string | null) => void;
}

const s = stylex.create({
  drawer: {
    display: "flex",
    flexDirection: "column",
    height: "216px",
    minWidth: 0,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    flexShrink: 0,
    height: "32px",
    minWidth: 0,
    paddingInlineStart: tokens.space3,
    paddingInlineEnd: tokens.space1,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  title: {
    margin: 0,
    flexShrink: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  status: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    flexGrow: 1,
    minWidth: 0,
  },
  statusText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  statusActive: { color: tokens.colorText },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  body: {
    flexGrow: 1,
    minHeight: 0,
  },
});

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The Stage's docked data-flow drawer: the Graph as a small flow, with the
 * pane driving a selection, the panes it reaches and the path between them
 * lit. A click focuses or opens a step beside the active pane.
 */
export function StageFlowDrawer({
  graph,
  view,
  activeSourcePaneId,
  activeSelection,
  resolvedByArtifactId,
  paneTitle,
  paneArtifactId,
  onActivatePane,
  onSplitBeside,
  onSetSource,
  onClearSelection,
  onOpenCanvas,
  onClose,
  onHoverPane,
}: StageFlowDrawerProps) {
  const [showAllSteps, setShowAllSteps] = React.useState(false);
  const leafIds = React.useMemo(() => listLeafPaneIds(view.root), [view.root]);
  const openPanes = React.useMemo(
    () =>
      stageFlowOpenPanes(
        leafIds.flatMap((paneId) => {
          const pane = view.panes[paneId];
          return pane ? [pane] : [];
        }),
        graph,
        paneArtifactId
          ? (pane) => {
              const full = view.panes[pane.id];
              return full ? paneArtifactId(full) : null;
            }
          : undefined,
      ),
    [graph, leafIds, paneArtifactId, view.panes],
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
    (pane) =>
      pane.paneId !== activeSourcePaneId &&
      pane.artifactId !== null &&
      resolvedByArtifactId[pane.artifactId]?.status === "resolved",
  ).length;
  const status =
    brushing && activeSelection
      ? `Path: ${paneTitle(activeSourcePaneId)} (${selectionLineageBadge(activeSelection)}) → ${plural(linkedPaneCount, "linked pane", "linked panes")}`
      : `Active: ${paneTitle(view.activePaneId)} · Click a step to open beside or focus`;
  const toggleLabel = flowStepsToggleLabel(layout, showAllSteps);

  const onSelectSource = (
    source: PaneSource,
    node: StageFlowNode,
    target: "node" | "port",
  ) => {
    const action = flowDrawerAction({
      source,
      node,
      target,
      openPanes,
      paneCount: leafIds.length,
      activePaneId: view.activePaneId,
    });
    if (action.kind === "activate") onActivatePane(action.paneId);
    else if (action.kind === "split")
      onSplitBeside(action.paneId, action.source);
    else onSetSource(action.paneId, action.source);
  };

  return (
    <section
      aria-label="Data flow"
      data-stage-flow-drawer=""
      {...stylex.props(s.drawer)}
    >
      <div {...stylex.props(s.header)}>
        <h2 {...stylex.props(s.title)}>Data flow</h2>
        <div {...stylex.props(s.status)}>
          <span
            role="status"
            title={status}
            data-stage-flow-status={brushing ? "brushing" : "idle"}
            {...stylex.props(s.statusText, brushing && s.statusActive)}
          >
            {status}
          </span>
          {brushing ? (
            <Button
              size="xs"
              variant="ghost"
              data-stage-flow-clear=""
              onClick={onClearSelection}
            >
              Clear
            </Button>
          ) : null}
        </div>
        <div {...stylex.props(s.actions)}>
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
            onClick={onOpenCanvas}
          >
            Canvas
          </Button>
          <IconButton
            label="Hide flow"
            size="xs"
            data-stage-flow-close=""
            onClick={onClose}
          >
            <X size={14} />
          </IconButton>
        </div>
      </div>
      <div {...stylex.props(s.body)}>
        <LineageFlowGraph
          layout={layout}
          mode="drawer"
          showAllSteps={showAllSteps}
          onSelectSource={onSelectSource}
          onHoverNode={(node) => onHoverPane?.(node?.openPaneIds[0] ?? null)}
        />
      </div>
    </section>
  );
}
