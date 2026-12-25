/**
 * Which configured nodes can run on a pane selection, and the arguments a
 * live call would hand them.
 *
 * TIFF windows bind by type.
 * A place lookup is matched by port types alone: the name goes to the node's
 * one `scalar.text` input and the pin to its one `geo.point` input, so no
 * config field has to carry a particular name. The node's title is the menu
 * label. React, the DOM, and fetch stay out of this module: the pane turns a
 * plan into a call.
 */
import type {
  ArtifactConversionSpec,
  ArtifactOutputValue,
  ArtifactRef,
  ArtifactTypeKey,
  CanvasEdge,
  CanvasNode,
  CanvasOrigin,
  NodeRegistry,
  NodeSpec,
  Port,
} from "@/lib/api";

import { shortestConversionPathsToAny } from "../../authoring/connection-routes";
import {
  CanvasInterfaces,
  type GraphInterface,
  type PortSource,
} from "../../authoring/graph-interface";
import { callNodeSpec } from "../../authoring/project-graphs";
import {
  isServiceProviderNode,
  portIsService,
  resolvedPortArtifactType,
  type WorkflowArtifactTypeBindings,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { nodeSecretInputs } from "../../authoring/node-secrets";
import type { VirtualRaster } from "../virtual-raster";
import type { PaneLiveToolGraph } from "./types";
import { artifactTypeKey } from "../artifact-type-key";
import {
  exceedsSingleCropLimit,
  singleCropError,
  type TiffWindow,
} from "../tiff-window";

/**
 * One step of a canonical conversion, in the order the call applies it.
 * Same identity the graph stores on an edge: conversion id and version.
 */
export interface ArtifactConversionStep {
  readonly id: string;
  readonly version: number;
}

export type PaneSelection =
  | {
      readonly kind: "tiff-window";
      readonly tiffRef: ArtifactRef;
      readonly window: TiffWindow;
      readonly raster?: VirtualRaster;
      readonly windowRef?: ArtifactRef;
    }
  | {
      readonly kind: "tiff-regions-subset";
      readonly tiffRef: ArtifactRef;
      /** Ephemeral `ocr.tiff_text_regions@1` payload, built just before the call. */
      readonly regionsPayload: Record<string, unknown>;
      readonly regionCount: number;
    }
  | {
      /** A place to look up: its name, and where the record puts it. */
      readonly kind: "geo-query";
      readonly name: string;
      readonly near: { readonly lon: number; readonly lat: number } | null;
    }
  | { readonly kind: "artifact-value"; readonly ref: ArtifactRef };

export interface ToolInvocationPlan {
  readonly artifactArgs: readonly {
    readonly toPort: string;
    readonly ref: ArtifactRef;
    readonly conversionPath?: readonly ArtifactConversionStep[];
  }[];
  readonly ephemeralArtifacts: readonly {
    readonly toPort: string;
    readonly artifactType: string;
    readonly schemaVersion: number;
    readonly payload: Record<string, unknown>;
    readonly conversionPath?: readonly ArtifactConversionStep[];
  }[];
  readonly primaryOutputPort: string;
  readonly primaryOutputTypeKey: string | null;
}

export type MatchedGraphTool = (
  | {
      readonly targetKind?: "node";
      readonly graphId?: null;
      readonly nodeId: string;
    }
  | {
      readonly targetKind?: "graph";
      readonly graphId: string;
      readonly nodeId: null;
    }
) & {
  readonly toolKey?: string;
  readonly credentialStatus?: "ready" | "missing" | "unknown";
  readonly automatic?: boolean;
  readonly configRevision?: string;
  readonly disabledReason?: string;
  readonly title: string;
  readonly operatorId: string;
  readonly engineLabel: string | null;
  readonly binding: ToolInvocationPlan;
};

/** One finished live call, plus the output the pane treats as its result. */
export interface LiveToolResult {
  readonly tool: MatchedGraphTool;
  readonly fingerprint: string;
  readonly outputs: Readonly<Record<string, ArtifactOutputValue>>;
  readonly primaryRef: ArtifactRef | null;
}

/**
 * What a pane offers once a live call has a result. The callbacks close over
 * that pane, so the pane builds this value. The matcher never does.
 */
export interface PaneToolResultPreview {
  readonly summary: string;
  readonly actions: readonly {
    readonly id: string;
    readonly label: string;
    readonly primary?: boolean;
    readonly onSelect: () => void;
  }[];
  readonly onDismiss: () => void;
}

/**
 * The type key a TIFF selection actually carries: `file.tiff@1` for an
 * source input or `image.virtual_raster@1` for a processed input. Comparing
 * backgrounds leaves this key unchanged.
 */
function tiffSelectionKey(selection: {
  readonly tiffRef: ArtifactRef;
}): ArtifactTypeKey {
  return {
    id: selection.tiffRef.artifact_type,
    schema_version: selection.tiffRef.schema_version,
  };
}

const TIFF_TEXT_REGIONS: ArtifactTypeKey = {
  id: "ocr.tiff_text_regions",
  schema_version: 1,
};
const SCALAR_TEXT: ArtifactTypeKey = { id: "scalar.text", schema_version: 1 };
/** The gis plugin's `geo.point@1`: `{lon, lat}` in WGS84. */
const GEO_POINT: ArtifactTypeKey = { id: "geo.point", schema_version: 1 };
/** What a place lookup answers with: one row per place (ADR 0032). */
export const TABLE_DATA: ArtifactTypeKey = {
  id: "table.data",
  schema_version: 1,
};

export function isPlaceLookupOutputTypeKey(
  key: string | null | undefined,
): boolean {
  return key === artifactTypeKey(TABLE_DATA);
}

export function isPlaceLookupOutputType(
  type: ArtifactTypeKey | null | undefined,
): boolean {
  if (!type) return false;
  return isPlaceLookupOutputTypeKey(artifactTypeKey(type));
}

interface Acceptance {
  readonly steps: readonly ArtifactConversionSpec[];
}

function acceptedTypes(
  port: Port,
  bindings: WorkflowArtifactTypeBindings,
): ArtifactTypeKey[] {
  if (port.kind !== "artifact") return [];
  const accepted: ArtifactTypeKey[] = [];
  const seen = new Set<string>();
  const primary = resolvedPortArtifactType(port, bindings);
  if (primary) {
    accepted.push(primary);
    seen.add(artifactTypeKey(primary));
  }
  for (const extra of port.also_accepts ?? []) {
    const key = artifactTypeKey(extra);
    if (seen.has(key)) continue;
    seen.add(key);
    accepted.push(extra);
  }
  return accepted;
}

function compareSteps(
  left: ArtifactConversionSpec,
  right: ArtifactConversionSpec,
): number {
  const byId = left.key.id.localeCompare(right.key.id);
  if (byId !== 0) return byId;
  return left.key.version - right.key.version;
}

function comparePaths(
  left: readonly ArtifactConversionSpec[],
  right: readonly ArtifactConversionSpec[],
): number {
  if (left.length !== right.length) return left.length - right.length;
  for (let index = 0; index < left.length; index += 1) {
    const step = left[index];
    const other = right[index];
    if (!step || !other) break;
    const compared = compareSteps(step, other);
    if (compared !== 0) return compared;
  }
  return 0;
}

/** Direct acceptance, or the shortest canonical conversion into the port. */
function acceptanceFor(
  port: Port,
  offered: ArtifactTypeKey,
  bindings: WorkflowArtifactTypeBindings,
  conversions: readonly ArtifactConversionSpec[],
): Acceptance | null {
  const accepted = acceptedTypes(port, bindings);
  if (accepted.length === 0) return null;
  const offeredKey = artifactTypeKey(offered);
  if (accepted.some((type) => artifactTypeKey(type) === offeredKey)) {
    return { steps: [] };
  }
  const paths = shortestConversionPathsToAny(offered, accepted, conversions);
  if (paths === null || paths.length === 0) return null;
  const best = paths.filter((path) => path.length > 0).sort(comparePaths)[0];
  if (!best) return null;
  return { steps: best };
}

function conversionPath(
  steps: readonly ArtifactConversionSpec[],
): readonly ArtifactConversionStep[] | undefined {
  if (steps.length === 0) return undefined;
  return steps.map((step) => ({ id: step.key.id, version: step.key.version }));
}

function artifactArgument(
  toPort: string,
  ref: ArtifactRef,
  steps: readonly ArtifactConversionSpec[],
): ToolInvocationPlan["artifactArgs"][number] {
  const path = conversionPath(steps);
  return path === undefined
    ? { toPort, ref }
    : { toPort, ref, conversionPath: path };
}

function ephemeralArgument(
  toPort: string,
  artifactType: ArtifactTypeKey,
  payload: Record<string, unknown>,
  steps: readonly ArtifactConversionSpec[],
): ToolInvocationPlan["ephemeralArtifacts"][number] {
  const path = conversionPath(steps);
  const argument = {
    toPort,
    artifactType: artifactType.id,
    schemaVersion: artifactType.schema_version,
    payload,
  };
  return path === undefined ? argument : { ...argument, conversionPath: path };
}

function firstAcceptingInput(
  node: WorkflowNode,
  offered: ArtifactTypeKey,
  conversions: readonly ArtifactConversionSpec[],
): { readonly port: Port; readonly acceptance: Acceptance } | null {
  const bindings = node.data.artifactTypeBindings;
  for (const port of node.data.spec.inputs) {
    if (port.kind !== "artifact") continue;
    const acceptance = acceptanceFor(port, offered, bindings, conversions);
    if (!acceptance) continue;
    return { port, acceptance };
  }
  return null;
}

function primaryOutput(node: WorkflowNode): {
  readonly primaryOutputPort: string;
  readonly primaryOutputTypeKey: string | null;
} {
  const output = node.data.spec.outputs[0];
  if (!output) {
    return { primaryOutputPort: "", primaryOutputTypeKey: null };
  }
  const type = resolvedPortArtifactType(output, node.data.artifactTypeBindings);
  return {
    primaryOutputPort: output.name,
    primaryOutputTypeKey: type ? artifactTypeKey(type) : null,
  };
}

function planForTiffWindow(
  selection: Extract<PaneSelection, { kind: "tiff-window" }>,
  node: WorkflowNode,
): ToolInvocationPlan | null {
  if (
    node.data.spec.operator_version !== 2 ||
    !["ocr.detect_tiff_text", "ocr.split_tiff_windows"].includes(
      node.data.spec.operator_id,
    )
  )
    return null;
  const key = { id: "image.virtual_raster", schema_version: 1 };
  const match = firstAcceptingInput(node, key, []);
  if (!match) return null;
  const { tiffRef, windowRef, window } = selection;
  const raster =
    tiffRef.artifact_type === "file.tiff"
      ? { source: tiffRef, steps: [], masks: [] }
      : selection.raster;
  if (!windowRef && !raster) return null;
  return {
    artifactArgs: windowRef
      ? [artifactArgument(match.port.name, windowRef, [])]
      : [],
    ephemeralArtifacts: windowRef
      ? []
      : [ephemeralArgument(match.port.name, key, { ...raster, window }, [])],
    ...primaryOutput(node),
  };
}

function planForRegions(
  selection: Extract<PaneSelection, { kind: "tiff-regions-subset" }>,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const match = firstAcceptingInput(node, TIFF_TEXT_REGIONS, conversions);
  if (!match) return null;
  const bindings = node.data.artifactTypeBindings;
  const scanKey = tiffSelectionKey(selection);
  const artifactArgs: ToolInvocationPlan["artifactArgs"][number][] = [];
  for (const port of node.data.spec.inputs) {
    if (port.kind !== "artifact" || !port.required) continue;
    if (port.name === match.port.name) continue;
    const tiff = acceptanceFor(port, scanKey, bindings, conversions);
    if (!tiff) continue;
    artifactArgs.push(
      artifactArgument(port.name, selection.tiffRef, tiff.steps),
    );
  }
  return {
    artifactArgs,
    ephemeralArtifacts: [
      ephemeralArgument(
        match.port.name,
        TIFF_TEXT_REGIONS,
        selection.regionsPayload,
        match.acceptance.steps,
      ),
    ],
    ...primaryOutput(node),
  };
}

/** The output a place lookup reads: `candidates`, else the first that can answer. */
function lookupOutput(
  spec: NodeSpec,
  bindings: WorkflowArtifactTypeBindings,
): Port | undefined {
  const answers = spec.outputs.filter((port) =>
    isPlaceLookupOutputType(resolvedPortArtifactType(port, bindings)),
  );
  return answers.find((port) => port.name === "candidates") ?? answers[0];
}

/** Match either or both query fields, never guessing between competing ports. */
function planForGeoQuery(
  selection: Extract<PaneSelection, { kind: "geo-query" }>,
  {
    spec,
    artifactTypeBindings: bindings,
  }: Pick<WorkflowNode["data"], "spec" | "artifactTypeBindings">,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const output = lookupOutput(spec, bindings);
  if (!output) return null;
  const outputType = resolvedPortArtifactType(output, bindings);
  if (!outputType) return null;
  let name: { port: Port; acceptance: Acceptance } | undefined;
  let point: typeof name;
  for (const port of spec.inputs) {
    const text = acceptanceFor(port, SCALAR_TEXT, bindings, conversions);
    const geo = acceptanceFor(port, GEO_POINT, bindings, conversions);
    if ((text && geo) || (text && name) || (geo && point)) return null;
    if (text) name = { port, acceptance: text };
    if (geo) point = { port, acceptance: geo };
  }
  if (!selection.near && point?.port.required) return null;
  const ephemeralArtifacts: ToolInvocationPlan["ephemeralArtifacts"][number][] =
    [];
  if (name) {
    ephemeralArtifacts.push(
      ephemeralArgument(
        name.port.name,
        SCALAR_TEXT,
        { value: selection.name },
        name.acceptance.steps,
      ),
    );
  }
  if (point && selection.near) {
    ephemeralArtifacts.push(
      ephemeralArgument(
        point.port.name,
        GEO_POINT,
        { ...selection.near },
        point.acceptance.steps,
      ),
    );
  }
  if (ephemeralArtifacts.length === 0) return null;
  return {
    artifactArgs: [],
    ephemeralArtifacts,
    primaryOutputPort: output.name,
    primaryOutputTypeKey: artifactTypeKey(outputType),
  };
}

/**
 * Whether a place lookup can run on this node: it answers with a table (or the
 * older candidates type) and takes a place name or a point. A table step that
 * only reads tables matches the output and not the inputs, so it is left out.
 */
export function isGeoQueryNode(
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): boolean {
  const probe = {
    kind: "geo-query",
    name: "",
    near: { lon: 0, lat: 0 },
  } as const;
  return planForGeoQuery(probe, node.data, conversions) !== null;
}

function planForArtifactValue(
  selection: Extract<PaneSelection, { kind: "artifact-value" }>,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const required = node.data.spec.inputs.filter(
    (port) => port.kind === "artifact" && port.required,
  );
  if (required.length !== 1) return null;
  const port = required[0];
  if (!port) return null;
  const offered: ArtifactTypeKey = {
    id: selection.ref.artifact_type,
    schema_version: selection.ref.schema_version,
  };
  const acceptance = acceptanceFor(
    port,
    offered,
    node.data.artifactTypeBindings,
    conversions,
  );
  if (!acceptance) return null;
  return {
    artifactArgs: [
      artifactArgument(port.name, selection.ref, acceptance.steps),
    ],
    ephemeralArtifacts: [],
    ...primaryOutput(node),
  };
}

function invocationPlan(
  selection: PaneSelection,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  switch (selection.kind) {
    case "tiff-window":
      return planForTiffWindow(selection, node);
    case "tiff-regions-subset":
      return planForRegions(selection, node, conversions);
    case "geo-query":
      return planForGeoQuery(selection, node.data, conversions);
    case "artifact-value":
      return planForArtifactValue(selection, node, conversions);
    default: {
      const exhaustive: never = selection;
      return exhaustive;
    }
  }
}

/** A required service input with no enabled edge cannot run. */
function requiredServiceMissing(
  node: WorkflowNode,
  edges: readonly WorkflowEdge[],
): boolean {
  return node.data.spec.inputs.some((port) => {
    if (!portIsService(port) || !port.required) return false;
    return !edges.some(
      (edge) =>
        edge.target === node.id &&
        edge.targetPort === port.name &&
        edge.data?.enabled !== false,
    );
  });
}

/** Title of the service-provider node wired into the first connected service input. */
function engineLabelFor(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
): string | null {
  for (const port of node.data.spec.inputs) {
    if (!portIsService(port)) continue;
    const edge = edges.find(
      (candidate) =>
        candidate.target === node.id &&
        candidate.targetPort === port.name &&
        candidate.data?.enabled !== false,
    );
    if (!edge) continue;
    const provider = nodes.find((candidate) => candidate.id === edge.source);
    if (!provider || !isServiceProviderNode(provider.data.spec)) continue;
    const title = provider.data.spec.title.trim();
    if (title) return title;
  }
  return null;
}

function toolTitle(spec: NodeSpec): string {
  const title = spec.title.trim();
  return title || spec.operator_id;
}

/**
 * Nodes in `nodes` whose ports and config can run `selection`.
 *
 * Conversions come from `registry.artifact_conversions`, the catalog's
 * canonical list. A service-provider node and a node whose required service
 * input has no enabled edge are left out.
 */
export function matchingGraphNodesForSelection(
  selection: PaneSelection,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  registry: Pick<NodeRegistry, "artifact_conversions">,
): (MatchedGraphTool & { nodeId: string })[] {
  const conversions = registry.artifact_conversions;
  const matched: (MatchedGraphTool & { nodeId: string })[] = [];
  for (const node of nodes) {
    const spec = node.data.spec;
    if (isServiceProviderNode(spec)) continue;
    if (requiredServiceMissing(node, edges)) continue;
    const binding = invocationPlan(selection, node, conversions);
    if (!binding) continue;
    matched.push({
      ...(selection.kind === "tiff-window" &&
      spec.operator_id === "ocr.detect_tiff_text" &&
      node.data.config.strategy === "Single crop" &&
      exceedsSingleCropLimit(selection.window)
        ? { disabledReason: singleCropError(selection.window) }
        : {}),
      nodeId: node.id,
      title: toolTitle(spec),
      operatorId: spec.operator_id,
      engineLabel: engineLabelFor(node, nodes, edges),
      binding,
    });
  }
  return matched;
}

type ToolCanvas = Pick<
  PaneLiveToolGraph,
  "canvas" | "nodes" | "edges" | "secretStatuses"
>;
type ToolRegistry = Pick<NodeRegistry, "artifact_conversions" | "nodes">;

/** What a tool runs: one step where it stands, or a Graph as one call. */
export interface ToolTarget {
  readonly graphId?: string | null;
  readonly nodeId?: string | null;
}

export function toolKey({ graphId, nodeId }: ToolTarget): string | null {
  if (nodeId != null) return `node:${nodeId}`;
  return graphId != null ? `graph:${graphId}` : null;
}

export function liveToolTitle(
  { canvas, nodes }: Pick<PaneLiveToolGraph, "canvas" | "nodes">,
  { graphId, nodeId }: ToolTarget,
): string {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  if (nodeId != null) return node ? titleInGraph(canvas, node) : "Live tool";
  const graph = canvas.graphs.find((candidate) => candidate.id === graphId);
  return graph?.name ?? "Live tool";
}

/** A step's title, naming the Graph it belongs to: two may hold the same step. */
export function titleInGraph(
  canvas: PaneLiveToolGraph["canvas"],
  node: WorkflowNode,
): string {
  const title = toolTitle(node.data.spec);
  const graph = canvas.graphs.find(({ id }) => id === node.graphId);
  return graph ? `${title} (${graph.name})` : title;
}

/** One step a tool call may compute, below any call nodes that hold it. */
interface ToolStep {
  /** The calls above the step, outermost first, then its own node id. */
  readonly path: readonly string[];
  readonly saved: CanvasNode;
  readonly data: WorkflowNode["data"] | undefined;
  /** The callee and bound types of each call node above the step. */
  readonly calls: readonly unknown[];
}

/** A held value or an enabled connection into one step. */
interface ToolFeed {
  readonly from: string | null;
  readonly to: string;
  readonly revision: unknown;
}

/**
 * Every step a tool on this canvas can compute, with each call opened into its
 * callee's steps, and what feeds them. A Graph called as a tool has its steps
 * once more under `graphCallPath`, without what feeds the frame from outside.
 */
interface ToolSteps {
  readonly steps: ReadonlyMap<string, ToolStep>;
  readonly feeds: readonly ToolFeed[];
}

/** The steps and wires at one call path, before the ends are resolved. */
interface ToolScope {
  readonly path: readonly string[];
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly origins: readonly CanvasOrigin[];
  /** Wires from an engine outside, which stands on the canvas itself. */
  readonly serviceEdges: readonly CanvasEdge[];
}

/** Where the steps of a Graph called as a tool are filed. */
function graphCallPath(graphId: string): readonly string[] {
  return [`graph:${graphId}`];
}

function toolStepKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

/** The step behind an exposed port of a Graph, addressed from `prefix`. */
function sourceStepKey(source: PortSource, prefix: readonly string[]): string {
  return toolStepKey([...prefix, ...source.callPath, source.nodeId]);
}

function calledScope(
  interfaces: CanvasInterfaces,
  graphId: string,
  path: readonly string[],
): ToolScope {
  const { nodes, edges, constants, serviceEdges } =
    interfaces.interior(graphId);
  return { path, nodes, edges, origins: constants, serviceEdges };
}

function toolSteps(
  { canvas, nodes }: ToolCanvas,
  interfaces: CanvasInterfaces,
): ToolSteps {
  const dataById = new Map(nodes.map((node) => [node.id, node.data]));
  const callees = new Set(canvas.graphs.map((graph) => graph.id));
  const steps = new Map<string, ToolStep>();
  const scopes: ToolScope[] = [];

  function open(
    scope: ToolScope,
    calls: readonly unknown[],
    ancestors: ReadonlySet<string>,
  ) {
    scopes.push(scope);
    for (const saved of scope.nodes) {
      const path = [...scope.path, saved.id];
      const data = dataById.get(saved.id);
      const calleeId = saved.operator_id;
      if (
        saved.kind !== "call" ||
        !callees.has(calleeId) ||
        ancestors.has(calleeId)
      ) {
        steps.set(toolStepKey(path), { path, saved, data, calls });
        continue;
      }
      open(
        calledScope(interfaces, calleeId, path),
        [...calls, [calleeId, data?.artifactTypeBindings]],
        new Set([...ancestors, calleeId]),
      );
    }
  }
  open(
    {
      path: [],
      nodes: canvas.nodes,
      edges: canvas.edges.filter((edge) => edge.enabled !== false),
      origins: canvas.origins,
      serviceEdges: [],
    },
    [],
    new Set(),
  );
  for (const { id } of canvas.graphs)
    open(calledScope(interfaces, id, graphCallPath(id)), [], new Set([id]));

  const savedById = new Map(canvas.nodes.map((node) => [node.id, node]));
  /** The step behind one end of a connection, through a call node's port. */
  function endOf(
    path: readonly string[],
    nodeId: string,
    portName: string,
    side: "inputs" | "outputs",
  ): string | null {
    const own = toolStepKey([...path, nodeId]);
    if (steps.has(own)) return own;
    const callee = savedById.get(nodeId);
    if (!callee) return null;
    const exposed = interfaces
      .interface(callee.operator_id)
      [side].find(({ port }) => port.name === portName);
    return exposed ? sourceStepKey(exposed.source, [...path, nodeId]) : null;
  }
  const feeds: ToolFeed[] = [];
  function connect(
    edge: CanvasEdge,
    fromPath: readonly string[],
    toPath: readonly string[],
  ) {
    const from = endOf(fromPath, edge.from_node, edge.from_port, "outputs");
    const to = endOf(toPath, edge.to_node, edge.to_port, "inputs");
    if (!from || !to) return;
    // Layout never invalidates a lookup, so its route is left out.
    const revision = [
      edge.from_node,
      edge.from_port,
      edge.to_node,
      edge.to_port,
      edge.to_plug,
      edge.collection_mode,
      edge.conversion_path,
      edge.projection,
    ];
    feeds.push({ from, to, revision });
  }
  for (const { path, edges, serviceEdges, origins } of scopes) {
    for (const edge of edges) connect(edge, path, path);
    for (const edge of serviceEdges) connect(edge, [], path);
    for (const origin of origins) {
      const to = endOf(path, origin.to_node, origin.to_port, "inputs");
      if (to) feeds.push({ from: null, to, revision: origin });
    }
  }
  return { steps, feeds };
}

/** `targets` and every step that feeds one of them: what a call computes. */
function upstreamSteps(
  { feeds }: ToolSteps,
  targets: Iterable<string>,
): ReadonlySet<string> {
  const upstream = new Map<string, string[]>();
  for (const { from, to } of feeds) {
    if (from === null) continue;
    const sources = upstream.get(to) ?? [];
    sources.push(from);
    upstream.set(to, sources);
  }
  const needed = new Set(targets);
  for (const key of needed) {
    for (const source of upstream.get(key) ?? []) needed.add(source);
  }
  return needed;
}

/** What one node needs; a call node needs every step its ports come from. */
function nodeSteps(tools: ToolSteps, nodeId: string): ReadonlySet<string> {
  const own: string[] = [];
  for (const [key, step] of tools.steps) {
    if (step.path[0] === nodeId) own.push(key);
  }
  return upstreamSteps(tools, own);
}

/**
 * Whether the needed steps may run unasked, and what their answer depends on.
 * Unknown operators, providers and nested calls stay manual (ADR 0032). A step
 * the call does not compute never blocks it.
 */
function executionContext(
  tools: ToolSteps,
  needed: ReadonlySet<string>,
  secretStatuses: ToolCanvas["secretStatuses"],
): Required<
  Pick<MatchedGraphTool, "automatic" | "credentialStatus" | "configRevision">
> {
  let automatic = true;
  let credentialStatus: MatchedGraphTool["credentialStatus"] = "ready";
  const config: unknown[] = [];
  for (const [key, step] of tools.steps) {
    if (!needed.has(key)) continue;
    const { saved, data, calls } = step;
    // A placed call depends on the callee's configuration and credentials.
    if (calls.length > 0 || saved.kind === "call") automatic = false;
    if (!data) {
      config.push([
        key,
        calls,
        saved.operator_id,
        saved.operator_version,
        saved.config,
        saved.artifact_type_bindings,
      ]);
      automatic = false;
      continue;
    }
    const { spec } = data;
    if (
      spec.has_http_egress !== false ||
      spec.inputs.some(portIsService) ||
      isServiceProviderNode(spec)
    ) {
      automatic = false;
    }
    const statuses = secretStatuses?.[saved.id];
    for (const slot of nodeSecretInputs(spec)) {
      const state = statuses?.[slot.name]?.state;
      if (state === "unconfigured") credentialStatus = "missing";
      else if (state !== "configured" && credentialStatus !== "missing")
        credentialStatus = "unknown";
    }
    config.push([
      key,
      calls,
      spec.operator_id,
      spec.operator_version,
      data.config,
      data.artifactTypeBindings,
      data.inputPlugs,
      statuses,
    ]);
  }
  const feeds = tools.feeds
    .filter((feed) => needed.has(feed.to))
    .map((feed) => feed.revision);
  return {
    automatic: automatic && credentialStatus === "ready",
    credentialStatus,
    configRevision: JSON.stringify([config, feeds]),
  };
}

/**
 * The lookup a whole Graph can answer. Only the steps the chosen output depends
 * on run, so only their open ports count: it is a lookup when the query fills
 * all they require.
 */
function planForGraphLookup(
  selection: Extract<PaneSelection, { kind: "geo-query" }>,
  graph: { readonly id: string; readonly name: string },
  face: GraphInterface,
  tools: ToolSteps,
  conversions: readonly ArtifactConversionSpec[],
): { plan: ToolInvocationPlan; needed: ReadonlySet<string> } | null {
  const spec = callNodeSpec(graph, face);
  const output = lookupOutput(spec, {});
  const exposed = face.outputs.find(({ port }) => port.name === output?.name);
  if (!exposed) return null;
  const path = graphCallPath(graph.id);
  const needed = upstreamSteps(tools, [sourceStepKey(exposed.source, path)]);
  const read = new Set(
    face.inputs
      .filter(({ source }) => needed.has(sourceStepKey(source, path)))
      .map(({ port }) => port.name),
  );
  const inputs = spec.inputs.filter((port) => read.has(port.name));
  const plan = planForGeoQuery(
    selection,
    { spec: { ...spec, inputs }, artifactTypeBindings: {} },
    conversions,
  );
  if (!plan) return null;
  const filled = new Set(plan.ephemeralArtifacts.map((entry) => entry.toPort));
  const unfilled = inputs.some(
    (port) => port.required && !filled.has(port.name),
  );
  return unfilled ? null : { plan, needed };
}

/**
 * The tools of the whole canvas for a selection: its steps where they stand and,
 * for a place lookup, the Graphs that answer one as a single call.
 *
 * A Graph that is a lookup is offered once, and its steps stay out of the menu.
 * A saved `target` can still address one of them directly.
 */
export function matchingProjectToolsForSelection(
  selection: PaneSelection,
  host: ToolCanvas,
  registry: ToolRegistry,
  target?: ToolTarget,
): MatchedGraphTool[] {
  const { canvas, nodes, edges, secretStatuses } = host;
  const interfaces = new CanvasInterfaces(canvas, registry);
  const steps = toolSteps(host, interfaces);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const lookupGraphs = new Set<string>();
  const graphTools: MatchedGraphTool[] = [];
  if (selection.kind === "geo-query" && target?.nodeId == null) {
    const conversions = registry.artifact_conversions;
    for (const graph of canvas.graphs) {
      if (target && target.graphId !== graph.id) continue;
      if (interfaces.issues(graph.id).length > 0) continue;
      const face = interfaces.interface(graph.id);
      const lookup = planForGraphLookup(
        selection,
        graph,
        face,
        steps,
        conversions,
      );
      if (!lookup) {
        // A missing point must not bypass a public lookup's required input.
        const pinned = { ...selection, near: { lon: 0, lat: 0 } };
        if (planForGraphLookup(pinned, graph, face, steps, conversions))
          lookupGraphs.add(graph.id);
        continue;
      }
      lookupGraphs.add(graph.id);
      graphTools.push({
        targetKind: "graph",
        nodeId: null,
        graphId: graph.id,
        toolKey: `graph:${graph.id}`,
        title: graph.name,
        operatorId: graph.id,
        engineLabel: null,
        binding: lookup.plan,
        ...executionContext(steps, lookup.needed, secretStatuses),
      });
    }
  }
  if (target && target.nodeId == null) return graphTools;

  const nodeTools: MatchedGraphTool[] = [];
  for (const match of matchingGraphNodesForSelection(
    selection,
    nodes,
    edges,
    registry,
  )) {
    const node = nodeById.get(match.nodeId);
    if (!node) continue;
    if (target && node.id !== target.nodeId) continue;
    if (!target && node.graphId && lookupGraphs.has(node.graphId)) continue;
    nodeTools.push({
      ...match,
      targetKind: "node",
      toolKey: `node:${node.id}`,
      title: titleInGraph(canvas, node),
      ...executionContext(steps, nodeSteps(steps, node.id), secretStatuses),
    });
  }
  return [...nodeTools, ...graphTools];
}
