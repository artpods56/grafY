import type {
  ArtifactConversionSpec,
  ArtifactOutputValue,
  ArtifactRef,
  ArtifactTypeSpec,
  NodeRegistry,
} from "@/lib/api";

import type { PaneLiveToolGraph } from "../../artifacts/presentation/types";

import {
  isServiceProviderNode,
  portIsService,
  resolvedPortArtifactType,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import {
  isGeoQueryNode,
  isPlaceLookupOutputType,
  matchingProjectToolsForSelection,
  titleInGraph,
} from "../../artifacts/presentation/selection-tools";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import { artifactCardConnectionValue } from "../../artifacts/artifact-connections";
import type {
  ArtifactCardEdge,
  ArtifactCardNode,
} from "../../artifacts/card-presentation";
import { topologicalOrder } from "../panels/steps/steps-model";
import { previewKindOfType, type TypeIdentity } from "../review/reviewable";

import { FLOW_PANE_OPTION, type PaneSourceOption } from "./pane-source-options";
import type { PaneSource } from "./stage-types";

/** The step a decision queue is opened on. */
export const TABLE_APPLY_DECISIONS_OPERATOR_ID = "table.apply_decisions";

/**
 * The composed map: layers a person assembled, the one artifact a pin can be
 * dropped on. Other `preview_kind: "map"` types — a single layer, a bare
 * feature collection — are maps on the canvas, but not the map a queue wants.
 */
export const GEO_MAP_DOCUMENT_TYPE_ID = "geo.map_document";

/** The step's table input, and where its authored decisions come back in. */
export const DECISION_ITEMS_PORT = "items";
export const DECISION_DECISIONS_PORT = "decisions";
/** The step's optional table of related candidates, matched to items by key. */
export const DECISION_CANDIDATES_PORT = "candidates";

/** Whether a node is a step the Stage can open: not a service provider. */
export function isStageStep(node: WorkflowNode): boolean {
  const spec = node.data.spec;
  return spec.role !== "provider" && !isServiceProviderNode(spec);
}

/** The authored origins a step reads from canvas cards, as far as titles need. */
export interface StageStepOrigin {
  readonly to_node: string;
  readonly to_port?: string;
  readonly source_card_ids?: readonly (string | null)[] | null;
}

/**
 * `from …` for every Stage step whose title another step shares, naming what
 * feeds it: the steps on its enabled input edges, then the cards its origins
 * read. A step with a unique title, or with nothing feeding it, gets none, so
 * two `Vector layer` steps read as `from Apply decisions` and `from Odczyty`.
 */
export function duplicateStepSubtitles(input: {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins?: readonly StageStepOrigin[];
  readonly cards: readonly ArtifactCardNode[];
}): ReadonlyMap<string, string> {
  const steps = input.nodes.filter(isStageStep);
  const titleCounts = new Map<string, number>();
  for (const node of steps) {
    const title = node.data.spec.title;
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const subtitles = new Map<string, string>();
  for (const node of steps) {
    if ((titleCounts.get(node.data.spec.title) ?? 0) < 2) continue;
    const upstream: string[] = [];
    for (const edge of input.edges) {
      if (edge.target !== node.id || !edgeIsEnabled(edge)) continue;
      const source = input.nodes.find((item) => item.id === edge.source);
      if (source) upstream.push(source.data.spec.title);
    }
    for (const origin of input.origins ?? []) {
      if (origin.to_node !== node.id) continue;
      for (const cardId of origin.source_card_ids ?? []) {
        const card = input.cards.find((card) => card.id === cardId);
        if (card) upstream.push(card.data.title?.trim() || "Card");
      }
    }
    const names = [...new Set(upstream)];
    if (names.length > 0) subtitles.set(node.id, `from ${names.join(", ")}`);
  }
  return subtitles;
}

function isDecisionStep(node: WorkflowNode): boolean {
  return node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID;
}

/**
 * A step that looks places up: a `live-tool` pane can pin it, so it runs for
 * every record the review moves to.
 */
export function isPlaceLookupStep(
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[] = [],
): boolean {
  return isGeoQueryNode(node, conversions);
}

/** The type id a lookup step's answer is marked with in the picker. */
function lookupAnswerTypeId(node: WorkflowNode): string | null {
  for (const port of node.data.spec.outputs) {
    const type = resolvedPortArtifactType(port, node.data.artifactTypeBindings);
    if (type && isPlaceLookupOutputType(type)) return type.id;
  }
  return null;
}

/**
 * What a pane can switch to: each step's artifact outputs, each card, then
 * each step. Service ports and graph boundaries stay off the list.
 *
 * An output row leads with its step's title — the name its card carries on
 * the canvas — and names the port in the detail, so a row points at the
 * canvas element it comes from and reads like the pane title's `Step · Port`.
 * Steps are listed in the Steps panel's topological order, so both surfaces
 * read the graph in the same direction. When two steps share a title, each
 * output's detail also says what feeds the step (`features · from …`).
 */
export function stageSourceOptions(input: {
  readonly canvas?: PaneLiveToolGraph["canvas"];
  readonly registry?: NodeRegistry | null;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly cards: readonly ArtifactCardNode[];
  readonly origins?: readonly StageStepOrigin[];
}): PaneSourceOption[] {
  const subtitles = duplicateStepSubtitles(input);
  const steps = topologicalOrder(
    input.nodes.filter(isStageStep),
    input.edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      enabled: edgeIsEnabled(edge),
    })),
  );
  const options: PaneSourceOption[] = [];
  if (steps.length > 0 || input.cards.length > 0) {
    options.push(FLOW_PANE_OPTION);
  }
  for (const node of steps) {
    const subtitle = subtitles.get(node.id);
    for (const port of node.data.spec.outputs) {
      if (portIsService(port)) continue;
      const portLabel = port.title?.trim() || port.name;
      options.push({
        id: `output:${node.id}:${port.name}`,
        group: "outputs",
        mark: {
          kind: "artifact",
          artifactTypeId: port.artifact_type?.id ?? null,
        },
        label: node.data.spec.title,
        detail: subtitle ? `${portLabel} · ${subtitle}` : portLabel,
        source: { kind: "output", nodeId: node.id, port: port.name },
      });
    }
  }
  for (const card of input.cards) {
    const ref = cardArtifactRefs(card.data.artifactRef)[0];
    options.push({
      id: `card:${card.id}`,
      group: "cards",
      mark: { kind: "artifact", artifactTypeId: ref?.artifact_type ?? null },
      label: card.data.title?.trim() || "Card",
      source: { kind: "card", cardId: card.id },
    });
  }
  const conversions = input.registry?.artifact_conversions ?? [];
  const graphTools = input.canvas
    ? matchingProjectToolsForSelection(
        { kind: "geo-query", name: "", near: { lon: 0, lat: 0 } },
        { canvas: input.canvas, nodes: input.nodes, edges: input.edges },
        input.registry ?? { artifact_conversions: [], nodes: [] },
      ).filter((tool) => tool.targetKind === "graph")
    : [];
  // A Graph that is a lookup is offered once, not again for each of its steps.
  const lookupGraphIds = new Set(graphTools.map((tool) => tool.graphId));
  for (const node of steps) {
    if (!isPlaceLookupStep(node, conversions)) continue;
    if (node.graphId && lookupGraphIds.has(node.graphId)) continue;
    options.push({
      id: `live-tool:${node.id}`,
      group: "tools",
      mark: { kind: "artifact", artifactTypeId: lookupAnswerTypeId(node) },
      label: input.canvas
        ? titleInGraph(input.canvas, node)
        : node.data.spec.title,
      detail:
        node.data.spec.has_http_egress === false
          ? "Follows the record in hand"
          : "Search on request",
      source: { kind: "live-tool", nodeId: node.id },
    });
  }
  for (const tool of graphTools) {
    options.push({
      id: `live-tool:${tool.toolKey}`,
      group: "tools",
      mark: {
        kind: "artifact",
        // `id@version`, and the mark names the type alone.
        artifactTypeId:
          tool.binding.primaryOutputTypeKey?.split("@")[0] ?? null,
      },
      label: tool.title,
      detail: tool.automatic
        ? "Follows the record in hand"
        : "Search on request",
      source: { kind: "live-tool", graphId: tool.graphId, nodeId: null },
    });
  }
  for (const node of steps) {
    options.push({
      id: `node:${node.id}`,
      group: "steps",
      mark: { kind: "settings" },
      label: node.data.spec.title,
      source: { kind: "node", nodeId: node.id },
    });
    if (!isDecisionStep(node)) continue;
    options.push({
      id: `decision-queue:${node.id}`,
      group: "steps",
      mark: { kind: "decisions" },
      label: "Review decisions",
      detail: node.data.spec.title,
      source: { kind: "decision-queue", nodeId: node.id },
    });
  }
  return options;
}

