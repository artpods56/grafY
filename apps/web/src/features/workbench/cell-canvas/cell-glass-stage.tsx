"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  ConnectorFitting,
  FLOOR,
  PIPE_WIDTH,
  PipeBody,
  pipeDesign,
  type PipeDesign,
  type PipeFamily,
} from "./pipe-visuals";
import {
  channelRuns,
  type PipeChannel,
  type PipeChannels,
} from "./pipe-channels";
import { crossingPaths } from "./pipe-crossings";
import { pipePath, twinPaths, type Point } from "./pipe-path";
import { PUNCH_OUTER_RADIUS, PUNCHED_CARD_CORNER_RADIUS } from "./cell-model";

/**
 * The cell canvas's glass stage: the floor, the pipes lying on it, a frosted
 * sheet with a well bored wherever a pipe rises to a port, and the planes the
 * cards' drag and wiring draw into. It is the stage of
 * `../underground-pipes/pipe-layers.tsx` without React Flow: the caller hands
 * it routed pipes and placed wells, already split into resting and moving.
 *
 * Planes, bottom to top (cards sit at z-index 4):
 *   1. floor, then the pipe layers deepest first, then the moving pipes
 *   2. the frosted sheet with the resting wells cut out of it
 *   3. the moving wells drawn over the frost, the pipes seen through the
 *      cards' punched holes, then the pipe hit targets
 *
 * With punched wells the ports are holes in the cards, so the stage bores no
 * well at all: the frost runs unbroken to every card's edge and the pipes,
 * already carried on under the cards by the caller, slide out of sight there.
 * Only the holes see through: the through planes draw the same routed pipes
 * again, sharp, clipped to the hole discs the cards' plates cut, so the pipe
 * in a hole is the pipe on the floor — the same paths, never a stub the card
 * has to keep in sync with its route.
 *   3. the pipe being wired ({@link CellConnectionPreview}), placed by the
 *      caller after any under-card frames so it lies over them, under cards
 *
 * Cost model: a drag frame changes only the moving pipes and wells. Every
 * resting plane is a memoised component whose props hold no moving data, and
 * its contents are memoised apart from its transform, so neither a drag frame
 * nor a pan reconciles the resting pipes and wells.
 */

export type CellGlassMaterial = "frost" | "liquid";
/**
 * `recessed` and `flat` bore a well in the glass for a port in the gutter
 * cell; `punched` puts the port inside the card, in a hole the card draws, and
 * leaves the glass whole.
 */
export type CellWellStyle = "recessed" | "flat" | "punched";
export type CellCorners = "rounded" | "sharp";
/** How an artifact stack draws the items behind its top: a hole-pinned fan or a straight deck. */
export type CellStackStyle = "fan" | "deck";
export type WellDirection = "left" | "right" | "top" | "bottom";

export interface CellGlassLook {
  material: CellGlassMaterial;
  well: CellWellStyle;
  pipe: PipeFamily;
  corners: CellCorners;
  stackStyle: CellStackStyle;
  /** Blur of a pipe seen through the glass, in flow units. */
  blur: number;
  /** How milky the glass is, 0 (clear) to 1 (opaque). */
  frost: number;
  /**
   * How solid a card's plate is, from see-through (pipes under the card show
   * through it, frosted) to 1 (solid).
   */
  cardFill: number;
  /** Hairlines on the floor, one per cell. */
  grid: boolean;
}

export interface StageViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface StageViewSize {
  width: number;
  height: number;
}

export interface StagePipe {
  id: string;
  sourceKey?: string;
  points: readonly Point[];
  color: string;
  /** A List[T] pipe, drawn as two strands. */
  sequence: boolean;
  /** 0 is just under the glass; 1 and 2 lie deeper. */
  depth: number;
  disabled?: boolean;
}

export interface StageWell {
  key: string;
  centre: Point;
  /** The way the pipe leaves the well. */
  exit: WellDirection;
  pipeColor: string;
  portColor: string;
  portSequence: boolean;
  pipeTwin: boolean;
}

export interface LiveConnectionPreview {
  points: readonly Point[];
  color: string;
  sequence: boolean;
  cursor: Point;
}

export interface CellGlassStageProps {
  viewport: StageViewport;
  viewSize: StageViewSize;
  look: CellGlassLook;
  restingPipes: readonly StagePipe[];
  channels?: PipeChannels;
  onChannelSelect?: (pipeIds: readonly string[], point: Point) => void;
  restingWells: readonly StageWell[];
  movingPipes: readonly StagePipe[];
  movingWells: readonly StageWell[];
  /** A nonempty set brings related paths forward without changing hit areas. */
  highlightedPipeIds?: ReadonlySet<string>;
  /** The context outside an isolated graph stays visible but cannot be picked. */
  mutedPipeIds?: ReadonlySet<string>;
  wipedPipeId: string | null;
  /** 1 wipes the frost off the pipe, 0.5 thins it, 0 leaves it. */
  wipedIntensity: number;
  cellSize: number;
  dragging: boolean;
  onPipeHover?: (id: string | null) => void;
  onPipeSelect?: (id: string) => void;
}

const ROUNDED_CORNER_RADIUS = 12;
// The bounded pipe planes outset by this many screen pixels for blur edges.
const PIPE_PLANE_OVERSCAN = 30;

/**
 * A card plate's paint at `cardFill` (see {@link CellGlassLook.cardFill}): the
 * material's plate colour, mixed toward transparent. Undefined leaves the
 * plate its solid default.
 */
export function cardPlateFill(
  material: CellGlassMaterial,
  cardFill: number | undefined,
): string | undefined {
  if (cardFill === undefined) return undefined;
  const base = material === "liquid" ? tokens.colorSurface : tokens.colorChrome;
  const percent = Math.round(Math.min(1, Math.max(0, cardFill)) * 100);
  return `color-mix(in srgb, ${base} ${percent}%, transparent)`;
}

/** A broad sweep on open tracks, capped by the available run on tight bends. */
export function pipeCornerRadius(corners: CellCorners): number {
  return corners === "rounded" ? 24 : 0;
}

export function cellCornerRadius(corners: CellCorners): number {
  return corners === "rounded" ? ROUNDED_CORNER_RADIUS : 0;
}

/**
 * Plate corner radius for a card: when rounded with punched wells, it matches
 * the corner hole's inset (`18px`) so corner arcs are concentric with corner
 * punched holes (`inner = outer - padding`).
 */
export function cardPlateCornerRadius(
  corners: CellCorners,
  well?: CellWellStyle,
): number {
  if (corners !== "rounded") return 0;
  return well === "punched"
    ? PUNCHED_CARD_CORNER_RADIUS
    : ROUNDED_CORNER_RADIUS;
}

/**
 * Flow-unit geometry. The ring is the product's 10px port mark. A well's
 * 22px outer rim sits inside its 25px port cell, clear of both cell edges.
 */
const WELL_RADIUS = 9.5;
/** Top-down recessed well: open bore, thick glass wall, and feathered bevel. */
export const RECESSED_INNER_RADIUS = 8.8;
export const RECESSED_OUTER_RADIUS = 11;
/** How far a liquid well's meniscus sheen reaches past its outer lip. */
export const RECESSED_MENISCUS_REACH = 1.4 + 2.4 / 2;
const RECESSED_WALL_THICKNESS = RECESSED_OUTER_RADIUS - RECESSED_INNER_RADIUS;
const RECESSED_FEATHER_RADIUS = 14;
/** An open bore's wall: thinner than a floored well's, inside its lip. */
const OPEN_WALL_THICKNESS = 1.4;
/** Liquid glass (flat mode): the lip around a well that refracts. */
const LENS_RADIUS = 16;
const LENS_ZOOM = 1.4;
/** Half the side of the glass sheet, in flow units: past any reachable pan. */
const SHEET_REACH = 100_000;
const SHEET = {
  x: -SHEET_REACH,
  y: -SHEET_REACH,
  width: SHEET_REACH * 2,
  height: SHEET_REACH * 2,
};
const HIT_WIDTH = 22;
// A long shared run must stay easy to pick in an overview. Keep its extra
// hit area off the visible strokes and the closely spaced individual tails.
const MIN_CHANNEL_HIT_PX = 8;
const NO_WELLS: readonly StageWell[] = [];
const PREVIEW_OPACITY = 0.85;

