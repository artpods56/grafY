import type {
  CanvasDocument,
  CanvasGraph,
  NodeRegistry,
  NodeSpec,
  PluginSpec,
  Port,
  CanvasNode,
} from "@/lib/api";

import {
  CALLABILITY_REASONS,
  CanvasInterfaces,
  portStepKey,
  type CallabilityIssue,
  type GraphCanvas,
  type GraphInterface,
  type InterfacePort,
} from "./graph-interface";
import type { CallNodeSpec } from "./types";

/**
 * The rules a Project's Graphs follow among themselves (ADR 0020, 0041).
 *
 * A Graph's **interface** is the ports its steps leave open (ADR 0040). Another
 * place on the same canvas, in a Graph or loose, runs it as one step with a
 * **call node** that has those ports. The call relation must stay acyclic and a
 * Graph with callers cannot go away. This module reads those rules out of the
 * canvas and builds the catalog entries that offer them; it holds no state of
 * its own, so the same functions answer for a head replayed from the room and
 * for a draft.
 */

/** The only operator version a call node may name; it is the callee Graph itself. */
export const CALL_NODE_OPERATOR_VERSION = 1;
/** Slug of the synthetic plugin entry that owns call node specs. */
export const PROJECT_GRAPHS_PLUGIN_SLUG = "project-graphs";

/** Where a call node sits: the Graph it belongs to, or null when it is loose. */
export interface CallSite {
  readonly graphId: string | null;
  readonly nodeId: string;
}

/** A node that runs a Graph of this canvas — whatever its callee id is. */
function isCallNode(node: CanvasNode): boolean {
  return node.kind === "call";
}

/**
 * The kind a node placed from `spec` is saved as: the catalog entry of a
 * Graph places a call node, every other entry a builtin.
 */
export function isProjectGraphCallSpec(spec: NodeSpec): boolean {
  return spec.plugin_slug === PROJECT_GRAPHS_PLUGIN_SLUG;
}

export function newNodeKind(spec: NodeSpec): "builtin" | "call" {
  return isProjectGraphCallSpec(spec) ? "call" : "builtin";
}

/** Every call node that calls `graphId`, in document order. */
export function graphCallers(
  canvas: Pick<CanvasDocument, "nodes">,
  graphId: string,
): CallSite[] {
  return canvas.nodes
    .filter((node) => isCallNode(node) && node.operator_id === graphId)
    .map((node) => ({ graphId: node.graph_id ?? null, nodeId: node.id }));
}

/**
 * True when a call of `calleeId` placed in `callerId` would break acyclicity.
 *
 * A Graph never calls itself, and a Graph cannot call one that already reaches
 * it: walking the existing calls out from `calleeId` has to come back to
 * `callerId` for the new call to close a cycle. A loose call belongs to no
 * Graph, so it never does.
 */
export function wouldCreateCycle(
  canvas: Pick<CanvasDocument, "nodes">,
  callerId: string | null,
  calleeId: string,
): boolean {
  if (callerId === null) return false;
  const seen = new Set<string>([calleeId]);
  for (const graphId of seen) {
    if (graphId === callerId) return true;
    for (const node of canvas.nodes) {
      if (node.graph_id === graphId && isCallNode(node))
        seen.add(node.operator_id);
    }
  }
  return false;
}

/**
 * The Graphs a call placed in `callerId`, or loose on the canvas for null, may
 * name without closing a cycle, in document order. Whether each can be called
 * at all is on its catalog entry.
 */
export function callableGraphs(
  canvas: Pick<CanvasDocument, "graphs" | "nodes">,
  callerId: string | null,
): CanvasGraph[] {
  return canvas.graphs.filter(
    (graph) => !wouldCreateCycle(canvas, callerId, graph.id),
  );
}

/**
 * Who keeps `graphId` from being dissolved or removed: the names of the Graphs
 * that call it, in document order, and null for a call outside every Graph.
 *
 * A Graph with callers is refused rather than silently detached: the caller has
 * to drop its call steps first.
 */