// --- The decision queue's companion map --------------------------------------

/** A disabled edge carries nothing, so it never names a companion. */
function edgeIsEnabled(edge: WorkflowEdge): boolean {
  return edge.data?.enabled !== false;
}

interface CompanionGraph {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly cards: readonly ArtifactCardNode[];
  readonly cardEdges: readonly ArtifactCardEdge[];
  readonly artifactTypes: readonly ArtifactTypeSpec[];
}

/**
 * Which maps a search accepts. `document` is the composed map a pin is dropped
 * on; `any` also takes a single layer or a bare feature collection.
 */
type MapMatch = "document" | "any";

function nodeById(
  graph: CompanionGraph,
  nodeId: string,
): WorkflowNode | undefined {
  return graph.nodes.find((node) => node.id === nodeId);
}

/** The step a card reads, when an edge feeds it. */
function cardProducerOf(
  graph: CompanionGraph,
  cardId: string,
): ArtifactCardEdge | null {
  for (const edge of graph.cardEdges) {
    if (edge.target === cardId) return edge;
  }
  return null;
}

/** The type one output port publishes; null for a service port or a bare one. */
function portTypeOf(
  node: WorkflowNode | undefined,
  portName: string,
): TypeIdentity | null {
  const port = node?.data.spec.outputs.find((item) => item.name === portName);
  if (!port || portIsService(port)) return null;
  const type = port.artifact_type;
  return type ? { id: type.id, schema_version: type.schema_version } : null;
}

