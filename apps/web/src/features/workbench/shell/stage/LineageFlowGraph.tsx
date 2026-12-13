"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneSourceMark } from "./pane-source-options";
import { PaneSourceMarkIcon } from "./PaneSourcePicker";
import {
  flowPortChips,
  type PositionedStageFlowEdge,
  type PositionedStageFlowNode,
  type StageFlowLayout,
  type StageFlowMode,
  type StageFlowNode,
} from "./stage-flow-model";
import type { PaneSource } from "./stage-types";

export type FlowSelectTarget = "node" | "port";

export interface LineageFlowGraphProps {
  readonly layout: StageFlowLayout;
  readonly mode: StageFlowMode;
  /** Nodes that do not match a non-empty query are dimmed. */
  readonly query?: string;
  readonly showAllSteps: boolean;
  /** Draws the `Show N helper steps` / `Hide helper steps` toggle under the graph. */
  readonly onToggleShowAllSteps?: () => void;
  /** `target` says whether the node's body or one of its port chips was hit. */
  readonly onSelectSource: (
    source: PaneSource,
    node: StageFlowNode,
    target: FlowSelectTarget,
  ) => void;
  readonly onHoverNode?: (node: StageFlowNode | null) => void;
  /** The node the chooser's keyboard highlight sits on. */
  readonly highlightedNodeId?: string | null;
  readonly ariaLabel?: string;
}

/** Plumbing steps, in the words a person reads: `3 helper steps`. */
function helperSteps(count: number): string {
  return `${count} helper ${count === 1 ? "step" : "steps"}`;
}

/**
 * The toggle's words, or null when there is nothing to toggle: plumbing is
 * hidden behind bridged edges, or every step is already shown.
 */
export function flowStepsToggleLabel(
  layout: Pick<StageFlowLayout, "collapsedPlumbingCount">,
  showAllSteps: boolean,
): string | null {
  if (showAllSteps) return "Hide helper steps";
  if (layout.collapsedPlumbingCount > 0) {
    return `Show ${helperSteps(layout.collapsedPlumbingCount)}`;
  }
  return null;
}

