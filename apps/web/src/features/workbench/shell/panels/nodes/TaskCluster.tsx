"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import type { NodeSpec, Port } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { writeNodeDrag } from "../../../authoring/node-drag";
import type { TaskAssembly } from "../../../authoring/task-assembly";
import {
  DEPTH_GIRTH,
  DEPTH_OPACITY,
  depthFilter,
  toDepth,
} from "../../../cell-canvas/cell-glass-stage";
import {
  LIQUID_BORDER,
  LIQUID_SPECULAR,
  REST_SHADOW,
} from "../../../cell-canvas/cards/CellOperatorCard";
import { DEFAULT_CELL_GLASS_LOOK } from "../../../cell-canvas/cell-look";
import { PUNCH_OUTER_RADIUS } from "../../../cell-canvas/cell-model";
import { pipePath, twinPaths } from "../../../cell-canvas/pipe-path";
import { FLOOR, PipeBody, pipeDesign } from "../../../cell-canvas/pipe-visuals";
import { PunchedPortSocket } from "../../../cell-canvas/punched-port";
import { artifactTypeColor } from "../../../config-ui/nodes.css";
import { providerIconForEngine } from "../steps/StepRow";

import {
  CLUSTER_PORT_INSET,
  clusterLayout,
  type ClusterCard,
  type ClusterPipe,
} from "./task-cluster-layout";

/** The cluster is the canvas at this zoom: the same cards, holes and pipes. */
const ZOOM = 0.78;
const PIPE_RADIUS = 9;
const CARD_RADIUS = 18;
const DESIGN = pipeDesign(DEFAULT_CELL_GLASS_LOOK.pipe, "opus");
const DEPTHS_DEEPEST_FIRST = [2, 1, 0] as const;

