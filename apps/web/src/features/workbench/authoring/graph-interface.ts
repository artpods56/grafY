import type {
  GraphDefinition,
  NodeRegistry,
  NodeSpec,
  Port,
  SavedGraphNode,
} from "@/lib/api";

import { operatorSpecKey, resolveSpecForNode } from "./graph-semantics";

/**
 * The ports a Graph offers its callers, derived from what it leaves open
 * (ADR 0040).
 *
 * Nothing in a document declares an interface. An input port that nothing feeds
 * is an input of the Graph, and an output port that nothing reads is an output
 * of it. A call node has the ports of its callee, so a port every level leaves
 * open reaches the outermost caller. A step that a list is mapped over runs once
 * per item, so its artifact outputs are lists.
 *
 * Core derives the same interface in `grafy_core/kernel/interface.py`;
 * `libs/core/tests/unit/fixtures/graph_interfaces.json` holds both to one
 * answer. A public name is opaque: look it up, never split it on `@`.
 */

/** The longest port name an edge can store, in Unicode code points. */
export const PORT_NAME_MAX_LENGTH = 255;

/** The real port behind an exposed one, relative to the exposing Graph. */
export interface PortSource {
  /** The call nodes to descend through, outermost first. */
  readonly callPath: readonly string[];
  readonly graphId: string;
  readonly nodeId: string;
  readonly port: string;
}

export interface InterfacePort {
  /**
   * The port as a call node shows it: the leaf port under its public name and
   * title, with the facts that name a sibling port rewritten.
   */
  readonly port: Port;
  /** The node of this Graph that leaves the port open. */
  readonly nodeId: string;
  readonly source: PortSource;
}

/** The ports a Graph offers its call sites, in document then contract order. */
export interface GraphInterface {
  readonly inputs: readonly InterfacePort[];
  readonly outputs: readonly InterfacePort[];
}

type OperatorRegistry = Pick<NodeRegistry, "nodes">;

/** One port of one node: its name and title there, and where it comes from. */
interface NodePort {
  readonly port: Port;
  readonly title: string;
  readonly source: PortSource;
}

interface NodePorts {
  readonly title: string;
  readonly inputs: readonly NodePort[];
  readonly outputs: readonly NodePort[];
}

/** A port nothing in the Graph uses, before it has a public name. */
interface OpenPort extends NodePort {
  readonly nodeId: string;
  readonly nodeTitle: string;
}

interface NamedPort extends OpenPort {
  /** The public name, or null when it is too long to store on an edge. */
  readonly publicName: string | null;
  readonly publicTitle: string;
}

interface Derivation {
  readonly graphs: ReadonlyMap<string, GraphDefinition>;
  readonly specs: ReadonlyMap<string, NodeSpec>;
  readonly derived: Map<string, GraphInterface>;
}

const NO_PORTS: GraphInterface = { inputs: [], outputs: [] };

/**
 * The step that owns an exposed port, among those of one Graph. Two ports of one
 * call node with the same key belong to the same inner step.
 */
export function portStepKey({ callPath, nodeId }: PortSource): string {
  return JSON.stringify([callPath, nodeId]);
}

/** The interface of one Graph, or an empty one when the Graph is not there. */
export function graphInterface(
  graphs: readonly GraphDefinition[],
  graphId: string,
  registry: OperatorRegistry,
): GraphInterface {
  return graphInterfaces(graphs, [graphId], registry).get(graphId) ?? NO_PORTS;
}

/**
 * The interfaces of these Graphs and of every Graph they call, each derived
 * once.
 *
 * Calls are resolved through `graphs`, never through the call entries of a
 * catalog, which are built from this answer. A draft can briefly hold a call
 * cycle the server will refuse; a call that closes one contributes no ports.
 */
export function graphInterfaces(
  graphs: readonly GraphDefinition[],
  graphIds: Iterable<string>,
  registry: OperatorRegistry,
): ReadonlyMap<string, GraphInterface> {
  const derivation: Derivation = {
    graphs: new Map(graphs.map((graph) => [graph.id, graph])),
    specs: new Map(
      registry.nodes.map((spec) => [
        operatorSpecKey(spec.operator_id, spec.operator_version),
        spec,
      ]),
    ),
    derived: new Map(),
  };
  for (const graphId of graphIds) derive(derivation, graphId);
  return derivation.derived;
}

function derive(
  derivation: Derivation,
  graphId: string,
): GraphInterface | null {
  const held = derivation.derived.get(graphId);
  if (held) return held;
  const graph = derivation.graphs.get(graphId);
  if (!graph) return null;

  const mapped = mappedInputs(graph);
  const nodePorts = new Map<string, NodePorts>();
  for (const node of graph.document.nodes) {
    if (node.kind !== "call") {
      const spec = derivation.specs.get(
        operatorSpecKey(node.operator_id, node.operator_version),
      );
      if (!spec) continue;
      const placed = operatorPorts(graph.id, node, spec);
      nodePorts.set(
        node.id,
        mapped.has(node.id)
          ? { ...placed, outputs: placed.outputs.map(listed) }
          : placed,
      );
      continue;
    }
    if (reaches(derivation.graphs, node.operator_id, graph.id)) continue;
    const callee = derivation.graphs.get(node.operator_id);
    const face = derive(derivation, node.operator_id);
    if (callee && face) {
      const placed = callPorts(node, callee.name, face);
      nodePorts.set(node.id, runPerItem(placed, mapped.get(node.id)));
    }
  }
  const face = expose(graph, nodePorts);
  derivation.derived.set(graphId, face);
  return face;
}

