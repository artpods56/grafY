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
  GraphDefinition,
  NodeRegistry,
  NodeSpec,
  Port,
  SavedGraphNode,
} from "@/lib/api";

import { shortestConversionPathsToAny } from "../../authoring/connection-routes";
import {
  graphInterface,
  type GraphInterface,
  type PortSource,
} from "../../authoring/graph-interface";
import {
  callNodeSpec,
  isProjectGraphCallSpec,
} from "../../authoring/project-graphs";
import {
  createWorkflowNodeData,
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
      readonly graphId?: string;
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

type OpenToolGraph = Pick<
  PaneLiveToolGraph,
  "graphId" | "nodes" | "edges" | "secretStatusesByGraph"
>;
type ToolRegistry = Pick<NodeRegistry, "artifact_conversions"> &
  Partial<Pick<NodeRegistry, "nodes">>;

export function toolKey(graphId: string, nodeId?: string | null): string {
  return nodeId == null
    ? `graph:${graphId}`
    : `node:${encodeURIComponent(graphId)}:${nodeId}`;
}

export function liveToolTitle(
  graph: Pick<PaneLiveToolGraph, "nodes" | "projectGraphs" | "registry">,
  target: { graphId?: string | null; nodeId?: string | null },
): string {
  if (target.graphId == null)
    return (
      graph.nodes.find((n) => n.id === target.nodeId)?.data.spec.title ||
      "Live tool"
    );
  const sibling = graph.projectGraphs?.find((g) => g.id === target.graphId);
  if (!sibling) return "Live tool";
  if (target.nodeId == null) return sibling.name;
  const node = sibling.document.nodes.find((n) => n.id === target.nodeId);
  const spec = graph.registry?.nodes.find(
    (s) =>
      s.operator_id === node?.operator_id &&
      s.operator_version === node.operator_version,
  );
  return spec ? `${toolTitle(spec)} (${sibling.name})` : "Live tool";
}

/** Project only executable data. Layout, selection and materialized results never invalidate a lookup. */
function siblingWorkflow(graph: GraphDefinition, registry: ToolRegistry) {
  const nodes: WorkflowNode[] = [];
  for (const node of graph.document.nodes) {
    const spec = registry.nodes?.find(
      (s) =>
        s.operator_id === node.operator_id &&
        s.operator_version === node.operator_version,
    );
    if (!spec) continue;
    const data = createWorkflowNodeData(spec, node.input_plugs);
    data.config = node.config ?? {};
    data.artifactTypeBindings = Object.fromEntries(
      node.artifact_type_bindings.map((b) => [b.variable, b.artifact_type]),
    );
    nodes.push({ id: node.id, position: node.position, data });
  }
  const edges: WorkflowEdge[] = graph.document.edges.map((edge) => ({
    id: edge.id,
    source: edge.from_node,
    sourcePort: edge.from_port,
    target: edge.to_node,
    targetPort: edge.to_port,
    targetPlug: edge.to_plug ?? undefined,
    data: {
      enabled: edge.enabled,
      collectionMode: edge.collection_mode,
      projection: edge.projection ?? undefined,
      conversionPath: edge.conversion_path,
    },
  }));
  return { nodes, edges };
}

/** One step a tool call may compute, below any call nodes that hold it. */
interface ToolStep {
  readonly graphId: string;
  /** The call nodes above the step, outermost first, then its own node id. */
  readonly path: readonly string[];
  readonly saved: SavedGraphNode | undefined;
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

/** The steps of one Graph with every call opened into its callee's steps. */
interface ToolSteps {
  readonly steps: Map<string, ToolStep>;
  readonly feeds: ToolFeed[];
}

interface Expansion extends ToolSteps {
  readonly projectGraphs: readonly GraphDefinition[];
  readonly registry: ToolRegistry;
  readonly secretStatusesByGraph: OpenToolGraph["secretStatusesByGraph"];
}

function toolStepKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

/** The step behind an exposed port of a Graph, addressed from `prefix`. */
function sourceStepKey(
  source: PortSource,
  prefix: readonly string[] = [],
): string {
  return toolStepKey([...prefix, ...source.callPath, source.nodeId]);
}

function expandGraph(
  expansion: Expansion,
  graph: Pick<OpenToolGraph, "graphId" | "nodes" | "edges">,
  definition: GraphDefinition | undefined,
  path: readonly string[],
  calls: readonly unknown[],
  ancestors: ReadonlySet<string>,
): void {
  const savedNodes = new Map(definition?.document.nodes.map((n) => [n.id, n]));
  const byId = new Map(graph.nodes.map((n) => [n.id, n.data]));
  const faces = new Map<string, GraphInterface>();
  for (const id of new Set([...savedNodes.keys(), ...byId.keys()])) {
    const saved = savedNodes.get(id);
    const data = byId.get(id);
    const calleeId =
      saved?.kind === "call"
        ? saved.operator_id
        : data && isProjectGraphCallSpec(data.spec)
          ? data.spec.operator_id
          : null;
    const callee = expansion.projectGraphs.find((g) => g.id === calleeId);
    if (!callee || ancestors.has(callee.id)) {
      expansion.steps.set(toolStepKey([...path, id]), {
        graphId: graph.graphId ?? "",
        path: [...path, id],
        saved,
        data,
        calls,
      });
      continue;
    }
    faces.set(
      id,
      graphInterface(expansion.projectGraphs, callee.id, {
        nodes: expansion.registry.nodes ?? [],
      }),
    );
    expandGraph(
      expansion,
      { graphId: callee.id, ...siblingWorkflow(callee, expansion.registry) },
      callee,
      [...path, id],
      [...calls, [callee.id, data?.artifactTypeBindings]],
      new Set([...ancestors, callee.id]),
    );
  }

  /** The step behind one end of a connection, through a call node's port. */
  const endOf = (
    nodeId: string,
    portName: string,
    side: "inputs" | "outputs",
  ): string | null => {
    const face = faces.get(nodeId);
    if (!face) return toolStepKey([...path, nodeId]);
    const exposed = face[side].find(({ port }) => port.name === portName);
    return exposed ? sourceStepKey(exposed.source, [...path, nodeId]) : null;
  };
  for (const e of graph.edges) {
    if (e.data?.enabled === false) continue;
    const from = endOf(e.source, e.sourcePort, "outputs");
    const to = endOf(e.target, e.targetPort, "inputs");
    if (!from || !to) continue;
    expansion.feeds.push({
      from,
      to,
      revision: [
        e.source,
        e.sourcePort,
        e.target,
        e.targetPort,
        e.targetPlug,
        e.data?.collectionMode,
        e.data?.conversionPath,
        e.data?.projection,
      ],
    });
  }
  for (const origin of definition?.document.origins ?? []) {
    const to = endOf(origin.to_node, origin.to_port, "inputs");
    if (to) expansion.feeds.push({ from: null, to, revision: origin });
  }
}

function toolSteps(
  graph: OpenToolGraph,
  definition: GraphDefinition | undefined,
  projectGraphs: readonly GraphDefinition[] | undefined,
  registry: ToolRegistry,
): ToolSteps {
  const expansion: Expansion = {
    steps: new Map(),
    feeds: [],
    projectGraphs: projectGraphs ?? [],
    registry,
    secretStatusesByGraph: graph.secretStatusesByGraph,
  };
  const ancestors = new Set(definition ? [definition.id] : []);
  expandGraph(expansion, graph, definition, [], [], ancestors);
  return expansion;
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
  secretStatusesByGraph: OpenToolGraph["secretStatusesByGraph"],
): Required<
  Pick<MatchedGraphTool, "automatic" | "credentialStatus" | "configRevision">
> {
  let automatic = true;
  let credentialStatus: MatchedGraphTool["credentialStatus"] = "ready";
  const config: unknown[] = [];
  for (const [key, step] of tools.steps) {
    if (!needed.has(key)) continue;
    const { saved, data, calls } = step;
    const nodeId = step.path.at(-1) ?? "";
    // A placed call depends on the callee's configuration and credentials.
    if (calls.length > 0 || saved?.kind === "call") automatic = false;
    if (!data) {
      config.push([
        key,
        calls,
        saved?.operator_id,
        saved?.operator_version,
        saved?.config,
        saved?.artifact_type_bindings,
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
    const statuses = secretStatusesByGraph?.[step.graphId]?.[nodeId];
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
 * The lookup a whole sibling Graph can answer. Only the steps the chosen output
 * depends on run, so only their open ports count: it is a lookup when the query
 * fills all they require.
 */
function planForSiblingLookup(
  selection: Extract<PaneSelection, { kind: "geo-query" }>,
  spec: NodeSpec,
  face: GraphInterface,
  tools: ToolSteps,
  conversions: readonly ArtifactConversionSpec[],
): { plan: ToolInvocationPlan; needed: ReadonlySet<string> } | null {
  const output = lookupOutput(spec, {});
  const exposed = face.outputs.find(({ port }) => port.name === output?.name);
  if (!exposed) return null;
  const needed = upstreamSteps(tools, [sourceStepKey(exposed.source)]);
  const read = new Set(
    face.inputs
      .filter(({ source }) => needed.has(sourceStepKey(source)))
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

/** Discover a sibling's public lookup once, hiding its implementation from menus.
 * An explicitly saved node binding can still address that node directly. */
export function matchingProjectToolsForSelection(
  selection: PaneSelection,
  openGraph: OpenToolGraph,
  projectGraphs: readonly GraphDefinition[] | undefined,
  registry: ToolRegistry,
  target?: { graphId?: string | null; nodeId?: string | null },
): MatchedGraphTool[] {
  const tools: MatchedGraphTool[] = [];
  function addNodes(
    graph: OpenToolGraph,
    definition?: GraphDefinition,
    sibling = false,
  ) {
    if (!graph.graphId) return;
    const expanded = toolSteps(graph, definition, projectGraphs, registry);
    for (const match of matchingGraphNodesForSelection(
      selection,
      graph.nodes,
      graph.edges,
      registry,
    )) {
      if (target && match.nodeId !== target.nodeId) continue;
      tools.push({
        ...match,
        graphId: graph.graphId,
        targetKind: "node",
        toolKey: toolKey(graph.graphId, match.nodeId),
        title: sibling ? `${match.title} (${definition?.name})` : match.title,
        ...executionContext(
          expanded,
          nodeSteps(expanded, match.nodeId),
          graph.secretStatusesByGraph,
        ),
      });
    }
  }
  if (target?.graphId == null || target.graphId === openGraph.graphId) {
    addNodes(
      openGraph,
      projectGraphs?.find((g) => g.id === openGraph.graphId),
    );
  }
  if (selection.kind !== "geo-query") return tools;
  const conversions = registry.artifact_conversions;
  const siblings = (projectGraphs ?? []).filter(
    (sibling) =>
      sibling.id !== openGraph.graphId &&
      (!target || sibling.id === target.graphId),
  );
  for (const sibling of siblings) {
    const face = graphInterface(projectGraphs ?? [], sibling.id, {
      nodes: registry.nodes ?? [],
    });
    const spec = callNodeSpec(sibling, face, false);
    const graph = {
      graphId: sibling.id,
      ...siblingWorkflow(sibling, registry),
      secretStatusesByGraph: openGraph.secretStatusesByGraph,
    };
    const expanded = toolSteps(graph, sibling, projectGraphs, registry);
    const lookup = planForSiblingLookup(
      selection,
      spec,
      face,
      expanded,
      conversions,
    );
    if (lookup && target?.nodeId == null) {
      tools.push({
        targetKind: "graph",
        nodeId: null,
        graphId: sibling.id,
        toolKey: toolKey(sibling.id),
        title: sibling.name,
        operatorId: sibling.id,
        engineLabel: null,
        binding: lookup.plan,
        ...executionContext(
          expanded,
          lookup.needed,
          graph.secretStatusesByGraph,
        ),
      });
    } else if (!target || target.nodeId != null) {
      // A missing point must not bypass a public lookup's required input.
      if (
        !target &&
        !selection.near &&
        planForSiblingLookup(
          { ...selection, near: { lon: 0, lat: 0 } },
          spec,
          face,
          expanded,
          conversions,
        )
      )
        continue;
      addNodes(graph, sibling, true);
    }
  }
  return tools;
}
