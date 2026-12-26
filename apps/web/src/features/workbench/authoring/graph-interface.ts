import type {
  CanvasDocument,
  CanvasEdge,
  CanvasGraph,
  CanvasNode,
  CanvasOrigin,
  NodeRegistry,
  NodeSpec,
  Port,
} from "@/lib/api";

import { acceptedPortShapes, hasMappableOutputs } from "./types";
import { isConfigPortName } from "./config-input-ports";
import { operatorSpecKey, resolveSpecForNode } from "./graph-semantics";

/**
 * The ports a Graph offers its callers, derived from what it leaves open
 * (ADR 0040, 0041).
 *
 * Nothing in a document declares an interface. An input port that nothing in the
 * Graph feeds is an input of it, and an output port that nothing in the Graph
 * reads is an output of it. A call node has the ports of its callee, so a port
 * every level leaves open reaches the outermost caller. A step that a list is
 * mapped over runs once per item, so its artifact outputs are lists.
 *
 * The canvas around a Graph never changes its interface: a call does without the
 * wires from outside and without example values. The one exception is an engine,
 * which a step wired to one outside the Graph takes along into every call.
 *
 * A Graph that cannot do without its surroundings still runs on the canvas, but
 * not as a step. `callabilityIssues` says why.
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
  readonly supportsMap?: boolean;
}

/** The ports a Graph offers its call sites, in document then contract order. */
export interface GraphInterface {
  readonly inputs: readonly InterfacePort[];
  readonly outputs: readonly InterfacePort[];
}

/** Why a Graph runs on the canvas but not as one step. */
export const CALLABILITY_REASONS = {
  external_config_input:
    "a setting is fed from outside the Graph or by an example value",
  partly_external_list:
    "a list input is fed partly from inside the Graph and partly from outside",
  external_service_dynamic_config:
    "the engine it borrows from the canvas has a connected setting",
  external_service_cycle:
    "the engine it borrows from the canvas comes from a Graph that depends on it or cannot be called itself",
  lost_list_input:
    "a step expects a list that exists only because of a value from outside",
  uninvocable_callee: "a Graph it calls cannot be called",
} as const;

export type CallabilityIssueKind = keyof typeof CALLABILITY_REASONS;

/**
 * One reason, with the input inside the Graph that is to blame. `port` is null
 * when the whole step is.
 */
export interface CallabilityIssue {
  readonly kind: CallabilityIssueKind;
  readonly nodeId: string;
  readonly port: string | null;
  readonly edgeId: string | null;
  readonly originId: string | null;
}

/** The part of a canvas an interface is read from. */
export type GraphCanvas = Pick<
  CanvasDocument,
  "graphs" | "nodes" | "edges" | "origins"
>;

type OperatorRegistry = Pick<NodeRegistry, "nodes">;

type Feed = Pick<CanvasEdge | CanvasOrigin, "to_node" | "to_port"> & {
  readonly collection_mode?: CanvasEdge["collection_mode"];
};

/** One port of one node: its name and title there, and where it comes from. */
interface NodePort {
  readonly port: Port;
  readonly title: string;
  readonly source: PortSource;
  readonly supportsMap?: boolean;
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

/**
 * What a call of a Graph runs, taken out of the canvas around it. `edges` have
 * both ends inside, `constants` are the values held for good and `serviceEdges`
 * come from an engine outside, which every call shares.
 */
export interface GraphInterior {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly constants: readonly CanvasOrigin[];
  readonly serviceEdges: readonly CanvasEdge[];
}

const NO_PORTS: GraphInterface = { inputs: [], outputs: [] };
const NOT_MAPPED: ReadonlySet<string> = new Set();

/**
 * The step that owns an exposed port, among those of one Graph. Two ports of one
 * call node with the same key belong to the same inner step.
 */
export function portStepKey({ callPath, nodeId }: PortSource): string {
  return JSON.stringify([callPath, nodeId]);
}

/** The interface of one Graph, or an empty one when the Graph is not there. */
export function graphInterface(
  canvas: GraphCanvas,
  graphId: string,
  registry: OperatorRegistry,
): GraphInterface {
  return new CanvasInterfaces(canvas, registry).interface(graphId);
}

/** Everything that keeps a Graph from running as one step; empty when it can. */
export function callabilityIssues(
  canvas: GraphCanvas,
  graphId: string,
  registry: OperatorRegistry,
): readonly CallabilityIssue[] {
  return new CanvasInterfaces(canvas, registry).issues(graphId);
}

/**
 * The interface of every Graph of one canvas, each derived once on demand.
 *
 * Calls are resolved through the canvas, never through the call entries of a
 * catalog, which are built from this answer. A draft can briefly hold a call
 * cycle the server will refuse; a call that closes one contributes no ports.
 */
export class CanvasInterfaces {
  private readonly canvas: GraphCanvas;
  private readonly graphs: ReadonlyMap<string, CanvasGraph>;
  private readonly nodes: ReadonlyMap<string, CanvasNode>;
  private readonly specs: ReadonlyMap<string, NodeSpec>;
  private readonly membersByGraph = new Map<string, CanvasNode[]>();
  private readonly interiors = new Map<string, GraphInterior>();
  private readonly derived = new Map<string, GraphInterface>();
  private readonly found = new Map<string, readonly CallabilityIssue[]>();
  private readonly checking = new Set<string>();