export function graphDeleteCallers(
  canvas: Pick<CanvasDocument, "graphs" | "nodes">,
  graphId: string,
): readonly (string | null)[] {
  const callers = new Set(
    graphCallers(canvas, graphId).map((site) => site.graphId),
  );
  const names = canvas.graphs
    .filter((graph) => callers.has(graph.id))
    .map((graph) => graph.name);
  return callers.has(null) ? [...names, null] : names;
}

/** How a sentence names one of `graphDeleteCallers`. */
export function graphCallerLabel(caller: string | null): string {
  return caller === null ? "outside any Graph" : `“${caller}”`;
}

/** Why `graphId` cannot be dissolved or removed, or null when it can. */
export function graphDeleteRefusal(
  canvas: Pick<CanvasDocument, "graphs" | "nodes">,
  graphId: string,
): string | null {
  const graph = canvas.graphs.find((candidate) => candidate.id === graphId);
  const callers = graphDeleteCallers(canvas, graphId);
  if (!graph || callers.length === 0) return null;
  const named = callers.map(graphCallerLabel).join(", ");
  return `“${graph.name}” is still called from ${named}. Remove those call nodes first.`;
}

/**
 * As much of a call path as the canvas still has: each call node must be there
 * and, after the first, stand in the Graph the one before it runs. Returns
 * `callPath` itself when all of it holds.
 */
export function liveCallPath(
  nodes: readonly CanvasNode[],
  callPath: readonly string[],
): readonly string[] {
  let inside: string | null = null;
  for (const [depth, nodeId] of callPath.entries()) {
    const call = nodes.find((node) => node.id === nodeId);
    if (!call || !isCallNode(call)) return callPath.slice(0, depth);
    if (inside !== null && call.graph_id !== inside)
      return callPath.slice(0, depth);
    inside = call.operator_id;
  }
  return callPath;
}

/**
 * For each Graph a call path runs, the path its steps hold their results
 * under. Steps of any other Graph, and loose ones, stand on the canvas.
 */
export function callPathsByGraph(
  nodes: readonly CanvasNode[],
  callPath: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const paths = new Map<string, readonly string[]>();
  for (const [depth, nodeId] of callPath.entries()) {
    const call = nodes.find((node) => node.id === nodeId);
    if (call) paths.set(call.operator_id, callPath.slice(0, depth + 1));
  }
  return paths;
}

/**
 * The name for a copy of `sourceName` among `graphs`: `Maps copy`, then
 * `Maps copy 2`, `Maps copy 3`, … The source keeps its own name, so it is
 * never the one made to move.
 */
export function nextDuplicateGraphName(
  graphs: readonly { readonly name: string }[],
  sourceName: string,
): string {
  // Rename caps a Graph name at 160 characters; a copy's suffix has to fit
  // inside the same budget, so a very long source gives up its tail.
  const trimmed = sourceName.trim();
  const base = trimmed.length > 0 ? trimmed : "Untitled workflow";
  const root = base.slice(0, 160 - " copy".length);
  const taken = new Set<string>();
  for (const graph of graphs) taken.add(graph.name.toLowerCase());
  const plain = `${root} copy`;
  if (!taken.has(plain.toLowerCase())) return plain;
  let suffix = 2;
  while (taken.has(`${plain} ${suffix}`.toLowerCase())) suffix += 1;
  return `${plain} ${suffix}`.slice(0, 160);
}

/** An artifact handle needs a type or a variable to take its colour from. */
function handlePort({ port }: InterfacePort): Port {
  if (
    port.kind !== "artifact" ||
    port.artifact_type ||
    port.artifact_type_variable
  )
    return port;
  return { ...port, artifact_type_variable: port.name };
}

/** The inner step of each exposed port, by the port's public name. */
function stepsByName(ports: readonly InterfacePort[]): Record<string, string> {
  return Object.fromEntries(
    ports.map(({ port, source }) => [port.name, portStepKey(source)]),
  );
}