/** The ports of each node that an enabled edge or a held value maps over. */
function mappedInputs(graph: GraphDefinition): Map<string, Set<string>> {
  const { edges, origins } = graph.document;
  const mapped = new Map<string, Set<string>>();
  const feeds = [...edges.filter((edge) => edge.enabled !== false), ...origins];
  for (const feed of feeds) {
    if (feed.collection_mode !== "map") continue;
    const ports = mapped.get(feed.to_node) ?? new Set<string>();
    ports.add(feed.to_port);
    mapped.set(feed.to_node, ports);
  }
  return mapped;
}

/**
 * A call node's ports when a list is mapped over some of its inputs. The list
 * goes to the step that owns the input, so that step runs once per item and its
 * outputs become lists. The callee's other steps still run once.
 */
function runPerItem(
  call: NodePorts,
  mapped: ReadonlySet<string> | undefined,
): NodePorts {
  if (!mapped) return call;
  const steps = new Set(
    call.inputs
      .filter(({ port }) => mapped.has(port.name))
      .map(({ source }) => portStepKey(source)),
  );
  return {
    ...call,
    outputs: call.outputs.map((entry) =>
      steps.has(portStepKey(entry.source)) ? listed(entry) : entry,
    ),
  };
}

/** An output of a step that runs once per item. An engine is never a list. */
function listed(entry: NodePort): NodePort {
  if (entry.port.kind === "service") return entry;
  return {
    ...entry,
    port: { ...entry.port, shape: "many", accepted_shapes: ["many"] },
  };
}

/** Whether `fromId` is `targetId` or calls it, directly or further down. */
function reaches(
  graphs: ReadonlyMap<string, GraphDefinition>,
  fromId: string,
  targetId: string,
): boolean {
  const seen = new Set<string>([fromId]);
  for (const graphId of seen) {
    if (graphId === targetId) return true;
    for (const node of graphs.get(graphId)?.document.nodes ?? []) {
      if (node.kind === "call") seen.add(node.operator_id);
    }
  }
  return false;
}

function operatorPorts(
  graphId: string,
  node: SavedGraphNode,
  spec: NodeSpec,
): NodePorts {
  const resolved = resolveSpecForNode(node, spec);
  const bindings = bindingMap(node);
  const onNode = (port: Port): NodePort => ({
    port: bound(
      {
        ...port,
        // A config value chooses the one shape the configured node accepts.
        accepted_shapes: port.shape_field ? [port.shape] : port.accepted_shapes,
        shape_field: null,
      },
      bindings,
    ),
    title: port.title || humanised(port.name),
    source: { callPath: [], graphId, nodeId: node.id, port: port.name },
  });
  return {
    title: spec.title,
    inputs: resolved.inputs.map(onNode),
    outputs: resolved.outputs.map(onNode),
  };
}

/** A call node's ports: its callee's interface under the types bound here. */
function callPorts(
  node: SavedGraphNode,
  calleeName: string,
  face: GraphInterface,
): NodePorts {
  const bindings = bindingMap(node);
  const onNode = (exposed: InterfacePort): NodePort => ({
    port: bound(exposed.port, bindings),
    title: exposed.port.title || humanised(exposed.port.name),
    source: {
      ...exposed.source,
      callPath: [node.id, ...exposed.source.callPath],
    },
  });
  return {
    title: calleeName,
    inputs: face.inputs.map(onNode),
    outputs: face.outputs.map(onNode),
  };
}

function bindingMap(node: SavedGraphNode) {
  return new Map(
    node.artifact_type_bindings.map((binding) => [
      binding.variable,
      binding.artifact_type,
    ]),
  );
}

function bound(port: Port, bindings: ReturnType<typeof bindingMap>): Port {
  const variable = port.artifact_type_variable;
  const artifactType = variable ? bindings.get(variable) : undefined;
  if (!artifactType) return port;
  return {
    ...port,
    artifact_type: artifactType,
    artifact_type_variable: null,
  };
}

/**
 * Keep the ports nothing in the Graph uses, and name them.
 *
 * An enabled edge uses both of its ends whether or not the other end is healthy:
 * a broken connection is reported where it is, not by a port that reappears.
 */
