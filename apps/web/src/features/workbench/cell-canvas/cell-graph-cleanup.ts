/**
 * Size the cards, arrange each wired experiment, and emit a reversible diff.
 *
 * A person drops cards where they think, then the graph rots: a markdown card
 * stretched to 1200px beside an operator nobody can scan, two lanes crossing
 * because a wire left the lower port and entered the upper one, a service
 * provider holding a column open for the one card it ever served. This module
 * decides where every card should sit and how big it should be, and returns the
 * difference as authoring commands plus the new presentation state. It never
 * mutates what it was handed, and every value it overwrites it first records in
 * a snapshot that `buildCleanupUndoPlan` turns back into the original graph.
 *
 * Six phases, in order: choose the cards in scope, size them canonically
 * *before* the scene is built so ports land on their post-resize rows, read the
 * flow that wires them, rank and lane that flow, turn ranks into cell
 * coordinates, and emit the minimal diff.
 */
import type { NodeRegistry, NodeSpec, SavedGraphOrigin } from "@/lib/api";

import {
  presentationFromArtifactViewers,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../artifacts/artifact-viewer";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import {
  clampAnnotationLayout,
  type AnnotationLayout,
  type AnnotationNode,
} from "../authoring/annotations";
import {
  COLLECTION_OPERATOR_ID,
  isCollectionSpec,
} from "../authoring/collection-spec";
import type {
  AuthoredGraphAgent,
  AuthoredGraphDocument,
  AuthoredGraphNode,
  GraphCommand,
} from "../authoring/graph-document";
import {
  resolveGraphSemantics,
  type ResolvedGraphSemantics,
} from "../authoring/graph-semantics";
import {
  serializeNodeLayout,
  type SavedNodeLayout,
  type WorkflowNodeLayout,
} from "../authoring/node-layout";
import { isServiceProviderNode } from "../authoring/types";
import type {
  ArtifactCardSurfaceData,
  ArtifactPreviewKind,
} from "./cell-contracts";

import { targetPortId } from "./cell-adapter-shared";
import {
  cellGraphFromAuthoredDocument,
  graphCommandsFromCellMovesForDocument,
  type CellNodeRunState,
  type CellOriginLink,
  type CellViewerImages,
} from "./cell-document-adapter";
import {
  CELL_SIZE,
  FIRST_PORT_ROW,
  cellToWorldOrigin,
  findPipeEndPort,
  type CellCardModel,
} from "./cell-model";
import {
  arrangeExperiments,
  resolveCollisions,
  type Placement,
} from "./cleanup/placement";
import type { LayoutCard, FlowEdge } from "./cleanup/layers";
import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  type CellCleanupCardSizePreset,
  type CellCleanupParams,
  type CellCleanupUndoSnapshot,
} from "./cleanup/contract";
import { FRAME_PADDING_CELLS } from "./section-frames";

/** What the cleanup knows about one card's live value, keyed by its producer. */
type ViewerOutputValue = {
  artifactTypeId: string;
  schemaVersion?: number;
  shape: "one" | "many";
};

/** A point the caller resolved for one card's picture, when it has one. */
type NaturalSize = { width: number; height: number };

export interface CellCleanupOptions {
  /**
   * When 2 or more foreground cards (nodes, agents, or artifact viewers) are in
   * this set, only those cards are resized and repositioned, anchored at their
   * current top-left cell bounding box. Otherwise the entire open graph is
   * cleaned up starting at safe origin (col: 4, row: 5 -> x: 100, y: 125) so
   * the top-left GraphSwitcher chrome never overlaps cards.
   */
  readonly selectedCardIds?: ReadonlySet<string>;
  /** Resize cards to canonical type-based dimensions before positioning (default: true). */
  readonly resizeCards?: boolean;
  /** Tunable layout & sizing parameters; omitted fields fall back to defaults. */
  readonly params?: Partial<CellCleanupParams>;
  readonly nodeRunState?: Readonly<Record<string, CellNodeRunState>>;
  readonly collapsedAppendices?: ReadonlySet<string>;
  readonly configSections?: Readonly<
    Record<string, Readonly<Record<string, boolean>>>
  >;
  readonly viewerImages?: ReadonlyMap<string, CellViewerImages>;
  readonly viewerOutputValues?: ReadonlyMap<string, ViewerOutputValue>;
}

export interface CellCleanupPlan {
  /** Authoring commands to apply in one batch (move_nodes, update_node_layout, update_edge, configure_agent). */
  readonly graphCommands: readonly GraphCommand[];
  /** Updated ArtifactViewerCanvasState (viewers, viewer edges with cleared routeOffsets, annotations). */
  readonly nextArtifactViewers: ArtifactViewerCanvasState;
  /** Number of foreground cards touched by the cleanup. */
  readonly affectedCardCount: number;
  /** Number of wired experiments (connected components of >= 2 cards) arranged. */
  readonly experimentCount: number;
  /** Bounding box in world pixels of all cards moved/sized by this cleanup. */
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  /** Snapshot that `buildCleanupUndoPlan` uses to restore pre-cleanup positions and layouts. */
  readonly undoSnapshot: CellCleanupUndoSnapshot;
  /** True when at least one command or viewer/annotation change was produced. */
  readonly changed: boolean;
}

// --- The gaps ---------------------------------------------------------------

const PARKED_GAP_X_CELLS = 3;
const PARKED_GAP_Y_CELLS = 3;
/** 1800px of parked cards, then the strip wraps rather than run off the world. */
const PARKED_MAX_ROW_WIDTH_CELLS = 72;

/** The unscoped cleanup's origin: clear of the GraphSwitcher pill at top-left. */
const SAFE_ORIGIN_COL = 4;
const SAFE_ORIGIN_ROW = 5;

/** An appendix the author opened stays, but never taller than six cells. */
const MAX_CANONICAL_APPENDIX_PX = 6 * CELL_SIZE;
const AGENT_CANONICAL_WIDTH_PX = 14 * CELL_SIZE;
const AGENT_CANONICAL_HEIGHT_PX = 12 * CELL_SIZE;
const AGENT_TALL_HEIGHT_PX = 16 * CELL_SIZE;
/** Past two linked tools and cards an agent's roster needs a taller box. */
const AGENT_TALL_LINK_COUNT = 2;

const TIFF_WIDTH_PX = 16 * CELL_SIZE;
/** A picture with no pixels yet falls back to a 4:3-ish plate, 400 × 350. */
const TIFF_FALLBACK_HEIGHT_PX = 14 * CELL_SIZE;
const TABLE_WIDTH_PX = 20 * CELL_SIZE;
const TABLE_HEIGHT_PX = 12 * CELL_SIZE;
const MAP_WIDTH_PX = 18 * CELL_SIZE;
const MAP_HEIGHT_PX = 14 * CELL_SIZE;
const PROSE_WIDTH_PX = 16 * CELL_SIZE;
const PROSE_HEIGHT_PX = 12 * CELL_SIZE;
const SCALAR_WIDTH_PX = 10 * CELL_SIZE;
const SCALAR_HEIGHT_PX = 5 * CELL_SIZE;
const FILE_WIDTH_PX = 8 * CELL_SIZE;
const FILE_HEIGHT_PX = 4 * CELL_SIZE;
/** Short scalars a compact card holds whole. */
const COMPACT_SCALAR_TYPES: ReadonlySet<string> = new Set([
  "scalar.integer",
  "scalar.number",
  "scalar.boolean",
]);

interface CardSizeProfile {
  readonly maxAppendixPx: number;
  readonly agentWidthPx: number;
  readonly agentHeightPx: number;
  readonly agentTallHeightPx: number;
  readonly tiffWidthPx: number;
  readonly tiffFallbackHeightPx: number;
  readonly tableWidthPx: number;
  readonly tableHeightPx: number;
  readonly mapWidthPx: number;
  readonly mapHeightPx: number;
  readonly proseWidthPx: number;
  readonly proseHeightPx: number;
  readonly scalarWidthPx: number;
  readonly scalarHeightPx: number;
  readonly fileWidthPx: number;
  readonly fileHeightPx: number;
}

