/**
 * The Stage's Lineage Flow Graph as plain data: the Graph's steps and canvas
 * cards laid out left to right, which of them the Stage has open, and which
 * paths a lineage selection (or the split chooser's origin) travels along.
 * The split chooser and the Flow drawer both draw it. This module imports no
 * React, DOM, or fetch.
 */

import type { ArtifactTypeSpec, RelatedLineageArtifact } from "@/lib/api";

import type {
  ArtifactLineageIncoming,
  ArtifactLineageSelection,
} from "../../artifacts/artifact-interactions";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import {
  portIsService,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import type { RoomInstanceState } from "../../collaboration/protocol";

import { samePaneSource } from "./pane-source-options";
import { relationLabelFor } from "./split-chooser-model";
import {
  duplicateStepSubtitles,
  isStageStep,
  resolveStagePaneArtifactId,
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
  type StagePaneArtifactGraph,
  type StageStepOrigin,
} from "./stage-sources";
import type { PaneSource } from "./stage-types";

// --- Geometry ----------------------------------------------------------------

export const FLOW_NODE_WIDTH = 200;
export const FLOW_NODE_HEIGHT_COMPACT = 48;
/** A node with a `from …` subtitle or a row of port chips (`flowPortChips`). */
export const FLOW_NODE_HEIGHT_TALL = 64;
export const FLOW_COL_GAP = 48;
export const FLOW_ROW_GAP = 12;
export const FLOW_PADDING = 16;

/** Intermediate artifact types a person rarely opens on their own. */
const PLUMBING_ARTIFACT_TYPES: ReadonlySet<string> = new Set([
  "geo.map_layer",
  "geo.feature_collection",
]);
const SEQUENCE_COLLECT_OPERATOR_ID = "sequence.collect";
const COMPOSED_MAP_OPERATOR_PREFIX = "gis.map.";

// --- Types ------------------------------------------------------------------

export type StageFlowMode = "chooser" | "drawer";
export type StageFlowLineageStatus =
  "source" | "linked" | "related" | "neutral";
export type StageFlowEdgeState = "active" | "linked" | "related" | "muted";

export interface StageFlowOpenPane {
  readonly paneId: string;
  /** 1-based, in the Stage's reading order. */
  readonly paneNumber: number;
  readonly source: PaneSource;
  readonly artifactId: string | null;
}

/** One clickable output of a step: a port, or a decision step's review. */
export interface StageFlowPort {
  readonly port: string;
  readonly label: string;
  readonly artifactTypeId: string | null;
  readonly artifactId: string | null;
  readonly source: PaneSource;
  readonly isDecisionQueue: boolean;
  /** The first open pane showing exactly this source, or null. */
  readonly openPaneId: string | null;
}

export interface StageFlowNode {
  /** `card:<viewer id>` or `step:<node id>`. */
  readonly id: string;
  readonly kind: "card" | "step";
  readonly nodeId: string | null;
  readonly cardId: string | null;
  readonly title: string;
  /** `from …` when another step shares the title; otherwise null. */
  readonly subtitle: string | null;
  readonly operatorId: string | null;
  readonly artifactTypeId: string | null;
  readonly artifactId: string | null;
  readonly primarySource: PaneSource;
  readonly outputs: readonly StageFlowPort[];
  readonly isPlumbing: boolean;
  readonly canvasY: number;
  readonly runState: RoomInstanceState["state"] | null;
  /** Open panes showing this node or one of its outputs, in pane order. */
  readonly openPaneIds: readonly string[];
  readonly isActivePane: boolean;
  /** The chooser's origin: the pane that was split. */
  readonly isOrigin: boolean;
  /** The drawer's lineage source: the pane whose selection drives the others. */
  readonly isLineageSource: boolean;
  readonly lineageStatus: StageFlowLineageStatus;
  /** `1 row`, `2 features`, `Linked`, … or null. */
  readonly lineageBadge: string | null;
  /** The chooser's relation badge (`Linked · Downstream`), or null. */
  readonly relationLabel: string | null;
  readonly matchesQuery: boolean;
}

export interface StageFlowEdge {
  /** `<fromId>-><toId>`. */
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly label: string | null;
  /** Plumbing steps contracted into this edge; 0 for a direct edge. */
  readonly bridgedCount: number;
  readonly viaTitles: readonly string[];
  readonly lineageState: StageFlowEdgeState;
}

export interface StageFlowGraph {
  readonly nodes: readonly StageFlowNode[];
  readonly edges: readonly StageFlowEdge[];
  /** Plumbing steps hidden behind bridged edges. */
  readonly collapsedPlumbingCount: number;
}

export interface PositionedStageFlowNode extends StageFlowNode {
  readonly rank: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PositionedStageFlowEdge extends StageFlowEdge {
  /** Cubic Bézier from the right-centre of `from` to the left-centre of `to`. */
  readonly path: string;
}

export interface StageFlowLayout {
  readonly nodes: readonly PositionedStageFlowNode[];
  readonly edges: readonly PositionedStageFlowEdge[];
  readonly width: number;
  readonly height: number;
  readonly collapsedPlumbingCount: number;
}

/** The open Graph, as far as the flow graph reads it. */
export interface StageFlowGraphData {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly StageStepOrigin[];
  readonly viewers: readonly ArtifactViewerNode[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly artifactTypes: readonly ArtifactTypeSpec[];
}

export interface StageFlowInput extends StageFlowGraphData {
  readonly openPanes: readonly StageFlowOpenPane[];
  readonly activePaneId: string | null;
  readonly mode: StageFlowMode;
  readonly showAllSteps: boolean;
  readonly query?: string;
  // Chooser
  readonly originSource?: PaneSource | null;
  readonly originArtifactId?: string | null;
  readonly relatedArtifacts?: readonly RelatedLineageArtifact[];
  // Drawer
  readonly activeSourcePaneId?: string | null;
  readonly activeSelection?: ArtifactLineageSelection | null;
  readonly resolvedByArtifactId?: Readonly<
    Record<string, ArtifactLineageIncoming>
  >;
}

// --- Small helpers -----------------------------------------------------------

function edgeIsEnabled(edge: WorkflowEdge): boolean {
  return edge.data?.enabled !== false;
}

function edgeKey(fromId: string, toId: string): string {
  return `${fromId}->${toId}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** `1 row`, `2 features`, `1 region`, or `Linked` when no count applies. */
export function incomingLineageBadge(
  incoming: ArtifactLineageIncoming,
): string {
  if (incoming.rowIndices.length > 0) {
    return plural(incoming.rowIndices.length, "row", "rows");
  }
  if (incoming.featureMatches.length > 0) {
    return plural(incoming.featureMatches.length, "feature", "features");
  }
  if (incoming.regionIndices.length > 0) {
    return plural(incoming.regionIndices.length, "region", "regions");
  }
  return "Linked";
}

const SELECTION_WORDS: Readonly<Record<string, readonly [string, string]>> = {
  row: ["row", "rows"],
  feature: ["feature", "features"],
  region: ["region", "regions"],
  page: ["page", "pages"],
};

/** `1 row`, `2 features`, or `3 items` for a mixed or generic selection. */
export function selectionLineageBadge(
  selection: ArtifactLineageSelection,
): string {
  const count = selection.items.length;
  const kinds = new Set(selection.items.map((item) => item.kind));
  const [kind] = [...kinds];
  const words = kinds.size === 1 && kind ? SELECTION_WORDS[kind] : undefined;
  return words
    ? plural(count, words[0], words[1])
    : plural(count, "item", "items");
}

function textMatcher(query: string | undefined) {
  const needle = (query ?? "").trim().toLowerCase();
  return (fields: readonly (string | null | undefined)[]): boolean => {
    if (needle === "") return true;
    return fields.some((field) => field?.toLowerCase().includes(needle));
  };
}

/** Whether a pane shows this node: its card, its step, a port or its queue. */
function paneShowsNode(
  pane: StageFlowOpenPane,
  node: { readonly nodeId: string | null; readonly cardId: string | null },
  artifactIds: readonly string[],
): boolean {
  const source = pane.source;
  switch (source.kind) {
    case "card":
      return source.cardId === node.cardId;
    case "output":
    case "node":
    case "decision-queue":
      return source.nodeId === node.nodeId;
    case "live-tool":
      return (
        source.graphId == null &&
        source.nodeId != null &&
        source.nodeId === node.nodeId
      );
    case "artifact":
      return artifactIds.includes(source.ref.artifact_id);
    default:
      return false;
  }
}

/** The node a pane source points at, or null. */
export function flowNodeIdForSource(
  source: PaneSource | null | undefined,
): string | null {
  if (!source) return null;
  switch (source.kind) {
    case "card":
      return `card:${source.cardId}`;
    case "output":
    case "node":
    case "decision-queue":
      return `step:${source.nodeId}`;
    case "live-tool":
      return source.graphId == null && source.nodeId
        ? `step:${source.nodeId}`
        : null;
    default:
      return null;
  }
}

type ArtifactBearing = Pick<
  StageFlowNode,
  "id" | "kind" | "artifactId" | "outputs"
>;

function nodeArtifactIds(node: ArtifactBearing): string[] {
  const ids: string[] = [];
  if (node.artifactId) ids.push(node.artifactId);
  for (const output of node.outputs) {
    if (output.artifactId && !ids.includes(output.artifactId)) {
      ids.push(output.artifactId);
    }
  }
  return ids;
}

function findNodeByArtifact<Node extends ArtifactBearing>(
  nodes: readonly Node[],
  artifactId: string,
): Node | null {
  // A step outranks the card it feeds: the step is where the path runs.
  return (
    nodes.find(
      (node) =>
        node.kind === "step" && nodeArtifactIds(node).includes(artifactId),
    ) ??
    nodes.find((node) => nodeArtifactIds(node).includes(artifactId)) ??
    null
  );
}

/**
 * The Stage's open panes as the flow graph reads them, numbered in the order
 * given. Chooser panes show nothing and a Data flow pane is the map itself,
 * not a place on it, so both are left out.
 */
export function stageFlowOpenPanes(
  panes: readonly { readonly id: string; readonly source: PaneSource }[],
  graph: StagePaneArtifactGraph,
  artifactIdForPane?: (pane: {
    readonly id: string;
    readonly source: PaneSource;
  }) => string | null,
): StageFlowOpenPane[] {
  const open: StageFlowOpenPane[] = [];
  panes.forEach((pane, index) => {
    if (pane.source.kind === "chooser" || pane.source.kind === "flow") return;
    open.push({
      paneId: pane.id,
      paneNumber: index + 1,
      source: pane.source,
      artifactId: artifactIdForPane
        ? artifactIdForPane(pane)
        : resolveStagePaneArtifactId(pane.source, graph),
    });
  });
  return open;
}

// --- Graph reachability ------------------------------------------------------

interface RawEdge {
  readonly fromId: string;
  readonly toId: string;
  readonly label: string | null;
}

interface Adjacency {
  readonly out: ReadonlyMap<string, readonly string[]>;
  readonly in: ReadonlyMap<string, readonly string[]>;
}

function adjacencyOf(edges: readonly RawEdge[]): Adjacency {
  const out = new Map<string, string[]>();
  const into = new Map<string, string[]>();
  for (const edge of edges) {
    const outs = out.get(edge.fromId) ?? [];
    if (!outs.includes(edge.toId)) outs.push(edge.toId);
    out.set(edge.fromId, outs);
    const ins = into.get(edge.toId) ?? [];
    if (!ins.includes(edge.fromId)) ins.push(edge.fromId);
    into.set(edge.toId, ins);
  }
  return { out, in: into };
}

/** Every node reachable from `start` along `next`, including `start`. */
function reach(
  start: string,
  next: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    for (const id of next.get(current) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id);
    }
  }
  return seen;
}

/** Edges lying on some directed path `from → … → to`. */
function edgesOnPaths(
  from: string,
  to: string,
  adjacency: Adjacency,
  edges: readonly RawEdge[],
): Set<string> {
  const down = reach(from, adjacency.out);
  if (!down.has(to)) return new Set();
  const up = reach(to, adjacency.in);
  const keys = new Set<string>();
  for (const edge of edges) {
    if (
      down.has(edge.fromId) &&
      down.has(edge.toId) &&
      up.has(edge.fromId) &&
      up.has(edge.toId)
    ) {
      keys.add(edgeKey(edge.fromId, edge.toId));
    }
  }
  return keys;
}

/**
 * Edges connecting `a` and `b`: a directed path either way, or else the paths
 * from their nearest shared ancestors down to each, as siblings are related.
 */
function edgesBetween(
  a: string,
  b: string,
  adjacency: Adjacency,
  edges: readonly RawEdge[],
): Set<string> {
  if (a === b) return new Set();
  const forward = edgesOnPaths(a, b, adjacency, edges);
  if (forward.size > 0) return forward;
  const backward = edgesOnPaths(b, a, adjacency, edges);
  if (backward.size > 0) return backward;
  const upA = reach(a, adjacency.in);
  const upB = reach(b, adjacency.in);
  const shared = [...upA].filter((id) => upB.has(id));
  // The nearest shared ancestors: none of their descendants is shared too.
  const nearest = shared.filter((id) => {
    const below = reach(id, adjacency.out);
    return !shared.some((other) => other !== id && below.has(other));
  });
  const keys = new Set<string>();
  for (const ancestor of nearest) {
    for (const key of edgesOnPaths(ancestor, a, adjacency, edges))
      keys.add(key);
    for (const key of edgesOnPaths(ancestor, b, adjacency, edges))
      keys.add(key);
  }
  return keys;
}

// --- Building the graph ------------------------------------------------------

interface DraftNode {
  readonly id: string;
  readonly kind: "card" | "step";
  readonly nodeId: string | null;
  readonly cardId: string | null;
  readonly title: string;
  readonly subtitle: string | null;
  readonly operatorId: string | null;
  readonly artifactTypeId: string | null;
  readonly artifactId: string | null;
  readonly primarySource: PaneSource;
  readonly outputs: readonly StageFlowPort[];
  readonly canvasY: number;
  readonly runState: RoomInstanceState["state"] | null;
  readonly openPaneIds: readonly string[];
  readonly isActivePane: boolean;
}

function openPanesFor(
  input: StageFlowInput,
  target: { readonly nodeId: string | null; readonly cardId: string | null },
  artifactIds: readonly string[],
): Pick<DraftNode, "openPaneIds" | "isActivePane"> {
  const panes = [...input.openPanes]
    .filter((pane) => paneShowsNode(pane, target, artifactIds))
    .sort((left, right) => left.paneNumber - right.paneNumber);
  return {
    openPaneIds: panes.map((pane) => pane.paneId),
    isActivePane:
      input.activePaneId !== null &&
      panes.some((pane) => pane.paneId === input.activePaneId),
  };
}

function openPaneIdFor(
  input: StageFlowInput,
  source: PaneSource,
): string | null {
  return (
    input.openPanes.find((pane) => samePaneSource(pane.source, source))
      ?.paneId ?? null
  );
}

function stepDrafts(
  input: StageFlowInput,
  artifactGraph: StagePaneArtifactGraph,
): DraftNode[] {
  const subtitles = duplicateStepSubtitles(input);
  const drafts: DraftNode[] = [];
  for (const node of input.nodes) {
    if (!isStageStep(node)) continue;
    const spec = node.data.spec;
    const outputs: StageFlowPort[] = [];
    const isDecision = spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID;
    if (isDecision) {
      const source: PaneSource = { kind: "decision-queue", nodeId: node.id };
      outputs.push({
        port: "review",
        label: "Review",
        artifactTypeId: null,
        artifactId: null,
        source,
        isDecisionQueue: true,
        openPaneId: openPaneIdFor(input, source),
      });
    }
    for (const port of spec.outputs) {
      if (portIsService(port)) continue;
      const source: PaneSource = {
        kind: "output",
        nodeId: node.id,
        port: port.name,
      };
      outputs.push({
        port: port.name,
        label: port.title?.trim() || port.name,
        artifactTypeId: port.artifact_type?.id ?? null,
        artifactId: resolveStagePaneArtifactId(source, artifactGraph),
        source,
        isDecisionQueue: false,
        openPaneId: openPaneIdFor(input, source),
      });
    }
    const firstArtifact = outputs.find((output) => !output.isDecisionQueue);
    const primarySource: PaneSource = outputs[0]?.source ?? {
      kind: "node",
      nodeId: node.id,
    };
    const artifactIds = outputs.flatMap((output) =>
      output.artifactId ? [output.artifactId] : [],
    );
    drafts.push({
      id: `step:${node.id}`,
      kind: "step",
      nodeId: node.id,
      cardId: null,
      title: spec.title,
      subtitle: subtitles.get(node.id) ?? null,
      operatorId: spec.operator_id,
      artifactTypeId: firstArtifact?.artifactTypeId ?? null,
      artifactId: firstArtifact?.artifactId ?? null,
      primarySource,
      outputs,
      canvasY: node.position.y,
      runState: input.instanceStates[node.id]?.state ?? null,
      ...openPanesFor(input, { nodeId: node.id, cardId: null }, artifactIds),
    });
  }
  return drafts;
}

function cardDrafts(
  input: StageFlowInput,
  artifactGraph: StagePaneArtifactGraph,
): DraftNode[] {
  const fedCards = new Set<string>();
  for (const origin of input.origins) {
    for (const cardId of origin.source_card_ids ?? []) {
      if (cardId) fedCards.add(cardId);
    }
  }
  for (const edge of input.viewerEdges) fedCards.add(edge.target);
  const originCardId =
    input.mode === "chooser" && input.originSource?.kind === "card"
      ? input.originSource.cardId
      : null;
  const drafts: DraftNode[] = [];
  for (const viewer of input.viewers) {
    const source: PaneSource = { kind: "card", cardId: viewer.id };
    const artifactId = resolveStagePaneArtifactId(source, artifactGraph);
    const target = { nodeId: null, cardId: viewer.id };
    const open = openPanesFor(input, target, artifactId ? [artifactId] : []);
    if (
      !fedCards.has(viewer.id) &&
      open.openPaneIds.length === 0 &&
      viewer.id !== originCardId
    ) {
      continue;
    }
    const feed = input.viewerEdges.find((edge) => edge.target === viewer.id);
    const producer = feed
      ? input.nodes.find((node) => node.id === feed.source)
      : undefined;
    const fedType = producer?.data.spec.outputs.find(
      (port) => port.name === feed?.data?.sourcePortName,
    )?.artifact_type?.id;
    const heldType = cardArtifactRefs(viewer.data.artifactRef)[0]
      ?.artifact_type;
    drafts.push({
      id: `card:${viewer.id}`,
      kind: "card",
      nodeId: null,
      cardId: viewer.id,
      title: viewer.data.title?.trim() || "Card",
      subtitle: null,
      operatorId: null,
      artifactTypeId: fedType ?? heldType ?? null,
      artifactId,
      primarySource: source,
      outputs: [],
      canvasY: viewer.position.y,
      runState: null,
      ...open,
    });
  }
  return drafts;
}

function rawEdgesOf(
  input: StageFlowInput,
  nodeIds: ReadonlySet<string>,
): RawEdge[] {
  const edges: RawEdge[] = [];
  const seen = new Set<string>();
  const add = (fromId: string, toId: string, label: string | null) => {
    if (fromId === toId || !nodeIds.has(fromId) || !nodeIds.has(toId)) return;
    const key = edgeKey(fromId, toId);
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ fromId, toId, label });
  };
  for (const origin of input.origins) {
    for (const cardId of origin.source_card_ids ?? []) {
      if (!cardId) continue;
      add(`card:${cardId}`, `step:${origin.to_node}`, origin.to_port ?? null);
    }
  }
  for (const edge of input.edges) {
    if (!edgeIsEnabled(edge)) continue;
    add(`step:${edge.source}`, `step:${edge.target}`, null);
  }
  for (const edge of input.viewerEdges) {
    add(`step:${edge.source}`, `card:${edge.target}`, null);
  }
  return edges;
}

/**
 * Whether a step is plumbing by its types and wiring alone: a sequence
 * collector, or a step that only makes layers or feature collections and only
 * feeds a composed map or a collector. A terminal feature collection never is.
 */
function isPlumbingByShape(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
): boolean {
  const spec = node.data.spec;
  const outputs = spec.outputs.filter((port) => !portIsService(port));
  if (spec.operator_id === SEQUENCE_COLLECT_OPERATOR_ID) return true;
  if (
    spec.operator_id.startsWith("sequence.") &&
    outputs.length === 1 &&
    outputs[0]?.shape === "many"
  ) {
    return true;
  }
  if (outputs.length === 0) return false;
  const plumbingTypes = outputs.every((port) =>
    PLUMBING_ARTIFACT_TYPES.has(port.artifact_type?.id ?? ""),
  );
  if (!plumbingTypes) return false;
  const outgoing = edges.filter(
    (edge) => edge.source === node.id && edgeIsEnabled(edge),
  );
  if (outgoing.length === 0) return false;
  return outgoing.every((edge) => {
    const target = nodes.find((item) => item.id === edge.target);
    const operator = target?.data.spec.operator_id ?? "";
    return (
      operator.startsWith(COMPOSED_MAP_OPERATOR_PREFIX) ||
      operator === SEQUENCE_COLLECT_OPERATOR_ID
    );
  });
}

interface LineageMarks {
  readonly isOrigin: ReadonlySet<string>;
  readonly isLineageSource: ReadonlySet<string>;
  readonly status: ReadonlyMap<string, StageFlowLineageStatus>;
  readonly badge: ReadonlyMap<string, string>;
  readonly relationLabel: ReadonlyMap<string, string>;
  readonly edgeStates: ReadonlyMap<string, StageFlowEdgeState>;
  readonly defaultEdgeState: StageFlowEdgeState;
}

const EDGE_STATE_RANK: Readonly<Record<StageFlowEdgeState, number>> = {
  active: 3,
  linked: 2,
  related: 1,
  muted: 0,
};

function strongerState(
  left: StageFlowEdgeState,
  right: StageFlowEdgeState,
): StageFlowEdgeState {
  return EDGE_STATE_RANK[left] >= EDGE_STATE_RANK[right] ? left : right;
}

function chooserMarks(
  input: StageFlowInput,
  nodes: readonly DraftNode[],
  edges: readonly RawEdge[],
  adjacency: Adjacency,
): LineageMarks {
  const status = new Map<string, StageFlowLineageStatus>();
  const relationLabel = new Map<string, string>();
  const edgeStates = new Map<string, StageFlowEdgeState>();
  const originId = flowNodeIdForSource(input.originSource);
  const originNode = nodes.find((node) => node.id === originId) ?? null;
  if (originNode) status.set(originNode.id, "source");
  for (const rel of input.relatedArtifacts ?? []) {
    if (rel.artifact_id === input.originArtifactId) continue;
    for (const node of nodes) {
      if (node.id === originId) continue;
      if (!nodeArtifactIds(node).includes(rel.artifact_id)) continue;
      const next: StageFlowLineageStatus = rel.has_record_lineage
        ? "linked"
        : "related";
      const previous = status.get(node.id);
      if (previous !== "linked") status.set(node.id, next);
      if (!relationLabel.has(node.id) || rel.has_record_lineage) {
        relationLabel.set(node.id, relationLabelFor(rel));
      }
      if (!originNode) continue;
      const state: StageFlowEdgeState = rel.has_record_lineage
        ? "linked"
        : "related";
      for (const key of edgesBetween(
        originNode.id,
        node.id,
        adjacency,
        edges,
      )) {
        edgeStates.set(
          key,
          strongerState(edgeStates.get(key) ?? "muted", state),
        );
      }
    }
  }
  return {
    isOrigin: new Set(originNode ? [originNode.id] : []),
    isLineageSource: new Set(),
    status,
    badge: new Map(),
    relationLabel,
    edgeStates,
    defaultEdgeState: "muted",
  };
}

function drawerSourceNode(
  input: StageFlowInput,
  nodes: readonly DraftNode[],
): DraftNode | null {
  const pane = input.openPanes.find(
    (item) => item.paneId === input.activeSourcePaneId,
  );
  const bySource = flowNodeIdForSource(pane?.source);
  const direct = nodes.find((node) => node.id === bySource);
  if (direct) return direct;
  const byPane = nodes.find((node) =>
    node.openPaneIds.includes(input.activeSourcePaneId ?? ""),
  );
  if (byPane) return byPane;
  const artifactId = input.activeSelection?.artifactId;
  if (!artifactId) return null;
  return findNodeByArtifact(nodes, artifactId);
}

function drawerMarks(
  input: StageFlowInput,
  nodes: readonly DraftNode[],
  edges: readonly RawEdge[],
  adjacency: Adjacency,
): LineageMarks {
  const status = new Map<string, StageFlowLineageStatus>();
  const badge = new Map<string, string>();
  const edgeStates = new Map<string, StageFlowEdgeState>();
  const source =
    input.activeSelection && input.activeSourcePaneId
      ? drawerSourceNode(input, nodes)
      : null;
  if (source && input.activeSelection) {
    status.set(source.id, "source");
    badge.set(source.id, selectionLineageBadge(input.activeSelection));
    const active = new Set<string>();
    const flowNodes = nodes;
    const resolved = input.resolvedByArtifactId ?? {};
    const paneArtifactById = new Map(
      input.openPanes.map((pane) => [pane.paneId, pane.artifactId]),
    );
    for (const node of flowNodes) {
      if (node.id === source.id) continue;
      const candidateArtifactIds = [...nodeArtifactIds(node)];
      for (const paneId of node.openPaneIds) {
        const paneArtifactId = paneArtifactById.get(paneId);
        if (paneArtifactId && !candidateArtifactIds.includes(paneArtifactId)) {
          candidateArtifactIds.push(paneArtifactId);
        }
      }
      const incoming = candidateArtifactIds
        .map((id) => resolved[id])
        .find((item) => item?.status === "resolved");
      if (!incoming) continue;
      status.set(node.id, "linked");
      badge.set(node.id, incomingLineageBadge(incoming));
      for (const key of edgesBetween(source.id, node.id, adjacency, edges)) {
        active.add(key);
      }
      // A composed map is reached through the layers its matches sit in, so
      // every branch carrying a match lights up, not only the nearest one.
      for (const match of incoming.featureMatches) {
        for (const id of [match.layerId, match.artifactId]) {
          if (!id) continue;
          const via = findNodeByArtifact(flowNodes, id);
          if (!via || via.id === node.id) continue;
          for (const key of edgesBetween(source.id, via.id, adjacency, edges)) {
            active.add(key);
          }
          for (const key of edgesOnPaths(via.id, node.id, adjacency, edges)) {
            active.add(key);
          }
        }
      }
    }
    const connected = new Set([
      ...reach(source.id, adjacency.out),
      ...reach(source.id, adjacency.in),
    ]);
    for (const edge of edges) {
      const key = edgeKey(edge.fromId, edge.toId);
      if (active.has(key)) edgeStates.set(key, "active");
      else if (connected.has(edge.fromId) && connected.has(edge.toId)) {
        edgeStates.set(key, "related");
      }
    }
    return {
      isOrigin: new Set(),
      isLineageSource: new Set([source.id]),
      status,
      badge,
      relationLabel: new Map(),
      edgeStates,
      defaultEdgeState: "muted",
    };
  }
  const focused = nodes.find((node) => node.isActivePane) ?? null;
  if (focused) {
    const down = reach(focused.id, adjacency.out);
    const up = reach(focused.id, adjacency.in);
    for (const edge of edges) {
      const key = edgeKey(edge.fromId, edge.toId);
      const onDown = down.has(edge.fromId) && down.has(edge.toId);
      const onUp = up.has(edge.fromId) && up.has(edge.toId);
      if (onDown || onUp) edgeStates.set(key, "related");
    }
  }
  return {
    isOrigin: new Set(),
    isLineageSource: new Set(),
    status,
    badge,
    relationLabel: new Map(),
    edgeStates,
    defaultEdgeState: "muted",
  };
}

/**
 * The flow graph before layout: every Stage step, every canvas card that is
 * wired or open, the edges between them, lineage marks, and — unless
 * `showAllSteps` — plumbing steps contracted into bridged edges.
 */
export function buildStageFlowGraph(input: StageFlowInput): StageFlowGraph {
  const artifactGraph = {
    nodes: input.nodes,
    viewers: input.viewers,
    viewerEdges: input.viewerEdges,
  };
  const drafts = [
    ...cardDrafts(input, artifactGraph),
    ...stepDrafts(input, artifactGraph),
  ];
  const draftIds = new Set(drafts.map((node) => node.id));
  const rawEdges = rawEdgesOf(input, draftIds);
  const adjacency = adjacencyOf(rawEdges);
  const marks =
    input.mode === "chooser"
      ? chooserMarks(input, drafts, rawEdges, adjacency)
      : drawerMarks(input, drafts, rawEdges, adjacency);

  const matches = textMatcher(input.query);
  const queryActive = (input.query ?? "").trim() !== "";
  const feedsCard = new Set(input.viewerEdges.map((edge) => edge.source));
  const nodes: StageFlowNode[] = drafts.map((draft) => {
    const matchesQuery = matches([
      draft.title,
      draft.subtitle,
      draft.operatorId,
      ...draft.outputs.map((output) => output.label),
    ]);
    const workflowNode =
      draft.nodeId !== null
        ? input.nodes.find((node) => node.id === draft.nodeId)
        : undefined;
    const isPlumbing =
      workflowNode !== undefined &&
      draft.openPaneIds.length === 0 &&
      !marks.isOrigin.has(draft.id) &&
      !marks.isLineageSource.has(draft.id) &&
      !feedsCard.has(workflowNode.id) &&
      !(queryActive && matchesQuery) &&
      // Contracting a step nothing feeds leaves no edge to bridge it: it
      // would vanish, so a layer drawn straight from its config stays.
      (adjacency.in.get(draft.id) ?? []).length > 0 &&
      isPlumbingByShape(workflowNode, input.nodes, input.edges);
    return {
      ...draft,
      isPlumbing,
      isOrigin: marks.isOrigin.has(draft.id),
      isLineageSource: marks.isLineageSource.has(draft.id),
      lineageStatus: marks.status.get(draft.id) ?? "neutral",
      lineageBadge: marks.badge.get(draft.id) ?? null,
      relationLabel: marks.relationLabel.get(draft.id) ?? null,
      matchesQuery,
    };
  });

  const stateOf = (fromId: string, toId: string): StageFlowEdgeState =>
    marks.edgeStates.get(edgeKey(fromId, toId)) ?? marks.defaultEdgeState;

  if (input.showAllSteps) {
    return {
      nodes,
      edges: rawEdges.map((edge) => ({
        id: edgeKey(edge.fromId, edge.toId),
        fromId: edge.fromId,
        toId: edge.toId,
        label: edge.label,
        bridgedCount: 0,
        viaTitles: [],
        lineageState: stateOf(edge.fromId, edge.toId),
      })),
      collapsedPlumbingCount: 0,
    };
  }
  return contractPlumbing(nodes, rawEdges, adjacency, stateOf);
}

/**
 * Replaces each chain `A → p1 → … → pk → B` through plumbing steps with one
 * edge `A → B` carrying `k` and the steps' titles. A bridged edge is as lit as
 * the weakest edge along its chain; a direct edge wins over a bridged one.
 */
function contractPlumbing(
  nodes: readonly StageFlowNode[],
  rawEdges: readonly RawEdge[],
  adjacency: Adjacency,
  stateOf: (fromId: string, toId: string) => StageFlowEdgeState,
): StageFlowGraph {
  const hidden = new Set(
    nodes.filter((node) => node.isPlumbing).map((node) => node.id),
  );
  const titleOf = new Map(nodes.map((node) => [node.id, node.title]));
  const labelOf = new Map(
    rawEdges.map((edge) => [edgeKey(edge.fromId, edge.toId), edge.label]),
  );
  const edges = new Map<string, StageFlowEdge>();
  const offer = (edge: StageFlowEdge) => {
    const previous = edges.get(edge.id);
    if (!previous) {
      edges.set(edge.id, edge);
      return;
    }
    if (previous.bridgedCount === 0) return;
    if (edge.bridgedCount === 0) {
      edges.set(edge.id, edge);
      return;
    }
    // Two chains between the same pair: keep the shorter one's titles and
    // the brighter state of the two.
    const shorter = edge.bridgedCount < previous.bridgedCount ? edge : previous;
    edges.set(edge.id, {
      ...shorter,
      lineageState: strongerState(previous.lineageState, edge.lineageState),
    });
  };
  for (const node of nodes) {
    if (hidden.has(node.id)) continue;
    // Depth-first along hidden steps; `chain` holds the hidden ids so far.
    const walk = (
      current: string,
      chain: readonly string[],
      weakest: StageFlowEdgeState,
    ) => {
      for (const next of adjacency.out.get(current) ?? []) {
        const state = stateOf(current, next);
        const lit =
          EDGE_STATE_RANK[state] < EDGE_STATE_RANK[weakest] ? state : weakest;
        if (!hidden.has(next)) {
          const id = edgeKey(node.id, next);
          offer({
            id,
            fromId: node.id,
            toId: next,
            label: chain.length === 0 ? (labelOf.get(id) ?? null) : null,
            bridgedCount: chain.length,
            viaTitles: chain.map((hop) => titleOf.get(hop) ?? hop),
            lineageState: lit,
          });
          continue;
        }
        if (chain.includes(next)) continue;
        walk(next, [...chain, next], lit);
      }
    };
    walk(node.id, [], "active");
  }
  return {
    nodes: nodes.filter((node) => !hidden.has(node.id)),
    edges: [...edges.values()],
    collapsedPlumbingCount: hidden.size,
  };
}

// --- Layout ------------------------------------------------------------------

/**
 * The outputs a node offers as chips under its title: those of a step with
 * more than one, less a decision step's review, which the node's own body
 * opens. The layout gives a node with chips the tall height, so both read this.
 */
export function flowPortChips(
  node: Pick<StageFlowNode, "outputs">,
): readonly StageFlowPort[] {
  if (node.outputs.length < 2) return [];
  return node.outputs.filter((output) => !output.isDecisionQueue);
}

function nodeHeight(node: StageFlowNode): number {
  return node.subtitle !== null || flowPortChips(node).length > 0
    ? FLOW_NODE_HEIGHT_TALL
    : FLOW_NODE_HEIGHT_COMPACT;
}

function byCanvasY(left: StageFlowNode, right: StageFlowNode): number {
  return left.canvasY - right.canvasY || left.id.localeCompare(right.id);
}

/** Edges closing a cycle, found depth-first from nodes in canvas order. */
function backEdges(
  nodes: readonly StageFlowNode[],
  edges: readonly StageFlowEdge[],
): Set<string> {
  const out = new Map<string, string[]>();
  for (const edge of edges) {
    out.set(edge.fromId, [...(out.get(edge.fromId) ?? []), edge.toId]);
  }
  const state = new Map<string, "open" | "done">();
  const back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, "open");
    for (const next of out.get(id) ?? []) {
      const seen = state.get(next);
      if (seen === "open") back.add(edgeKey(id, next));
      else if (seen === undefined) visit(next);
    }
    state.set(id, "done");
  };
  for (const node of [...nodes].sort(byCanvasY)) {
    if (!state.has(node.id)) visit(node.id);
  }
  return back;
}

/** Each node's column: its longest path from a source, cycles broken. */
function rankNodes(
  nodes: readonly StageFlowNode[],
  edges: readonly StageFlowEdge[],
): Map<string, number> {
  const back = backEdges(nodes, edges);
  const forward = edges.filter((edge) => !back.has(edge.id));
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const edge of forward) {
    preds.set(edge.toId, [...(preds.get(edge.toId) ?? []), edge.fromId]);
    succs.set(edge.fromId, [...(succs.get(edge.fromId) ?? []), edge.toId]);
  }
  const rank = new Map<string, number>();
  const remaining = new Map(
    nodes.map((node) => [node.id, (preds.get(node.id) ?? []).length]),
  );
  const queue = nodes
    .filter((node) => remaining.get(node.id) === 0)
    .map((node) => node.id);
  for (const id of queue) rank.set(id, 0);
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index]!;
    for (const next of succs.get(id) ?? []) {
      rank.set(next, Math.max(rank.get(next) ?? 0, (rank.get(id) ?? 0) + 1));
      const left = (remaining.get(next) ?? 0) - 1;
      remaining.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  for (const node of nodes) if (!rank.has(node.id)) rank.set(node.id, 0);
  // A pure source sits just left of the first step it feeds, not at column 0.
  for (const node of nodes) {
    const consumers = succs.get(node.id) ?? [];
    if ((preds.get(node.id) ?? []).length > 0 || consumers.length === 0) {
      continue;
    }
    const nearest = Math.min(...consumers.map((id) => rank.get(id) ?? 0));
    rank.set(node.id, Math.max(0, nearest - 1));
  }
  return rank;
}

function bezier(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(24, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

/**
 * Places the graph: columns by longest path, each column ordered by the mean
 * row of its already-placed predecessors (ties by the canvas's own vertical
 * order) and centred against the tallest column.
 */
export function layoutStageFlowGraph(graph: StageFlowGraph): StageFlowLayout {
  const { nodes, edges } = graph;
  const rank = rankNodes(nodes, edges);
  const maxRank = Math.max(-1, ...rank.values());
  const columns: StageFlowNode[][] = [];
  for (let column = 0; column <= maxRank; column += 1) columns.push([]);
  for (const node of nodes) columns[rank.get(node.id) ?? 0]!.push(node);

  const preds = new Map<string, string[]>();
  for (const edge of edges) {
    preds.set(edge.toId, [...(preds.get(edge.toId) ?? []), edge.fromId]);
  }
  const row = new Map<string, number>();
  for (const column of columns) {
    const fallback = new Map(
      [...column].sort(byCanvasY).map((node, index) => [node.id, index]),
    );
    const key = (node: StageFlowNode) => {
      const placed = (preds.get(node.id) ?? []).filter((id) => row.has(id));
      if (placed.length === 0) return fallback.get(node.id) ?? 0;
      return (
        placed.reduce((sum, id) => sum + (row.get(id) ?? 0), 0) / placed.length
      );
    };
    const keys = new Map(column.map((node) => [node.id, key(node)]));
    column.sort(
      (left, right) =>
        (keys.get(left.id) ?? 0) - (keys.get(right.id) ?? 0) ||
        byCanvasY(left, right),
    );
    column.forEach((node, index) => row.set(node.id, index));
  }

  const columnHeight = (column: readonly StageFlowNode[]) =>
    column.reduce((sum, node) => sum + nodeHeight(node), 0) +
    Math.max(0, column.length - 1) * FLOW_ROW_GAP;
  const tallest = Math.max(0, ...columns.map(columnHeight));
  const positioned = new Map<string, PositionedStageFlowNode>();
  columns.forEach((column, columnIndex) => {
    let y = FLOW_PADDING + (tallest - columnHeight(column)) / 2;
    const x = FLOW_PADDING + columnIndex * (FLOW_NODE_WIDTH + FLOW_COL_GAP);
    for (const node of column) {
      const height = nodeHeight(node);
      positioned.set(node.id, {
        ...node,
        rank: columnIndex,
        x,
        y,
        width: FLOW_NODE_WIDTH,
        height,
      });
      y += height + FLOW_ROW_GAP;
    }
  });

  const placedEdges: PositionedStageFlowEdge[] = [];
  for (const edge of edges) {
    const from = positioned.get(edge.fromId);
    const to = positioned.get(edge.toId);
    if (!from || !to) continue;
    placedEdges.push({
      ...edge,
      path: bezier(
        from.x + from.width,
        from.y + from.height / 2,
        to.x,
        to.y + to.height / 2,
      ),
    });
  }
  const columnCount = maxRank + 1;
  return {
    // Reading order: column by column, top to bottom.
    nodes: columns.flatMap((column) =>
      column.map((node) => positioned.get(node.id)!),
    ),
    edges: placedEdges,
    width:
      FLOW_PADDING * 2 +
      columnCount * FLOW_NODE_WIDTH +
      Math.max(0, columnCount - 1) * FLOW_COL_GAP,
    height: FLOW_PADDING * 2 + tallest,
    collapsedPlumbingCount: graph.collapsedPlumbingCount,
  };
}

/** The flow graph, built and placed. */
export function buildStageFlowLayout(input: StageFlowInput): StageFlowLayout {
  return layoutStageFlowGraph(buildStageFlowGraph(input));
}