/** One stage per page, so fixed ids are unique; none collides with pipe-layers. */
const STAGE_PREFIX = "cell-stage-";
const DRAG_PREFIX = "cell-drag-";
const CELL_WELL_SHAPES_ID = `${STAGE_PREFIX}well-shapes`;
const CELL_FROST_MASK_ID = `${STAGE_PREFIX}frost`;
const CELL_CLEAR_MASK_ID = `${STAGE_PREFIX}clear`;
const CELL_WELL_FROST_CUT_ID = `${STAGE_PREFIX}well-frost-cut`;
const CELL_WELL_SHADE_ID = `${STAGE_PREFIX}well-shade`;
const CELL_LENS_RING_ID = `${STAGE_PREFIX}lens-ring`;
/**
 * Well paints drawn twice: once in the sheet under {@link STAGE_PREFIX} and
 * once in the drag plane under {@link DRAG_PREFIX}. The full id is the prefix
 * followed by one of these.
 */
const CELL_WELL_CAVITY_SHADE_ID = "well-cavity-shade";
const CELL_WELL_EDGE_ID = "well-edge";
const CELL_WELL_SPECULAR_ID = "well-specular";
const CELL_WELL_INNER_SPEC_ID = "well-inner-spec";
const CELL_WELL_WALL_FROST_ID = "well-wall-frost";
const CELL_WELL_WALL_LIQUID_ID = "well-wall-liquid";
const CELL_WELL_MENISCUS_ID = "well-meniscus";
const CELL_WELL_WALL_OPEN_ID = "well-wall-open";

/** The glass edge at the bottom of a well catches the light. */
const WELL_GLINT =
  "light-dark(white, color-mix(in srgb, white 45%, transparent))";
const WELL_INNER_STEP =
  "light-dark(color-mix(in srgb, black 22%, transparent), color-mix(in srgb, black 65%, transparent))";
const WELL_WALL_FROST_TOP =
  "light-dark(color-mix(in srgb, black 26%, transparent), color-mix(in srgb, black 58%, transparent))";
const WELL_WALL_FROST_MID =
  "light-dark(color-mix(in srgb, black 6%, transparent), color-mix(in srgb, white 6%, transparent))";
const WELL_WALL_FROST_LOW =
  "light-dark(color-mix(in srgb, white 60%, transparent), color-mix(in srgb, white 16%, transparent))";
const WELL_WALL_FROST_BOT =
  "light-dark(color-mix(in srgb, white 92%, transparent), color-mix(in srgb, white 34%, transparent))";
const WELL_WALL_LIQUID_TOP =
  "light-dark(color-mix(in srgb, white 48%, transparent), color-mix(in srgb, white 20%, transparent))";
const WELL_WALL_LIQUID_MID =
  "light-dark(color-mix(in srgb, black 16%, transparent), color-mix(in srgb, black 46%, transparent))";
const WELL_WALL_LIQUID_BOT =
  "light-dark(color-mix(in srgb, white 72%, transparent), color-mix(in srgb, white 28%, transparent))";
// An open bore's wall: the cut through a card over whatever it shows. Its
// upper wall is in soft shade and its lower lip a thin catchlight, both
// translucent, so it reads on a dark photo and on a white scan alike.
const WELL_WALL_OPEN_TOP =
  "light-dark(color-mix(in srgb, black 30%, transparent), color-mix(in srgb, black 55%, transparent))";
const WELL_WALL_OPEN_MID =
  "light-dark(color-mix(in srgb, black 8%, transparent), color-mix(in srgb, black 18%, transparent))";
const WELL_WALL_OPEN_BOT =
  "light-dark(color-mix(in srgb, white 55%, transparent), color-mix(in srgb, white 22%, transparent))";
const WELL_MENISCUS_HI =
  "light-dark(color-mix(in srgb, white 52%, transparent), color-mix(in srgb, white 14%, transparent))";
const WELL_MENISCUS_LO =
  "light-dark(color-mix(in srgb, black 10%, transparent), color-mix(in srgb, black 35%, transparent))";

const CELL_GRID_PATTERN_ID = `${STAGE_PREFIX}grid-pattern`;

/**
 * Per-plane depth cues, as in pipe-layers: moderate blur growth, preserved
 * opacity, gentle perspective narrowing, and subtle overhead light falloff.
 */
const DEPTH_BLUR_STEP = 0.35;
export const DEPTH_OPACITY = [1, 0.88, 0.76] as const;
export const DEPTH_GIRTH = [1, 0.92, 0.84] as const;
const DEPTH_BRIGHTNESS = [1, 0.94, 0.88] as const;
const DEPTHS_DEEPEST_FIRST = [2, 1, 0] as const;

export type Depth = 0 | 1 | 2;

const EXIT_VECTOR: Record<WellDirection, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

const EXIT_ANGLE: Record<WellDirection, number> = {
  right: 0,
  bottom: Math.PI / 2,
  left: Math.PI,
  top: -Math.PI / 2,
};

interface PipePaths {
  path: string;
  twin?: string;
  centre?: string;
}

/** A pipe with its SVG paths worked out once, for every plane that draws it. */
interface DrawnPipe {
  id: string;
  color: string;
  depth: Depth;
  disabled: boolean;
  points: readonly Point[];
  paths: PipePaths;
  crossings?: string;
  /** Trace a picked branch all the way back through the shared runs. */
  fullPaths?: PipePaths;
  channel?: PipeChannel;
  tree?: number;
  members?: readonly DrawnPipe[];
}

type PipeLayers = readonly [
  readonly DrawnPipe[],
  readonly DrawnPipe[],
  readonly DrawnPipe[],
];

const s = stylex.create({
  fade: {
    transitionProperty: "opacity",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  portGlowOff: { opacity: 0 },
  floor: {
    position: "absolute",
    inset: 0,
    zIndex: 1,
    pointerEvents: "none",
  },
  floorGrid: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  },
  // A 1px plane at the flow origin, moved like a viewport. Not 0: an SVG with
  // no width draws nothing, and the global reset caps an SVG at its parent's
  // width.
  plane: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "1px",
    height: "1px",
    overflow: "visible",
    pointerEvents: "none",
    transformOrigin: "0 0",
    willChange: "transform",
  },
  // Pipe art is clipped to a viewport-sized plane. The outset leaves room for
  // filter edges without creating an unbounded transformed layer.
  boundedPlane: {
    position: "absolute",
    inset: -PIPE_PLANE_OVERSCAN,
    overflow: "hidden",
    pointerEvents: "none",
  },
  pipes: { zIndex: 1 },
  glass: { zIndex: 2 },
  // The pipes seen through the cards' punched holes: over the frost, under
  // the cards and any pipe being wired.
  through: { zIndex: 3 },
  // Unbroken frost: the viewport, not the transformed 200000×200000 sheet.
  // Same paint as that sheet's rect (colorBg at `frost`).
  veil: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
  },
  movingOver: { zIndex: 3 },
  // Over the frost and any under-card frame, under the cards: a pipe being
  // wired slides under a card it crosses, as a laid pipe does.
  preview: { zIndex: 3 },
  planeSvg: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "1px",
    height: "1px",
    overflow: "visible",
  },
  boundedPlaneSvg: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "hidden",
  },
  // Hit targets need a box the pointer can reach, so this SVG covers the
  // stage and passes every event its paths do not take. Under the cards.
  hitSvg: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    zIndex: 3,
    overflow: "visible",
    pointerEvents: "none",
  },
  hitPath: {
    cursor: "pointer",
  },
});