const CARD_SIZE_PROFILES: Record<CellCleanupCardSizePreset, CardSizeProfile> = {
  compact: {
    maxAppendixPx: 4 * CELL_SIZE,
    agentWidthPx: 12 * CELL_SIZE,
    agentHeightPx: 10 * CELL_SIZE,
    agentTallHeightPx: 13 * CELL_SIZE,
    tiffWidthPx: 12 * CELL_SIZE,
    tiffFallbackHeightPx: 10 * CELL_SIZE,
    tableWidthPx: 16 * CELL_SIZE,
    tableHeightPx: 10 * CELL_SIZE,
    mapWidthPx: 14 * CELL_SIZE,
    mapHeightPx: 11 * CELL_SIZE,
    proseWidthPx: 12 * CELL_SIZE,
    proseHeightPx: 9 * CELL_SIZE,
    scalarWidthPx: 8 * CELL_SIZE,
    scalarHeightPx: 4 * CELL_SIZE,
    fileWidthPx: 8 * CELL_SIZE,
    fileHeightPx: 4 * CELL_SIZE,
  },
  default: {
    maxAppendixPx: MAX_CANONICAL_APPENDIX_PX,
    agentWidthPx: AGENT_CANONICAL_WIDTH_PX,
    agentHeightPx: AGENT_CANONICAL_HEIGHT_PX,
    agentTallHeightPx: AGENT_TALL_HEIGHT_PX,
    tiffWidthPx: TIFF_WIDTH_PX,
    tiffFallbackHeightPx: TIFF_FALLBACK_HEIGHT_PX,
    tableWidthPx: TABLE_WIDTH_PX,
    tableHeightPx: TABLE_HEIGHT_PX,
    mapWidthPx: MAP_WIDTH_PX,
    mapHeightPx: MAP_HEIGHT_PX,
    proseWidthPx: PROSE_WIDTH_PX,
    proseHeightPx: PROSE_HEIGHT_PX,
    scalarWidthPx: SCALAR_WIDTH_PX,
    scalarHeightPx: SCALAR_HEIGHT_PX,
    fileWidthPx: FILE_WIDTH_PX,
    fileHeightPx: FILE_HEIGHT_PX,
  },
  roomy: {
    maxAppendixPx: 8 * CELL_SIZE,
    agentWidthPx: 18 * CELL_SIZE,
    agentHeightPx: 14 * CELL_SIZE,
    agentTallHeightPx: 18 * CELL_SIZE,
    tiffWidthPx: 20 * CELL_SIZE,
    tiffFallbackHeightPx: 17 * CELL_SIZE,
    tableWidthPx: 24 * CELL_SIZE,
    tableHeightPx: 15 * CELL_SIZE,
    mapWidthPx: 22 * CELL_SIZE,
    mapHeightPx: 17 * CELL_SIZE,
    proseWidthPx: 20 * CELL_SIZE,
    proseHeightPx: 15 * CELL_SIZE,
    scalarWidthPx: 12 * CELL_SIZE,
    scalarHeightPx: 6 * CELL_SIZE,
    fileWidthPx: 10 * CELL_SIZE,
    fileHeightPx: 4 * CELL_SIZE,
  },
};

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function resolveCleanupParams(options: CellCleanupOptions): CellCleanupParams {
  const input = options.params ?? {};
  const resizeCards =
    input.resizeCards ??
    options.resizeCards ??
    DEFAULT_CELL_CLEANUP_PARAMS.resizeCards;
  const cardSize: CellCleanupCardSizePreset =
    input.cardSize === "compact" ||
    input.cardSize === "default" ||
    input.cardSize === "roomy"
      ? input.cardSize
      : DEFAULT_CELL_CLEANUP_PARAMS.cardSize;
  return {
    algorithm: input.algorithm ?? DEFAULT_CELL_CLEANUP_PARAMS.algorithm,
    resizeCards,
    cardSize,
    columnGapCells: clampInt(
      input.columnGapCells,
      DEFAULT_CELL_CLEANUP_PARAMS.columnGapCells,
      2,
      12,
    ),
    laneGapCells: clampInt(
      input.laneGapCells,
      DEFAULT_CELL_CLEANUP_PARAMS.laneGapCells,
      1,
      10,
    ),
    stackGapCells: clampInt(
      input.stackGapCells,
      DEFAULT_CELL_CLEANUP_PARAMS.stackGapCells,
      1,
      8,
    ),
    experimentGapCells: clampInt(
      input.experimentGapCells,
      DEFAULT_CELL_CLEANUP_PARAMS.experimentGapCells,
      2,
      16,
    ),
    tuckProviders:
      input.tuckProviders ?? DEFAULT_CELL_CLEANUP_PARAMS.tuckProviders,
    alignPorts: input.alignPorts ?? DEFAULT_CELL_CLEANUP_PARAMS.alignPorts,
    keepCompanions:
      input.keepCompanions ?? DEFAULT_CELL_CLEANUP_PARAMS.keepCompanions,
    clearRouteOffsets:
      input.clearRouteOffsets ?? DEFAULT_CELL_CLEANUP_PARAMS.clearRouteOffsets,
  };
}

/** A companion sits level with, and just right of, the card it compares to. */
const COMPANION_MAX_Y_DELTA_PX = 100;
const COMPANION_MIN_GAP_PX = -CELL_SIZE;
const COMPANION_MAX_GAP_PX = 150;
/** A note stays glued to the card it was pinned to within this reach. */
const NOTE_ATTACH_PX = 300;

const POSITION_EPSILON = 0.01;

// --- The cards --------------------------------------------------------------