const s = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
  },
  // A flex box whose child has `margin: auto` centres a small graph in a big
  // pane, and still scrolls a big one from its first column.
  viewport: {
    display: "flex",
    flexGrow: 1,
    minHeight: 0,
    overflow: "auto",
    overscrollBehavior: "contain",
  },
  canvas: {
    position: "relative",
    flexShrink: 0,
    margin: "auto",
  },
  svg: {
    position: "absolute",
    inset: 0,
    overflow: "visible",
    pointerEvents: "none",
  },
  edge: {
    fill: "none",
    strokeLinecap: "round",
  },
  edgeActive: { stroke: tokens.colorAccent, strokeWidth: 2 },
  edgeLinked: { stroke: tokens.colorAccent, strokeWidth: 1.75 },
  edgeRelated: {
    stroke: tokens.colorMuted,
    strokeWidth: 1.5,
    strokeDasharray: "4 3",
  },
  edgeMuted: {
    stroke: tokens.colorMuted,
    strokeWidth: 1.25,
    opacity: 0.6,
  },
  // Plumbing contracted into the edge: dots, so it reads as "steps in
  // between", not as a count. Drawn over the lineage state's dash.
  edgeBridged: {
    strokeWidth: 2,
    strokeDasharray: "0.1 5",
  },
  // A wide transparent stroke that carries the bridged edge's tooltip.
  edgeHit: {
    fill: "none",
    stroke: "transparent",
    strokeWidth: 10,
    pointerEvents: "stroke",
  },
  arrowMuted: { fill: tokens.colorMuted, opacity: 0.6 },
  arrowAccent: { fill: tokens.colorAccent },
  node: {
    position: "absolute",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorderStrong,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurface,
    transitionProperty: "opacity, border-color, box-shadow",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  // The soft accent is translucent: laid over the surface, so an edge that
  // passes behind the node does not show through it.
  nodeAccent: {
    borderColor: tokens.colorAccent,
    backgroundImage: `linear-gradient(${tokens.colorAccentSoft}, ${tokens.colorAccentSoft})`,
  },
  nodeActivePane: {
    boxShadow: `0 0 0 1px ${tokens.colorAccent}`,
  },
  nodeHighlighted: {
    boxShadow: `0 0 0 2px ${tokens.colorAccent}`,
  },
  nodeDimmed: { opacity: 0.35 },
  main: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
    margin: 0,
    paddingBlock: 0,
    paddingInline: tokens.space2,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorText,
    textAlign: "start",
    fontFamily: "inherit",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccent}`,
    },
    outlineOffset: "-2px",
  },
  mark: {
    display: "inline-flex",
    flexShrink: 0,
    width: "16px",
    justifyContent: "center",
  },
  text: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  title: {
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightTight,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  subtitle: {
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chips: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
    alignSelf: "flex-start",
    paddingTop: tokens.space1,
  },
  chip: {
    fontSize: 10,
    lineHeight: "14px",
    fontWeight: 600,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  chipAccent: { color: tokens.colorAccent },
  ports: {
    display: "flex",
    gap: 2,
    flexShrink: 0,
    minWidth: 0,
    overflow: "hidden",
    paddingInline: tokens.space1,
    paddingBottom: tokens.space1,
  },
  port: {
    flexShrink: 1,
    minWidth: 0,
    height: "16px",
    margin: 0,
    paddingBlock: 0,
    paddingInline: tokens.space1,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: tokens.colorSurfaceRaised,
      ":hover": tokens.colorHoverStrong,
    },
    color: tokens.colorMuted,
    fontSize: 10,
    lineHeight: "14px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccent}`,
    },
  },
  portOpen: {
    borderColor: tokens.colorAccent,
    color: tokens.colorTextEmphasis,
  },
  controls: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: tokens.space2,
    flexShrink: 0,
    paddingTop: tokens.space1,
  },
  empty: {
    margin: 0,
    padding: tokens.space4,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
});

const EDGE_STYLE = {
  active: s.edgeActive,
  linked: s.edgeLinked,
  related: s.edgeRelated,
  muted: s.edgeMuted,
} as const;

function markFor(node: StageFlowNode): PaneSourceMark {
  if (node.outputs[0]?.isDecisionQueue) return { kind: "decisions" };
  if (node.kind === "step" && node.outputs.length === 0) {
    return { kind: "settings" };
  }
  return { kind: "artifact", artifactTypeId: node.artifactTypeId };
}

/**
 * The word a node carries about the selection, or null. In the chooser most
 * nodes are linked to the origin, so `Linked` would mark nothing: the node's
 * accent says it, and only the exception, `Related`, gets a word.
 */
function lineageChip(
  node: StageFlowNode,
  mode: StageFlowMode,
): { readonly text: string; readonly title?: string } | null {
  if (node.lineageBadge) return { text: node.lineageBadge };
  if (mode !== "chooser") return null;
  if (node.lineageStatus === "related") {
    return { text: "Related", title: node.relationLabel ?? undefined };
  }
  return null;
}

/**
 * `Shown` when a pane already shows the node. Pane headers carry no number,
 * so the mark carries none either; hovering the node lights its pane. The
 * chooser's origin is the pane being split, so it needs no mark.
 */
function shownIn(node: StageFlowNode): string | null {
  if (node.isOrigin || node.openPaneIds.length === 0) return null;
  return node.openPaneIds.length === 1
    ? "Shown in a pane"
    : `Shown in ${node.openPaneIds.length} panes`;
}

function nodeLabel(node: StageFlowNode, mode: StageFlowMode): string {
  const parts = [node.title];
  if (node.subtitle) parts.push(node.subtitle);
  if (node.isOrigin) parts.push("origin");
  const shown = shownIn(node);
  if (shown) parts.push(shown.toLowerCase());
  if (mode === "chooser" && node.relationLabel) parts.push(node.relationLabel);
  else if (node.lineageBadge) parts.push(node.lineageBadge);
  return parts.join(", ");
}

