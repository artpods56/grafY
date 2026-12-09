import type { ArtifactTypeSpec } from "@/lib/api";

import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "../../authoring/project-graphs";
import {
  isServiceProviderNode,
  portIsService,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import { topologicalOrder } from "../panels/steps/steps-model";
import { previewKindOfType } from "../review/reviewable";

import { samePaneSource, type PaneSourceOption } from "./PaneSourcePicker";
import type { PaneSource } from "./stage-types";

/** The step a decision queue is opened on. */
export const TABLE_APPLY_DECISIONS_OPERATOR_ID = "table.apply_decisions";

/** The step's table input, and where its authored decisions come back in. */
export const DECISION_ITEMS_PORT = "items";
export const DECISION_DECISIONS_PORT = "decisions";

function isStageStep(node: WorkflowNode): boolean {
  const spec = node.data.spec;
  if (spec.role === "provider" || isServiceProviderNode(spec)) return false;
  return (
    spec.operator_id !== GRAPH_INPUT_OPERATOR_ID &&
    spec.operator_id !== GRAPH_OUTPUT_OPERATOR_ID
  );
}

function isDecisionStep(node: WorkflowNode): boolean {
  return node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID;
}

/**
 * What a pane can switch to: each step's artifact outputs, each card, then
 * each step. Service ports and graph boundaries stay off the list.
 *
 * An output row leads with its step's title — the name its card carries on
 * the canvas — and names the port in the detail, so a row points at the
 * canvas element it comes from and reads like the pane title's `Step · Port`.
 * Steps are listed in the Steps panel's topological order, so both surfaces
 * read the graph in the same direction.
 */
export function stageSourceOptions(input: {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly viewers: readonly ArtifactViewerNode[];
}): PaneSourceOption[] {
  const steps = topologicalOrder(
    input.nodes.filter(isStageStep),
    input.edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      enabled: edgeIsEnabled(edge),
    })),
  );
  const options: PaneSourceOption[] = [];
  for (const node of steps) {
    for (const port of node.data.spec.outputs) {
      if (portIsService(port)) continue;
      options.push({
        id: `output:${node.id}:${port.name}`,
        group: "outputs",
        mark: {
          kind: "artifact",
          artifactTypeId: port.artifact_type?.id ?? null,
        },
        label: node.data.spec.title,
        detail: port.title?.trim() || port.name,
        source: { kind: "output", nodeId: node.id, port: port.name },
      });
    }
  }
  for (const viewer of input.viewers) {
    const ref = cardArtifactRefs(viewer.data.artifactRef)[0];
    options.push({
      id: `card:${viewer.id}`,
      group: "cards",
      mark: { kind: "artifact", artifactTypeId: ref?.artifact_type ?? null },
      label: viewer.data.title?.trim() || "Card",
      source: { kind: "card", cardId: viewer.id },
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

/**
 * What a new split pane opens on: the next source not already on screen, else
 * any other source, else a copy of the pane that was split.
 */
export function complementaryPaneSource(
  current: PaneSource,
  options: readonly PaneSourceOption[],
  open: readonly PaneSource[],
): PaneSource {
  const unused = options.find(
    (option) =>
      !samePaneSource(option.source, current) &&
      !open.some((source) => samePaneSource(source, option.source)),
  );
  if (unused) return unused.source;
  const other = options.find(
    (option) => !samePaneSource(option.source, current),
  );
  return other?.source ?? current;
}

// --- The decision queue's companion map --------------------------------------

/** A disabled edge carries nothing, so it never names a companion. */
function edgeIsEnabled(edge: WorkflowEdge): boolean {
  return edge.data?.enabled !== false;
}

interface CompanionGraph {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly viewers: readonly ArtifactViewerNode[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly artifactTypes: readonly ArtifactTypeSpec[];
}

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
): ArtifactViewerEdge | null {
  for (const edge of graph.viewerEdges) {
    if (edge.target === cardId) return edge;
  }
  return null;
}

/** Whether one output port of a step publishes a map. */
function portIsMap(
  node: WorkflowNode,
  portName: string,
  artifactTypes: readonly ArtifactTypeSpec[],
): boolean {
  const port = node.data.spec.outputs.find((item) => item.name === portName);
  if (!port || portIsService(port)) return false;
  const type = port.artifact_type;
  if (!type) return false;
  return (
    previewKindOfType(
      { id: type.id, schema_version: type.schema_version },
      artifactTypes,
    ) === "map"
  );
}

/** The first map output a step publishes, in port order. */
function mapOutputOf(
  graph: CompanionGraph,
  producerId: string,
): PaneSource | null {
  const node = nodeById(graph, producerId);
  if (!node) return null;
  for (const port of node.data.spec.outputs) {
    if (portIsMap(node, port.name, graph.artifactTypes)) {
      return { kind: "output", nodeId: producerId, port: port.name };
    }
  }
  return null;
}

/** A card on the canvas showing a map made by `producerId`. */
function mapCardOf(
  graph: CompanionGraph,
  producerId: string,
): PaneSource | null {
  for (const card of graph.viewers) {
    const feed = cardProducerOf(graph, card.id);
    if (!feed || feed.source !== producerId) continue;
    const producer = nodeById(graph, producerId);
    const portName = feed.data?.sourcePortName;
    if (!producer || !portName) continue;
    if (portIsMap(producer, portName, graph.artifactTypes)) {
      return { kind: "card", cardId: card.id };
    }
  }
  return null;
}

/** A standalone map card on the canvas (not fed by any step edge). */
function standaloneMapCard(graph: CompanionGraph): PaneSource | null {
  for (const card of graph.viewers) {
    if (cardProducerOf(graph, card.id)) continue;
    const ref = cardArtifactRefs(card.data.artifactRef)[0];
    if (!ref) continue;
    const kind = previewKindOfType(
      { id: ref.artifact_type, schema_version: ref.schema_version },
      graph.artifactTypes,
    );
    if (kind === "map") return { kind: "card", cardId: card.id };
  }
  return null;
}

/** What a step makes that is worth opening beside the queue: its card first. */
function mapPaneOf(
  graph: CompanionGraph,
  producerId: string,
): PaneSource | null {
  return mapCardOf(graph, producerId) ?? mapOutputOf(graph, producerId);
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
 * The map a decision queue opens beside. A pin wants the map the Graph already
 * makes, never a fresh empty one, so the search runs from what is closest to
 * the queue's own result out to anything map-shaped in the Graph:
 *
 * 1. a map the step itself makes or feeds — its resolved rows on a map;
 * 2. a map made from the same items table the queue is reading;
 * 3. any map card or map output the Graph has.
 *
 * Null leaves the queue alone in a full-width pane.
 */
export function findCompanionMapSourceForDecisionNode(input: {
  readonly nodeId: string;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly viewers: readonly ArtifactViewerNode[];
  readonly viewerEdges?: readonly ArtifactViewerEdge[];
  readonly registry: {
    readonly artifact_types: readonly ArtifactTypeSpec[];
  } | null;
}): PaneSource | null {
  const graph: CompanionGraph = {
    nodes: input.nodes,
    edges: input.edges,
    viewers: input.viewers,
    viewerEdges: input.viewerEdges ?? [],
    artifactTypes: input.registry?.artifact_types ?? [],
  };
  const queueIsStep =
    nodeById(graph, input.nodeId) !== undefined ||
    graph.viewers.some((card) => card.id === input.nodeId);
  if (queueIsStep) {
    const own = mapPaneOf(graph, input.nodeId);
    if (own) return own;
    for (const downstream of downstreamIds(graph, input.nodeId)) {
      const made = mapPaneOf(graph, downstream);
      if (made) return made;
    }
  }
  const itemsEdge = graph.edges.find(
    (edge) =>
      edge.target === input.nodeId &&
      edge.targetPort === DECISION_ITEMS_PORT &&
      edgeIsEnabled(edge),
  );
  if (itemsEdge) {
    const sameTable = mapPaneOf(graph, itemsEdge.source);
    if (sameTable) return sameTable;
    for (const sibling of downstreamIds(graph, itemsEdge.source)) {
      if (sibling === input.nodeId) continue;
      const made = mapPaneOf(graph, sibling);
      if (made) return made;
    }
  }
  for (const node of graph.nodes) {
    const made = mapPaneOf(graph, node.id);
    if (made) return made;
  }
  return standaloneMapCard(graph);
}