/** One foreground card: its post-resize footprint and the place it came from. */
interface CleanupCard extends LayoutCard {
  readonly origX: number;
  readonly origY: number;
  readonly origWidthPx: number;
  readonly origHeightPx: number;
  /** The artifact type an artifact card presents; `""` for every other kind. */
  readonly artifactTypeId: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The scene root's own record of one card, before the cleanup's vocabulary. */
type SceneCard = CellCardModel;

type CleanupScene = ReturnType<typeof cellGraphFromAuthoredDocument>;

function outputRowOffset(card: SceneCard | undefined, portId: string): number {
  if (!card) return FIRST_PORT_ROW;
  return (
    findPipeEndPort(card.ports, portId, "output")?.rowOffset ?? FIRST_PORT_ROW
  );
}

function inputRowOffset(card: SceneCard | undefined, portId: string): number {
  if (!card) return FIRST_PORT_ROW;
  return (
    findPipeEndPort(card.ports, portId, "input")?.rowOffset ?? FIRST_PORT_ROW
  );
}

function snapCell(px: number): number {
  const cells = Math.round(px / CELL_SIZE);
  return Object.is(cells, -0) ? 0 : cells;
}

/** Reading order: the row a person was looking at, then left to right, then id. */
function compareOrigPosition(a: CleanupCard, b: CleanupCard): number {
  if (a.origY !== b.origY) return a.origY - b.origY;
  if (a.origX !== b.origX) return a.origX - b.origX;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The band a person's eye calls one line: 100px of canvas. */
function compareReadingOrder(a: CleanupCard, b: CleanupCard): number {
  const row = Math.round(a.origY / 100) - Math.round(b.origY / 100);
  return row !== 0 ? row : compareOrigPosition(a, b);
}

// --- Phase 1: canonical sizing ---------------------------------------------

/**
 * The layout a node is worth after cleanup: the standard 300px card with a band
 * that fits its own ports, keeping only an appendix the author opened.
 *
 * The appendix is a choice; width and body height are what the drag handle left
 * behind. A collection sizes itself from its members, so it keeps no layout.
 */
function canonicalNodeLayout(
  node: AuthoredGraphNode,
  spec: NodeSpec | null | undefined,
  profile: CardSizeProfile,
): SavedNodeLayout | null {
  if (isCollectionSpec(spec) || node.operator_id === COLLECTION_OPERATOR_ID) {
    return null;
  }
  const appendixHeight = node.layout?.appendix_height;
  if (appendixHeight === null || appendixHeight === undefined) return null;
  if (appendixHeight <= 0) return null;
  return serializeNodeLayout({
    appendixHeight: Math.min(appendixHeight, profile.maxAppendixPx),
  });
}

/** An agent's box is its roster: wide enough to read, tall enough to list. */
function canonicalAgentBox(
  agent: AuthoredGraphAgent,
  profile: CardSizeProfile,
): {
  width: number;
  height: number;
} {
  const links = agent.tools.length + agent.context.length;
  return {
    width: profile.agentWidthPx,
    height:
      links > AGENT_TALL_LINK_COUNT
        ? profile.agentTallHeightPx
        : profile.agentHeightPx,
  };
}

/**
 * The size an artifact card is worth for the kind of thing it shows.
 *
 * A picture keeps its own aspect: the width is set and the height left unset so
 * the adapter fits the plate to the picture it paints. A table, a map and a
 * page of prose each get the shape they need to show a first screen of
 * themselves, and a file card is a chip, not a preview.
 */
function canonicalViewerLayout(
  previewKind: ArtifactPreviewKind | null,
  artifactTypeId: string,
  wiredTiff: boolean,
  natural: NaturalSize | null | undefined,
  profile: CardSizeProfile,
): WorkflowNodeLayout | null {
  const hasPicture = !!natural && natural.width > 0 && natural.height > 0;
  switch (previewKind) {
    case "tiff-window":
    case "tiff-text":
      return hasPicture
        ? { width: profile.tiffWidthPx }
        : {
            width: profile.tiffWidthPx,
            bodyHeight: profile.tiffFallbackHeightPx,
          };
    case "tiff":
      if (!wiredTiff) return null;
      return hasPicture
        ? { width: profile.tiffWidthPx }
        : {
            width: profile.tiffWidthPx,
            bodyHeight: profile.tiffFallbackHeightPx,
          };
    case "image":
      // No width either: the card opens at ten cells and auto-fits the picture.
      return null;
    case "pdf":
      // A document page reads like a scan page: the TIFF width and a page-shaped
      // body, since the page raster arrives after the card is placed.
      return {
        width: profile.tiffWidthPx,
        bodyHeight: profile.tiffFallbackHeightPx,
      };
    case "table":
      return { width: profile.tableWidthPx, bodyHeight: profile.tableHeightPx };
    case "map":
      return { width: profile.mapWidthPx, bodyHeight: profile.mapHeightPx };
    case "markdown":
    case "html-page":
      return { width: profile.proseWidthPx, bodyHeight: profile.proseHeightPx };
    case "text":
      return COMPACT_SCALAR_TYPES.has(artifactTypeId)
        ? { width: profile.scalarWidthPx, bodyHeight: profile.scalarHeightPx }
        : { width: profile.proseWidthPx, bodyHeight: profile.proseHeightPx };
    case "file":
      return { width: profile.fileWidthPx, bodyHeight: profile.fileHeightPx };
    case "eval-result":
      return { width: profile.proseWidthPx, bodyHeight: profile.proseHeightPx };
    case "eval-summary":
    case "eval-comparison":
      return { width: profile.tableWidthPx, bodyHeight: profile.tableHeightPx };
    case null:
      return null;
  }
}

// --- Phase 2: the flow ------------------------------------------------------

/**
 * The wires that decide reading order: workflow edges, origin pipes, the links
 * from a node's output into a following card, the field bindings between two
 * cards, and the tools and context an agent was given.
 *
 * Keep distinct parallel ports, even if they connect the same two cards.
 */
function collectFlowEdges(
  document: AuthoredGraphDocument,
  viewerBindings: readonly { sourceViewerId: string; targetViewerId: string }[],
  sceneCards: ReadonlyMap<string, SceneCard>,
  pipes: readonly {
    id: string;
    sourceCardId: string;
    sourcePortId: string;
    targetCardId: string;
    targetPortId: string;
  }[],
  inScope: (id: string) => boolean,
): FlowEdge[] {
  const wires: FlowEdge[] = [];
  const connected = new Set<string>();
  const include = (source: string, target: string) =>
    source !== target && inScope(source) && inScope(target);
  for (const pipe of pipes) {
    if (!include(pipe.sourceCardId, pipe.targetCardId)) continue;
    connected.add(JSON.stringify([pipe.sourceCardId, pipe.targetCardId]));
    wires.push({
      source: pipe.sourceCardId,
      target: pipe.targetCardId,
      sourceRowOffset: outputRowOffset(
        sceneCards.get(pipe.sourceCardId),
        pipe.sourcePortId,
      ),
      targetRowOffset: inputRowOffset(
        sceneCards.get(pipe.targetCardId),
        pipe.targetPortId,
      ),
      companion: false,
    });
  }
  const addBinding = (source: string, target: string) => {
    const key = JSON.stringify([source, target]);
    if (!include(source, target) || connected.has(key)) return;
    connected.add(key);
    wires.push({
      source,
      target,
      sourceRowOffset: FIRST_PORT_ROW,
      targetRowOffset: FIRST_PORT_ROW,
      companion: false,
    });
  };
  for (const binding of viewerBindings) {
    addBinding(binding.sourceViewerId, binding.targetViewerId);
  }
  for (const agent of document.agents) {
    for (const tool of agent.tools) addBinding(tool.node_id, agent.id);
    for (const context of agent.context) {
      const source = context.node_id ?? context.card_id;
      if (source) addBinding(source, agent.id);
    }
  }
  return wires;
}

/**
 * A card the author already set beside a wired card, showing the same thing: the
 * comparison half of a pair. Hanging it off its partner instead of parking it
 * with the strays keeps a comparison one decision instead of two layouts, and
 * gives column widths and overlap prevention a partner to account for.
 */
function findCompanionOwner(
  stray: CleanupCard,
  candidates: readonly CleanupCard[],
  ownerByCard: ReadonlyMap<string, string>,
): string | null {
  if (!stray.artifactTypeId || stray.artifactTypeId === "artifact") return null;
  let best: CleanupCard | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const other of candidates) {
    if (other.id === stray.id) continue;
    if (other.artifactTypeId !== stray.artifactTypeId) continue;
    if (!ownerByCard.has(other.id)) continue;
    if (Math.abs(stray.origY - other.origY) > COMPANION_MAX_Y_DELTA_PX)
      continue;
    const gapX = stray.origX - (other.origX + other.origWidthPx);
    if (gapX < COMPANION_MIN_GAP_PX || gapX > COMPANION_MAX_GAP_PX) continue;
    if (gapX < bestGap) {
      best = other;
      bestGap = gapX;
    }
  }
  return best ? (ownerByCard.get(best.id) ?? null) : null;
}

/** Weakly connected components of the flow graph, each a candidate experiment. */
function connectedComponents(
  ids: readonly string[],
  edges: readonly FlowEdge[],
): string[][] {
  const adjacency = new Map<string, string[]>();
  for (const id of ids) adjacency.set(id, []);
  for (const edge of edges) {
    adjacency.get(edge.source)?.push(edge.target);
    adjacency.get(edge.target)?.push(edge.source);
  }
  const seen = new Set<string>();
  const components: string[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const component = [id];
    for (let cursor = 0; cursor < component.length; cursor += 1) {
      for (const next of adjacency.get(component[cursor] as string) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        component.push(next);
      }
    }
    components.push(component);
  }
  return components;
}

/**
 * The stray cards, in a strip under the wired graph, in the order a person
 * would have read them where they were.
 */
function placeParked(
  parked: readonly CleanupCard[],
  startCol: number,
  startRow: number,
) {
  const placements = new Map<string, Placement>();
  let column = startCol;
  let row = startRow;
  let rowHeight = 0;
  for (const card of parked) {
    if (
      column > startCol &&
      column + card.widthCells > startCol + PARKED_MAX_ROW_WIDTH_CELLS
    ) {
      column = startCol;
      row += rowHeight + PARKED_GAP_Y_CELLS;
      rowHeight = 0;
    }
    placements.set(card.id, { col: column, row });
    column += card.widthCells + PARKED_GAP_X_CELLS;
    rowHeight = Math.max(rowHeight, card.heightCells);
  }
  return { placements, bottomRow: row + rowHeight };
}

// --- Phase 5: annotations --------------------------------------------------

/**
 * Notes and frames follow the cards they were drawn against.
 *
 * A frame is a claim about a group — "these three are one comparison" — so it
 * closes on where those cards ended up. A note is pinned to one card and rides
 * with it. Neither is ever dragged into the graph itself.
 */
function placeAnnotations(
  annotations: readonly AnnotationNode[],
  cards: readonly CleanupCard[],
  placements: ReadonlyMap<string, Placement>,
): Map<
  string,
  { position: { x: number; y: number }; layout: AnnotationLayout }
> {
  const next = new Map<
    string,
    { position: { x: number; y: number }; layout: AnnotationLayout }
  >();
  const newRectOf = (card: CleanupCard): Rect | null => {
    const placement = placements.get(card.id);
    if (!placement) return null;
    return {
      x: placement.col * CELL_SIZE,
      y: placement.row * CELL_SIZE,
      width: card.widthCells * CELL_SIZE,
      height: card.heightCells * CELL_SIZE,
    };
  };
  const occupied: Rect[] = [];
  for (const card of cards) {
    const rect = newRectOf(card);
    if (rect) occupied.push(rect);
  }

  for (const annotation of annotations) {
    const frame = annotation.data.kind !== "text";
    // The scene derives a named graph's frame from the moved members.
    // An empty graph keeps its authored position even if another card crosses it.
    if (frame && annotation.data.memberIds !== undefined) continue;
    const enclosed = cards.filter((card) => {
      const centreX = card.origX + card.origWidthPx / 2;
      const centreY = card.origY + card.origHeightPx / 2;
      return (
        centreX >= annotation.position.x &&
        centreX <= annotation.position.x + annotation.data.layout.width &&
        centreY >= annotation.position.y &&
        centreY <= annotation.position.y + annotation.data.layout.height
      );
    });
    const wrapped = frame ? encloseCards(enclosed, newRectOf) : null;
    if (wrapped) {
      next.set(annotation.id, wrapped);
      continue;
    }
    const anchor = nearestCard(annotation, cards);
    const moved = anchor ? placements.get(anchor.id) : undefined;
    const shiftX = moved ? moved.col * CELL_SIZE - anchor!.origX : 0;
    const shiftY = moved ? moved.row * CELL_SIZE - anchor!.origY : 0;
    const x = snapCell(annotation.position.x + shiftX) * CELL_SIZE;
    let y = snapCell(annotation.position.y + shiftY) * CELL_SIZE;
    if (!moved) {
      // A note nothing was near stays put, but never underneath a card that
      // moved into its space: those go to the foot of the canvas.
      const clash = occupied.find((rect) => overlaps(rect, x, y, annotation));
      if (clash) {
        y = Math.max(...occupied.map((rect) => rect.y + rect.height));
        y = snapCell(y + CELL_SIZE) * CELL_SIZE;
      }
    }
    next.set(annotation.id, {
      position: { x, y },
      layout: clampAnnotationLayout({ ...annotation.data.layout }),
    });
  }
  return next;
}

/** The frame that wraps these cards' new boxes with two cells of air. */
function encloseCards(
  enclosed: readonly CleanupCard[],
  newRectOf: (card: CleanupCard) => Rect | null,
) {
  const rects = enclosed
    .map(newRectOf)
    .filter((rect): rect is Rect => rect !== null);
  if (rects.length === 0) return null;
  const pad = FRAME_PADDING_CELLS * CELL_SIZE;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return {
    position: { x: left - pad, y: top - pad },
    layout: clampAnnotationLayout({
      width: right - left + pad * 2,
      height: bottom - top + pad * 2,
    }),
  };
}

/** The card a note was written against: nearest original rectangle, within reach. */
function nearestCard(
  annotation: AnnotationNode,
  cards: readonly CleanupCard[],
): CleanupCard | null {
  let best: CleanupCard | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const card of cards) {
    const dx = distanceOnAxis(
      annotation.position.x,
      card.origX,
      card.origX + card.origWidthPx,
    );
    const dy = distanceOnAxis(
      annotation.position.y,
      card.origY,
      card.origY + card.origHeightPx,
    );
    const distance = dx + dy;
    if (distance < bestDistance) {
      best = card;
      bestDistance = distance;
    }
  }
  return bestDistance <= NOTE_ATTACH_PX ? best : null;
}