/** The node's tooltip: its full title and subtitle, which may be cut. */
function nodeTooltip(node: StageFlowNode): string {
  return node.subtitle ? `${node.title}\n${node.subtitle}` : node.title;
}

/** The id a `url(#…)` reference can carry: `useId` returns colons. */
function svgId(base: string, name: string): string {
  return `${base.replace(/[^\w-]/g, "")}-${name}`;
}

function FlowEdge({
  edge,
  markerBase,
}: {
  readonly edge: PositionedStageFlowEdge;
  readonly markerBase: string;
}) {
  const accent =
    edge.lineageState === "active" || edge.lineageState === "linked";
  const marker = svgId(markerBase, accent ? "arrow-accent" : "arrow-muted");
  const bridged = edge.bridgedCount > 0;
  return (
    <g
      data-flow-edge={edge.id}
      data-flow-edge-state={edge.lineageState}
      data-flow-bridge={bridged ? edge.bridgedCount : undefined}
    >
      <path
        d={edge.path}
        markerEnd={`url(#${marker})`}
        {...stylex.props(
          s.edge,
          EDGE_STYLE[edge.lineageState],
          bridged && s.edgeBridged,
        )}
      />
      {bridged ? (
        <path d={edge.path} {...stylex.props(s.edgeHit)}>
          <title>
            {`${helperSteps(edge.bridgedCount)}: ${edge.viaTitles.join(" → ")}`}
          </title>
        </path>
      ) : null}
    </g>
  );
}