/** Whether an artifact type is a map of the kind a search accepts. */
function typeIsMap(
  type: TypeIdentity | null,
  artifactTypes: readonly ArtifactTypeSpec[],
  match: MapMatch,
): boolean {
  if (!type) return false;
  if (match === "document") return type.id === GEO_MAP_DOCUMENT_TYPE_ID;
  return previewKindOfType(type, artifactTypes) === "map";
}

/** Whether one output port of a step publishes a map of the accepted kind. */
function portIsMap(
  node: WorkflowNode | undefined,
  portName: string,
  graph: CompanionGraph,
  match: MapMatch,
): boolean {
  return typeIsMap(portTypeOf(node, portName), graph.artifactTypes, match);
}

/** The first output of the accepted kind a step publishes, in port order. */
function mapOutputOf(
  graph: CompanionGraph,
  producerId: string,
  match: MapMatch,
): PaneSource | null {
  const node = nodeById(graph, producerId);
  if (!node) return null;
  for (const port of node.data.spec.outputs) {
    if (portIsMap(node, port.name, graph, match)) {
      return { kind: "output", nodeId: producerId, port: port.name };
    }
  }
  return null;
}

/** A card showing a map of the accepted kind made by `producerId`. */
function mapCardOf(
  graph: CompanionGraph,
  producerId: string,
  match: MapMatch,
): PaneSource | null {
  const producer = nodeById(graph, producerId);
  if (!producer) return null;
  for (const card of graph.cards) {
    const feed = cardProducerOf(graph, card.id);
    if (!feed || feed.source !== producerId) continue;
    const portName = feed.data?.sourcePortName;
    if (!portName) continue;
    if (portIsMap(producer, portName, graph, match)) {
      return { kind: "card", cardId: card.id };
    }
  }
  return null;
}

/** A standalone card of the accepted kind, one that no step edge feeds. */
function standaloneMapCard(
  graph: CompanionGraph,
  match: MapMatch,
): PaneSource | null {
  for (const card of graph.cards) {
    if (cardProducerOf(graph, card.id)) continue;
    const ref = cardArtifactRefs(card.data.artifactRef)[0];
    if (!ref) continue;
    const type: TypeIdentity = {
      id: ref.artifact_type,
      schema_version: ref.schema_version,
    };
    if (typeIsMap(type, graph.artifactTypes, match)) {
      return { kind: "card", cardId: card.id };
    }
  }
  return null;
}

/** Every step this one feeds, in edge order. */
function downstreamIds(graph: CompanionGraph, producerId: string): string[] {
  const ids: string[] = [];
  for (const edge of graph.edges) {
    if (edge.source !== producerId || !edgeIsEnabled(edge)) continue;
    if (!ids.includes(edge.target)) ids.push(edge.target);
  }
  return ids;
}

