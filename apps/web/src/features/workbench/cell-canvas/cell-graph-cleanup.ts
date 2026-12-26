/**
 * Tidy up: size the cards, arrange the canvas, and emit a reversible diff.
 *
 * A person drops cards where they think, then the canvas rots: a markdown card
 * stretched to 1200px beside a step nobody can scan, two lanes crossing because a
 * wire left the lower port and entered the upper one. This module decides how big
 * every card should be, asks the layout engine Core has too (`cleanup/`) where it
 * should sit, and returns the difference as flat commands (ADR 0041). It never
 * mutates what it was handed, and every value it overwrites it first records in a
 * snapshot that `buildCleanupUndoPlan` turns back into the original canvas.
 *
 * Cards are sized *before* the scene is built, so ports land on their post-resize
 * rows when the wires are read. Each Graph is arranged inside its frame and then
 * moves as one block. With a scope only the named frames and cards are arranged,
 * where they stand, and a neighbour moves, whole, only when they grew into it.
 */
import type {
  CanvasOrigin,
  CanvasPoint,
  NodeRegistry,
  NodeSpec,
} from "@/lib/api";

import {
  ARTIFACT_CARD_LAYOUT_BOUNDS,
  cardArtifactRefs,
} from "../artifacts/artifact-card";
import type {
  AuthoredGraphDocument,
  AuthoredGraphNode,
  CanvasCardUpdate,
  GraphCommand,
} from "../authoring/graph-document";
import { graphMemberIds } from "../authoring/graph-frames";
import {
  resolveGraphSemantics,
  type ResolvedGraphSemantics,
} from "../authoring/graph-semantics";
import {
  serializeNodeLayout,
  type SavedNodeLayout,
} from "../authoring/node-layout";
import { isServiceProviderNode } from "../authoring/types";

import { cardArtifactValue, targetPortId } from "./cell-adapter-shared";
import {
  cellGraphFromAuthoredDocument,
  type CellCardImages,
  type CellNodeRunState,
  type CellOriginLink,
} from "./cell-document-adapter";
import {
  CELL_SIZE,
  FIRST_PORT_ROW,
  artifactCardOutputRow,
  cellToWorldOrigin,
  findPipeEndPort,
  type CellCardModel,
} from "./cell-model";
import {
  CARD_SIZE_PROFILES,
  canonicalCardLayout,
  canonicalNodeLayout,
  type CardSizeProfile,
} from "./cleanup/card-sizes";
import { arrangeCompoundCanvas } from "./cleanup/compound";
import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  type CellCleanupCardSizePreset,
  type CellCleanupParams,
  type CellCleanupUndoSnapshot,
} from "./cleanup/contract";
import {
  DEFAULT_LAYOUT_PARAMS,
  boundingRect,
  cellOf,
  layoutEdge,
  layoutGroup,
  layoutItem,
  rectAt,
  type LayoutEdge,
  type LayoutItem,
  type LayoutItemKind,
  type LayoutParams,
  type LayoutResult,
} from "./cleanup/model";
import { partLayoutFor } from "./cleanup/placement";
import { connectedComponents } from "./cleanup/ranking";
import { frameCardId, graphIdOfFrameCard } from "./graph-frame-cards";

/** What the cleanup knows about one card's live value, keyed by its producer. */
type CardOutputValue = {
  artifactTypeId: string;
  schemaVersion?: number;
  shape: "one" | "many";
};

export interface CellCleanupOptions {
  /**
   * Graphs to arrange inside, where they stand. Every other frame keeps its
   * inside, and moves as a whole only to make room.
   */
  readonly scopeGraphIds?: ReadonlySet<string>;
  /**
   * What a person holds, in scene ids: steps, cards, notes and frames. Two or
   * more steps or cards are arranged where they stand, and a frame counts as its
   * Graph. Fewer are not worth arranging against nothing, so without any scope
   * the whole canvas is, from the corner it starts at now.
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
  readonly cardImages?: ReadonlyMap<string, CellCardImages>;
  readonly cardOutputValues?: ReadonlyMap<string, CardOutputValue>;
}

export interface CellCleanupPlan {
  /** Everything to apply, as one batch. */
  readonly graphCommands: readonly GraphCommand[];
  /** Steps and cards the cleanup arranged. */
  readonly affectedCardCount: number;
  /** Connected flows of two or more cards among them. */
  readonly experimentCount: number;
  /** World pixels around everything arranged, frames included. */
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  /** What `buildCleanupUndoPlan` needs to put the canvas back. */
  readonly undoSnapshot: CellCleanupUndoSnapshot;
  readonly changed: boolean;
}

