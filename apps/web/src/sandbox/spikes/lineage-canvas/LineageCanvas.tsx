"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import {
  LIQUID_BORDER,
  LIQUID_SPECULAR,
  REST_SHADOW,
} from "@/features/workbench/cell-canvas/cards/CellOperatorCard";
import { DEFAULT_CELL_GLASS_LOOK } from "@/features/workbench/cell-canvas/cell-look";
import { PUNCH_OUTER_RADIUS } from "@/features/workbench/cell-canvas/cell-model";
import {
  pipePath,
  twinPaths,
  type Point,
} from "@/features/workbench/cell-canvas/pipe-path";
import {
  FLOOR,
  PipeBody,
  pipeDesign,
} from "@/features/workbench/cell-canvas/pipe-visuals";
import { PunchedPortSocket } from "@/features/workbench/cell-canvas/punched-port";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  LINEAGE_GEOMETRY as G,
  type LineageCard,
  type LineageNeighbourhood,
  type LineagePort,
  type LineageTail,
} from "./lineage-neighbourhood";

/**
 * A pane's lineage drawn the way the Nodes tab draws a Task: canvas cards
 * with punched holes and real pipes on the canvas floor. Read-only: a step's
 * title centres the view on it, an output opens in a pane, a tail's name
 * centres on what it names. Pipes lie sharp on the floor rather than frosted
 * under a veil, so they still read at a tile's size.
 */

const PIPE_RADIUS = 9;
const CARD_RADIUS = 18;
const DESIGN = pipeDesign(DEFAULT_CELL_GLASS_LOOK.pipe, "opus");
/** Collapsed plumbing and tails: a thinner pipe with no card. */
const THIN = 0.5;
/** The pane mark: a bar on the card's edge at the output's row. */
const MARK_WIDTH = 4;

