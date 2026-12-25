import type {
  GraphDefinition,
  NodeRegistry,
  NodeSpec,
  PluginSpec,
  Port,
  SavedGraphNode,
} from "@/lib/api";

import {
  graphInterfaces,
  portStepKey,
  type GraphInterface,
  type InterfacePort,
} from "./graph-interface";
import type { CallNodeSpec } from "./types";

/**
 * The rules a Project's Graphs follow among themselves (ADR 0020).
 *
 * A Graph's **interface** is the ports its steps leave open (ADR 0040), and a
 * sibling Graph places it on its canvas with a **call node** that has those
 * ports. The call relation must stay acyclic and a Graph with callers cannot go
 * away. This module reads those rules out of the saved document and builds the
 * catalog entries the canvas needs to offer them; it holds no state of its own,
 * so the same functions answer for a head replayed from the room and for a
 * draft.
 */

/** The only operator version a call node may name; it is the callee Graph itself. */
export const CALL_NODE_OPERATOR_VERSION = 1;
/** Slug of the synthetic plugin entry that owns call node specs. */
export const PROJECT_GRAPHS_PLUGIN_SLUG = "project-graphs";

/** Where a call node sits: the Graph that holds it and the node itself. */
export interface CallSite {
  readonly graphId: string;
  readonly nodeId: string;
}

/** A node that places a sibling Graph — whatever its callee id is. */
function isCallNode(node: SavedGraphNode): boolean {
  return node.kind === "call";
}

/**
 * The kind a node placed from `spec` is saved as: the catalog entry of a
 * sibling Graph places a call node, every other entry a builtin.
 */
export function isProjectGraphCallSpec(spec: NodeSpec): boolean {
  return spec.plugin_slug === PROJECT_GRAPHS_PLUGIN_SLUG;
}

export function newNodeKind(spec: NodeSpec): "builtin" | "call" {
  return isProjectGraphCallSpec(spec) ? "call" : "builtin";
}

/** Every call node in `graphs` that calls `graphId`, in graph order then node order. */
export function graphCallers(
  graphs: readonly GraphDefinition[],
  graphId: string,
): CallSite[] {
  const sites: CallSite[] = [];
  for (const graph of graphs) {
    for (const node of graph.document.nodes) {
      if (isCallNode(node) && node.operator_id === graphId) {
        sites.push({ graphId: graph.id, nodeId: node.id });
      }
    }
  }
  return sites;
}

/** The distinct sibling Graph ids each Graph of `graphs` calls. */
function calleeMap(graphs: readonly GraphDefinition[]): Map<string, string[]> {
  const held = new Set(graphs.map((graph) => graph.id));
  const callees = new Map<string, string[]>();
  for (const graph of graphs) {
    const called: string[] = [];
    for (const node of graph.document.nodes) {
      // A call to a Graph this Project does not hold is a broken document, not
      // an edge in the call relation.
      if (!isCallNode(node) || !held.has(node.operator_id)) continue;
      if (!called.includes(node.operator_id)) called.push(node.operator_id);
    }
    callees.set(graph.id, called);
  }
  return callees;
}

/**
 * True when adding a call from `callerId` to `calleeId` would break acyclicity.
 *
 * A Graph never calls itself, and a Graph cannot call one that already reaches
 * it: walking the existing calls out from `calleeId` has to come back to
 * `callerId` for the new edge to close a cycle.
 */
export function wouldCreateCycle(
  graphs: readonly GraphDefinition[],
  callerId: string,
  calleeId: string,
): boolean {
  if (callerId === calleeId) return true;
  const callees = calleeMap(graphs);
  const seen = new Set<string>([calleeId]);
  const pending = [calleeId];
  while (pending.length > 0) {
    const current = pending.shift() as string;
    if (current === callerId) return true;
    for (const callee of callees.get(current) ?? []) {
      if (seen.has(callee)) continue;
      seen.add(callee);
      pending.push(callee);
    }
  }
  return false;
}

/** The sibling Graphs `callerId` may call, in graph order. */
export function callableGraphs(
  graphs: readonly GraphDefinition[],
  callerId: string,
): GraphDefinition[] {
  const allowed: GraphDefinition[] = [];
  for (const graph of graphs) {
    if (graph.id === callerId) continue;
    if (wouldCreateCycle(graphs, callerId, graph.id)) continue;
    allowed.push(graph);
  }
  return allowed;
}