function planeTransform(x: number, y: number, zoom: number): string {
  return `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
}

function svgPlaneTransform(x: number, y: number, zoom: number): string {
  return `translate(${x} ${y}) scale(${zoom})`;
}

function pipePlaneViewBox(viewSize: StageViewSize): string {
  const overscan = PIPE_PLANE_OVERSCAN * 2;
  return `${-PIPE_PLANE_OVERSCAN} ${-PIPE_PLANE_OVERSCAN} ${viewSize.width + overscan} ${viewSize.height + overscan}`;
}

/**
 * A CSS filter runs in the element's own units. Transformed callers scale the
 * blur with their plane; viewport planes pass `zoom` to do that explicitly.
 */
export function depthFilter(
  blur: number,
  liquid: boolean,
  depth: Depth,
  zoom = 1,
): string | undefined {
  const filters: string[] = [];
  const depthBlur = blur * (1 + depth * DEPTH_BLUR_STEP) * zoom;
  if (depthBlur > 0) filters.push(`blur(${depthBlur}px)`);
  const brightness = DEPTH_BRIGHTNESS[depth];
  if (brightness < 1) filters.push(`brightness(${brightness})`);
  // Vibrancy: colour under Apple's glass is boosted rather than washed out.
  if (liquid) filters.push("saturate(1.9)");
  return filters.length > 0 ? filters.join(" ") : undefined;
}

export function toDepth(depth: number): Depth {
  if (depth === 1 || depth === 2) return depth;
  return 0;
}

function drawPipes(
  pipes: readonly StagePipe[],
  radius: number,
  channels?: PipeChannels,
  showCrossings = false,
): readonly DrawnPipe[] {
  const runs = channels?.channels.length
    ? channelRuns(channels, radius)
    : undefined;
  const paths = (points: readonly Point[], sequence: boolean) => {
    const run = runs?.get(points);
    const vertices = run?.points ?? points;
    return sequence
      ? twinPaths(vertices, radius, run?.startsAtTangent)
      : { path: pipePath(vertices, radius, run?.startsAtTangent) };
  };
  const routes: DrawnPipe[] = pipes.map((pipe) => {
    const branch = channels?.branches.get(pipe.id);
    const points = branch ?? pipe.points;
    return {
      id: pipe.id,
      color: pipe.color,
      depth: toDepth(pipe.depth),
      disabled: pipe.disabled === true,
      points,
      tree: runs?.get(points)?.tree,
      paths: paths(points, pipe.sequence),
      fullPaths: branch ? paths(pipe.points, pipe.sequence) : undefined,
    };
  });
  if (channels?.channels.length) {
    const byId = new Map(pipes.map((pipe) => [pipe.id, pipe]));
    for (const channel of channels.channels) {
      const source = byId.get(channel.pipeIds[0]!)!;
      routes.push({
        id: JSON.stringify(channel.pipeIds),
        channel,
        color: source.color,
        depth: toDepth(source.depth),
        disabled: false,
        points: channel.points,
        tree: runs?.get(channel.points)?.tree,
        paths: paths(channel.points, source.sequence),
      });
    }
  }
  // Keep the entire tree together in paint and hit order. Its crossing
  // shadows must lie below every arm, including the ones curving away.
  routes.sort(
    (a, b) =>
      b.depth - a.depth ||
      (a.tree ?? 0) - (b.tree ?? 0) ||
      (a.channel?.pipeIds.length ?? 1) - (b.channel?.pipeIds.length ?? 1),
  );
  if (showCrossings) {
    const runs = routes.map((route) => (route.disabled ? [] : route.points));
    for (const [index, path] of crossingPaths(runs, radius)) {
      routes[index]!.crossings = path;
    }
  }
  return routes;
}

/** The first straight run of a pipe out of its well, toward its exit. */
function stubPaths(
  centre: Point,
  exit: WellDirection,
  length: number,
  twin: boolean,
): PipePaths {
  const { x, y } = EXIT_VECTOR[exit];
  const points = [
    centre,
    { x: centre.x + x * length, y: centre.y + y * length },
  ];
  return twin ? twinPaths(points, 0) : { path: pipePath(points, 0) };
}

/**
 * Tapered lens-shaped caustic crescent hugging the glass bore wall on the side
 * the pipe passes beneath it. The inner edge traces the circular arc of
 * `innerRadius`; the outer curve swells to `outerRadius` at the exit and
 * pinches to zero-width tips at both ends.
 */
function causticCrescentPath(
  centre: Point,
  exit: WellDirection,
  innerRadius: number,
  outerRadius: number,
  halfAngleDeg: number,
): string {
  const mid = EXIT_ANGLE[exit];
  const half = (halfAngleDeg * Math.PI) / 180;
  const x0 = centre.x + innerRadius * Math.cos(mid - half);
  const y0 = centre.y + innerRadius * Math.sin(mid - half);
  const x1 = centre.x + innerRadius * Math.cos(mid + half);
  const y1 = centre.y + innerRadius * Math.sin(mid + half);
  const outMidX = centre.x + outerRadius * Math.cos(mid);
  const outMidY = centre.y + outerRadius * Math.sin(mid);
  // Quadratic control point computed so t=0.5 hits outerRadius at `mid`.
  const outCtrlX = 2 * outMidX - 0.5 * (x0 + x1);
  const outCtrlY = 2 * outMidY - 0.5 * (y0 + y1);
  return `M${x0.toFixed(2)},${y0.toFixed(2)} Q${outCtrlX.toFixed(2)},${outCtrlY.toFixed(2)} ${x1.toFixed(2)},${y1.toFixed(2)} A${innerRadius},${innerRadius} 0 0 0 ${x0.toFixed(2)},${y0.toFixed(2)} Z`;
}

/** Local id of a flat well's lens mask. */
function lensMaskId(wellKey: string): string {
  return `${STAGE_PREFIX}lens-${wellKey.replace(/[^\w-]/g, "_")}`;
}

/**
 * The paints a recessed well draws with, under ids starting with `prefix`.
 * Exported so a punched port, drawn by its card, bores the same well.
 */
export function WellGradients({ prefix }: { prefix: string }) {
  return (
    <>
      {/* Deep recessed cavity shadow cast by the overhead glass slab. */}
      <radialGradient
        id={prefix + CELL_WELL_CAVITY_SHADE_ID}
        cx="50%"
        cy="68%"
        r="72%"
      >
        <stop offset="32%" stopColor="black" stopOpacity={0} />
        <stop offset="76%" stopColor="black" stopOpacity={0.22} />
        <stop offset="100%" stopColor="black" stopOpacity={0.5} />
      </radialGradient>
      <linearGradient
        id={prefix + CELL_WELL_EDGE_ID}
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        <stop offset="0%" stopColor="black" stopOpacity={0.4} />
        <stop offset="50%" stopColor="black" stopOpacity={0} />
        <stop
          offset="100%"
          stopOpacity={0.95}
          style={{ stopColor: WELL_GLINT }}
        />
      </linearGradient>
      {/* Frost bore wall thickness: shadowed upper inner wall, diffused
          frosted catchlight along the lower inner wall. */}
      <linearGradient
        id={prefix + CELL_WELL_WALL_FROST_ID}
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        <stop offset="0%" style={{ stopColor: WELL_WALL_FROST_TOP }} />
        <stop offset="44%" style={{ stopColor: WELL_WALL_FROST_MID }} />
        <stop offset="78%" style={{ stopColor: WELL_WALL_FROST_LOW }} />
        <stop offset="100%" style={{ stopColor: WELL_WALL_FROST_BOT }} />
      </linearGradient>
      {/* Liquid glass bore wall: high-contrast crystalline refraction. */}
      <linearGradient
        id={prefix + CELL_WELL_WALL_LIQUID_ID}
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop offset="0%" style={{ stopColor: WELL_WALL_LIQUID_TOP }} />
        <stop offset="45%" style={{ stopColor: WELL_WALL_LIQUID_MID }} />
        <stop offset="100%" style={{ stopColor: WELL_WALL_LIQUID_BOT }} />
      </linearGradient>
      {/* An open bore's thin wall: shade above, a soft catchlight below. */}
      <linearGradient
        id={prefix + CELL_WELL_WALL_OPEN_ID}
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        <stop offset="0%" style={{ stopColor: WELL_WALL_OPEN_TOP }} />
        <stop offset="55%" style={{ stopColor: WELL_WALL_OPEN_MID }} />
        <stop offset="100%" style={{ stopColor: WELL_WALL_OPEN_BOT }} />
      </linearGradient>
      {/* Outer meniscus bevel sheen for liquid glass. */}
      <linearGradient
        id={prefix + CELL_WELL_MENISCUS_ID}
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop offset="0%" style={{ stopColor: WELL_MENISCUS_HI }} />
        <stop offset="45%" stopColor="white" stopOpacity={0} />
        <stop offset="100%" style={{ stopColor: WELL_MENISCUS_LO }} />
      </linearGradient>
      {/* Liquid glass: light from the top left glints on both sides of a
          cut edge. */}
      <linearGradient
        id={prefix + CELL_WELL_SPECULAR_ID}
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop offset="0%" stopColor="white" stopOpacity={0.95} />
        <stop offset="32%" stopColor="white" stopOpacity={0} />
        <stop offset="68%" stopColor="white" stopOpacity={0} />
        <stop offset="100%" stopColor="white" stopOpacity={0.55} />
      </linearGradient>
      {/* Opposing inner-edge bounce specular for thick liquid glass. */}
      <linearGradient
        id={prefix + CELL_WELL_INNER_SPEC_ID}
        x1="0"
        y1="0"
        x2="1"
        y2="1"
      >
        <stop offset="0%" stopColor="black" stopOpacity={0.48} />
        <stop offset="38%" stopColor="black" stopOpacity={0.08} />
        <stop offset="70%" stopColor="white" stopOpacity={0.12} />
        <stop offset="100%" stopColor="white" stopOpacity={0.78} />
      </linearGradient>
    </>
  );
}

/** The drag plane's own copy of the well paints; it never changes. */
const DragGradients = React.memo(function DragGradients() {
  return (
    <defs>
      <WellGradients prefix={DRAG_PREFIX} />
    </defs>
  );
});

/**
 * Top-down recessed well drilled through thick glass. Lighting stays in world
 * space (overhead top-left) whichever way the pipe leaves, so every well reads
 * as a hole in the same sheet. Bottom to top: an optional opaque floor (only
 * while dragged over intact frost), the cavity shadow, the pipe stub, the
 * port's fitting, then the bore wall, its caustic and its rims.
 *
 * A punched port is the same well bored through its card: the card draws it
 * with its floor, and leaves the stub out (or faint) until a pipe runs in.
 * An `open` well is bored clean through (the card cuts the hole): it has no
 * floor, meniscus or bottom step, only a thin shaded wall and a fine lip, so
 * the canvas and the pipe under the card show through it.
 */
export function RecessedWell({
  well,
  liquid,
  design,
  prefix,
  withFloor = false,
  stubOpacity = 1,
  stubClipId,
  glow,
  open = false,
  subtle = open,
  outerRadius = RECESSED_OUTER_RADIUS,
}: {
  well: StageWell;
  liquid: boolean;
  design: PipeDesign;
  prefix: string;
  withFloor?: boolean;
  /** 0 leaves the stub and its caustic out. */
  stubOpacity?: number;
  /**
   * A clip path for the stub. A card's punched well clips it to the well, as
   * the plate would; in the stage the frost hides the stub's end instead.
   */
  stubClipId?: string;
  /**
   * A punched port pointed at, or under a connection drag: its floor is lit
   * from below in the port's colour. Given, the glow's layer is always drawn,
   * so it fades rather than mounts; left out (the stage's wells) it is not.
   */
  glow?: boolean;
  /** Bored clean through the card: nothing under the hole but the canvas. */
  open?: boolean;
  /** Toned-down thin bore wall and subtle outer lip, without meniscus or step ring. */
  subtle?: boolean;
  /** Outer lip radius in flow units; defaults to {@link RECESSED_OUTER_RADIUS}. */
  outerRadius?: number;
}) {
  const { centre, exit } = well;
  const innerRadius = subtle
    ? outerRadius - OPEN_WALL_THICKNESS
    : outerRadius - RECESSED_WALL_THICKNESS;
  const wallMidRadius = (innerRadius + outerRadius) / 2;
  return (
    <g data-cell-well={well.key}>
      {withFloor && !open ? (
        <circle
          data-cell-well-floor="true"
          cx={centre.x}
          cy={centre.y}
          r={subtle ? outerRadius : innerRadius}
          style={{ fill: FLOOR }}
        />
      ) : null}
      <circle
        cx={centre.x}
        cy={centre.y}
        r={subtle ? outerRadius : innerRadius}
        fill={`url(#${prefix}${CELL_WELL_CAVITY_SHADE_ID})`}
        fillOpacity={subtle ? 0.55 : undefined}
      />
      {glow !== undefined ? (
        <g
          data-port-glow={glow ? "on" : "off"}
          {...stylex.props(s.fade, !glow && s.portGlowOff)}
        >
          <circle
            cx={centre.x}
            cy={centre.y}
            r={innerRadius}
            fillOpacity={0.34}
            style={{ fill: well.portColor }}
          />
        </g>
      ) : null}
      {stubOpacity > 0 ? (
        <g
          data-cell-well-stub={well.pipeTwin ? "list" : "single"}
          opacity={stubOpacity < 1 ? stubOpacity : undefined}
          clipPath={stubClipId ? `url(#${stubClipId})` : undefined}
        >
          <PipeBody
            design={design}
            {...stubPaths(centre, exit, innerRadius - 1, well.pipeTwin)}
            color={well.pipeColor}
            sharp
          />
        </g>
      ) : null}
      <ConnectorFitting
        centre={centre}
        color={well.portColor}
        sequence={well.portSequence}
        design="opus"
      />
      {/* The bore wall lies above the stub, so the pipe visibly passes under
          the slab's thickness. */}
      {liquid && !subtle ? (
        <circle
          cx={centre.x}
          cy={centre.y}
          r={outerRadius + 1.4}
          fill="none"
          strokeWidth={2.4}
          stroke={`url(#${prefix}${CELL_WELL_MENISCUS_ID})`}
        />
      ) : null}
      {subtle ? (
        <circle
          data-cell-well-wall="open"
          cx={centre.x}
          cy={centre.y}
          r={outerRadius - OPEN_WALL_THICKNESS / 2}
          fill="none"
          strokeWidth={OPEN_WALL_THICKNESS}
          stroke={`url(#${prefix}${CELL_WELL_WALL_OPEN_ID})`}
        />
      ) : (
        <circle
          cx={centre.x}
          cy={centre.y}
          r={wallMidRadius}
          fill="none"
          strokeWidth={RECESSED_WALL_THICKNESS}
          stroke={`url(#${prefix}${liquid ? CELL_WELL_WALL_LIQUID_ID : CELL_WELL_WALL_FROST_ID})`}
        />
      )}
      {/* Liquid glass refraction: the cut wall catches a tapered coloured
          caustic where the pipe passes under the lip. */}
      {liquid && !subtle && stubOpacity > 0 ? (
        <>
          <path
            d={causticCrescentPath(
              centre,
              exit,
              innerRadius,
              outerRadius - 0.1,
              38,
            )}
            fillOpacity={0.32}
            style={{ fill: well.pipeColor }}
          />
          <path
            d={causticCrescentPath(
              centre,
              exit,
              innerRadius + 0.1,
              innerRadius + 1.5,
              28,
            )}
            fillOpacity={0.6}
            style={{ fill: `color-mix(in srgb, ${well.pipeColor} 35%, white)` }}
          />
        </>
      ) : null}
      {/* Inner bottom step of the glass slab. */}
      {subtle ? null : (
        <circle
          cx={centre.x}
          cy={centre.y}
          r={innerRadius}
          fill="none"
          strokeWidth={liquid ? 0.9 : 0.8}
          stroke={
            liquid ? `url(#${prefix}${CELL_WELL_INNER_SPEC_ID})` : undefined
          }
          style={liquid ? undefined : { stroke: WELL_INNER_STEP }}
        />
      )}
      {/* Outer top lip of the glass sheet. */}
      <circle
        cx={centre.x}
        cy={centre.y}
        r={outerRadius}
        fill="none"
        strokeWidth={subtle ? 0.75 : liquid ? 1.25 : 1}
        strokeOpacity={subtle ? 0.7 : undefined}
        stroke={`url(#${prefix}${liquid && !subtle ? CELL_WELL_SPECULAR_ID : CELL_WELL_EDGE_ID})`}
      />
    </g>
  );
}