const s = stylex.create({
  frame: {
    position: "relative",
    marginInline: tokens.space2,
    marginBottom: tokens.space2,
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
    borderRadius: "16px",
    overflow: "hidden",
  },
  plane: {
    position: "absolute",
    inset: 0,
    overflow: "visible",
    pointerEvents: "none",
  },
  veil: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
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
  cardDraggable: { cursor: "grab" },
  fileSlot: {
    borderStyle: "dashed",
    borderColor: tokens.colorBorderStrong,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurface} 55%, transparent)`,
    boxShadow: "none",
  },
  title: {
    position: "absolute",
    left: "14px",
    right: "14px",
    top: "7px",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: "14px",
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  fileTitle: { fontWeight: 500, color: tokens.colorText },
  fromFiles: {
    marginInlineStart: "auto",
    fontWeight: 400,
    color: tokens.colorSubtle,
  },
  label: {
    position: "absolute",
    transform: "translateY(-50%)",
    maxWidth: "44%",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: "12.5px",
    color: tokens.colorMuted,
  },
  labelConnected: { color: tokens.colorText },
  socket: {
    position: "absolute",
    width: "30px",
    height: "30px",
    pointerEvents: "none",
  },
  swap: {
    position: "absolute",
    fontSize: "12.5px",
    color: tokens.colorSubtle,
    whiteSpace: "nowrap",
  },
  swapChoice: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    color: tokens.colorMuted,
    textDecorationLine: "underline",
    textDecorationColor: tokens.colorBorderStrong,
    textUnderlineOffset: "2px",
    cursor: "pointer",
  },
});

function portColor(port: Port): string {
  if (port.kind === "service") return tokens.colorAccent;
  return port.artifact_type
    ? artifactTypeColor(port.artifact_type.id, tokens.colorMuted)
    : tokens.colorMuted;
}

function pipePaths(pipe: ClusterPipe) {
  return pipe.source.shape === "many"
    ? twinPaths(pipe.points, PIPE_RADIUS)
    : { path: pipePath(pipe.points, PIPE_RADIUS) };
}

/** The plate with a disc cut out per port, so the pipe shows in the hole. */
function holeMask(card: ClusterCard): React.CSSProperties {
  const ports = [...card.inputs, ...card.outputs];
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

function ClusterCardView({
  card,
  canInsert,
  onSwap,
}: {
  card: ClusterCard;
  canInsert: boolean;
  onSwap: (slot: string, engine: NodeSpec) => void;
}) {
  const { part } = card;
  const spec = part.spec;
  const draggable = canInsert && spec !== null;
  const file = part.kind === "file";
  return (
    <>
      <div
        data-cluster-card={part.key}
        data-cluster-kind={part.kind}
        draggable={draggable}
        title={draggable ? t("nodes.cluster.dragOne") : undefined}
        onDragStart={
          spec ? (event) => writeNodeDrag(event.dataTransfer, spec) : undefined
        }
        style={{
          left: card.x,
          top: card.y,
          width: card.width,
          height: card.height,
          borderColor: file ? undefined : LIQUID_BORDER,
          boxShadow: file ? undefined : `${LIQUID_SPECULAR}, ${REST_SHADOW}`,
          ...holeMask(card),
        }}
        {...stylex.props(
          s.card,
          draggable && s.cardDraggable,
          file && s.fileSlot,
        )}
      >
        <span {...stylex.props(s.title, file && s.fileTitle)}>
          {part.kind === "engine" ? (
            <ProviderIcon
              name={providerIconForEngine({ title: part.title })}
              size="md"
            />
          ) : null}
          {file
            ? t("nodes.cluster.yourFile", { name: part.title })
            : part.title}
          {file ? (
            <span {...stylex.props(s.fromFiles)}>
              {t("nodes.cluster.fromFiles")}
            </span>
          ) : null}
        </span>
        {card.inputs.map(({ port, centre, connected }) => (
          <span
            key={`in-${port.name}`}
            style={{
              left: centre.x - card.x + CLUSTER_PORT_INSET,
              top: centre.y - card.y,
            }}
            {...stylex.props(s.label, connected && s.labelConnected)}
          >
            {port.title ?? port.name}
          </span>
        ))}
        {card.outputs.map(({ port, centre, connected }) => (
          <span
            key={`out-${port.name}`}
            style={{
              right: card.x + card.width - centre.x + CLUSTER_PORT_INSET,
              top: centre.y - card.y,
              textAlign: "end",
            }}
            {...stylex.props(s.label, connected && s.labelConnected)}
          >
            {file ? null : (port.title ?? port.name)}
          </span>
        ))}
      </div>
      {[...card.inputs, ...card.outputs].map(({ port, centre, connected }) => (
        <span
          key={`${port.direction}-${port.name}`}
          aria-hidden="true"
          style={{ left: centre.x - 15, top: centre.y - 15 }}
          {...stylex.props(s.socket)}
        >
          <PunchedPortSocket
            side={port.direction === "input" ? "left" : "right"}
            color={portColor(port)}
            sequence={port.shape === "many"}
            connected={connected}
            hot={false}
            material={DEFAULT_CELL_GLASS_LOOK.material}
            pipe={DEFAULT_CELL_GLASS_LOOK.pipe}
          />
        </span>
      ))}
      {card.swapY !== null ? (
        <span
          style={{ left: card.x + 6, top: card.swapY }}
          {...stylex.props(s.swap)}
        >
          {t("nodes.cluster.swap")}{" "}
          {part.alternatives.map((engine, index) => (
            <React.Fragment key={engine.operator_id}>
              {index > 0 ? ` ${t("nodes.cluster.or")} ` : null}
              <button
                type="button"
                onClick={() => onSwap(part.key, engine)}
                {...stylex.props(s.swapChoice)}
              >
                {engine.title}
              </button>
            </React.Fragment>
          ))}
        </span>
      ) : null}
    </>
  );
}

/**
 * A Task already put together, drawn as the canvas draws it: cards with
 * punched ports, and real pipes lying under them on the floor at their
 * depths, seen frosted through the glass and sharp through the holes. Drag
 * one card to place that node alone.
 */
export function TaskCluster({
  assembly,
  canInsert,
  onSwapEngine,
}: {
  assembly: TaskAssembly;
  canInsert: boolean;
  onSwapEngine: (slot: string, engine: NodeSpec) => void;
}) {
  const frameRef = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(300);
  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => setWidth(frame.clientWidth || 300);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const layout = React.useMemo(
    () => clusterLayout(assembly, width / ZOOM),
    [assembly, width],
  );
  const clipId = `cluster-holes-${React.useId().replace(/[^\w-]/g, "_")}`;
  const look = DEFAULT_CELL_GLASS_LOOK;
  const liquid = look.material === "liquid";
  const drawn = layout.pipes.map((pipe) => ({ pipe, paths: pipePaths(pipe) }));
  const holes = layout.cards.flatMap((card) =>
    [...card.inputs, ...card.outputs].map(({ centre }) => centre),
  );

  return (
    <div
      ref={frameRef}
      data-task-cluster=""
      style={{ height: layout.height * ZOOM }}
      {...stylex.props(s.frame)}
    >
      <div
        style={{
          width: layout.width,
          height: layout.height,
          transform: `scale(${ZOOM})`,
        }}
        {...stylex.props(s.world)}
      >
        <div
          aria-hidden="true"
          style={{ backgroundColor: FLOOR }}
          {...stylex.props(s.floor)}
        >
          {DEPTHS_DEEPEST_FIRST.map((depth) => (
            <svg
              key={depth}
              width={layout.width}
              height={layout.height}
              style={{
                filter: depthFilter(look.blur, liquid, depth),
                opacity: DEPTH_OPACITY[depth],
              }}
              {...stylex.props(s.plane)}
            >
              {drawn
                .filter(({ pipe }) => toDepth(pipe.depth) === depth)
                .map(({ pipe, paths }) => (
                  <g key={pipe.id} data-cluster-pipe={pipe.id}>
                    <PipeBody
                      design={DESIGN}
                      {...paths}
                      color={portColor(pipe.source)}
                      girth={DEPTH_GIRTH[depth]}
                    />
                  </g>
                ))}
            </svg>
          ))}
          <div
            style={{ backgroundColor: tokens.colorBg, opacity: look.frost }}
            {...stylex.props(s.veil)}
          />
          {/* The same pipes again, sharp, where the holes look down at them. */}
          <svg
            width={layout.width}
            height={layout.height}
            {...stylex.props(s.plane)}
          >
            <defs>
              <clipPath id={clipId}>
                {holes.map((centre) => (
                  <circle
                    key={`${centre.x},${centre.y}`}
                    cx={centre.x}
                    cy={centre.y}
                    r={PUNCH_OUTER_RADIUS}
                  />
                ))}
              </clipPath>
            </defs>
            <g clipPath={`url(#${clipId})`}>
              {drawn.map(({ pipe, paths }) => (
                <PipeBody
                  key={pipe.id}
                  design={DESIGN}
                  {...paths}
                  color={portColor(pipe.source)}
                />
              ))}
            </g>
          </svg>
        </div>
        {layout.cards.map((card) => (
          <ClusterCardView
            key={card.part.key}
            card={card}
            canInsert={canInsert}
            onSwap={onSwapEngine}
          />
        ))}
      </div>
    </div>
  );
}