function distanceOnAxis(point: number, from: number, to: number): number {
  if (point < from) return from - point;
  if (point > to) return point - to;
  return 0;
}

function overlaps(
  rect: Rect,
  x: number,
  y: number,
  annotation: AnnotationNode,
): boolean {
  return (
    x < rect.x + rect.width &&
    x + annotation.data.layout.width > rect.x &&
    y < rect.y + rect.height &&
    y + annotation.data.layout.height > rect.y
  );
}

// --- The plan -------------------------------------------------------------

function samePosition(
  a: { x: number; y: number } | null | undefined,
  b: { x: number; y: number },
): boolean {
  return (
    !!a &&
    Math.abs(a.x - b.x) <= POSITION_EPSILON &&
    Math.abs(a.y - b.y) <= POSITION_EPSILON
  );
}

function sameSavedLayout(
  a: SavedNodeLayout | null | undefined,
  b: SavedNodeLayout | null,
): boolean {
  if (!a || !b) return !a && !b;
  return (
    (a.width ?? null) === (b.width ?? null) &&
    (a.body_height ?? null) === (b.body_height ?? null) &&
    (a.appendix_height ?? null) === (b.appendix_height ?? null)
  );
}

function sameWorkflowLayout(
  a: WorkflowNodeLayout | null,
  b: WorkflowNodeLayout | null,
): boolean {
  if (!a || !b) return !a && !b;
  return (
    (a.width ?? null) === (b.width ?? null) &&
    (a.bodyHeight ?? null) === (b.bodyHeight ?? null) &&
    (a.appendixHeight ?? null) === (b.appendixHeight ?? null)
  );
}

function sameRouteOffset(
  a: { x: number; y: number } | null | undefined,
  b: { x: number; y: number } | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return a.x === b.x && a.y === b.y;
}

/**
 * What the canvas knows about one card that the cleanup needs to place it.
 *
 * Its *new* size comes from the sized scene, its *old* rectangle from the scene
 * built before any sizing: a person paired two cards by eye at the sizes they
 * had, and reading order is theirs, not the layout's.
 */
function cleanupCards(
  before: CleanupScene,
  after: CleanupScene,
  serviceProviderByNode: ReadonlyMap<string, boolean>,
): CleanupCard[] {
  const beforeById = new Map(before.graph.cards.map((card) => [card.id, card]));
  const cards: CleanupCard[] = [];
  for (const card of after.graph.cards) {
    if (!card.kind || card.kind === "annotation") continue;
    const surface = after.surfaceById[card.id];
    const artifact =
      surface?.kind === "artifact"
        ? (surface as ArtifactCardSurfaceData)
        : null;
    const was = beforeById.get(card.id);
    cards.push({
      id: card.id,
      kind: card.kind,
      widthCells: card.widthCells,
      heightCells: card.heightCells,
      origX: (was?.col ?? card.col) * CELL_SIZE,
      origY: (was?.row ?? card.row) * CELL_SIZE,
      origWidthPx: (was?.widthCells ?? card.widthCells) * CELL_SIZE,
      origHeightPx: (was?.heightCells ?? card.heightCells) * CELL_SIZE,
      artifactTypeId: artifact?.artifactTypeId ?? "",
      serviceProvider: serviceProviderByNode.get(card.id) ?? false,
    });
  }
  return cards;
}