/** The well's cut edge in the glass (flat mode), then the port's fitting. */
function WellRim({ well, liquid }: { well: StageWell; liquid: boolean }) {
  const { centre } = well;
  return (
    <g data-cell-well={well.key}>
      <circle
        cx={centre.x}
        cy={centre.y}
        r={WELL_RADIUS}
        fill={`url(#${CELL_WELL_SHADE_ID})`}
      />
      <circle
        cx={centre.x}
        cy={centre.y}
        r={WELL_RADIUS}
        fill="none"
        strokeWidth={liquid ? 1.5 : 1.25}
        stroke={`url(#${STAGE_PREFIX}${liquid ? CELL_WELL_SPECULAR_ID : CELL_WELL_EDGE_ID})`}
      />
      <ConnectorFitting
        centre={centre}
        color={well.portColor}
        sequence={well.portSequence}
        design="opus"
      />
    </g>
  );
}

/**
 * A flat well drawn on top of the frost instead of cut out of it: the floor
 * showing through and the stub rising in it. Used while a card moves, so the
 * frost mask stays put.
 */
function OpenWell({ well, design }: { well: StageWell; design: PipeDesign }) {
  const { centre } = well;
  return (
    <g data-cell-well={well.key}>
      <circle
        cx={centre.x}
        cy={centre.y}
        r={WELL_RADIUS}
        style={{ fill: FLOOR }}
      />
      <PipeBody
        design={design}
        {...stubPaths(centre, well.exit, WELL_RADIUS, well.pipeTwin)}
        color={well.pipeColor}
        sharp
      />
      <ConnectorFitting
        centre={centre}
        color={well.portColor}
        sequence={well.portSequence}
        design="opus"
      />
    </g>
  );
}