/** Why a Graph cannot be called, as one sentence for people, or null. */
export function uncallableReason(
  issues: readonly CallabilityIssue[],
): string | null {
  const [first] = issues;
  return first
    ? `This Graph cannot be called: ${CALLABILITY_REASONS[first.kind]}.`
    : null;
}

/**
 * The spec a call node to `graph` shows: its interface as ports. A Graph that
 * cannot be called is not offered, but the calls already placed keep their
 * ports and say why.
 */
export function callNodeSpec(
  graph: Pick<CanvasGraph, "id" | "name">,
  face: GraphInterface,
  uncallable: string | null = null,
): CallNodeSpec {
  return {
    role: "operator",
    operator_id: graph.id,
    operator_version: CALL_NODE_OPERATOR_VERSION,
    plugin_slug: PROJECT_GRAPHS_PLUGIN_SLUG,
    pack_slugs: ["subgraphs"],
    task_slugs: [],
    origin: "builtin",
    title: graph.name,
    description: `Runs the Graph “${graph.name}” as one step.`,
    config_schema: {},
    input_schema: {},
    output_schema: {},
    runnable: true,
    catalog_visible: uncallable === null,
    inputs: face.inputs.map(handlePort),
    outputs: face.outputs.map(handlePort),
    port_steps: {
      inputs: stepsByName(face.inputs),
      outputs: stepsByName(face.outputs),
      supportsMap: Object.fromEntries(
        face.inputs.flatMap(({ source, supportsMap }) =>
          supportsMap === undefined ? [] : [[portStepKey(source), supportsMap]],
        ),
      ),
    },
    uncallable_reason: uncallable,
  };
}

/** The call node spec of every Graph on the canvas, in document order. */
export function callNodeSpecs(
  canvas: GraphCanvas,
  registry: Pick<NodeRegistry, "nodes">,
): CallNodeSpec[] {
  const interfaces = new CanvasInterfaces(canvas, registry);
  return canvas.graphs.map((graph) =>
    callNodeSpec(
      graph,
      interfaces.interface(graph.id),
      uncallableReason(interfaces.issues(graph.id)),
    ),
  );
}

/**
 * Changes only when a call entry does, so that an edit which moves no Graph's
 * ports neither rebuilds the catalog nor rehydrates the canvas.
 */
export function projectCatalogKey(
  canvas: GraphCanvas,
  registry: Pick<NodeRegistry, "nodes"> | undefined,
): string {
  return JSON.stringify(callNodeSpecs(canvas, registry ?? { nodes: [] }));
}

/**
 * `registry` extended with the Graphs of this Project as catalog entries.
 *
 * An entry holds for every place on the canvas. Whether a call may go into one
 * particular Graph is `wouldCreateCycle`'s answer.
 */
export function registryWithProjectGraphs(
  registry: NodeRegistry,
  canvas: GraphCanvas,
): NodeRegistry {
  const graphTasks = registry.tasks
    .filter((task) => task.includes_project_graphs)
    .map((task) => task.slug);
  const installedNodes = registry.nodes.filter(
    (spec) => spec.plugin_slug !== PROJECT_GRAPHS_PLUGIN_SLUG,
  );
  const specs = callNodeSpecs(canvas, { nodes: installedNodes }).map(
    (spec) => ({ ...spec, task_slugs: graphTasks }),
  );
  const hasPlugin = registry.plugins.some(
    (plugin: PluginSpec) => plugin.slug === PROJECT_GRAPHS_PLUGIN_SLUG,
  );
  const plugins: PluginSpec[] = hasPlugin
    ? [...registry.plugins]
    : [
        ...registry.plugins,
        {
          entry_kind: "plugin",
          origin: "builtin",
          slug: PROJECT_GRAPHS_PLUGIN_SLUG,
          title: "Project graphs",
        },
      ];
  return { ...registry, plugins, nodes: [...installedNodes, ...specs] };
}