/**
 * The names of the other Graphs that call `graphId`, in document order, or an
 * empty list when it can be deleted.
 *
 * The way back from a deletion is checkpoint restore, so a Graph with callers
 * is refused rather than silently detached: the caller has to drop its call
 * steps first.
 */
export function graphDeleteCallers(
  graphs: readonly GraphDefinition[],
  graphId: string,
): readonly string[] {
  if (!graphs.some((candidate) => candidate.id === graphId)) return [];
  const callers: string[] = [];
  for (const site of graphCallers(graphs, graphId)) {
    // A call node inside the Graph itself cannot exist; it is not a caller.
    if (site.graphId === graphId) continue;
    if (callers.includes(site.graphId)) continue;
    callers.push(site.graphId);
  }
  return callers.map(
    (callerId) =>
      graphs.find((candidate) => candidate.id === callerId)?.name ?? callerId,
  );
}

/** Why `graphId` cannot be deleted, or null when it can. */
export function graphDeleteRefusal(
  graphs: readonly GraphDefinition[],
  graphId: string,
): string | null {
  const graph = graphs.find((candidate) => candidate.id === graphId);
  const callers = graphDeleteCallers(graphs, graphId);
  if (!graph || callers.length === 0) return null;
  const named = callers.map((name) => `“${name}”`).join(", ");
  return `“${graph.name}” is still called from ${named}. Remove those call nodes first.`;
}

/**
 * The name for a copy of `sourceName` among `graphs`: `Main copy`, then
 * `Main copy 2`, `Main copy 3`, … The source keeps its own name, so it is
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

/** The spec a call node to `graph` shows: its interface as ports. */
export function callNodeSpec(
  graph: GraphDefinition,
  face: GraphInterface,
  catalogVisible: boolean,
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
    catalog_visible: catalogVisible,
    inputs: face.inputs.map(handlePort),
    outputs: face.outputs.map(handlePort),
    port_steps: {
      inputs: stepsByName(face.inputs),
      outputs: stepsByName(face.outputs),
    },
  };
}

/** The call node specs of `placed`, with ports derived through `graphs`. */
export function callNodeSpecs(
  graphs: readonly GraphDefinition[],
  placed: readonly GraphDefinition[],
  registry: Pick<NodeRegistry, "nodes">,
  catalogVisible: (graphId: string) => boolean,
): NodeSpec[] {
  const faces = graphInterfaces(
    graphs,
    placed.map((graph) => graph.id),
    registry,
  );
  return placed.map((graph) =>
    callNodeSpec(
      graph,
      faces.get(graph.id) ?? { inputs: [], outputs: [] },
      catalogVisible(graph.id),
    ),
  );
}

/**
 * Changes only when the entries the open Graph can place do.
 *
 * The open Graph and its callers are left out on purpose: their ports move with
 * every wire drawn on the canvas, and a new key rehydrates it.
 */
export function projectCatalogKey(
  graphs: readonly GraphDefinition[],
  openGraphId: string | null,
  registry: Pick<NodeRegistry, "nodes"> | undefined,
): string {
  const callable =
    openGraphId === null ? [] : callableGraphs(graphs, openGraphId);
  return JSON.stringify([
    openGraphId,
    callNodeSpecs(graphs, callable, registry ?? { nodes: [] }, () => true),
  ]);
}

/**
 * `registry` extended with the Graphs of this Project as catalog entries.
 *
 * Only sibling calls can be placed, subject to the cycle check.
 */
export function registryWithProjectGraphs(
  registry: NodeRegistry,
  graphs: readonly GraphDefinition[],
  openGraphId: string | null,
): NodeRegistry {
  const callable = new Set<string>();
  if (openGraphId !== null && graphs.length > 1) {
    for (const graph of callableGraphs(graphs, openGraphId)) {
      callable.add(graph.id);
    }
  }
  const graphTasks = registry.tasks
    .filter((task) => task.includes_project_graphs)
    .map((task) => task.slug);
  const installedNodes = registry.nodes.filter(
    (spec) => spec.plugin_slug !== PROJECT_GRAPHS_PLUGIN_SLUG,
  );
  const specs = callNodeSpecs(
    graphs,
    graphs.filter((graph) => graph.id !== openGraphId),
    { nodes: installedNodes },
    (graphId) => callable.has(graphId),
  ).map((spec) => ({ ...spec, task_slugs: graphTasks }));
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