type PipeTone = "highlighted" | "dimmed" | "muted" | undefined;
type PipeEmphasis = (id: string) => PipeTone;
type PipePlane = "resting" | "moving" | "through" | "wipe";

/** Apply emphasis immediately so filtered planes repaint once per change. */
const PipeDrawing = React.memo(function PipeDrawing({
  pipe,
  design,
  plane,
  tone,
}: {
  pipe: DrawnPipe;
  design: PipeDesign;
  plane: PipePlane;
  tone: PipeTone;
}) {
  const sharp = plane === "through" || plane === "wipe";
  const emphasis = tone === "muted" ? 0.12 : tone === "dimmed" ? 0.32 : 1;
  const opacity =
    emphasis *
    (pipe.disabled ? 0.45 : 1) *
    (plane === "moving" ? DEPTH_OPACITY[pipe.depth] : 1);
  const girth =
    (sharp ? 1 : DEPTH_GIRTH[pipe.depth]) * (tone === "highlighted" ? 1.16 : 1);
  return (
    <g
      data-pipe={sharp || pipe.channel ? undefined : pipe.id}
      data-pipe-channel={sharp ? undefined : pipe.channel?.pipeIds.length}
      data-pipe-through={
        plane === "through" && !pipe.channel ? pipe.id : undefined
      }
      data-pipe-wipe={plane === "wipe" ? pipe.id : undefined}
      data-pipe-tone={tone}
      data-pipe-disabled={pipe.disabled ? "true" : undefined}
      opacity={opacity === 1 ? undefined : opacity}
      strokeDasharray={pipe.disabled ? "7 5" : undefined}
    >
      {plane === "resting" && pipe.crossings && emphasis === 1 ? (
        <g data-pipe-crossing="" fill="none" strokeLinecap="round">
          <g style={{ stroke: FLOOR }}>
            <path
              d={pipe.crossings}
              strokeWidth={24 * girth}
              strokeOpacity={0.18}
            />
            <path
              d={pipe.crossings}
              strokeWidth={19 * girth}
              strokeOpacity={0.3}
            />
          </g>
          <g stroke="black" transform="translate(0.5 1.25)">
            <path
              d={pipe.crossings}
              strokeWidth={15 * girth}
              strokeOpacity={0.12}
            />
          </g>
        </g>
      ) : null}
      <PipeBody
        design={design}
        {...(plane === "wipe" ? (pipe.fullPaths ?? pipe.paths) : pipe.paths)}
        color={pipe.color}
        girth={girth}
        sharp={sharp}
      />
    </g>
  );
});

/** A shared run is as visible as its most visible branch. */
function pipeTone(pipe: DrawnPipe, emphasis: PipeEmphasis): PipeTone {
  if (!pipe.channel) return emphasis(pipe.id);
  let result: PipeTone = "muted";
  for (const id of pipe.channel.pipeIds) {
    const tone = emphasis(id);
    if (tone === "highlighted" || tone === undefined) return tone;
    if (tone === "dimmed") result = tone;
  }
  return result;
}

/** Paint connected runs of the same colour as one SVG stroke. Otherwise
 * each arm's opaque glass wall cuts the neighbouring cores at the fork.
 * Picking and wiping always use the original individual paths. */
function channelPaint(pipes: readonly DrawnPipe[]) {
  const result: DrawnPipe[] = [];
  for (let i = 0; i < pipes.length;) {
    const first = pipes[i++]!;
    const tree = first.tree;
    if (!tree) {
      result.push(first);
      continue;
    }
    const start = i - 1;
    while (i < pipes.length && pipes[i]!.tree === tree) i++;
    const group = pipes.slice(start, i);

    if (
      group.length === 1 ||
      group.some(
        (p) =>
          p.disabled ||
          p.color !== first.color ||
          !!p.paths.twin !== !!first.paths.twin,
      )
    ) {
      result.push(...group);
      continue;
    }
    const stem = group.reverse()[0]!;
    result.push({
      ...stem,
      members: group,
      paths: {
        path: group.map((p) => p.paths.path).join(" "),
        twin: stem.paths.twin && group.map((p) => p.paths.twin).join(" "),
        centre: stem.paths.centre && group.map((p) => p.paths.centre).join(" "),
      },
      crossings: group.map((p) => p.crossings).join(""),
    });
  }
  return result;
}

/** A pan or a drag frame leaves the resting bodies alone. */
const PipeLayer = React.memo(function PipeLayer({
  pipes,
  design,
  plane,
  emphasis,
}: {
  pipes: readonly DrawnPipe[];
  design: PipeDesign;
  plane: PipePlane;
  emphasis: PipeEmphasis;
}) {
  // Split a compound stroke only when highlighting a subset of its arms.
  const paint = pipes.flatMap((pipe) => {
    if (!pipe.members) return pipe;
    const tone = pipeTone(pipe, emphasis);
    return pipe.members.some((member) => pipeTone(member, emphasis) !== tone)
      ? pipe.members
      : pipe;
  });
  return (
    <>
      {paint.map((pipe) => (
        <PipeDrawing
          key={(pipe.channel ? "channel:" : "pipe:") + pipe.id}
          pipe={pipe}
          design={design}
          plane={plane}
          tone={pipeTone(pipe, emphasis)}
        />
      ))}
    </>
  );
});