/**
 * Every step reachable from `startNodeId` along enabled edges, in the breadth-
 * first order the search walked them, and without the start itself. A Graph may
 * hold a cycle, so a step joins the queue exactly once.
 */
function reachableDownstreamIds(
  graph: CompanionGraph,
  startNodeId: string,
): string[] {
  const seen = new Set<string>([startNodeId]);
  const found: string[] = [];
  const queue: string[] = [startNodeId];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current === undefined) continue;
    for (const id of downstreamIds(graph, current)) {
      if (seen.has(id)) continue;
      seen.add(id);
      found.push(id);
      queue.push(id);
    }
  }
  return found;
}

/** Every card these steps feed, before any of their outputs. */
function mapCardFromSteps(
  graph: CompanionGraph,
  producerIds: readonly string[],
  match: MapMatch,
): PaneSource | null {
  for (const id of producerIds) {
    const card = mapCardOf(graph, id, match);
    if (card) return card;
  }
  return null;
}

function mapOutputFromSteps(
  graph: CompanionGraph,
  producerIds: readonly string[],
  match: MapMatch,
): PaneSource | null {
  for (const id of producerIds) {
    const output = mapOutputOf(graph, id, match);
    if (output) return output;
  }
  return null;
}

/** One search scope: every card of it first, then every output of it. */
function mapPaneInScope(
  graph: CompanionGraph,
  producerIds: readonly string[],
  match: MapMatch,
): PaneSource | null {
  return (
    mapCardFromSteps(graph, producerIds, match) ??
    mapOutputFromSteps(graph, producerIds, match)
  );
}

/**
 * The map a decision queue opens beside. A pin wants the map the Graph already
 * makes, never a fresh empty one, so the search runs from what is closest to
 * the queue's own result out to anything map-shaped in the Graph:
 *
 * a. the step itself and every step transitively downstream of it, so the map
 *    shows the queue's resolved rows;
 * b. the step that feeds the queue's `items` table and everything downstream of
 *    it, so a map of the same places stands in when the queue's own branch
 *    draws none;
 * c. the whole Graph, every card — one a step feeds or one that holds its map
 *    on its own — before any output.
 *
 * Each scope is searched twice, first for a composed `geo.map_document` and
 * only then for any other map, and inside one scope a card always beats an
 * output. So a composed map three steps down the line beats the intermediate
 * `geo.map_layer` that leads to it, and a composed map anywhere beats a plain
 * layer the Graph happens to make first.
 *
 * Null leaves the queue alone in a full-width pane.
 */
export function findCompanionMapSourceForDecisionNode(input: {
  readonly nodeId: string;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly cards: readonly ArtifactCardNode[];
  readonly cardEdges?: readonly ArtifactCardEdge[];
  readonly registry: {
    readonly artifact_types: readonly ArtifactTypeSpec[];
  } | null;
}): PaneSource | null {
  const graph: CompanionGraph = {
    nodes: input.nodes,
    edges: input.edges,
    cards: input.cards,
    cardEdges: input.cardEdges ?? [],
    artifactTypes: input.registry?.artifact_types ?? [],
  };
  const queueIsStep =
    nodeById(graph, input.nodeId) !== undefined ||
    graph.cards.some((card) => card.id === input.nodeId);
  const ownScope = queueIsStep
    ? [input.nodeId, ...reachableDownstreamIds(graph, input.nodeId)]
    : [];
  const itemsEdge = graph.edges.find(
    (edge) =>
      edge.target === input.nodeId &&
      edge.targetPort === DECISION_ITEMS_PORT &&
      edgeIsEnabled(edge),
  );
  // The queue sits between its items table and its own result, so it is left
  // out of the siblings' scope: the branch beside it is what that scope is for.
  const siblingScope = itemsEdge
    ? [
        itemsEdge.source,
        ...reachableDownstreamIds(graph, itemsEdge.source),
      ].filter((id) => id !== input.nodeId)
    : [];
  const everyStep = graph.nodes.map((node) => node.id);
  for (const match of ["document", "any"] as const) {
    for (const scope of [ownScope, siblingScope]) {
      const made = mapPaneInScope(graph, scope, match);
      if (made) return made;
    }
    const held =
      mapCardFromSteps(graph, everyStep, match) ??
      standaloneMapCard(graph, match);
    if (held) return held;
    const output = mapOutputFromSteps(graph, everyStep, match);
    if (output) return output;
  }
  return null;
}