function FlowNode({
  node,
  mode,
  dimmed,
  highlighted,
  onSelectSource,
  onHoverNode,
}: {
  readonly node: PositionedStageFlowNode;
  readonly mode: StageFlowMode;
  readonly dimmed: boolean;
  readonly highlighted: boolean;
  readonly onSelectSource: LineageFlowGraphProps["onSelectSource"];
  readonly onHoverNode?: (node: StageFlowNode | null) => void;
}) {
  const accent =
    node.isOrigin || node.isLineageSource || node.lineageStatus === "linked";
  const lineage = lineageChip(node, mode);
  const shown = shownIn(node);
  const chips = flowPortChips(node);
  const styled = stylex.props(
    s.node,
    accent && s.nodeAccent,
    node.isActivePane && s.nodeActivePane,
    highlighted && s.nodeHighlighted,
    dimmed && s.nodeDimmed,
  );
  return (
    <div
      data-flow-node={node.id}
      data-flow-status={node.lineageStatus}
      data-flow-open={node.openPaneIds.length > 0 ? "" : undefined}
      data-flow-active-pane={node.isActivePane ? "" : undefined}
      data-flow-dimmed={dimmed ? "" : undefined}
      data-flow-highlighted={highlighted ? "" : undefined}
      data-run-state={node.runState ?? undefined}
      onMouseEnter={() => onHoverNode?.(node)}
      onMouseLeave={() => onHoverNode?.(null)}
      className={styled.className}
      style={{
        ...styled.style,
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
      }}
    >
      <button
        type="button"
        aria-label={nodeLabel(node, mode)}
        title={nodeTooltip(node)}
        data-flow-node-main=""
        onClick={() => onSelectSource(node.primarySource, node, "node")}
        {...stylex.props(s.main)}
      >
        <span {...stylex.props(s.mark)}>
          <PaneSourceMarkIcon mark={markFor(node)} />
        </span>
        <span {...stylex.props(s.text)}>
          <span {...stylex.props(s.title)}>{node.title}</span>
          {node.subtitle ? (
            <span {...stylex.props(s.subtitle)}>{node.subtitle}</span>
          ) : null}
        </span>
        <span aria-hidden="true" {...stylex.props(s.chips)}>
          {node.isOrigin ? (
            <span
              data-flow-chip="origin"
              {...stylex.props(s.chip, s.chipAccent)}
            >
              Origin
            </span>
          ) : null}
          {shown ? (
            <span
              data-flow-chip="shown"
              title={shown}
              {...stylex.props(s.chip)}
            >
              Shown
            </span>
          ) : null}
          {lineage ? (
            <span
              data-flow-chip="lineage"
              title={lineage.title}
              {...stylex.props(s.chip, s.chipAccent)}
            >
              {lineage.text}
            </span>
          ) : null}
        </span>
      </button>
      {chips.length > 0 ? (
        <div data-flow-ports="" {...stylex.props(s.ports)}>
          {chips.map((output) => (
            <button
              key={output.port}
              type="button"
              title={output.label}
              aria-label={`${node.title}: ${output.label}`}
              data-flow-port={output.port}
              data-flow-port-open={output.openPaneId ? "" : undefined}
              onClick={(event) => {
                event.stopPropagation();
                onSelectSource(output.source, node, "port");
              }}
              {...stylex.props(
                s.port,
                output.openPaneId !== null && s.portOpen,
              )}
            >
              {output.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The Graph's steps and cards as a small read-only flow, left to right: what
 * is open in the Stage, which pane drives a selection, and the path it takes.
 * Clicking a node or one of its port chips hands its source to the caller.
 */
export function LineageFlowGraph({
  layout,
  mode,
  query = "",
  showAllSteps,
  onToggleShowAllSteps,
  onSelectSource,
  onHoverNode,
  highlightedNodeId = null,
  ariaLabel = "Data flow",
}: LineageFlowGraphProps) {
  const markerBase = React.useId();
  const queryActive = query.trim() !== "";
  const toggleLabel = onToggleShowAllSteps
    ? flowStepsToggleLabel(layout, showAllSteps)
    : null;
  return (
    <div data-lineage-flow={mode} {...stylex.props(s.root)}>
      <div
        role="group"
        aria-label={ariaLabel}
        data-lineage-flow-viewport=""
        {...stylex.props(s.viewport)}
      >
        {layout.nodes.length === 0 ? (
          <p data-lineage-flow-empty="" {...stylex.props(s.empty)}>
            No steps or cards in this graph yet.
          </p>
        ) : (
          <div
            {...stylex.props(s.canvas)}
            style={{ width: layout.width, height: layout.height }}
          >
            <svg
              aria-hidden="true"
              width={layout.width}
              height={layout.height}
              {...stylex.props(s.svg)}
            >
              <defs>
                {(["muted", "accent"] as const).map((tone) => (
                  <marker
                    key={tone}
                    id={svgId(markerBase, `arrow-${tone}`)}
                    viewBox="0 0 8 8"
                    refX={7}
                    refY={4}
                    markerWidth={6}
                    markerHeight={6}
                    orient="auto-start-reverse"
                  >
                    <path
                      d="M 0 0 L 8 4 L 0 8 z"
                      {...stylex.props(
                        tone === "accent" ? s.arrowAccent : s.arrowMuted,
                      )}
                    />
                  </marker>
                ))}
              </defs>
              {layout.edges.map((edge) => (
                <FlowEdge key={edge.id} edge={edge} markerBase={markerBase} />
              ))}
            </svg>
            {layout.nodes.map((node) => (
              <FlowNode
                key={node.id}
                node={node}
                mode={mode}
                dimmed={queryActive && !node.matchesQuery}
                highlighted={node.id === highlightedNodeId}
                onSelectSource={onSelectSource}
                onHoverNode={onHoverNode}
              />
            ))}
          </div>
        )}
      </div>
      {toggleLabel && onToggleShowAllSteps ? (
        <div {...stylex.props(s.controls)}>
          <Button
            size="xs"
            variant="ghost"
            pressed={showAllSteps}
            data-flow-steps-toggle=""
            onClick={onToggleShowAllSteps}
          >
            {toggleLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