/**
 * Every card's value the adapters need, whether or not the card was dropped with
 * one. A card that follows a node shows what that node last made; a card that
 * feeds a plug shows the origin it filled. Without this the origin pipes of a
 * card authored empty would never appear, and the cleanup would straighten a
 * graph with the wires missing.
 */
function inferViewerValues(
  document: AuthoredGraphDocument,
  viewers: readonly ArtifactViewerNode[],
  viewerEdges: readonly ArtifactViewerEdge[],
  specs: ReadonlyMap<string, NodeSpec | null>,
  options: CellCleanupOptions,
): {
  outputs: Map<string, ViewerOutputValue>;
  originLinks: CellOriginLink[];
} {
  const outputs = new Map<string, ViewerOutputValue>(
    options.viewerOutputValues ?? [],
  );
  const viewerIds = new Set(viewers.map((viewer) => viewer.id));

  for (const origin of document.origins) {
    const shape: "one" | "many" = "item_refs" in origin.value ? "many" : "one";
    for (const cardId of origin.source_card_ids ?? []) {
      if (!cardId || !viewerIds.has(cardId) || outputs.has(cardId)) continue;
      outputs.set(cardId, {
        artifactTypeId: origin.value.artifact_type,
        schemaVersion: origin.value.schema_version,
        shape,
      });
    }
  }
  for (const edge of viewerEdges) {
    if (outputs.has(edge.target)) continue;
    const output = outputTypeOfNode(
      specs.get(edge.source) ?? null,
      document.nodes.find((node) => node.id === edge.source),
      edge.data?.sourcePortName,
    );
    if (!output) continue;
    outputs.set(edge.target, output);
  }
  return {
    outputs,
    originLinks: synthesizeOriginLinks(document, viewers, viewerIds),
  };
}

function resolveSpecsFromSemantics(
  semantics: ResolvedGraphSemantics,
  document: AuthoredGraphDocument,
): Map<string, NodeSpec | null> {
  return new Map(
    document.nodes.map((node) => [
      node.id,
      semantics.nodes.get(node.id)?.displaySpec ?? null,
    ]),
  );
}

/** What one output port of a node carries, once its bindings resolve. */
function outputTypeOfNode(
  spec: NodeSpec | null,
  node: AuthoredGraphNode | undefined,
  portName: string | undefined,
): ViewerOutputValue | null {
  if (!spec || !node || !portName) return null;
  const port = spec.outputs.find((candidate) => candidate.name === portName);
  if (!port) return null;
  const binding = port.artifact_type_variable
    ? node.artifact_type_bindings.find(
        (candidate) => candidate.variable === port.artifact_type_variable,
      )
    : undefined;
  const key = binding?.artifact_type ?? port.artifact_type;
  if (!key) return null;
  return {
    artifactTypeId: key.id,
    schemaVersion: key.schema_version,
    shape: port.shape,
  };
}

/**
 * The origin pipes the scene should draw, per card rather than per artifact.
 *
 * A card that feeds a plug *is* the origin's source: with `source_card_ids` the
 * canvas says so outright, and for older documents the card holding exactly the
 * origin's artifacts is the one that filled it.
 */
function synthesizeOriginLinks(
  document: AuthoredGraphDocument,
  viewers: readonly ArtifactViewerNode[],
  viewerIds: ReadonlySet<string>,
): CellOriginLink[] {
  const links: CellOriginLink[] = [];
  const link = (origin: SavedGraphOrigin, sourceCardId: string) => ({
    id: `artifact-origin:${origin.id}:${sourceCardId}`,
    originId: origin.id,
    sourceCardId,
    targetCardId: origin.to_node,
    targetPortId: targetPortId(origin.to_port, origin.to_plug),
    collectionMode: origin.collection_mode,
    conversionCount: origin.conversion_path.length,
  });
  for (const origin of document.origins) {
    if (origin.source_card_ids != null) {
      const seen = new Set<string>();
      for (const cardId of origin.source_card_ids) {
        if (!cardId || !viewerIds.has(cardId) || seen.has(cardId)) continue;
        seen.add(cardId);
        links.push(link(origin, cardId));
      }
      continue;
    }
    // An older document never said which card filled the plug, so the card that
    // holds exactly these artifacts did — same rule the canvas pipes use.
    const remaining = new Set(
      cardArtifactRefs(origin.value).map((ref) => ref.artifact_id),
    );
    for (const viewer of viewers) {
      const refs = cardArtifactRefs(viewer.data.artifactRef);
      if (!viewerIds.has(viewer.id) || refs.length === 0) continue;
      if (
        refs.some(
          (ref) =>
            ref.artifact_type !== origin.value.artifact_type ||
            ref.schema_version !== origin.value.schema_version,
        )
      ) {
        continue;
      }
      if (!refs.every((ref) => remaining.has(ref.artifact_id))) continue;
      links.push(link(origin, viewer.id));
      for (const ref of refs) remaining.delete(ref.artifact_id);
      if (remaining.size === 0) break;
    }
  }
  return links;
}

// --- The commands and the new state ---------------------------------------

/**
 * The authoring commands that turn the current document into the cleaned one:
 * moves for the cards that moved, layouts for the cards that resized, and a
 * cleared `route_offset` for every wire the author had nudged by hand — the
 * layout changed under it, so its old offset is now a kink.
 */
function buildCommands(
  document: AuthoredGraphDocument,
  placements: ReadonlyMap<string, Placement>,
  layoutsByNode: ReadonlyMap<string, SavedNodeLayout | null>,
  agentsById: ReadonlyMap<string, { width: number; height: number }>,
  inScopeEdge: (from: string, to: string) => boolean,
  clearRouteOffsets: boolean,
): GraphCommand[] {
  const moves: { cardId: string; col: number; row: number }[] = [];
  for (const [id, placement] of placements) {
    const node = document.nodes.find((candidate) => candidate.id === id);
    if (
      node &&
      !samePosition(
        node.position,
        cellToWorldOrigin(placement.col, placement.row),
      )
    ) {
      moves.push({ cardId: id, col: placement.col, row: placement.row });
    }
  }
  const commands: GraphCommand[] = graphCommandsFromCellMovesForDocument(
    document,
    moves,
  );

  for (const [id, placement] of placements) {
    const agent = document.agents.find((candidate) => candidate.id === id);
    if (!agent) continue;
    const position = cellToWorldOrigin(placement.col, placement.row);
    const box = agentsById.get(id) ?? {
      width: agent.width,
      height: agent.height,
    };
    const resized = agent.width !== box.width || agent.height !== box.height;
    if (samePosition(agent.position, position) && !resized) continue;
    commands.push({
      kind: "configure_agent",
      agent: { ...agent, position, width: box.width, height: box.height },
    });
  }

  for (const [id, layout] of layoutsByNode) {
    const node = document.nodes.find((candidate) => candidate.id === id);
    if (!node) continue;
    if (sameSavedLayout(node.layout ?? null, layout)) continue;
    commands.push({ kind: "update_node_layout", node_id: id, layout });
  }

  if (clearRouteOffsets) {
    for (const edge of document.edges) {
      if (edge.route_offset == null) continue;
      if (!inScopeEdge(edge.from_node, edge.to_node)) continue;
      commands.push({
        kind: "update_edge",
        edge_id: edge.id,
        update: { route_offset: null },
      });
    }
  }
  return commands;
}