// --- Parameters ----------------------------------------------------------------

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
const COMPANION_MAX_Y_DELTA_CELLS = 4;
const COMPANION_MIN_GAP_CELLS = -1;
const COMPANION_MAX_GAP_CELLS = 6;

const POSITION_EPSILON = 0.01;

type CleanupScene = ReturnType<typeof cellGraphFromAuthoredDocument>;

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
): CardOutputValue | null {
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
  artifactCardIds: ReadonlySet<string>,
): CellOriginLink[] {
  const links: CellOriginLink[] = [];
  const link = (origin: CanvasOrigin, sourceCardId: string) => ({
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
        if (!cardId || !artifactCardIds.has(cardId) || seen.has(cardId))
          continue;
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
    for (const card of document.cards) {
      const refs = cardArtifactRefs(cardArtifactValue(card));
      if (!artifactCardIds.has(card.id) || refs.length === 0) continue;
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
      links.push(link(origin, card.id));
      for (const ref of refs) remaining.delete(ref.artifact_id);
      if (remaining.size === 0) break;
    }
  }
  return links;
}

/**
 * Every card's value the adapters need, whether or not the card was dropped with
 * one. A card that follows a node shows what that node last made; a card that
 * feeds a plug shows the origin it filled. Without this the origin pipes of a
 * card authored empty would never appear, and the cleanup would straighten a
 * graph with the wires missing.
 */
function inferCardValues(
  document: AuthoredGraphDocument,
  specs: ReadonlyMap<string, NodeSpec | null>,
  options: CellCleanupOptions,
): {
  outputs: Map<string, CardOutputValue>;
  originLinks: CellOriginLink[];
} {
  const outputs = new Map<string, CardOutputValue>(
    options.cardOutputValues ?? [],
  );
  const artifactCardIds = new Set(document.cards.map((card) => card.id));

  for (const origin of document.origins) {
    const shape: "one" | "many" = "item_refs" in origin.value ? "many" : "one";
    for (const cardId of origin.source_card_ids ?? []) {
      if (!cardId || !artifactCardIds.has(cardId) || outputs.has(cardId))
        continue;
      outputs.set(cardId, {
        artifactTypeId: origin.value.artifact_type,
        schemaVersion: origin.value.schema_version,
        shape,
      });
    }
  }
  for (const { id, source } of document.cards) {
    if (source?.kind !== "output" || outputs.has(id)) continue;
    const output = outputTypeOfNode(
      specs.get(source.node_id) ?? null,
      document.nodes.find((node) => node.id === source.node_id),
      source.port,
    );
    if (output) outputs.set(id, output);
  }
  return {
    outputs,
    originLinks: synthesizeOriginLinks(document, artifactCardIds),
  };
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
  registry: NodeRegistry,
  options: CellCleanupOptions,
  semantics: ResolvedGraphSemantics,
  values: ReturnType<typeof inferCardValues>,
): CleanupScene {
  return cellGraphFromAuthoredDocument(document, registry, {
    semantics,
    nodeRunState: options.nodeRunState,
    collapsedAppendices: options.collapsedAppendices,
    configSections: options.configSections,
    cardImages: options.cardImages,
    cardOutputValues: values.outputs,
    originLinks: values.originLinks,
  });
}

// --- Scope ------------------------------------------------------------------

interface CleanupScope {
  /** Unset when the whole canvas is arranged. */
  readonly parts?: {
    readonly graphIds: ReadonlySet<string>;
    readonly itemIds: ReadonlySet<string>;
  };
  /** Whether a step, card or note is arranged, and not just pushed aside. */
  readonly has: (id: string) => boolean;
}

function resolveScope(
  document: AuthoredGraphDocument,
  { scopeGraphIds, selectedCardIds }: CellCleanupOptions,
): CleanupScope {
  const selected = [...(selectedCardIds ?? [])];
  const wanted = [
    ...(scopeGraphIds ?? []),
    ...selected.flatMap((id) => graphIdOfFrameCard(id) ?? []),
  ];
  const known = new Set(document.graphs.map((graph) => graph.id));
  const graphIds = new Set(wanted.filter((id) => known.has(id)));
  const steps = new Set([...document.nodes, ...document.cards].map(idOf));
  const notes = new Set(document.notes.map(idOf));
  const held = selected.filter((id) => steps.has(id));
  if (!wanted.length && held.length < 2) return { has: () => true };

  const itemIds = new Set(
    held.length < 2 ? [] : [...held, ...selected.filter((id) => notes.has(id))],
  );
  const inside = new Set(
    [...graphIds].flatMap((id) => graphMemberIds(document, id)),
  );
  return {
    parts: { graphIds, itemIds },
    has: (id) => itemIds.has(id) || inside.has(id),
  };
}

function idOf({ id }: { readonly id: string }): string {
  return id;
}

/** The document with every card in scope at the size its kind is worth. */
function withCanonicalSizes(
  document: AuthoredGraphDocument,
  scene: CleanupScene,
  specs: ReadonlyMap<string, NodeSpec | null>,
  scope: CleanupScope,
  options: CellCleanupOptions,
  profile: CardSizeProfile,
): AuthoredGraphDocument {
  const drawn = new Map(scene.graph.cards.map((card) => [card.id, card]));
  const wired = new Set(scene.graph.pipes.map((pipe) => pipe.sourceCardId));
  return {
    ...document,
    nodes: document.nodes.map((node) =>
      scope.has(node.id)
        ? {
            ...node,
            layout: canonicalNodeLayout(node, specs.get(node.id), profile),
          }
        : node,
    ),
    cards: document.cards.map((card) => {
      const surface = scene.surfaceById[card.id];
      if (!scope.has(card.id) || surface?.kind !== "artifact") return card;
      const layout = canonicalCardLayout(
        surface.previewKind,
        surface.artifactTypeId,
        // A TIFF card is only as big as its reader needs if something consumes
        // the window it opened; unwired, it is just a picture.
        surface.previewKind === "tiff" && wired.has(card.id),
        options.cardImages?.get(card.id)?.naturalSize,
        profile,
      );
      return {
        ...card,
        layout: serializeNodeLayout(layout, ARTIFACT_CARD_LAYOUT_BOUNDS),
      };
    }),
    // A note is drawn over whole cells. Saying so keeps clients that round up
    // from seeing it stick out.
    notes: document.notes.map((note) => {
      const card = drawn.get(note.id);
      if (!scope.has(note.id) || !card) return note;
      return {
        ...note,
        layout: {
          width: card.widthCells * CELL_SIZE,
          height: card.heightCells * CELL_SIZE,
        },
      };
    }),
  };
}

// --- What the engine reads ----------------------------------------------------

/**
 * One box per step, card and note.
 *
 * Its size comes from the sized scene, its cell from the scene as it stood: what
 * a note is next to, and what reads first, is the person's layout and not ours.
 */
function layoutItems(
  document: AuthoredGraphDocument,
  before: CleanupScene,
  sized: CleanupScene,
  specs: ReadonlyMap<string, NodeSpec | null>,
): LayoutItem[] {
  const stood = new Map(before.graph.cards.map((card) => [card.id, card]));
  const drawn = new Map(sized.graph.cards.map((card) => [card.id, card]));
  const box = (
    {
      id,
      graph_id,
    }: { readonly id: string; readonly graph_id?: string | null },
    kind: LayoutItemKind,
    serviceProvider = false,
  ): LayoutItem[] => {
    const was = stood.get(id);
    const is = drawn.get(id);
    if (!was || !is) return [];
    return [
      layoutItem({
        id,
        kind,
        widthCells: is.widthCells,
        heightCells: is.heightCells,
        groupId: graph_id ?? null,
        serviceProvider,
        origCol: was.col,
        origRow: was.row,
      }),
    ];
  };
  return [
    ...document.nodes.flatMap((node) => {
      const spec = specs.get(node.id);
      return box(node, "node", spec ? isServiceProviderNode(spec) : false);
    }),
    ...document.cards.flatMap((card) => box(card, "card")),
    ...document.notes.flatMap((note) => box(note, "note")),
  ];
}

/** Everything the canvas draws a live pipe for, with the rows it runs between. */
function layoutEdges(
  document: AuthoredGraphDocument,
  scene: CleanupScene,
): LayoutEdge[] {
  const cards = new Map(scene.graph.cards.map((card) => [card.id, card]));
  const stepEdges = new Set(document.edges.map(idOf));
  const kindOf = (pipe: { id: string; sourcePortId: string }) => {
    if (stepEdges.has(pipe.id)) return "data";
    return pipe.id.startsWith("artifact-origin:") ? "origin" : "output_card";
  };
  const edges = scene.graph.pipes
    .filter((pipe) => pipe.enabled !== false)
    .map((pipe) =>
      layoutEdge({
        sourceId: pipe.sourceCardId,
        targetId: pipe.targetCardId,
        sourcePortRow: portRow(
          cards.get(pipe.sourceCardId),
          pipe.sourcePortId,
          "output",
        ),
        targetPortRow: portRow(
          cards.get(pipe.targetCardId),
          pipe.targetPortId,
          "input",
        ),
        kind: kindOf(pipe),
      }),
    );
  // A selection link adds no order between cards that data connects.
  const pairOf = (a: string, b: string) => JSON.stringify([a, b].sort());
  const connected = new Set(
    edges.map((edge) => pairOf(edge.sourceId, edge.targetId)),
  );
  for (const { source_card_id, target_card_id } of document.bindings) {
    const source = cards.get(source_card_id);
    if (connected.has(pairOf(source_card_id, target_card_id))) continue;
    edges.push(
      layoutEdge({
        sourceId: source_card_id,
        targetId: target_card_id,
        sourcePortRow: source ? artifactCardOutputRow(source.heightCells) : 1,
        targetPortRow: FIRST_PORT_ROW,
        kind: "binding",
      }),
    );
  }
  return edges;
}

function portRow(
  card: CellCardModel | undefined,
  portId: string,
  direction: "input" | "output",
): number {
  const port = card && findPipeEndPort(card.ports, portId, direction);
  return port?.rowOffset ?? FIRST_PORT_ROW;
}

/**
 * Cards the author set beside a wired card that shows the same kind of thing: the
 * other half of a comparison. Tying it to its partner keeps a comparison one
 * decision instead of two layouts.
 *
 * Comparison rows read from left to right. In an arranged row the second
 * comparison sits beside the first one, beyond the wired card's reach. Both get
 * the same owner, so a repeat pass keeps the row intact.
 */
function companionEdges(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  before: CleanupScene,
): LayoutEdge[] {
  const stood = new Map(before.graph.cards.map((card) => [card.id, card]));
  const typeOf = (id: string) => {
    const surface = before.surfaceById[id];
    const type = surface?.kind === "artifact" ? surface.artifactTypeId : "";
    return type === "artifact" ? "" : type;
  };
  const owners = new Map<string, string>();
  for (const { sourceId, targetId } of edges) {
    owners.set(sourceId, sourceId);
    owners.set(targetId, targetId);
  }
  const cards = items
    .filter((item) => item.kind === "card" && typeOf(item.id))
    .sort((a, b) => a.origCol - b.origCol || a.origRow - b.origRow);
  const companions: LayoutEdge[] = [];
  for (const stray of cards) {
    if (owners.has(stray.id)) continue;
    let owner: string | null = null;
    let nearest = Infinity;
    for (const other of cards) {
      const partner = owners.get(other.id);
      const gap =
        stray.origCol - other.origCol - (stood.get(other.id)?.widthCells ?? 0);
      if (
        partner === undefined ||
        other.groupId !== stray.groupId ||
        typeOf(other.id) !== typeOf(stray.id) ||
        Math.abs(stray.origRow - other.origRow) > COMPANION_MAX_Y_DELTA_CELLS ||
        gap < COMPANION_MIN_GAP_CELLS ||
        gap > COMPANION_MAX_GAP_CELLS ||
        gap >= nearest
      )
        continue;
      owner = partner;
      nearest = gap;
    }
    if (owner === null) continue;
    owners.set(stray.id, owner);
    companions.push(
      layoutEdge({
        sourceId: owner,
        targetId: stray.id,
        sourcePortRow: FIRST_PORT_ROW,
        targetPortRow: FIRST_PORT_ROW,
        kind: "companion",
      }),
    );
  }
  return companions;
}

function engineParams(params: CellCleanupParams): LayoutParams {
  return {
    ...DEFAULT_LAYOUT_PARAMS,
    columnGapCells: params.columnGapCells,
    laneGapCells: params.laneGapCells,
    stackGapCells: params.stackGapCells,
    componentGapCells: params.experimentGapCells,
    // Loose flows are blocks beside the frames, and a frame needs its distance.
    groupGapCells: Math.max(
      DEFAULT_LAYOUT_PARAMS.groupGapCells,
      params.experimentGapCells,
    ),
    tuckProviders: params.tuckProviders,
    layOutPart: partLayoutFor(params),
  };
}

// --- The commands -------------------------------------------------------------

function samePoint(
  a: CanvasPoint | null | undefined,
  b: CanvasPoint | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return (
    Math.abs(a.x - b.x) <= POSITION_EPSILON &&
    Math.abs(a.y - b.y) <= POSITION_EPSILON
  );
}

function sameLayout(
  a: SavedNodeLayout | null | undefined,
  b: SavedNodeLayout | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return (
    (a.width ?? null) === (b.width ?? null) &&
    (a.body_height ?? null) === (b.body_height ?? null) &&
    (a.appendix_height ?? null) === (b.appendix_height ?? null)
  );
}

/**
 * The flat commands that turn `document` into `next`, for what a cleanup writes:
 * places, sizes and the bends of wires. Untouched items are never named, so
 * someone else's edit of them stands.
 */
function layoutCommands(
  document: AuthoredGraphDocument,
  next: AuthoredGraphDocument,
): GraphCommand[] {
  const commands: GraphCommand[] = [];
  const moved = <Item extends { readonly position: CanvasPoint }>(
    before: readonly Item[],
    after: readonly Item[],
  ) =>
    after.filter((item, i) => !samePoint(before[i]!.position, item.position));

  const nodes = moved(document.nodes, next.nodes);
  if (nodes.length)
    commands.push({
      kind: "move_nodes",
      positions: nodes.map(({ id, position }) => ({
        node_id: id,
        ...position,
      })),
    });
  for (const [index, node] of next.nodes.entries()) {
    if (sameLayout(document.nodes[index]!.layout, node.layout)) continue;
    commands.push({
      kind: "update_node_layout",
      node_id: node.id,
      layout: node.layout,
    });
  }
  for (const [index, edge] of next.edges.entries()) {
    if (samePoint(document.edges[index]!.route_offset, edge.route_offset))
      continue;
    commands.push({
      kind: "update_edge",
      edge_id: edge.id,
      update: { route_offset: edge.route_offset ?? null },
    });
  }

  const cards = moved(document.cards, next.cards);
  if (cards.length)
    commands.push({
      kind: "move_cards",
      positions: cards.map(({ id, position }) => ({
        card_id: id,
        ...position,
      })),
    });
  for (const [index, card] of next.cards.entries()) {
    const was = document.cards[index]!;
    const update: CanvasCardUpdate = {
      ...(sameLayout(was.layout, card.layout) ? {} : { layout: card.layout }),
      ...(samePoint(bendOf(was), bendOf(card)) ? {} : { source: card.source }),
    };
    if (Object.keys(update).length)
      commands.push({ kind: "update_card", card_id: card.id, update });
  }

  const notes = moved(document.notes, next.notes);
  if (notes.length)
    commands.push({
      kind: "move_notes",
      positions: notes.map(({ id, position }) => ({
        note_id: id,
        ...position,
      })),
    });
  for (const [index, note] of next.notes.entries()) {
    const was = document.notes[index]!.layout;
    const { layout } = note;
    if (was.width === layout.width && was.height === layout.height) continue;
    commands.push({
      kind: "update_note",
      note_id: note.id,
      update: { layout },
    });
  }

  for (const [index, { id, empty_position }] of next.graphs.entries()) {
    const was = document.graphs[index]!.empty_position;
    if (!empty_position || samePoint(was, empty_position)) continue;
    commands.push({
      kind: "move_empty_graph",
      graph_id: id,
      position: empty_position,
    });
  }
  return commands;
}

type Card = AuthoredGraphDocument["cards"][number];

/** The bend a person gave the line from a step into its card. */
function bendOf({ source }: Card): CanvasPoint | null {
  return source?.kind === "output" ? (source.route_offset ?? null) : null;
}

function withBend(card: Card, bend: CanvasPoint | null): Card {
  if (card.source?.kind !== "output") return card;
  return { ...card, source: { ...card.source, route_offset: bend } };
}

/** The sized document with everything where the engine put it. */
function arrangedDocument(
  document: AuthoredGraphDocument,
  items: readonly LayoutItem[],
  result: LayoutResult,
  before: CleanupScene,
  scope: CleanupScope,
  clearRouteOffsets: boolean,
): AuthoredGraphDocument {
  const byId = new Map(items.map((item) => [item.id, item]));
  const placed = <
    Item extends { readonly id: string; readonly position: CanvasPoint },
  >(
    item: Item,
  ): Item => {
    const box = byId.get(item.id);
    if (!box) return item;
    const cell = cellOf(result.positions, item.id);
    if (scope.has(item.id))
      return { ...item, position: cellToWorldOrigin(cell.col, cell.row) };
    // A neighbour is pushed by whole cells, so its inside keeps every pixel.
    const cols = cell.col - box.origCol;
    const rows = cell.row - box.origRow;
    if (!cols && !rows) return item;
    return {
      ...item,
      position: {
        x: item.position.x + cols * CELL_SIZE,
        y: item.position.y + rows * CELL_SIZE,
      },
    };
  };
  const straightens = (from: string, to: string) =>
    clearRouteOffsets && scope.has(from) && scope.has(to);
  const stood = new Map(before.graph.cards.map((card) => [card.id, card]));
  return {
    ...document,
    nodes: document.nodes.map(placed),
    // The layout changed under a hand-made bend, so what is left is a kink.
    edges: document.edges.map((edge) =>
      edge.route_offset && straightens(edge.from_node, edge.to_node)
        ? { ...edge, route_offset: null }
        : edge,
    ),
    cards: document.cards.map((card) => {
      const at = placed(card);
      return card.source?.kind === "output" &&
        bendOf(card) &&
        straightens(card.source.node_id, card.id)
        ? withBend(at, null)
        : at;
    }),
    notes: document.notes.map(placed),
    graphs: document.graphs.map((graph) => {
      if (graphMemberIds(document, graph.id).length) return graph;
      const corner = cellOf(result.frames, graph.id);
      const was = stood.get(frameCardId(graph.id));
      const stays = was?.col === corner.col && was.row === corner.row;
      if (scope.parts && stays) return graph;
      return {
        ...graph,
        empty_position: cellToWorldOrigin(corner.col, corner.row),
      };
    }),
  };
}

/** What stood before, for everything the commands name. */
function snapshotOf(
  document: AuthoredGraphDocument,
  commands: readonly GraphCommand[],
): CellCleanupUndoSnapshot {
  const named = {
    nodes: new Set<string>(),
    cards: new Set<string>(),
    notes: new Set<string>(),
    edges: new Set<string>(),
    bends: new Set<string>(),
    graphs: new Set<string>(),
  };
  for (const command of commands) {
    switch (command.kind) {
      case "move_nodes":
        for (const { node_id } of command.positions) named.nodes.add(node_id);
        break;
      case "update_node_layout":
        named.nodes.add(command.node_id);
        break;
      case "update_edge":
        named.edges.add(command.edge_id);
        break;
      case "move_cards":
        for (const { card_id } of command.positions) named.cards.add(card_id);
        break;
      case "update_card":
        if (command.update.layout !== undefined)
          named.cards.add(command.card_id);
        if (command.update.source !== undefined)
          named.bends.add(command.card_id);
        break;
      case "move_notes":
        for (const { note_id } of command.positions) named.notes.add(note_id);
        break;
      case "update_note":
        named.notes.add(command.note_id);
        break;
      case "move_empty_graph":
        named.graphs.add(command.graph_id);
        break;
    }
  }
  return {
    nodes: new Map(
      document.nodes
        .filter((node) => named.nodes.has(node.id))
        .map(({ id, position, layout }) => [
          id,
          { position, layout: layout ?? null },
        ]),
    ),
    cards: new Map(
      document.cards
        .filter((card) => named.cards.has(card.id))
        .map(({ id, position, layout }) => [
          id,
          { position, layout: layout ?? null },
        ]),
    ),
    notes: new Map(
      document.notes
        .filter((note) => named.notes.has(note.id))
        .map(({ id, position, layout }) => [id, { position, layout }]),
    ),
    edgeRouteOffsets: new Map(
      document.edges
        .filter((edge) => named.edges.has(edge.id))
        .map((edge) => [edge.id, edge.route_offset ?? null]),
    ),
    cardRouteOffsets: new Map(
      document.cards
        .filter((card) => named.bends.has(card.id))
        .map((card) => [card.id, bendOf(card)]),
    ),
    emptyGraphs: new Map(
      document.graphs
        .filter((graph) => named.graphs.has(graph.id))
        // A frame without a stored corner is drawn at the origin.
        .map((graph) => [graph.id, graph.empty_position ?? { x: 0, y: 0 }]),
    ),
  };
}

// --- The entry points ---------------------------------------------------------

export function planCellGraphCleanup(
  document: AuthoredGraphDocument,
  registry: NodeRegistry,
  options: CellCleanupOptions = {},
): CellCleanupPlan {
  const params = resolveCleanupParams(options);
  const semantics = resolveGraphSemantics(document, registry);
  const specs = resolveSpecsFromSemantics(semantics, document);
  const values = inferCardValues(document, specs, options);
  const scope = resolveScope(document, options);

  const before = buildScene(document, registry, options, semantics, values);
  const sizedDocument = params.resizeCards
    ? withCanonicalSizes(
        document,
        before,
        specs,
        scope,
        options,
        CARD_SIZE_PROFILES[params.cardSize],
      )
    : document;
  const sized =
    sizedDocument === document
      ? before
      : buildScene(sizedDocument, registry, options, semantics, values);

  const items = layoutItems(document, before, sized, specs);
  const wires = layoutEdges(document, sized);
  const edges = params.keepCompanions
    ? [
        ...wires,
        ...companionEdges(
          items.filter((item) => scope.has(item.id)),
          wires,
          before,
        ),
      ]
    : wires;
  const groups = document.graphs.map((graph) => {
    const frame = before.graph.cards.find(
      (card) => card.id === frameCardId(graph.id),
    );
    return layoutGroup({
      id: graph.id,
      emptyCol: frame?.col ?? 0,
      emptyRow: frame?.row ?? 0,
    });
  });
  const result = arrangeCompoundCanvas(
    items,
    edges,
    groups,
    engineParams(params),
    scope.parts && {
      scopeGroupIds: scope.parts.graphIds,
      scopeItemIds: scope.parts.itemIds,
    },
  );

  const next = arrangedDocument(
    sizedDocument,
    items,
    result,
    before,
    scope,
    params.clearRouteOffsets,
  );
  const graphCommands = layoutCommands(document, next);
  const arranged = items.filter((item) => scope.has(item.id));
  const steps = arranged.filter((item) => item.kind !== "note");
  return {
    graphCommands,
    affectedCardCount: steps.length,
    experimentCount: countFlows(steps, edges),
    bounds: boundsOf(arranged, result),
    undoSnapshot: snapshotOf(document, graphCommands),
    changed: graphCommands.length > 0,
  };
}

function countFlows(
  steps: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
): number {
  const ids = new Set(steps.map(idOf));
  const flows = connectedComponents(
    [...ids],
    edges
      .filter((edge) => ids.has(edge.sourceId) && ids.has(edge.targetId))
      .map((edge) => [edge.sourceId, edge.targetId] as const),
  );
  return flows.filter((flow) => flow.length > 1).length;
}

function boundsOf(
  arranged: readonly LayoutItem[],
  result: LayoutResult,
): CellCleanupPlan["bounds"] {
  if (!arranged.length) return null;
  const framed = new Set(arranged.flatMap((item) => item.groupId ?? []));
  const { col, row, width, height } = boundingRect([
    ...arranged.map((item) => rectAt(item, cellOf(result.positions, item.id))),
    ...[...framed].map((id) => cellOf(result.frames, id)),
  ]);
  return {
    x: col * CELL_SIZE,
    y: row * CELL_SIZE,
    width: width * CELL_SIZE,
    height: height * CELL_SIZE,
  };
}

/**
 * Combine two sequential cleanup snapshots, keeping the earliest recorded state
 * of everything. That way repeated cleanups (for example while tweaking
 * parameters or going from a selection to the whole canvas) can always restore
 * the original layout.
 */
export function mergeCleanupUndoSnapshots(
  earlier: CellCleanupUndoSnapshot,
  later: CellCleanupUndoSnapshot,
): CellCleanupUndoSnapshot {
  const merged = <Value>(
    first: ReadonlyMap<string, Value>,
    second: ReadonlyMap<string, Value>,
  ): ReadonlyMap<string, Value> => new Map([...second, ...first]);
  return {
    nodes: merged(earlier.nodes, later.nodes),
    cards: merged(earlier.cards, later.cards),
    notes: merged(earlier.notes, later.notes),
    edgeRouteOffsets: merged(earlier.edgeRouteOffsets, later.edgeRouteOffsets),
    cardRouteOffsets: merged(earlier.cardRouteOffsets, later.cardRouteOffsets),
    emptyGraphs: merged(earlier.emptyGraphs, later.emptyGraphs),
  };
}

/**
 * Put the canvas back the way it was.
 *
 * Only what this cleanup changed is restored, to the pixel and not to the grid.
 * Other items may have been edited since, and one that is gone stays gone.
 */
export function buildCleanupUndoPlan(
  document: AuthoredGraphDocument,
  snapshot: CellCleanupUndoSnapshot,
): {
  readonly graphCommands: readonly GraphCommand[];
  readonly changed: boolean;
} {
  const graphCommands = layoutCommands(document, {
    ...document,
    nodes: document.nodes.map((node) => ({
      ...node,
      ...snapshot.nodes.get(node.id),
    })),
    edges: document.edges.map((edge) => {
      const bend = snapshot.edgeRouteOffsets.get(edge.id);
      return bend === undefined ? edge : { ...edge, route_offset: bend };
    }),
    cards: document.cards.map((card) => {
      const bend = snapshot.cardRouteOffsets.get(card.id);
      const restored = { ...card, ...snapshot.cards.get(card.id) };
      return bend === undefined ? restored : withBend(restored, bend);
    }),
    notes: document.notes.map((note) => ({
      ...note,
      ...snapshot.notes.get(note.id),
    })),
    graphs: document.graphs.map((graph) => {
      const corner = snapshot.emptyGraphs.get(graph.id);
      // A Graph that has members by now stands where they do.
      return corner && !graphMemberIds(document, graph.id).length
        ? { ...graph, empty_position: corner }
        : graph;
    }),
  });
  return { graphCommands, changed: graphCommands.length > 0 };
}