/** The floor and the three resting pipe layers, deepest first. */
const RestingUnderlay = React.memo(function RestingUnderlay({
  x,
  y,
  zoom,
  viewSize,
  blur,
  liquid,
  grid,
  cellSize,
  layers,
  design,
  emphasis,
}: {
  x: number;
  y: number;
  zoom: number;
  viewSize: StageViewSize;
  blur: number;
  liquid: boolean;
  grid: boolean;
  cellSize: number;
  layers: PipeLayers;
  design: PipeDesign;
  emphasis: PipeEmphasis;
}) {
  const transform = svgPlaneTransform(x, y, zoom);
  const viewBox = pipePlaneViewBox(viewSize);
  return (
    <>
      <div
        aria-hidden="true"
        {...stylex.props(s.floor)}
        style={{ backgroundColor: FLOOR }}
      >
        {grid ? (
          <svg {...stylex.props(s.floorGrid)}>
            <defs>
              <pattern
                id={CELL_GRID_PATTERN_ID}
                width={cellSize}
                height={cellSize}
                patternUnits="userSpaceOnUse"
                patternTransform={`translate(${x} ${y}) scale(${zoom})`}
              >
                <path
                  d={`M ${cellSize} 0 L 0 0 0 ${cellSize}`}
                  fill="none"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  style={{ stroke: tokens.colorGrid }}
                />
              </pattern>
            </defs>
            <rect
              width="100%"
              height="100%"
              fill={`url(#${CELL_GRID_PATTERN_ID})`}
            />
          </svg>
        ) : null}
      </div>
      {DEPTHS_DEEPEST_FIRST.map((depth) =>
        layers[depth].length === 0 ? null : (
          <div
            key={depth}
            aria-hidden="true"
            {...stylex.props(s.boundedPlane, s.pipes)}
            style={{
              filter: depthFilter(blur, liquid, depth, zoom),
              opacity: DEPTH_OPACITY[depth],
            }}
          >
            <svg {...stylex.props(s.boundedPlaneSvg)} viewBox={viewBox}>
              <g transform={transform}>
                <PipeLayer
                  pipes={layers[depth]}
                  design={design}
                  plane="resting"
                  emphasis={emphasis}
                />
              </g>
            </svg>
          </div>
        ),
      )}
    </>
  );
});

/** Flat wells as holes, in currentColor, for both glass masks. */
const WellHoles = React.memo(function WellHoles({
  wells,
}: {
  wells: readonly StageWell[];
}) {
  return (
    <g>
      {wells.map((well) => (
        <circle
          key={well.key}
          cx={well.centre.x}
          cy={well.centre.y}
          r={WELL_RADIUS}
          fill="currentColor"
        />
      ))}
    </g>
  );
});

/** Recessed wells' feathered bevel, cut into the frost mask. */
const WellFrostCuts = React.memo(function WellFrostCuts({
  wells,
}: {
  wells: readonly StageWell[];
}) {
  return (
    <g>
      {wells.map((well) => (
        <circle
          key={well.key}
          cx={well.centre.x}
          cy={well.centre.y}
          r={RECESSED_FEATHER_RADIUS}
          fill={`url(#${CELL_WELL_FROST_CUT_ID})`}
        />
      ))}
    </g>
  );
});

/** Where each flat well's lip refracts: a ring around it, in flow units. */
const WellLensMasks = React.memo(function WellLensMasks({
  wells,
}: {
  wells: readonly StageWell[];
}) {
  return (
    <>
      {wells.map(({ key, centre }) => (
        <mask
          key={key}
          id={lensMaskId(key)}
          maskUnits="userSpaceOnUse"
          x={centre.x - LENS_RADIUS}
          y={centre.y - LENS_RADIUS}
          width={LENS_RADIUS * 2}
          height={LENS_RADIUS * 2}
        >
          <circle
            cx={centre.x}
            cy={centre.y}
            r={LENS_RADIUS}
            fill={`url(#${CELL_LENS_RING_ID})`}
          />
        </mask>
      ))}
    </>
  );
});

/** Sharp stubs seen through flat wells; the clear mask shows only the holes. */
const WellStubs = React.memo(function WellStubs({
  wells,
  design,
}: {
  wells: readonly StageWell[];
  design: PipeDesign;
}) {
  return (
    <g>
      {wells.map((well) => (
        <PipeBody
          key={well.key}
          design={design}
          {...stubPaths(well.centre, well.exit, WELL_RADIUS, well.pipeTwin)}
          color={well.pipeColor}
          sharp
        />
      ))}
    </g>
  );
});

/** Every resting well's art over the sheet: recessed bores or flat rims. */
const WellArt = React.memo(function WellArt({
  wells,
  flat,
  liquid,
  design,
}: {
  wells: readonly StageWell[];
  flat: boolean;
  liquid: boolean;
  design: PipeDesign;
}) {
  if (!flat) {
    return (
      <g>
        {wells.map((well) => (
          <RecessedWell
            key={well.key}
            well={well}
            liquid={liquid}
            design={design}
            prefix={STAGE_PREFIX}
          />
        ))}
      </g>
    );
  }
  return (
    <>
      {/* Under a well's lip lies only its own stub (the first turn is further
          out), so the refraction draws that stub magnified. */}
      {liquid ? (
        <g>
          {wells.map((well) => (
            <g key={well.key} mask={`url(#${lensMaskId(well.key)})`}>
              <PipeBody
                design={design}
                {...stubPaths(
                  well.centre,
                  well.exit,
                  LENS_RADIUS,
                  well.pipeTwin,
                )}
                color={well.pipeColor}
                girth={LENS_ZOOM}
              />
            </g>
          ))}
        </g>
      ) : null}
      <g>
        {wells.map((well) => (
          <WellRim key={well.key} well={well} liquid={liquid} />
        ))}
      </g>
    </>
  );
});

/** The frost wiped off along a pipe: a soft wide band and a firm core. */
function WipeStrokes({ path, intensity }: { path: string; intensity: number }) {
  return (
    <>
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeOpacity={intensity * 0.35}
        strokeWidth={PIPE_WIDTH + 18}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeOpacity={intensity}
        strokeWidth={PIPE_WIDTH + 9}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </>
  );
}

/**
 * The discs the cards' punched holes cut, taken from the pipes' own ends: in
 * punched mode every pipe is carried on into the centre of the hole it serves,
 * so each end is a hole's centre. Deduplicated, so a hole shared by two pipes
 * is cut once. One path avoids WebKit's per-circle clip cost while panning;
 * all subpaths use the same winding so overlaps union under the nonzero rule.
 */