// --- Reading a pane's source back as a map, or as somebody's queue ------------

/**
 * Whether a pane already shows a map, so a surface that would open the Graph's
 * companion map does not open a second one. A card counts through the step that
 * feeds it, or through the artifact it holds when nothing feeds it.
 */
export function isMapPaneSource(
  source: PaneSource,
  input: {
    readonly nodes: readonly WorkflowNode[];
    readonly cards: readonly ArtifactCardNode[];
    readonly cardEdges?: readonly ArtifactCardEdge[];
    readonly artifactTypes: readonly ArtifactTypeSpec[];
  },
): boolean {
  const graph: CompanionGraph = {
    nodes: input.nodes,
    edges: [],
    cards: input.cards,
    cardEdges: input.cardEdges ?? [],
    artifactTypes: input.artifactTypes,
  };
  if (source.kind === "artifact")
    return (
      previewKindOfType(
        {
          id: source.ref.artifact_type,
          schema_version: source.ref.schema_version,
        },
        input.artifactTypes,
      ) === "map"
    );
  if (source.kind === "output") {
    const node = nodeById(graph, source.nodeId);
    return node !== undefined && portIsMap(node, source.port, graph, "any");
  }
  if (source.kind !== "card") return false;
  const card = graph.cards.find((item) => item.id === source.cardId);
  if (!card) return false;
  const feed = cardProducerOf(graph, card.id);
  const portName = feed?.data?.sourcePortName;
  const producer = feed ? nodeById(graph, feed.source) : undefined;
  if (producer && portName) {
    return portIsMap(producer, portName, graph, "any");
  }
  const ref = cardArtifactRefs(card.data.artifactRef)[0];
  if (!ref) return false;
  return typeIsMap(
    { id: ref.artifact_type, schema_version: ref.schema_version },
    graph.artifactTypes,
    "any",
  );
}

/** The authored origin on a step's input port, as far as this search needs it. */
export interface TableSourceOrigin {
  readonly id: string;
  readonly to_node: string;
  readonly to_port: string;
  readonly source_card_ids?: readonly (string | null)[] | null;
}

/** The step reading `(producerId, portName)` on its `items` port, if any. */
function decisionNodeReading(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  producerId: string,
  portName: string,
): string | null {
  for (const edge of edges) {
    if (!edgeIsEnabled(edge)) continue;
    if (edge.source !== producerId || edge.sourcePort !== portName) continue;
    if (edge.targetPort !== DECISION_ITEMS_PORT) continue;
    const target = nodes.find((node) => node.id === edge.target);
    if (target && isDecisionStep(target)) return target.id;
  }
  return null;
}

/**
 * The decision queue that reads this table, so a `table.data` card or output
 * can open on the queue holding those records instead of on the table itself.
 *
 * An output is read by the queue it is wired into. A card is read through the
 * origin authored from it (`source_card_ids`), or through the step feeding the
 * card when no origin names the card. Null means the table is nobody's queue
 * and the pane keeps showing the table.
 */
export function findDecisionNodeForTableSource(
  source: PaneSource,
  input: {
    readonly nodes: readonly WorkflowNode[];
    readonly edges: readonly WorkflowEdge[];
    readonly origins?: readonly TableSourceOrigin[];
    readonly cardEdges?: readonly ArtifactCardEdge[];
  },
): string | null {
  if (source.kind === "output") {
    return decisionNodeReading(
      input.nodes,
      input.edges,
      source.nodeId,
      source.port,
    );
  }
  if (source.kind !== "card") return null;
  for (const origin of input.origins ?? []) {
    if (origin.to_port !== DECISION_ITEMS_PORT) continue;
    const cards = origin.source_card_ids ?? [];
    if (!cards.includes(source.cardId)) continue;
    const node = input.nodes.find((item) => item.id === origin.to_node);
    if (node && isDecisionStep(node)) return node.id;
  }
  const feed = (input.cardEdges ?? []).find(
    (edge) => edge.target === source.cardId,
  );
  const portName = feed?.data?.sourcePortName;
  if (!feed || !portName) return null;
  return decisionNodeReading(input.nodes, input.edges, feed.source, portName);
}

/** What a Stage pane's artifact is read from, without a request. */
export interface StagePaneArtifactGraph {
  readonly nodes: readonly WorkflowNode[];
  readonly cards: readonly ArtifactCardNode[];
  readonly cardEdges: readonly ArtifactCardEdge[];
}