  constructor(canvas: GraphCanvas, registry: OperatorRegistry) {
    this.canvas = canvas;
    this.graphs = new Map(canvas.graphs.map((graph) => [graph.id, graph]));
    this.nodes = new Map(canvas.nodes.map((node) => [node.id, node]));
    this.specs = new Map(
      registry.nodes.map((spec) => [
        operatorSpecKey(spec.operator_id, spec.operator_version),
        spec,
      ]),
    );
    for (const node of canvas.nodes) {
      if (!node.graph_id) continue;
      const members = this.membersByGraph.get(node.graph_id);
      if (members) members.push(node);
      else this.membersByGraph.set(node.graph_id, [node]);
    }
  }

  interface(graphId: string): GraphInterface {
    const held = this.derived.get(graphId);
    if (held) return held;
    if (!this.graphs.has(graphId)) return NO_PORTS;
    const interior = this.interior(graphId);
    const face = expose(
      interior,
      this.portsInside(interior, [...interior.edges, ...interior.constants]),
    );
    this.derived.set(graphId, face);
    return face;
  }

  issues(graphId: string): readonly CallabilityIssue[] {
    const held = this.found.get(graphId);
    if (held) return held;
    if (!this.graphs.has(graphId)) return [];
    this.checking.add(graphId);
    const issues = this.findIssues(graphId);
    this.checking.delete(graphId);
    this.found.set(graphId, issues);
    return issues;
  }

  /** What a call of the Graph runs. */
  interior(graphId: string): GraphInterior {
    const held = this.interiors.get(graphId);
    if (held) return held;
    const nodes = this.membersByGraph.get(graphId) ?? [];
    const inside = new Set(nodes.map((node) => node.id));
    const edges: CanvasEdge[] = [];
    const serviceEdges: CanvasEdge[] = [];
    for (const edge of this.canvas.edges) {
      if (edge.enabled === false || !inside.has(edge.to_node)) continue;
      if (inside.has(edge.from_node)) edges.push(edge);
      else if (this.inputPort(edge)?.kind === "service")
        serviceEdges.push(edge);
    }
    const interior: GraphInterior = {
      nodes,
      edges,
      serviceEdges,
      constants: this.canvas.origins.filter(
        (origin) => inside.has(origin.to_node) && origin.role !== "example",
      ),
    };
    this.interiors.set(graphId, interior);
    return interior;
  }

  /** The port an edge lands on, when its step is known and still has it. */
  private inputPort(edge: CanvasEdge): Port | null {
    const node = this.nodes.get(edge.to_node);
    const placed = node ? this.portsAt(node, NOT_MAPPED) : null;
    return placed ? portNamed(placed.inputs, edge.to_port) : null;
  }

  /** The ports of every step of a Graph when exactly `feeds` reach them. */
  private portsInside(
    interior: GraphInterior,
    feeds: readonly Feed[],
  ): ReadonlyMap<string, NodePorts> {
    const mapped = mappedInputs(feeds);
    const placed = new Map<string, NodePorts>();
    for (const node of interior.nodes) {
      const ports = this.portsAt(node, mapped.get(node.id) ?? NOT_MAPPED);
      if (ports) placed.set(node.id, ports);
    }
    return placed;
  }

  private portsAt(
    node: CanvasNode,
    mapped: ReadonlySet<string>,
  ): NodePorts | null {
    if (node.kind !== "call") {
      const spec = this.specs.get(
        operatorSpecKey(node.operator_id, node.operator_version),
      );
      if (!spec) return null;
      const placed = operatorPorts(node, spec);
      return runPerItem(placed, mapped);
    }
    const callee = this.graphs.get(node.operator_id);
    if (!callee) return null;
    if (node.graph_id && this.reaches(callee.id, node.graph_id)) return null;
    const face = this.interface(callee.id);
    return runPerItem(callPorts(node, callee.name, face), mapped);
  }

  /** Whether `fromId` is `targetId` or calls it, directly or further down. */
  private reaches(fromId: string, targetId: string): boolean {
    const seen = new Set<string>([fromId]);
    for (const graphId of seen) {
      if (graphId === targetId) return true;
      for (const node of this.membersByGraph.get(graphId) ?? []) {
        if (node.kind === "call") seen.add(node.operator_id);
      }
    }
    return false;
  }