/**
 * The presentation state of the cleaned graph: every following card at its new
 * cell with its canonical size, and every hand-drawn link offset dropped for
 * the same reason a wire's is.
 */
function nextViewerState(
  artifactViewers: ArtifactViewerCanvasState,
  sizedLayouts: ReadonlyMap<string, WorkflowNodeLayout | null>,
  placements: ReadonlyMap<string, Placement>,
  annotations: ReadonlyMap<
    string,
    { position: { x: number; y: number }; layout: AnnotationLayout }
  >,
  inScopeEdge: (from: string, to: string) => boolean,
  clearRouteOffsets: boolean,
): ArtifactViewerCanvasState {
  const nodes = artifactViewers.nodes.map((viewer) => {
    const placement = placements.get(viewer.id);
    if (!placement) return viewer;
    const layout = sizedLayouts.has(viewer.id)
      ? (sizedLayouts.get(viewer.id) ?? null)
      : viewer.data.layout;
    const position = cellToWorldOrigin(placement.col, placement.row);
    if (
      samePosition(viewer.position, position) &&
      sameWorkflowLayout(viewer.data.layout, layout)
    ) {
      return viewer;
    }
    return { ...viewer, position, data: { ...viewer.data, layout } };
  });
  const edges = clearRouteOffsets
    ? artifactViewers.edges.map((edge) => {
        if (edge.data?.routeOffset == null) return edge;
        if (!inScopeEdge(edge.source, edge.target)) return edge;
        const { routeOffset: _cleared, ...rest } = edge.data;
        return { ...edge, data: rest };
      })
    : artifactViewers.edges;
  const annotationNodes = artifactViewers.annotations.map((annotation) => {
    const placed = annotations.get(annotation.id);
    if (!placed) return annotation;
    if (
      samePosition(annotation.position, placed.position) &&
      annotation.data.layout.width === placed.layout.width &&
      annotation.data.layout.height === placed.layout.height
    ) {
      return annotation;
    }
    return {
      ...annotation,
      position: placed.position,
      data: { ...annotation.data, layout: placed.layout },
    };
  });
  return {
    ...artifactViewers,
    nodes,
    edges,
    annotations: annotationNodes,
  };
}

function boundsOf(
  cards: ReadonlyMap<string, CleanupCard>,
  placements: ReadonlyMap<string, Placement>,
): CellCleanupPlan["bounds"] {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const [id, placement] of placements) {
    const card = cards.get(id);
    if (!card) continue;
    left = Math.min(left, placement.col * CELL_SIZE);
    top = Math.min(top, placement.row * CELL_SIZE);
    right = Math.max(right, (placement.col + card.widthCells) * CELL_SIZE);
    bottom = Math.max(bottom, (placement.row + card.heightCells) * CELL_SIZE);
  }
  if (!Number.isFinite(left)) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Commands describe the graph diff. Presentation updates preserve the identity
 * and index of every untouched item, including wires across a selection. */
function snapshotOf(
  document: AuthoredGraphDocument,
  artifactViewers: ArtifactViewerCanvasState,
  commands: readonly GraphCommand[],
  next: ArtifactViewerCanvasState,
): CellCleanupUndoSnapshot {
  const nodes = new Set<string>();
  const agents = new Set<string>();
  const edges = new Set<string>();
  for (const command of commands) {
    switch (command.kind) {
      case "move_nodes":
        for (const move of command.positions) nodes.add(move.node_id);
        break;
      case "update_node_layout":
        nodes.add(command.node_id);
        break;
      case "configure_agent":
        agents.add(command.agent.id);
        break;
      case "update_edge":
        edges.add(command.edge_id);
        break;
    }
  }
  return {
    nodeSnapshots: new Map(
      document.nodes
        .filter((node) => nodes.has(node.id))
        .map((node) => [
          node.id,
          { position: { ...node.position }, layout: node.layout ?? null },
        ]),
    ),
    edgeRouteOffsets: new Map(
      document.edges
        .filter((edge) => edges.has(edge.id))
        .map((edge) => [edge.id, edge.route_offset ?? null]),
    ),
    agentSnapshots: new Map(
      document.agents
        .filter((agent) => agents.has(agent.id))
        .map((agent) => [
          agent.id,
          {
            position: { x: agent.position?.x ?? 0, y: agent.position?.y ?? 0 },
            width: agent.width,
            height: agent.height,
          },
        ]),
    ),
    viewerSnapshots: new Map(
      artifactViewers.nodes
        .filter((viewer, index) => viewer !== next.nodes[index])
        .map((viewer) => [
          viewer.id,
          { position: { ...viewer.position }, layout: viewer.data.layout },
        ]),
    ),
    viewerEdgeRouteOffsets: new Map(
      artifactViewers.edges
        .filter((edge, index) => edge !== next.edges[index])
        .map((edge) => [edge.id, edge.data?.routeOffset]),
    ),
    annotationSnapshots: new Map(
      artifactViewers.annotations
        .filter((annotation, index) => annotation !== next.annotations[index])
        .map((annotation) => [
          annotation.id,
          {
            position: { ...annotation.position },
            layout: { ...annotation.data.layout },
          },
        ]),
    ),
  };
}

// --- The entry point -------------------------------------------------------