/**
 * Prioritize active pair tables in bounded lineage requests, even when no
 * pane draws them. A join switched away from Links only can still hold its
 * old result on an output or card until it runs again.
 */
export function stageLineageArtifactIds(
  nodes: readonly WorkflowNode[],
  candidates: Iterable<string>,
): string[] {
  const ids = new Set<string>();
  const stale = new Set<string>();
  for (const node of nodes) {
    if (node.data.spec.operator_id !== "table.join") continue;
    const run = node.data.run;
    if (run?.status !== "succeeded") continue;
    const output = run.outputs.find((item) => item.port === "table");
    for (const artifact of output?.artifacts ?? []) {
      if (artifact.artifact_type !== "table.data") continue;
      if (node.data.execution.status !== "succeeded") {
        stale.add(artifact.artifact_id);
      } else if (node.data.config.how === "links_only") {
        ids.add(artifact.artifact_id);
      }
    }
  }
  for (const id of candidates) {
    if (!stale.has(id)) ids.add(id);
  }
  return [...ids];
}

/**
 * The artifact a pane draws, as far as the open Graph already knows it: a
 * card's value, an output's latest run, an artifact pane's own ref. A
 * historic output, a step, a queue, a review slot or a chooser names none.
 */
function resolveStagePaneValue(
  source: PaneSource,
  graph: StagePaneArtifactGraph,
): ArtifactOutputValue | null {
  switch (source.kind) {
    case "artifact":
      return source.ref;
    case "card": {
      const card = graph.cards.find((item) => item.id === source.cardId);
      if (!card) return null;
      return artifactCardConnectionValue(card, graph.cardEdges, graph.nodes);
    }
    case "output": {
      if (source.historyId) return null;
      const run = graph.nodes.find((node) => node.id === source.nodeId)?.data
        .run;
      if (run?.status !== "succeeded") return null;
      const output = run.outputs.find((item) => item.port === source.port);
      if (output?.kind === "sequence") return output.value;
      return output?.artifacts[0] ?? null;
    }
    case "node":
    case "decision-queue":
    case "live-tool":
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

export function resolveStagePaneArtifactRef(
  source: PaneSource,
  graph: StagePaneArtifactGraph,
): ArtifactRef | null {
  const value = resolveStagePaneValue(source, graph);
  return value && "item_refs" in value ? (value.item_refs[0] ?? null) : value;
}

/** The first member identifies the pane independently of its current page. */
export function resolveStagePaneLineage(
  source: PaneSource,
  graph: StagePaneArtifactGraph,
  artifactTypes?: readonly ArtifactTypeSpec[],
) {
  const value = resolveStagePaneValue(source, graph);
  if (value && "item_refs" in value) {
    const first = value.item_refs[0] ?? null;
    // Only expand sequence members for renderers that support member paging.
    if (
      first !== null &&
      artifactTypes !== undefined &&
      previewKindOfType(
        { id: first.artifact_type, schema_version: first.schema_version },
        artifactTypes,
      ) === "image"
    ) {
      const sequenceArtifactIds = value.item_refs.map((ref) => ref.artifact_id);
      return {
        artifactId: sequenceArtifactIds[0] ?? null,
        sequenceArtifactIds,
      };
    }
    return { artifactId: first?.artifact_id ?? null };
  }
  return { artifactId: value?.artifact_id ?? null };
}

/** The id of the artifact `resolveStagePaneArtifactRef` finds. */
export function resolveStagePaneArtifactId(
  source: PaneSource,
  graph: StagePaneArtifactGraph,
): string | null {
  return resolveStagePaneArtifactRef(source, graph)?.artifact_id ?? null;
}

/**
 * Every materialized artifact the open Graph shows: each step's latest outputs
 * and each card's value. A lineage resolve walks no further than these.
 */
export function stageGraphArtifactIds(
  graph: Pick<StagePaneArtifactGraph, "nodes" | "cards">,
): string[] {
  const ids: string[] = [];
  for (const node of graph.nodes) {
    const run = node.data.run;
    if (run?.status !== "succeeded") continue;
    for (const output of run.outputs) {
      for (const artifact of output.artifacts) ids.push(artifact.artifact_id);
    }
  }
  for (const card of graph.cards) {
    for (const ref of cardArtifactRefs(card.data.artifactRef)) {
      ids.push(ref.artifact_id);
    }
  }
  return stageLineageArtifactIds(graph.nodes, ids);
}