const s = stylex.create({
  frame: {
    position: "relative",
    flexShrink: 0,
  },
  world: {
    position: "absolute",
    top: 0,
    left: 0,
    transformOrigin: "0 0",
  },
  floor: {
    position: "absolute",
    inset: 0,
  },
  plane: {
    position: "absolute",
    inset: 0,
    overflow: "visible",
    pointerEvents: "none",
  },
  hit: {
    pointerEvents: "stroke",
  },
  card: {
    position: "absolute",
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
    borderRadius: `${CARD_RADIUS}px`,
    backgroundColor: tokens.colorSurface,
    userSelect: "none",
  },
  /** "You are here": a ring around the focus, outside the masked plate. */
  focusRing: {
    position: "absolute",
    boxSizing: "border-box",
    borderWidth: "2px",
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${tokens.colorTextEmphasis} 50%, transparent)`,
    borderRadius: `${CARD_RADIUS + 5}px`,
    pointerEvents: "none",
  },
  neighbour: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurface} 82%, ${tokens.colorBg})`,
  },
  source: {
    borderStyle: "dashed",
    borderColor: tokens.colorBorderStrong,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurface} 55%, transparent)`,
  },
  title: {
    position: "absolute",
    left: "12px",
    right: "12px",
    top: "6px",
    display: "block",
    padding: "1px 2px",
    overflow: "hidden",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: "transparent",
    font: "inherit",
    fontSize: "14px",
    fontWeight: 600,
    textAlign: "start",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorTextEmphasis,
  },
  titleNeighbour: {
    fontWeight: 500,
    color: tokens.colorText,
    cursor: "pointer",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textDecorationColor: tokens.colorBorderStrong,
    textUnderlineOffset: "3px",
  },
  titleSource: { fontWeight: 500, color: tokens.colorText },
  label: {
    position: "absolute",
    transform: "translateY(-50%)",
    maxWidth: "62%",
    overflow: "hidden",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    fontSize: "12.5px",
    lineHeight: "18px",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    color: tokens.colorMuted,
  },
  labelConnected: { color: tokens.colorText },
  output: {
    cursor: "pointer",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textDecorationColor: tokens.colorBorderStrong,
    textUnderlineOffset: "3px",
  },
  outputShown: {
    color: tokens.colorLinked,
    fontWeight: 600,
  },
  mark: {
    position: "absolute",
    width: `${MARK_WIDTH}px`,
    height: "18px",
    transform: "translateY(-50%)",
    borderRadius: "2px",
    backgroundColor: tokens.colorLinked,
    pointerEvents: "none",
  },
  markLit: {
    width: `${MARK_WIDTH + 3}px`,
    height: "22px",
    boxShadow: `0 0 0 3px ${tokens.colorLinkedSoft}`,
  },
  socket: {
    position: "absolute",
    width: "30px",
    height: "30px",
    pointerEvents: "none",
  },
  tail: {
    position: "absolute",
    transform: "translateY(-50%)",
    padding: "0 2px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: "transparent",
    font: "inherit",
    fontSize: "12.5px",
    lineHeight: "18px",
    whiteSpace: "nowrap",
    color: tokens.colorText,
    cursor: "pointer",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textDecorationColor: tokens.colorBorderStrong,
    textUnderlineOffset: "3px",
  },
  tailInert: { cursor: "default", textDecorationLine: "none" },
  tailShown: { color: tokens.colorLinked, fontWeight: 600 },
  tailEnd: { transform: "translate(-100%, -50%)" },
  side: { color: tokens.colorMuted },
});

function typeColor(artifactTypeId: string | null): string {
  return artifactTypeId
    ? artifactTypeColor(artifactTypeId, tokens.colorMuted)
    : tokens.colorMuted;
}

function pipePaths(points: readonly Point[], sequence: boolean) {
  return sequence
    ? twinPaths(points, PIPE_RADIUS)
    : { path: pipePath(points, PIPE_RADIUS) };
}

function holes(card: LineageCard): LineagePort[] {
  return [...card.inputs, ...card.outputs].filter((port) => !port.isReview);
}

/** The plate with a disc cut out per port, so the pipe shows in the hole. */
function holeMask(card: LineageCard): React.CSSProperties {
  const ports = holes(card);
  if (ports.length === 0) return {};
  const image = ports
    .map(
      ({ centre }) =>
        `radial-gradient(circle at ${centre.x - card.x}px ${centre.y - card.y}px, transparent ${PUNCH_OUTER_RADIUS - 0.25}px, black ${PUNCH_OUTER_RADIUS + 0.25}px)`,
    )
    .join(", ");
  return {
    maskImage: image,
    WebkitMaskImage: image,
    maskComposite: "intersect",
    WebkitMaskComposite: "source-in",
  };
}

function throughTitle(via: readonly string[]): string | undefined {
  return via.length > 0 ? `Through ${via.join(", ")}` : undefined;
}

export interface LineageCanvasProps {
  readonly view: LineageNeighbourhood;
  readonly zoom: number;
  /** Pane titles by id, for tooltips. */
  readonly paneTitles: Readonly<Record<string, string>>;
  /** The pane whose mark is lit (hovered here or on its header). */
  readonly litPaneId: string | null;
  readonly onFocusStep: (stepId: string) => void;
  readonly onOpenOutput: (card: LineageCard, port: LineagePort) => void;
  readonly onHoverPane: (paneId: string | null) => void;
}

function shownTitle(
  paneIds: readonly string[],
  paneTitles: Readonly<Record<string, string>>,
): string {
  const names = paneIds.map((id) => paneTitles[id] ?? id);
  return `Open in the ${names.join(" and ")} pane`;
}

function CardView({
  card,
  props,
}: {
  card: LineageCard;
  props: LineageCanvasProps;
}) {
  const { paneTitles, litPaneId, onFocusStep, onOpenOutput, onHoverPane } =
    props;
  const focus = card.role === "focus";
  const isSource = card.kind === "source";
  return (
    <>
      {focus ? (
        <span
          aria-hidden="true"
          style={{
            left: card.x - 5,
            top: card.y - 5,
            width: card.width + 10,
            height: card.height + 10,
          }}
          {...stylex.props(s.focusRing)}
        />
      ) : null}
      <div
        data-lineage-card={card.id}
        data-lineage-role={card.role}
        style={{
          left: card.x,
          top: card.y,
          width: card.width,
          height: card.height,
          borderColor: isSource ? undefined : LIQUID_BORDER,
          boxShadow: isSource
            ? undefined
            : `${LIQUID_SPECULAR}, ${REST_SHADOW}`,
          ...holeMask(card),
        }}
        {...stylex.props(s.card, !focus && s.neighbour, isSource && s.source)}
      >
        {focus || card.stepId === null ? (
          <span
            aria-current={focus ? "true" : undefined}
            {...stylex.props(s.title, !focus && s.titleSource)}
          >
            {card.title}
          </span>
        ) : (
          <button
            type="button"
            title={`Centre on ${card.title}`}
            onClick={() => onFocusStep(card.stepId!)}
            {...stylex.props(s.title, s.titleNeighbour)}
          >
            {card.title}
          </button>
        )}
        {card.inputs.map((port) => (
          <span
            key={`in-${port.name}`}
            style={{
              left: port.centre.x - card.x + G.portInset - 2,
              top: port.centre.y - card.y,
            }}
            {...stylex.props(s.label, port.connected && s.labelConnected)}
          >
            {port.label}
          </span>
        ))}
        {card.outputs.map((port) => {
          const shown = port.paneIds.length > 0;
          const right = port.isReview
            ? 14
            : card.x + card.width - port.centre.x + G.portInset - 2;
          if (isSource) return null;
          return (
            <button
              key={`out-${port.name}`}
              type="button"
              data-lineage-output={port.name}
              data-lineage-shown={shown ? "" : undefined}
              title={
                shown
                  ? shownTitle(port.paneIds, paneTitles)
                  : `Open ${port.label} in a pane`
              }
              onClick={() => onOpenOutput(card, port)}
              onPointerEnter={() => shown && onHoverPane(port.paneIds[0]!)}
              onPointerLeave={() => shown && onHoverPane(null)}
              style={{
                right,
                top: port.centre.y - card.y,
                textAlign: "end",
              }}
              {...stylex.props(
                s.label,
                s.output,
                port.connected && s.labelConnected,
                shown && s.outputShown,
              )}
            >
              {port.label}
            </button>
          );
        })}
      </div>
      {holes(card).map((port) => (
        <span
          key={`${port.direction}-${port.name}`}
          aria-hidden="true"
          style={{ left: port.centre.x - 15, top: port.centre.y - 15 }}
          {...stylex.props(s.socket)}
        >
          <PunchedPortSocket
            side={port.direction === "input" ? "left" : "right"}
            color={typeColor(port.artifactTypeId)}
            sequence={port.sequence}
            connected={port.connected}
            hot={false}
            material={DEFAULT_CELL_GLASS_LOOK.material}
            pipe={DEFAULT_CELL_GLASS_LOOK.pipe}
          />
        </span>
      ))}
      {card.outputs
        .filter((port) => port.paneIds.length > 0)
        .map((port) => (
          <span
            key={`mark-${port.name}`}
            aria-hidden="true"
            data-lineage-mark={port.paneIds.join(" ")}
            style={{
              left: card.x + card.width - MARK_WIDTH / 2,
              top: port.centre.y,
            }}
            {...stylex.props(
              s.mark,
              litPaneId !== null &&
                port.paneIds.includes(litPaneId) &&
                s.markLit,
            )}
          />
        ))}
    </>
  );
}

function TailName({
  tail,
  props,
}: {
  tail: LineageTail;
  props: LineageCanvasProps;
}) {
  const { link } = tail;
  const shown = link.paneIds.length > 0;
  const side = tail.kind === "side-in" || tail.kind === "side-out";
  const words =
    tail.kind === "side-out" || tail.kind === "out"
      ? `Also feeds ${link.label}`
      : `Fed by ${link.label}`;
  const title = [
    words,
    throughTitle(tail.via)?.toLowerCase(),
    shown
      ? `shown in ${link.paneIds.map((id) => props.paneTitles[id] ?? id).join(" and ")}`
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  const className = stylex.props(
    s.tail,
    side && !shown && s.side,
    shown && s.tailShown,
    tail.align === "end" && s.tailEnd,
    link.stepId === null && s.tailInert,
  );
  const style = { left: tail.label.x, top: tail.label.y };
  if (link.stepId === null) {
    return (
      <span title={title} style={style} {...className}>
        {link.label}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-lineage-tail={tail.kind}
      title={title}
      onClick={() => props.onFocusStep(link.stepId!)}
      onPointerEnter={() => shown && props.onHoverPane(link.paneIds[0]!)}
      onPointerLeave={() => shown && props.onHoverPane(null)}
      style={style}
      {...className}
    >
      {link.label}
    </button>
  );
}

export function LineageCanvas(props: LineageCanvasProps) {
  const { view, zoom } = props;
  const pipes = view.pipes.map((pipe) => ({
    id: pipe.id,
    paths: pipePaths(pipe.points, pipe.sequence),
    color: typeColor(pipe.artifactTypeId),
    girth: pipe.via.length > 0 ? THIN : 1,
    title: throughTitle(pipe.via),
  }));
  const tails = view.tails.map((tail) => ({
    id: tail.id,
    paths: pipePaths(tail.points, tail.sequence),
    color: typeColor(tail.artifactTypeId),
    girth: THIN,
    title: throughTitle(tail.via),
  }));
  const strands = [...pipes, ...tails];

  return (
    <div
      data-lineage-canvas=""
      style={{ width: view.width * zoom, height: view.height * zoom }}
      {...stylex.props(s.frame)}
    >
      <div
        style={{
          width: view.width,
          height: view.height,
          transform: `scale(${zoom})`,
        }}
        {...stylex.props(s.world)}
      >
        <div style={{ backgroundColor: FLOOR }} {...stylex.props(s.floor)}>
          <svg
            width={view.width}
            height={view.height}
            {...stylex.props(s.plane)}
          >
            {strands.map((strand) => (
              <g key={strand.id} data-lineage-pipe={strand.id}>
                <PipeBody
                  design={DESIGN}
                  {...strand.paths}
                  color={strand.color}
                  girth={strand.girth}
                />
                {strand.title ? (
                  <path
                    d={strand.paths.path}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                    {...stylex.props(s.hit)}
                  >
                    <title>{strand.title}</title>
                  </path>
                ) : null}
              </g>
            ))}
          </svg>
        </div>
        {view.cards.map((card) => (
          <CardView key={card.id} card={card} props={props} />
        ))}
        {view.tails.map((tail) => (
          <TailName key={tail.id} tail={tail} props={props} />
        ))}
      </div>
    </div>
  );
}