export function planCellGraphCleanup(
  document: AuthoredGraphDocument,
  artifactViewers: ArtifactViewerCanvasState,
  registry: NodeRegistry,
  options: CellCleanupOptions = {},
): CellCleanupPlan {
  const params = resolveCleanupParams(options);
  const { resizeCards } = params;
  const sizeProfile = CARD_SIZE_PROFILES[params.cardSize];
  const semantics = resolveGraphSemantics(document, registry);
  const specsByNode = resolveSpecsFromSemantics(semantics, document);
  const values = inferViewerValues(
    document,
    artifactViewers.nodes,
    artifactViewers.edges,
    specsByNode,
    options,
  );

  // The scene as it stands, before a single card is resized. The cleanup reads
  // the wiring and the author's own geometry off this, and only then rebuilds
  // with canonical sizes.
  const before = buildScene(
    document,
    artifactViewers,
    registry,
    options,
    semantics,
    values,
  );
  const { inScope, isScoped, startCol, startRow } = resolveScope(
    before,
    options,
  );
  const serviceProviderByNode = new Map(
    document.nodes.map((node) => {
      const spec = specsByNode.get(node.id);
      return [node.id, spec ? isServiceProviderNode(spec) : false];
    }),
  );

  // Phase 1: canonical sizing, before the sized scene exists. The adapters then
  // compute widths, heights, and port rows for the cards the author ends up
  // with, so a port the resize moved onto row 4 is on row 4 when the flow is read.
  const sizedDocument: AuthoredGraphDocument =
    resizeCards && document.nodes.some((node) => inScope(node.id))
      ? {
          ...document,
          nodes: document.nodes.map((node) =>
            inScope(node.id)
              ? {
                  ...node,
                  layout: canonicalNodeLayout(
                    node,
                    specsByNode.get(node.id),
                    sizeProfile,
                  ),
                }
              : node,
          ),
        }
      : document;
  const sizedAgents =
    resizeCards && document.agents.some((agent) => inScope(agent.id))
      ? document.agents.map((agent) =>
          inScope(agent.id)
            ? { ...agent, ...canonicalAgentBox(agent, sizeProfile) }
            : agent,
        )
      : document.agents;
  const documentSized =
    sizedDocument.nodes === document.nodes && sizedAgents === document.agents
      ? sizedDocument
      : { ...sizedDocument, agents: sizedAgents };
  const layoutsByNode = new Map<string, SavedNodeLayout | null>(
    documentSized.nodes.map((node) => [node.id, node.layout ?? null]),
  );
  const agentsById = new Map(
    sizedAgents.map((agent) => [
      agent.id,
      { width: agent.width, height: agent.height },
    ]),
  );

  const sizedLayouts = resizeCards
    ? canonicalViewerLayouts(before, options, inScope, sizeProfile)
    : new Map<string, WorkflowNodeLayout | null>();
  const sizedViewers: ArtifactViewerCanvasState =
    sizedLayouts.size === 0
      ? artifactViewers
      : {
          ...artifactViewers,
          nodes: artifactViewers.nodes.map((viewer) =>
            sizedLayouts.has(viewer.id)
              ? {
                  ...viewer,
                  data: {
                    ...viewer.data,
                    layout: sizedLayouts.get(viewer.id) ?? null,
                  },
                }
              : viewer,
          ),
        };
  const scene =
    documentSized === document && sizedViewers === artifactViewers
      ? before
      : buildScene(
          documentSized,
          sizedViewers,
          registry,
          options,
          semantics,
          values,
        );

  const sceneCards = new Map<string, SceneCard>(
    scene.graph.cards.map((card) => [card.id, card]),
  );
  const cards = cleanupCards(before, scene, serviceProviderByNode);
  const scope = cards.filter((card) => inScope(card.id));
  const scopeCards = new Map(scope.map((card) => [card.id, card]));
  const inScopeEdge = (from: string, to: string) =>
    inScope(from) && inScope(to);

  const edges = collectFlowEdges(
    document,
    artifactViewers.bindings,
    sceneCards,
    scene.graph.pipes,
    (id) => scopeCards.has(id),
  );
  // Read comparison rows from left to right. In an arranged row, the
  // second comparison sits beside the first one, beyond the wired card's
  // reach. Give both the same owner so a repeat pass keeps the row intact.
  const companionEdges: FlowEdge[] = [];
  if (params.keepCompanions) {
    const ownerByCard = new Map<string, string>();
    for (const edge of edges) {
      ownerByCard.set(edge.source, edge.source);
      ownerByCard.set(edge.target, edge.target);
    }
    const artifacts = scope.filter((card) => card.kind === "artifact");
    artifacts.sort((a, b) => a.origX - b.origX || compareOrigPosition(a, b));
    for (const card of artifacts) {
      if (ownerByCard.has(card.id)) continue;
      const owner = findCompanionOwner(card, artifacts, ownerByCard);
      if (!owner) continue;
      ownerByCard.set(card.id, owner);
      companionEdges.push({
        source: owner,
        target: card.id,
        sourceRowOffset: FIRST_PORT_ROW,
        targetRowOffset: FIRST_PORT_ROW,
        companion: true,
      });
    }
  }
  const allEdges = [...edges, ...companionEdges];

  const experiments: string[][] = [];
  const parked: CleanupCard[] = [];
  for (const component of connectedComponents(
    scope.map((card) => card.id),
    allEdges,
  )) {
    if (component.length === 1) {
      const card = scopeCards.get(component[0] as string);
      if (card) parked.push(card);
      continue;
    }
    experiments.push(component);
  }
  // Fixed cards can push a whole experiment or a parked card past its
  // neighbour. For a selection, keep the document's component order instead.
  if (!isScoped) {
    const targets = new Set(allEdges.map((edge) => edge.target));
    const experimentAnchorCard = (
      component: readonly string[],
    ): CleanupCard => {
      const roots = component.filter((id) => !targets.has(id));
      const candidates = (roots.length > 0 ? roots : component)
        .map((id) => scopeCards.get(id))
        .filter((card): card is CleanupCard => card !== undefined)
        .sort(compareOrigPosition);
      return candidates[0] as CleanupCard;
    };
    experiments.sort((a, b) =>
      compareOrigPosition(experimentAnchorCard(a), experimentAnchorCard(b)),
    );

    parked.sort(compareReadingOrder);
  }

  const { placements, nextRow } = arrangeExperiments(
    // Give the port-order sweeps the same starting order on every pass.
    // The positions produced by one pass must never seed the next one.
    experiments.map((component) =>
      component.sort().map((id) => scopeCards.get(id)!),
    ),
    allEdges,
    params,
    startCol,
    startRow,
  );

  for (const [id, placement] of placeParked(parked, startCol, nextRow)
    .placements) {
    placements.set(id, placement);
  }

  const fixed = isScoped
    ? scene.graph.cards.filter(
        (card) => card.kind && card.kind !== "annotation" && !inScope(card.id),
      )
    : [];
  resolveCollisions(placements, scopeCards, fixed, params, {
    col: startCol,
    row: startRow,
  });

  const annotationPlacements = isScoped
    ? new Map<
        string,
        { position: { x: number; y: number }; layout: AnnotationLayout }
      >()
    : placeAnnotations(artifactViewers.annotations, cards, placements);

  const graphCommands = buildCommands(
    document,
    placements,
    restrict(layoutsByNode, placements),
    agentsById,
    inScopeEdge,
    params.clearRouteOffsets,
  );
  const nextArtifactViewers = nextViewerState(
    artifactViewers,
    sizedLayouts,
    placements,
    annotationPlacements,
    inScopeEdge,
    params.clearRouteOffsets,
  );
  const undoSnapshot = snapshotOf(
    document,
    artifactViewers,
    graphCommands,
    nextArtifactViewers,
  );

  return {
    graphCommands,
    nextArtifactViewers,
    affectedCardCount: placements.size,
    experimentCount: experiments.length,
    bounds: boundsOf(scopeCards, placements),
    undoSnapshot,
    changed:
      graphCommands.length > 0 ||
      undoSnapshot.viewerSnapshots.size > 0 ||
      undoSnapshot.viewerEdgeRouteOffsets.size > 0 ||
      undoSnapshot.annotationSnapshots.size > 0,
  };
}

function restrict(
  values: ReadonlyMap<string, SavedNodeLayout | null>,
  placements: ReadonlyMap<string, Placement>,
): Map<string, SavedNodeLayout | null> {
  const scoped = new Map<string, SavedNodeLayout | null>();
  for (const [id, layout] of values) {
    if (placements.has(id)) scoped.set(id, layout);
  }
  return scoped;
}

/**
 * Which cards the cleanup may touch, and the cell it starts laying them at.
 *
 * One selected card is not a selection worth cleaning: straightening a single
 * card against nothing is a no-op the author would read as the canvas ignoring
 * them. A scoped cleanup anchors on the selection's own top-left, so tidying a
 * corner of the graph never drags it across the screen.
 */
function resolveScope(scene: CleanupScene, options: CellCleanupOptions) {
  const known = foregroundCardsOf(scene);
  const scoped = new Set<string>();
  for (const id of options.selectedCardIds ?? []) {
    if (known.has(id)) scoped.add(id);
  }
  if (scoped.size < 2) {
    return {
      isScoped: false,
      inScope: () => true as boolean,
      startCol: SAFE_ORIGIN_COL,
      startRow: SAFE_ORIGIN_ROW,
    };
  }
  let startCol = Number.POSITIVE_INFINITY;
  let startRow = Number.POSITIVE_INFINITY;
  for (const card of scene.graph.cards) {
    if (!scoped.has(card.id)) continue;
    startCol = Math.min(startCol, snapCell(card.col * CELL_SIZE));
    startRow = Math.min(startRow, snapCell(card.row * CELL_SIZE));
  }
  return {
    isScoped: true,
    inScope: (id: string) => scoped.has(id),
    startCol,
    startRow,
  };
}

/** The cards a person sees and drags: everything but the furniture underneath. */
function foregroundCardsOf(scene: CleanupScene): Set<string> {
  const ids = new Set<string>();
  for (const card of scene.graph.cards) {
    if (card.kind && card.kind !== "annotation") ids.add(card.id);
  }
  return ids;
}

/**
 * The scene for one sizing pass.
 *
 * `originLinks` and the inferred values are handed over rather than left to the
 * adapters' own matching, because the cleanup must see the wires the canvas will
 * draw, including the ones whose card was authored empty.
 */