function throughHolePath(pipes: readonly StagePipe[]): string {
  const holes: Point[] = [];
  const seen = new Set<string>();
  const r = PUNCH_OUTER_RADIUS;
  for (const pipe of pipes) {
    for (const end of [pipe.points[0], pipe.points[pipe.points.length - 1]]) {
      if (!end) continue;
      const key = `${Math.round(end.x * 2)},${Math.round(end.y * 2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      holes.push(end);
    }
  }
  return holes
    .map(
      (end) =>
        `M${end.x - r} ${end.y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`,
    )
    .join(" ");
}

/**
 * The pipes seen through the cards' punched holes: the same drawn pipes as
 * the floor's, sharp, clipped to the holes' discs. Drawn over the frost and
 * under the cards, so a hole in a plate shows the pipe that runs beneath it —
 * the pipe itself, not a stub painted in its place.
 */
const ThroughPlane = React.memo(function ThroughPlane({
  x,
  y,
  zoom,
  viewSize,
  clipId,
  pipes,
  holePath,
  design,
  emphasis,
}: {
  x: number;
  y: number;
  zoom: number;
  viewSize: StageViewSize;
  /** Fixed per plane: one id for the resting copy, one for the moving one. */
  clipId: string;
  pipes: readonly DrawnPipe[];
  holePath: string;
  design: PipeDesign;
  emphasis: PipeEmphasis;
}) {
  if (pipes.length === 0 || holePath === "") return null;
  return (
    <div aria-hidden="true" {...stylex.props(s.boundedPlane, s.through)}>
      <svg
        {...stylex.props(s.boundedPlaneSvg)}
        viewBox={pipePlaneViewBox(viewSize)}
      >
        <defs>
          <clipPath id={clipId}>
            <path d={holePath} />
          </clipPath>
        </defs>
        <g transform={svgPlaneTransform(x, y, zoom)}>
          <g clipPath={`url(#${clipId})`}>
            <PipeLayer
              pipes={pipes}
              design={design}
              plane="through"
              emphasis={emphasis}
            />
          </g>
        </g>
      </svg>
    </div>
  );
});

/**
 * The frosted sheet with the resting wells cut out of it. One set of shapes
 * in currentColor (flat holes and the wiped strip) cuts the frost in black and
 * lets the sharp pipes through in white.
 */
const RestingGlassPlane = React.memo(function RestingGlassPlane({
  x,
  y,
  zoom,
  liquid,
  flat,
  frost,
  design,
  pipes,
  wells,
  wipedPipeId,
  wipedIntensity,
}: {
  x: number;
  y: number;
  zoom: number;
  liquid: boolean;
  flat: boolean;
  frost: number;
  design: PipeDesign;
  pipes: readonly DrawnPipe[];
  wells: readonly StageWell[];
  wipedPipeId: string | null;
  wipedIntensity: number;
}) {
  const wiped =
    wipedPipeId !== null && wipedIntensity > 0
      ? pipes.find((pipe) => !pipe.channel && pipe.id === wipedPipeId)
      : undefined;
  const wipePaths = wiped?.fullPaths ?? wiped?.paths;
  // Nothing is cut out of the frost and no well art is drawn. A viewport veil
  // matches the masked rect and skips the sheet's GPU-sized masks.
  if (wells.length === 0 && wiped === undefined) {
    if (frost <= 0) return null;
    return (
      <div
        aria-hidden="true"
        data-cell-frost-veil="true"
        {...stylex.props(s.veil, s.glass)}
        style={{ backgroundColor: tokens.colorBg, opacity: frost }}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      {...stylex.props(s.plane, s.glass)}
      style={{ transform: planeTransform(x, y, zoom) }}
    >
      <svg {...stylex.props(s.planeSvg)}>
        <defs>
          <g id={CELL_WELL_SHAPES_ID}>
            {flat ? <WellHoles wells={wells} /> : null}
            {wipePaths ? (
              <WipeStrokes
                path={wipePaths.centre ?? wipePaths.path}
                intensity={wipedIntensity}
              />
            ) : null}
          </g>
          {/* Recessed bevel: clear inside the bore, easing softly into full
              frost across the lip. */}
          <radialGradient id={CELL_WELL_FROST_CUT_ID}>
            <stop
              offset={RECESSED_INNER_RADIUS / RECESSED_FEATHER_RADIUS}
              stopColor="black"
              stopOpacity={1}
            />
            <stop
              offset={RECESSED_OUTER_RADIUS / RECESSED_FEATHER_RADIUS}
              stopColor="black"
              stopOpacity={0.55}
            />
            <stop offset="0.9" stopColor="black" stopOpacity={0.14} />
            <stop offset="1" stopColor="black" stopOpacity={0} />
          </radialGradient>
          <mask id={CELL_FROST_MASK_ID} maskUnits="userSpaceOnUse" {...SHEET}>
            <rect {...SHEET} fill="white" />
            <use href={`#${CELL_WELL_SHAPES_ID}`} style={{ color: "black" }} />
            {flat ? null : <WellFrostCuts wells={wells} />}
          </mask>
          <mask id={CELL_CLEAR_MASK_ID} maskUnits="userSpaceOnUse" {...SHEET}>
            <rect {...SHEET} fill="black" />
            <use href={`#${CELL_WELL_SHAPES_ID}`} style={{ color: "white" }} />
          </mask>
          {/* Light from above: the glass shades the top of a flat well and its
              bottom edge glints. */}
          <radialGradient id={CELL_WELL_SHADE_ID} cx="50%" cy="74%" r="74%">
            <stop offset="58%" stopColor="black" stopOpacity={0} />
            <stop offset="100%" stopColor="black" stopOpacity={0.38} />
          </radialGradient>
          <WellGradients prefix={STAGE_PREFIX} />
          {/* The refracting lip (flat mode): clear right at the well's edge,
              fading into the frost further out. */}
          <radialGradient id={CELL_LENS_RING_ID}>
            <stop
              offset={WELL_RADIUS / LENS_RADIUS - 0.02}
              stopColor="white"
              stopOpacity={0}
            />
            <stop
              offset={WELL_RADIUS / LENS_RADIUS}
              stopColor="white"
              stopOpacity={0.95}
            />
            <stop offset="0.8" stopColor="white" stopOpacity={0.45} />
            <stop offset="1" stopColor="white" stopOpacity={0} />
          </radialGradient>
          {flat && liquid ? <WellLensMasks wells={wells} /> : null}
        </defs>
        <rect
          {...SHEET}
          mask={`url(#${CELL_FROST_MASK_ID})`}
          fillOpacity={frost}
          style={{ fill: tokens.colorBg }}
        />
        <g mask={`url(#${CELL_CLEAR_MASK_ID})`}>
          {flat ? <WellStubs wells={wells} design={design} /> : null}
          {wiped ? (
            <PipeDrawing
              pipe={wiped}
              design={design}
              plane="wipe"
              tone="highlighted"
            />
          ) : null}
        </g>
        <WellArt wells={wells} flat={flat} liquid={liquid} design={design} />
      </svg>
    </div>
  );
});

interface HitHandlers {
  onHover: (pipe: DrawnPipe | null) => void;
  onSelect: (pipe: DrawnPipe, event: React.MouseEvent) => void;
}

/** Invisible wide strokes along the resting pipes, for hover and select. */
const HitPaths = React.memo(function HitPaths({
  pipes,
  onHover,
  onSelect,
}: {
  pipes: readonly DrawnPipe[];
} & HitHandlers) {
  return (
    <>
      {pipes.map((pipe) => (
        <path
          key={(pipe.channel ? "channel:" : "pipe:") + pipe.id}
          data-pipe-hit={pipe.channel ? undefined : pipe.id}
          data-pipe-channel-hit={pipe.channel?.pipeIds.length}
          d={pipe.paths.centre ?? pipe.paths.path}
          fill="none"
          stroke="transparent"
          strokeWidth={pipe.channel ? undefined : HIT_WIDTH}
          {...stylex.props(s.hitPath)}
          onPointerEnter={() => onHover(pipe)}
          onPointerLeave={() => onHover(null)}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(pipe, event);
          }}
        >
          {pipe.channel && pipe.channel.pipeIds.length > 1 ? (
            <title>
              {t("canvas.channel.count", {
                count: pipe.channel.pipeIds.length,
              })}{" "}
              · {t("canvas.channel.choose")}
            </title>
          ) : null}
        </path>
      ))}
    </>
  );
});

/** Hit targets under the cards, so a card always wins the pointer. */
const PipeHitPlane = React.memo(function PipeHitPlane({
  x,
  y,
  zoom,
  pipes,
  dragging,
  onHover,
  onSelect,
}: {
  x: number;
  y: number;
  zoom: number;
  pipes: readonly DrawnPipe[];
  dragging: boolean;
} & HitHandlers) {
  return (
    <svg aria-hidden="true" {...stylex.props(s.hitSvg)}>
      {/* The paths inherit pointer-events, so a drag switches them off
          without re-rendering them. */}
      <g
        transform={`translate(${x} ${y}) scale(${zoom})`}
        strokeWidth={Math.max(HIT_WIDTH, MIN_CHANNEL_HIT_PX / zoom)}
        style={{ pointerEvents: dragging ? "none" : "stroke" }}
      >
        <HitPaths pipes={pipes} onHover={onHover} onSelect={onSelect} />
      </g>
    </svg>
  );
});

/** Layers 1 to 3 and the wiring preview of the cell canvas. */
export function CellGlassStage({
  viewport,
  viewSize,
  look,
  restingPipes,
  channels,
  onChannelSelect,
  restingWells,
  movingPipes,
  movingWells,
  highlightedPipeIds,
  mutedPipeIds,
  wipedPipeId,
  wipedIntensity,
  cellSize,
  dragging,
  onPipeHover,
  onPipeSelect,
}: CellGlassStageProps) {
  const { x, y, zoom } = viewport;
  const liquid = look.material === "liquid";
  const flat = look.well === "flat";
  // Punched ports are the cards' own holes: no well in the glass.
  const punched = look.well === "punched";
  const stageRestingWells = punched ? NO_WELLS : restingWells;
  const stageMovingWells = punched ? NO_WELLS : movingWells;
  const design = pipeDesign(look.pipe, "opus");
  const blur = design === "line" ? 0 : look.blur;
  const radius = pipeCornerRadius(look.corners);
  const transform = planeTransform(x, y, zoom);
  const svgTransform = svgPlaneTransform(x, y, zoom);
  const viewBox = pipePlaneViewBox(viewSize);

  // Resting props keep their identity across drag frames, so these do too.
  const restingDrawn = React.useMemo(
    () => drawPipes(restingPipes, radius, channels, design !== "line"),
    [restingPipes, radius, channels, design],
  );
  const restingLayers = React.useMemo<PipeLayers>(
    () => [
      channelPaint(restingDrawn.filter((pipe) => pipe.depth === 0)),
      channelPaint(restingDrawn.filter((pipe) => pipe.depth === 1)),
      channelPaint(restingDrawn.filter((pipe) => pipe.depth === 2)),
    ],
    [restingDrawn],
  );
  const movingDrawn = React.useMemo(
    () => drawPipes(movingPipes, radius),
    [movingPipes, radius],
  );
  // Keep the hit paths and the sharp wipe inside the isolated graph.
  const interactivePipes = React.useMemo(() => {
    if (!mutedPipeIds?.size) return restingDrawn;
    const visible: DrawnPipe[] = [];
    for (const pipe of restingDrawn) {
      if (!pipe.channel) {
        if (!mutedPipeIds.has(pipe.id)) visible.push(pipe);
        continue;
      }
      const pipeIds = pipe.channel.pipeIds.filter(
        (id) => !mutedPipeIds.has(id),
      );
      if (pipeIds.length)
        visible.push({ ...pipe, channel: { ...pipe.channel, pipeIds } });
    }
    return visible;
  }, [restingDrawn, mutedPipeIds]);
  const [hoveredChannel, setHoveredChannel] = React.useState<DrawnPipe | null>(
    null,
  );
  const channelFocus = React.useMemo(
    () =>
      hoveredChannel && interactivePipes.includes(hoveredChannel)
        ? new Set(hoveredChannel.channel?.pipeIds)
        : null,
    [hoveredChannel, interactivePipes],
  );
  const focus = channelFocus ?? highlightedPipeIds;
  const emphasis = React.useCallback<PipeEmphasis>(
    (id) => {
      if (mutedPipeIds?.has(id)) return "muted";
      if (!focus?.size) return undefined;
      return focus.has(id) ? "highlighted" : "dimmed";
    },
    [focus, mutedPipeIds],
  );
  const activeWipe =
    wipedPipeId !== null && emphasis(wipedPipeId) !== "dimmed"
      ? wipedPipeId
      : null;

  // The pipes seen through the punched holes, with the holes taken from the
  // pipes' own ends. Resting keeps its identity across drag frames; the
  // moving copy is rebuilt each frame, from the few moving pipes.
  const restingThroughHolePath = React.useMemo(
    () => (punched ? throughHolePath(restingPipes) : ""),
    [punched, restingPipes],
  );
  const movingThroughHolePath = React.useMemo(
    () => (punched ? throughHolePath(movingPipes) : ""),
    [punched, movingPipes],
  );

  // Stable handlers, so a caller's inline callbacks do not re-render the hits.
  const hoverRef = React.useRef(onPipeHover);
  const selectRef = React.useRef(onPipeSelect);
  const channelRef = React.useRef(onChannelSelect);
  React.useLayoutEffect(() => {
    hoverRef.current = onPipeHover;
    selectRef.current = onPipeSelect;
    channelRef.current = onChannelSelect;
  });
  const handleHover = React.useCallback((pipe: DrawnPipe | null) => {
    setHoveredChannel(pipe?.channel ? pipe : null);
    hoverRef.current?.(pipe && !pipe.channel ? pipe.id : null);
  }, []);
  const handleSelect = React.useCallback<HitHandlers["onSelect"]>(
    (pipe, event) => {
      const ids = pipe.channel?.pipeIds;
      if (ids && ids.length > 1) {
        setHoveredChannel(null);
        channelRef.current?.(ids, { x: event.clientX, y: event.clientY });
      } else {
        selectRef.current?.(ids?.[0] ?? pipe.id);
      }
    },
    [],
  );

  return (
    <>
      <RestingUnderlay
        x={x}
        y={y}
        zoom={zoom}
        viewSize={viewSize}
        blur={blur}
        liquid={liquid}
        grid={look.grid}
        cellSize={cellSize}
        layers={restingLayers}
        design={design}
        emphasis={emphasis}
      />
      {/* Pipes of a dragged card, in their own blurred plane under the frost,
          so a drag frame leaves the resting layers alone. */}
      {movingDrawn.length > 0 ? (
        <div
          aria-hidden="true"
          {...stylex.props(s.boundedPlane, s.pipes)}
          style={{ filter: depthFilter(blur, liquid, 0, zoom) }}
        >
          <svg {...stylex.props(s.boundedPlaneSvg)} viewBox={viewBox}>
            <g transform={svgTransform}>
              <PipeLayer
                pipes={movingDrawn}
                design={design}
                plane="moving"
                emphasis={emphasis}
              />
            </g>
          </svg>
        </div>
      ) : null}
      <RestingGlassPlane
        x={x}
        y={y}
        zoom={zoom}
        liquid={liquid}
        flat={flat}
        frost={look.frost}
        design={design}
        pipes={interactivePipes}
        wells={stageRestingWells}
        wipedPipeId={activeWipe}
        wipedIntensity={wipedIntensity}
      />
      {punched ? (
        <ThroughPlane
          x={x}
          y={y}
          zoom={zoom}
          viewSize={viewSize}
          clipId={`${STAGE_PREFIX}through-resting`}
          pipes={restingDrawn}
          holePath={restingThroughHolePath}
          design={design}
          emphasis={emphasis}
        />
      ) : null}
      {punched ? (
        <ThroughPlane
          x={x}
          y={y}
          zoom={zoom}
          viewSize={viewSize}
          clipId={`${STAGE_PREFIX}through-moving`}
          pipes={movingDrawn}
          holePath={movingThroughHolePath}
          design={design}
          emphasis={emphasis}
        />
      ) : null}
      {/* Wells of a dragged card, drawn over the frost so a drag frame leaves
          the sheet's masks and the resting wells untouched. */}
      {stageMovingWells.length > 0 ? (
        <div
          aria-hidden="true"
          {...stylex.props(s.plane, s.movingOver)}
          style={{ transform }}
        >
          <svg {...stylex.props(s.planeSvg)}>
            <DragGradients />
            {stageMovingWells.map((well) =>
              flat ? (
                <OpenWell key={well.key} well={well} design={design} />
              ) : (
                <RecessedWell
                  key={well.key}
                  well={well}
                  liquid={liquid}
                  design={design}
                  prefix={DRAG_PREFIX}
                  withFloor
                />
              ),
            )}
          </svg>
        </div>
      ) : null}
      <PipeHitPlane
        x={x}
        y={y}
        zoom={zoom}
        pipes={interactivePipes}
        dragging={dragging}
        onHover={handleHover}
        onSelect={handleSelect}
      />
    </>
  );
}

/**
 * The pipe being wired: sharp over the frost, under the cards. Render it after
 * any under-card layer and before the cards, so it lies between the two.
 */
export function CellConnectionPreview({
  viewport,
  look,
  preview,
}: {
  viewport: StageViewport;
  look: CellGlassLook;
  preview: LiveConnectionPreview | null;
}) {
  if (!preview) return null;
  const design = pipeDesign(look.pipe, "opus");
  const radius = pipeCornerRadius(look.corners);
  return (
    <div
      aria-hidden="true"
      data-cell-connection-preview="true"
      {...stylex.props(s.plane, s.preview)}
      style={{
        transform: planeTransform(viewport.x, viewport.y, viewport.zoom),
      }}
    >
      <svg {...stylex.props(s.planeSvg)}>
        <g opacity={PREVIEW_OPACITY}>
          <PipeBody
            design={design}
            {...(preview.sequence
              ? twinPaths(preview.points, radius)
              : { path: pipePath(preview.points, radius) })}
            color={preview.color}
            sharp
          />
          <ConnectorFitting
            centre={preview.cursor}
            color={preview.color}
            sequence={preview.sequence}
            design="opus"
          />
        </g>
      </svg>
    </div>
  );
}