  private findIssues(graphId: string): CallabilityIssue[] {
    const interior = this.interior(graphId);
    const inside = new Set(interior.nodes.map((node) => node.id));
    const kept = new Set([...interior.edges, ...interior.serviceEdges]);
    const cutEdges = this.canvas.edges.filter(
      (edge) =>
        edge.enabled !== false && inside.has(edge.to_node) && !kept.has(edge),
    );
    const examples = this.canvas.origins.filter(
      (origin) => inside.has(origin.to_node) && origin.role === "example",
    );
    const issues: CallabilityIssue[] = [];
    // A call can neither keep a setting fed from outside nor offer it.
    for (const edge of cutEdges) {
      if (isConfigPortName(edge.to_port))
        issues.push(issueAt("external_config_input", edge, { edge }));
    }
    for (const origin of examples) {
      if (isConfigPortName(origin.to_port))
        issues.push(issueAt("external_config_input", origin, { origin }));
    }
    issues.push(...this.halfCutLists(interior, [...cutEdges, ...examples]));
    issues.push(...this.lostLists(interior, [...cutEdges, ...examples]));
    for (const edge of interior.serviceEdges) {
      const kind = this.engineIssue(edge);
      if (kind) issues.push(issueAt(kind, edge, { edge }));
    }
    for (const node of interior.nodes) {
      if (node.kind === "call" && this.cannotBeCalled(node.operator_id)) {
        issues.push({
          kind: "uninvocable_callee",
          nodeId: node.id,
          port: null,
          edgeId: null,
          originId: null,
        });
      }
    }
    return issues;
  }

  /**
   * Also true for a Graph still being checked: it was reached from itself. Calls
   * alone never form a cycle, but an engine borrowed from the canvas can lead
   * back to the Graph that borrows it.
   */
  private cannotBeCalled(graphId: string): boolean {
    return this.checking.has(graphId) || this.issues(graphId).length > 0;
  }

  /** A list that keeps some items and loses others is not what anyone built. */
  private halfCutLists(
    interior: GraphInterior,
    cutFeeds: readonly Feed[],
  ): CallabilityIssue[] {
    const kept = fedPorts([...interior.edges, ...interior.constants]);
    const cut = fedPorts(cutFeeds);
    const issues: CallabilityIssue[] = [];
    for (const node of interior.nodes) {
      for (const { port } of this.portsAt(node, NOT_MAPPED)?.inputs ?? []) {
        if (!port.variadic && !port.instance_plugs) continue;
        const key = portKey(node.id, port.name);
        if (!kept.has(key) || !cut.has(key)) continue;
        issues.push(
          issueAt("partly_external_list", {
            to_node: node.id,
            to_port: port.name,
          }),
        );
      }
    }
    return issues;
  }

  /** A step that hands on a list here may hand on one value in a call. */
  private lostLists(
    interior: GraphInterior,
    cutFeeds: readonly Feed[],
  ): CallabilityIssue[] {
    const keptFeeds = [...interior.edges, ...interior.constants];
    const onCanvas = this.portsInside(interior, [...keptFeeds, ...cutFeeds]);
    const inCall = this.portsInside(interior, keptFeeds);
    const issues: CallabilityIssue[] = [];
    for (const edge of interior.edges) {
      const shapeIn = (placed: ReadonlyMap<string, NodePorts>) =>
        portNamed(placed.get(edge.from_node)?.outputs ?? [], edge.from_port)
          ?.shape;
      if (shapeIn(onCanvas) === shapeIn(inCall)) continue;
      if (edge.collection_mode === "direct" && this.takesOne(edge)) continue;
      issues.push(issueAt("lost_list_input", edge, { edge }));
    }
    return issues;
  }

  private takesOne(edge: CanvasEdge): boolean {
    const port = this.inputPort(edge);
    return !port || port.variadic || port.accepted_shapes.includes("one");
  }