function buildScene(
  document: AuthoredGraphDocument,
  artifactViewers: ArtifactViewerCanvasState,
  registry: NodeRegistry,
  options: CellCleanupOptions,
  semantics: ResolvedGraphSemantics,
  values: {
    outputs: Map<string, ViewerOutputValue>;
    originLinks: CellOriginLink[];
  },
) {
  return cellGraphFromAuthoredDocument(document, registry, {
    semantics,
    presentation: presentationFromArtifactViewers(artifactViewers),
    nodeRunState: options.nodeRunState,
    collapsedAppendices: options.collapsedAppendices,
    configSections: options.configSections,
    viewerImages: options.viewerImages,
    viewerOutputValues: values.outputs,
    originLinks: values.originLinks,
  });
}

/**
 * What each artifact card should be sized to, read off the scene so the canvas's
 * own answer about *which* kind of card it is decides the size.
 *
 * A TIFF card is only as big as its reader needs if something actually consumes
 * the window it opened; unwired, it is just a picture.
 */
function canonicalViewerLayouts(
  scene: CleanupScene,
  options: CellCleanupOptions,
  inScope: (id: string) => boolean,
  profile: CardSizeProfile,
): Map<string, WorkflowNodeLayout | null> {
  const sizes = new Map<string, WorkflowNodeLayout | null>();
  for (const card of scene.graph.cards) {
    if (card.kind !== "artifact" || !inScope(card.id)) continue;
    const surface = scene.surfaceById[card.id];
    if (surface?.kind !== "artifact") continue;
    const artifact = surface as ArtifactCardSurfaceData;
    const wired = scene.graph.pipes.some(
      (pipe) => pipe.sourceCardId === card.id,
    );
    sizes.set(
      card.id,
      canonicalViewerLayout(
        artifact.previewKind,
        artifact.artifactTypeId,
        artifact.previewKind === "tiff" && wired,
        options.viewerImages?.get(card.id)?.naturalSize,
        profile,
      ),
    );
  }
  return sizes;
}

/**
 * Combine two sequential cleanup snapshots, keeping the earliest recorded state
 * for every card, wire, and annotation. That way repeated cleanups (for example
 * while tweaking parameters or expanding scope from a selection to the whole
 * canvas) can always restore the original pre-cleanup layout.
 */
export function mergeCleanupUndoSnapshots(
  earlier: CellCleanupUndoSnapshot,
  later: CellCleanupUndoSnapshot,
): CellCleanupUndoSnapshot {
  const mergeMaps = <V>(
    first: ReadonlyMap<string, V>,
    second: ReadonlyMap<string, V>,
  ): Map<string, V> => {
    const merged = new Map<string, V>(second);
    for (const [id, value] of first) {
      merged.set(id, value);
    }
    return merged;
  };
  return {
    nodeSnapshots: mergeMaps(earlier.nodeSnapshots, later.nodeSnapshots),
    edgeRouteOffsets: mergeMaps(
      earlier.edgeRouteOffsets,
      later.edgeRouteOffsets,
    ),
    agentSnapshots: mergeMaps(earlier.agentSnapshots, later.agentSnapshots),
    viewerSnapshots: mergeMaps(earlier.viewerSnapshots, later.viewerSnapshots),
    viewerEdgeRouteOffsets: mergeMaps(
      earlier.viewerEdgeRouteOffsets,
      later.viewerEdgeRouteOffsets,
    ),
    annotationSnapshots: mergeMaps(
      earlier.annotationSnapshots,
      later.annotationSnapshots,
    ),
  };
}

/**
 * Put the graph back the way it was.
 *
 * Restore only cards, annotations and routes changed by this cleanup.
 * Other items may have been edited since the command ran.
 */
export function buildCleanupUndoPlan(
  currentDocument: AuthoredGraphDocument,
  currentArtifactViewers: ArtifactViewerCanvasState,
  snapshot: CellCleanupUndoSnapshot,
): {
  readonly graphCommands: readonly GraphCommand[];
  readonly nextArtifactViewers: ArtifactViewerCanvasState;
  readonly changed: boolean;
} {
  const commands: GraphCommand[] = [];

  const nodeMoves: { node_id: string; x: number; y: number }[] = [];
  for (const node of currentDocument.nodes) {
    const was = snapshot.nodeSnapshots.get(node.id);
    if (!was) continue;
    if (!samePosition(node.position, was.position)) {
      // Undo restores the author's pixels, not the grid's: a card nudged to
      // 410 was at 410, and an undo that lands it on 400 moved it again.
      nodeMoves.push({
        node_id: node.id,
        x: was.position.x,
        y: was.position.y,
      });
    }
    if (!sameSavedLayout(node.layout ?? null, was.layout)) {
      commands.push({
        kind: "update_node_layout",
        node_id: node.id,
        layout: was.layout,
      });
    }
  }
  if (nodeMoves.length > 0) {
    commands.unshift({ kind: "move_nodes", positions: nodeMoves });
  }

  for (const agent of currentDocument.agents) {
    const was = snapshot.agentSnapshots.get(agent.id);
    if (!was) continue;
    if (
      samePosition(agent.position, was.position) &&
      agent.width === was.width &&
      agent.height === was.height
    ) {
      continue;
    }
    commands.push({
      kind: "configure_agent",
      agent: {
        ...agent,
        position: was.position,
        width: was.width,
        height: was.height,
      },
    });
  }

  for (const edge of currentDocument.edges) {
    if (!snapshot.edgeRouteOffsets.has(edge.id)) continue;
    const was = snapshot.edgeRouteOffsets.get(edge.id) ?? null;
    if (sameRouteOffset(edge.route_offset, was)) continue;
    commands.push({
      kind: "update_edge",
      edge_id: edge.id,
      update: { route_offset: was },
    });
  }

  const nodes = currentArtifactViewers.nodes.map((viewer) => {
    const was = snapshot.viewerSnapshots.get(viewer.id);
    if (!was) return viewer;
    if (
      samePosition(viewer.position, was.position) &&
      sameWorkflowLayout(viewer.data.layout, was.layout)
    ) {
      return viewer;
    }
    return {
      ...viewer,
      position: was.position,
      data: { ...viewer.data, layout: was.layout },
    };
  });
  const edges = currentArtifactViewers.edges.map((edge) => {
    if (!snapshot.viewerEdgeRouteOffsets.has(edge.id)) return edge;
    const was = snapshot.viewerEdgeRouteOffsets.get(edge.id);
    if (sameRouteOffset(edge.data?.routeOffset, was)) return edge;
    const { routeOffset: _dropped, ...rest } = edge.data ?? {
      sourcePortName: "",
    };
    if (!was) return { ...edge, data: rest };
    return { ...edge, data: { ...rest, routeOffset: was } };
  });
  const annotations = currentArtifactViewers.annotations.map((annotation) => {
    const was = snapshot.annotationSnapshots.get(annotation.id);
    if (!was) return annotation;
    if (
      samePosition(annotation.position, was.position) &&
      annotation.data.layout.width === was.layout.width &&
      annotation.data.layout.height === was.layout.height
    ) {
      return annotation;
    }
    return {
      ...annotation,
      position: was.position,
      data: { ...annotation.data, layout: was.layout },
    };
  });

  const changed =
    commands.length > 0 ||
    nodes.some((node, index) => node !== currentArtifactViewers.nodes[index]) ||
    edges.some((edge, index) => edge !== currentArtifactViewers.edges[index]) ||
    annotations.some(
      (annotation, index) =>
        annotation !== currentArtifactViewers.annotations[index],
    );
  return {
    graphCommands: commands,
    nextArtifactViewers: {
      ...currentArtifactViewers,
      nodes,
      edges,
      annotations,
    },
    changed,
  };
}