function expose(
  graph: GraphDefinition,
  nodePorts: ReadonlyMap<string, NodePorts>,
): GraphInterface {
  const { nodes, edges, origins } = graph.document;
  const fed = new Set<string>();
  const read = new Set<string>();
  for (const edge of edges) {
    if (edge.enabled === false) continue;
    fed.add(portKey(edge.to_node, edge.to_port));
    read.add(portKey(edge.from_node, edge.from_port));
  }
  for (const origin of origins) {
    fed.add(portKey(origin.to_node, origin.to_port));
  }

  const inputs: OpenPort[] = [];
  const outputs: OpenPort[] = [];
  for (const node of nodes) {
    const ports = nodePorts.get(node.id);
    if (!ports) continue;
    const open = (entry: NodePort): OpenPort => ({
      ...entry,
      nodeId: node.id,
      nodeTitle: ports.title,
    });
    // Members of an exclusive group rule each other out, so one that is fed
    // leaves the rest unusable rather than open.
    const settledGroups = new Set<string>();
    for (const { port } of ports.inputs) {
      if (port.exclusive_group && fed.has(portKey(node.id, port.name))) {
        settledGroups.add(port.exclusive_group);
      }
    }
    for (const entry of ports.inputs) {
      const group = entry.port.exclusive_group;
      if (fed.has(portKey(node.id, entry.port.name))) continue;
      if (group && settledGroups.has(group)) continue;
      inputs.push(open(entry));
    }
    for (const entry of ports.outputs) {
      if (!read.has(portKey(node.id, entry.port.name))) {
        outputs.push(open(entry));
      }
    }
  }
  return published(named(inputs), named(outputs));
}

/**
 * Name and title the open ports of one direction.
 *
 * A name that occurs once stays bare, so a caller follows the role and not the
 * node that fills it. When a name occurs twice every port that has it is
 * qualified: letting the first keep it would move the name to another port once
 * that first node goes, and a caller would silently read something else.
 */
function named(open: readonly OpenPort[]): NamedPort[] {
  const occurrences = new Map<string, number>();
  for (const { port } of open) {
    occurrences.set(port.name, (occurrences.get(port.name) ?? 0) + 1);
  }
  const titles = new Map<string, number>();
  return open.map((entry) => {
    const bare =
      occurrences.get(entry.port.name) === 1 && !entry.port.name.includes("@");
    const name = bare
      ? entry.port.name
      : qualified(entry.port.name, entry.nodeId);
    if ([...name].length > PORT_NAME_MAX_LENGTH) {
      return { ...entry, publicName: null, publicTitle: entry.title };
    }
    let title = bare ? entry.title : `${entry.title} (${entry.nodeTitle})`;
    const ordinal = (titles.get(title) ?? 0) + 1;
    titles.set(title, ordinal);
    if (ordinal > 1) {
      const counted = bare ? `${ordinal}` : `${entry.nodeTitle} ${ordinal}`;
      title = `${entry.title} (${counted})`;
    }
    return { ...entry, publicName: name, publicTitle: title };
  });
}

/** The interface ports, with every fact that names a sibling port rewritten. */
function published(
  inputs: readonly NamedPort[],
  outputs: readonly NamedPort[],
): GraphInterface {
  const inputNames = publicNames(inputs);
  const outputNames = publicNames(outputs);
  const exposed = (entry: NamedPort): InterfacePort[] => {
    const { nodeId, port, publicName } = entry;
    if (publicName === null) return [];
    const inputName = (name: string) =>
      inputNames.get(portKey(nodeId, name)) ?? null;
    const rewritten: { -readonly [Key in keyof Port]: Port[Key] } = {
      ...port,
      name: publicName,
      title: entry.publicTitle,
      artifact_type_variable: port.artifact_type_variable
        ? qualified(port.artifact_type_variable, nodeId)
        : null,
      exclusive_group: port.exclusive_group
        ? qualified(port.exclusive_group, nodeId)
        : null,
    };
    if (port.requires_input) {
      rewritten.requires_input = inputName(port.requires_input);
    }
    const feature = port.requires_service_feature;
    if (feature) {
      const input = inputName(feature.input_port);
      rewritten.requires_service_feature = input
        ? { ...feature, input_port: input }
        : null;
    }
    const review = port.review;
    if (review?.candidate_port) {
      rewritten.review = {
        ...review,
        candidate_port:
          outputNames.get(portKey(nodeId, review.candidate_port)) ?? null,
      };
    }
    return [{ port: rewritten, nodeId, source: entry.source }];
  };
  return {
    inputs: inputs.flatMap(exposed),
    outputs: outputs.flatMap(exposed),
  };
}

/** Public name by the port's name on its node. */
function publicNames(ports: readonly NamedPort[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const { nodeId, port, publicName } of ports) {
    if (publicName !== null) names.set(portKey(nodeId, port.name), publicName);
  }
  return names;
}

function portKey(nodeId: string, portName: string): string {
  return JSON.stringify([nodeId, portName]);
}

/** `name@nodeId`, with the id escaped so that the last `@` ends the name. */
function qualified(name: string, nodeId: string): string {
  return `${name}@${nodeId.replaceAll("%", "%25").replaceAll("@", "%40")}`;
}

function humanised(name: string): string {
  const [first = "", ...rest] = name.replaceAll("_", " ");
  return first.toUpperCase() + rest.join("");
}