  /** Why the engine an edge brings in from outside cannot be shared by calls. */
  private engineIssue(edge: CanvasEdge): CallabilityIssueKind | null {
    const provider = this.nodes.get(edge.from_node);
    if (!provider) return null;
    let engineId = provider.id;
    if (provider.kind === "call") {
      if (this.cannotBeCalled(provider.operator_id))
        return "external_service_cycle";
      const exposed = this.interface(provider.operator_id).outputs.find(
        ({ port }) => port.name === edge.from_port,
      );
      if (!exposed) return null;
      engineId = exposed.source.nodeId;
    }
    const feeds: readonly Feed[] = [
      ...this.canvas.edges.filter((item) => item.enabled !== false),
      ...this.canvas.origins,
    ];
    const isConfigured = feeds.some(
      (feed) => feed.to_node === engineId && isConfigPortName(feed.to_port),
    );
    return isConfigured ? "external_service_dynamic_config" : null;
  }
}

function issueAt(
  kind: CallabilityIssueKind,
  feed: Feed,
  { edge, origin }: { edge?: CanvasEdge; origin?: CanvasOrigin } = {},
): CallabilityIssue {
  return {
    kind,
    nodeId: feed.to_node,
    port: feed.to_port,
    edgeId: edge?.id ?? null,
    originId: origin?.id ?? null,
  };
}

function portNamed(ports: readonly NodePort[], name: string): Port | null {
  return ports.find(({ port }) => port.name === name)?.port ?? null;
}

function fedPorts(feeds: readonly Feed[]): ReadonlySet<string> {
  return new Set(feeds.map((feed) => portKey(feed.to_node, feed.to_port)));
}

/** The ports of each node that one of these feeds maps over. */
function mappedInputs(feeds: readonly Feed[]): Map<string, Set<string>> {
  const mapped = new Map<string, Set<string>>();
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
function runPerItem(call: NodePorts, mapped: ReadonlySet<string>): NodePorts {
  if (mapped.size === 0) return call;
  const steps = new Set(
    call.inputs
      .filter(({ port, supportsMap }) => supportsMap && mapped.has(port.name))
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

function operatorPorts(node: CanvasNode, spec: NodeSpec): NodePorts {
  const resolved = resolveSpecForNode(node, spec);
  const bindings = bindingMap(node);
  const supportsMap = hasMappableOutputs(resolved);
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
    source: { callPath: [], nodeId: node.id, port: port.name },
  });
  return {
    title: spec.title,
    inputs: resolved.inputs.map((port) => ({ ...onNode(port), supportsMap })),
    outputs: resolved.outputs.map(onNode),
  };
}

/** A call node's ports: its callee's interface under the types bound here. */
function callPorts(
  node: CanvasNode,
  calleeName: string,
  face: GraphInterface,
): NodePorts {
  const bindings = bindingMap(node);
  const onNode = (exposed: InterfacePort): NodePort => ({
    port: bound(exposed.port, bindings),
    supportsMap: exposed.supportsMap,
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

function bindingMap(node: CanvasNode) {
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
 * A caller can widen a hidden output only if every direct consumer takes a
 * list. A map edge repeats its own target, so follow those dependencies back
 * to the driver. Step keys keep separate calls of the same Graph independent.
 */
function stepsBlockedByConsumers(
  edges: readonly CanvasEdge[],
  nodePorts: ReadonlyMap<string, NodePorts>,
): ReadonlySet<string> {
  const blocked = new Set<string>();
  const drivers = new Map<string, Set<string>>();
  for (const edge of edges) {
    const output = nodePorts
      .get(edge.from_node)
      ?.outputs.find(({ port }) => port.name === edge.from_port);
    if (output?.port.kind !== "artifact") continue;
    const owner = portStepKey(output.source);
    const input = nodePorts
      .get(edge.to_node)
      ?.inputs.find(({ port }) => port.name === edge.to_port);
    if (isConfigPortName(edge.to_port)) {
      blocked.add(owner);
      continue;
    }
    if (!input) continue;
    if (edge.collection_mode === "direct") {
      if (!acceptedPortShapes(input.port).includes("many")) blocked.add(owner);
      continue;
    }
    if (!input.supportsMap) {
      blocked.add(owner);
      continue;
    }
    const target = portStepKey(input.source);
    const upstream = drivers.get(target) ?? new Set<string>();
    upstream.add(owner);
    drivers.set(target, upstream);
  }
  for (const step of blocked) {
    for (const driver of drivers.get(step) ?? []) blocked.add(driver);
  }
  return blocked;
}

/**
 * Keep the ports nothing in the Graph uses, and name them.
 *
 * An enabled edge uses both of its ends whether or not the other end is healthy:
 * a broken connection is reported where it is, not by a port that reappears. An
 * output read inside stays hidden even when a wire leaves the Graph from it too.
 */
function expose(
  interior: GraphInterior,
  nodePorts: ReadonlyMap<string, NodePorts>,
): GraphInterface {
  const fed = fedPorts([
    ...interior.edges,
    ...interior.serviceEdges,
    ...interior.constants,
  ]);
  const read = new Set(
    interior.edges.map((edge) => portKey(edge.from_node, edge.from_port)),
  );
  const blocked = stepsBlockedByConsumers(interior.edges, nodePorts);

  const inputs: OpenPort[] = [];
  const outputs: OpenPort[] = [];
  for (const node of interior.nodes) {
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
      inputs.push({
        ...open(entry),
        supportsMap:
          entry.supportsMap && !blocked.has(portStepKey(entry.source)),
      });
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
    return [
      {
        port: rewritten,
        nodeId,
        source: entry.source,
        supportsMap: entry.supportsMap,
      },
    ];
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
