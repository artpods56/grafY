import type {
  EdgeCollectionMode,
  NodeRegistry,
  NodeSpec,
  Port,
  CanvasEdge,
  CanvasNode,
} from "@/lib/api";

import { artifactTypeKey } from "../artifacts/artifact-type-key";
import {
  solveCollectionModeRepairs,
  type CollectionStepResolver,
} from "./edge-collection-modes";
import type {
  AuthoredGraphDocument,
  AuthoredGraphEdge,
  AuthoredGraphNode,
  AuthoredGraphOrigin,
} from "./graph-document";
import {
  collectionModesForShapes,
  declaredArtifactTypeVariables,
  originCollectionModes,
  outputRunsPerItem,
  portHasInstancePlugs,
  resolveInstancePorts,
  supportsMappedOutputs,
  type WorkflowArtifactTypeBindingInput,
  type WorkflowArtifactTypeBindings,
  type CallNodeSpec,
  type WorkflowCompatibilityEndpoint,
  type WorkflowNodeCompatibility,
} from "./types";
import {
  bindableInputPorts,
  findInputPort,
  hasInputPort,
} from "./config-input-ports";

/**
 * The resolved semantic interface of one node in a graph.
 *
 * Computed once from `(AuthoredGraphDocument, NodeRegistry)` so authoring,
 * hydration, execution planning, and Cell Canvas rendering all read the exact
 * same resolved port shapes, compatibility issues, and mappedness instead of
 * each re-deriving them independently.
 */
export interface ResolvedNodeSemantics {
  readonly nodeId: string;
  readonly node: AuthoredGraphNode;
  /** Exact-version spec with instance ports and shapes, or null if unavailable. */
  readonly spec: NodeSpec | null;
  /** Spec for display when rendering a card whose exact version moved (`spec` or operator-id fallback). */
  readonly displaySpec: NodeSpec | null;
  readonly compatibility: WorkflowNodeCompatibility;
  readonly artifactTypeBindings: WorkflowArtifactTypeBindings;
  /** Input ports currently driven in `map` mode by origins or enabled edges. */
  readonly mappedInputPorts: readonly string[];
  /** Input ports driven in `map` mode by origins or any edge (including disabled edges). */
  readonly allMappedInputPorts: readonly string[];
  /** True when at least one active origin or enabled edge drives this step per item. */
  readonly runsPerItem: boolean;
  /** True when any origin or edge (including disabled edges) marks this step as mapped. */
  readonly outputsWidenedForAuthoring: boolean;
  /**
   * Rendered output port shapes: `"many"` for an output whose step runs per
   * item, else the declared/resolved `port.shape`. A call node repeats only the
   * callee steps that own a mapped input.
   */
  readonly effectiveOutputShapes: ReadonlyMap<string, Port["shape"]>;
  /** The same, counting disabled map edges, for authoring and hydration. */
  readonly authoringOutputShapes: ReadonlyMap<string, Port["shape"]>;
}

export interface ResolvedEdgeSemantics {
  readonly edgeId: string;
  readonly edge: AuthoredGraphEdge;
  /** Stored mode after graph-level collection-mode repairs are applied. */
  readonly collectionMode: EdgeCollectionMode;
  readonly sourcePort: Port | null;
  readonly targetPort: Port | null;
  readonly sourceShape: Port["shape"];
  readonly targetShape: Port["shape"];
  readonly allowedCollectionModes: readonly EdgeCollectionMode[];
}

export interface ResolvedOriginSemantics {
  readonly originId: string;
  readonly origin: AuthoredGraphOrigin;
  /** Stored mode after graph-level collection-mode repairs are applied. */
  readonly collectionMode: EdgeCollectionMode;
  readonly targetPort: Port | null;
  readonly valueShape: Port["shape"];
  readonly allowedCollectionModes: readonly EdgeCollectionMode[];
}

export interface ResolvedGraphSemantics {
  readonly nodes: ReadonlyMap<string, ResolvedNodeSemantics>;
  readonly edges: ReadonlyMap<string, ResolvedEdgeSemantics>;
  readonly origins: ReadonlyMap<string, ResolvedOriginSemantics>;
  readonly edgeModeRepairs: ReadonlyMap<string, EdgeCollectionMode>;
  readonly originModeRepairs: ReadonlyMap<string, EdgeCollectionMode>;
  /** Every node id with at least one active map driver (origin or enabled edge). */
  readonly mappedNodeIds: ReadonlySet<string>;
  /** Every node id with any map driver (including disabled edges). */
  readonly authoringMappedNodeIds: ReadonlySet<string>;
}

/** Stable identity for an operator version in the registry. */
export function operatorSpecKey(
  operatorId: string,
  operatorVersion: number,
): string {
  return `${operatorId}@${operatorVersion}`;
}

/** Resolve the ports of a placed node from its catalog spec and saved config. */
export function resolveSpecForNode(
  node: Pick<AuthoredGraphNode, "config">,
  spec: NodeSpec,
): NodeSpec {
  return resolveInstancePorts(spec, node.config ?? {});
}

function compatibilityEndpoints(
  savedNode: Pick<CanvasNode, "id" | "input_plugs">,
  savedEdges: readonly Pick<
    CanvasEdge,
    "from_node" | "from_port" | "to_node" | "to_port" | "to_plug"
  >[],
): {
  inputs: WorkflowCompatibilityEndpoint[];
  outputs: WorkflowCompatibilityEndpoint[];
} {
  const inputs = new Map<string, WorkflowCompatibilityEndpoint>();
  const outputs = new Map<string, WorkflowCompatibilityEndpoint>();
  for (const plug of savedNode.input_plugs) {
    inputs.set(`${plug.port}::${plug.id}`, {
      portName: plug.port,
      plugId: plug.id,
    });
  }
  for (const edge of savedEdges) {
    if (edge.to_node === savedNode.id) {
      const endpoint = {
        portName: edge.to_port,
        ...(edge.to_plug ? { plugId: edge.to_plug } : {}),
      };
      inputs.set(`${edge.to_port}::${edge.to_plug ?? ""}`, endpoint);
    }
    if (edge.from_node === savedNode.id) {
      outputs.set(edge.from_port, { portName: edge.from_port });
    }
  }
  return {
    inputs: [...inputs.values()],
    outputs: [...outputs.values()],
  };
}

/** What a call node's saved connections still name that its callee no longer declares. */
function staleCallPorts(
  document: Pick<AuthoredGraphDocument, "edges" | "origins">,
  node: Pick<AuthoredGraphNode, "id">,
  spec: NodeSpec,
): string[] {
  const outputs = new Set(spec.outputs.map((port) => port.name));
  const issues: string[] = [];
  const note = (direction: "input" | "output", port: string) => {
    const message = `${direction === "input" ? "Input" : "Output"} “${port}” no longer exists on “${spec.title}”.`;
    if (!issues.includes(message)) issues.push(message);
  };
  const checkInput = (portName: string, plugId: string | null | undefined) => {
    const port = findInputPort(spec, portName);
    if (!port) {
      note("input", portName);
    } else if (portHasInstancePlugs(port) !== Boolean(plugId)) {
      // A name can pass to a port that takes slots, or to one that does not.
      issues.push(
        `Input “${portName}” changed on “${spec.title}”. Connect it again.`,
      );
    }
  };
  for (const edge of document.edges) {
    // A disabled edge carries nothing, so it cannot be stale (ADR 0040).
    if (edge.enabled === false) continue;
    if (edge.to_node === node.id) checkInput(edge.to_port, edge.to_plug);
    if (edge.from_node === node.id && !outputs.has(edge.from_port)) {
      note("output", edge.from_port);
    }
  }
  for (const origin of document.origins) {
    if (origin.to_node === node.id) {
      checkInput(origin.to_port, origin.to_plug);
    }
  }
  return [...new Set(issues)];
}

function validateInputPlugs(
  node: AuthoredGraphNode,
  spec: NodeSpec,
): string | null {
  const plugIds = new Set<string>();
  for (const plug of node.input_plugs) {
    const port = findInputPort(spec, plug.port);
    if (!port || !portHasInstancePlugs(port)) {
      // A call keeps slots for ports its callee has since closed; a Run
      // ignores them, and undoing the change in the callee brings them back.
      if (node.kind === "call") continue;
      return "A step has a slot the input does not allow.";
    }
    if (plugIds.has(plug.id)) {
      return "A step has two slots with the same identity.";
    }
    plugIds.add(plug.id);
  }
  return null;
}

function readArtifactTypeBindings(
  node: AuthoredGraphNode,
): WorkflowArtifactTypeBindings {
  const bindings: Record<
    string,
    WorkflowArtifactTypeBindingInput["artifact_type"]
  > = {};
  for (const binding of node.artifact_type_bindings) {
    bindings[binding.variable] = {
      id: binding.artifact_type.id,
      schema_version: binding.artifact_type.schema_version,
    };
  }
  return bindings;
}

function dynamicPortIssue(
  catalog: NodeSpec,
  spec: NodeSpec,
  registry: ReadonlySet<string>,
): string | null {
  if (catalog.dynamic_ports_config_field == null) return null;
  for (const direction of ["inputs", "outputs"] as const) {
    for (const port of spec[direction].slice(catalog[direction].length)) {
      if (!port.artifact_type) continue;
      const key = artifactTypeKey(port.artifact_type);
      if (!registry.has(key))
        return `Artifact type ${key} on ${port.direction} “${port.name}” is unavailable.`;
    }
  }
  return null;
}

function validateArtifactTypeBindings(
  node: AuthoredGraphNode,
  spec: NodeSpec,
  registryArtifactTypes: ReadonlySet<string>,
):
  | { readonly ok: true; readonly bindings: WorkflowArtifactTypeBindings }
  | { readonly ok: false; readonly issue: string } {
  const declaredVariables = new Set(declaredArtifactTypeVariables(spec));
  const bindings: Record<
    string,
    WorkflowArtifactTypeBindingInput["artifact_type"]
  > = {};
  for (const binding of node.artifact_type_bindings) {
    if (!declaredVariables.has(binding.variable)) {
      // The same holds for a type bound on a port the callee has closed, such
      // as one that was bound inside it: it must not break every caller.
      if (node.kind === "call") continue;
      return { ok: false, issue: "A step’s type is not available." };
    }
    if (binding.variable in bindings) {
      return { ok: false, issue: "A step’s type is not available." };
    }
    const key = artifactTypeKey(binding.artifact_type);
    if (!registryArtifactTypes.has(key)) {
      return { ok: false, issue: "A step’s type is not available." };
    }
    bindings[binding.variable] = {
      id: binding.artifact_type.id,
      schema_version: binding.artifact_type.schema_version,
    };
  }
  return { ok: true, bindings };
}

function outputShapesMap(
  spec: CallNodeSpec | null,
  mappedInputs: readonly string[],
): ReadonlyMap<string, Port["shape"]> {
  const shapes = new Map<string, Port["shape"]>();
  if (!spec) return shapes;
  const mapped = new Set(mappedInputs);
  for (const port of spec.outputs) {
    shapes.set(
      port.name,
      outputRunsPerItem(spec, port, mapped) ? "many" : port.shape,
    );
  }
  return shapes;
}

function inputDriverKey(nodeId: string, portName: string): string {
  return `${nodeId}\u0000${portName}`;
}

interface DraftNodeResolution {
  readonly node: AuthoredGraphNode;
  readonly spec: NodeSpec | null;
  readonly displaySpec: NodeSpec | null;
  compatibility: WorkflowNodeCompatibility;
  readonly artifactTypeBindings: WorkflowArtifactTypeBindings;
}

/**
 * Resolve every node's effective spec, compatibility status, mapped inputs,
 * output shapes, and connection collection modes in one pass.
 */
export function resolveGraphSemantics(
  document: Pick<AuthoredGraphDocument, "nodes" | "edges" | "origins">,
  registry: NodeRegistry,
): ResolvedGraphSemantics {
  const specsByKey = new Map<string, CallNodeSpec>();
  const specsByOperatorId = new Map<string, NodeSpec>();
  for (const spec of registry.nodes) {
    specsByKey.set(
      operatorSpecKey(spec.operator_id, spec.operator_version),
      spec,
    );
    if (!specsByOperatorId.has(spec.operator_id)) {
      specsByOperatorId.set(spec.operator_id, spec);
    }
  }
  const registryArtifactTypes = new Set(
    registry.artifact_types.map((artifact) => artifactTypeKey(artifact.key)),
  );

  const drafts = new Map<string, DraftNodeResolution>();
  for (const node of document.nodes) {
    const identity = operatorSpecKey(node.operator_id, node.operator_version);
    const exactRaw = specsByKey.get(identity);
    const resolvedExact = exactRaw ? resolveSpecForNode(node, exactRaw) : null;
    const fallbackRaw = specsByOperatorId.get(node.operator_id);
    const displaySpec =
      resolvedExact ??
      (fallbackRaw ? resolveSpecForNode(node, fallbackRaw) : null);

    let compatibility: WorkflowNodeCompatibility;
    let artifactTypeBindings: WorkflowArtifactTypeBindings;

    if (node.kind === "module") {
      compatibility = {
        status: "unsupported",
        issues: [
          `Operator ${identity} is a Module, a node type that is no longer supported. This saved node is preserved but cannot run.`,
        ],
        ...compatibilityEndpoints(node, document.edges),
        persistedNode: structuredClone(node),
      };
      artifactTypeBindings = readArtifactTypeBindings(node);
    } else if (!exactRaw || !resolvedExact) {
      compatibility = {
        status: "unsupported",
        issues: [
          `Operator ${identity} is unavailable. This saved node is preserved but cannot run.`,
        ],
        ...compatibilityEndpoints(node, document.edges),
        persistedNode: structuredClone(node),
      };
      artifactTypeBindings = readArtifactTypeBindings(node);
    } else if (
      node.kind === "call" &&
      staleCallPorts(document, node, resolvedExact).length > 0
    ) {
      compatibility = {
        status: "invalid",
        issues: staleCallPorts(document, node, resolvedExact),
        ...compatibilityEndpoints(node, document.edges),
        persistedNode: structuredClone(node),
      };
      artifactTypeBindings = readArtifactTypeBindings(node);
    } else {
      const contractIssue =
        validateInputPlugs(node, resolvedExact) ??
        dynamicPortIssue(exactRaw, resolvedExact, registryArtifactTypes);
      const bindingCheck = contractIssue
        ? null
        : validateArtifactTypeBindings(
            node,
            resolvedExact,
            registryArtifactTypes,
          );
      if (contractIssue) {
        compatibility = {
          status: "invalid",
          issues: [contractIssue],
          ...compatibilityEndpoints(node, document.edges),
          persistedNode: structuredClone(node),
        };
        artifactTypeBindings = readArtifactTypeBindings(node);
      } else if (bindingCheck && !bindingCheck.ok) {
        compatibility = {
          status: "invalid",
          issues: [bindingCheck.issue],
          ...compatibilityEndpoints(node, document.edges),
          persistedNode: structuredClone(node),
        };
        artifactTypeBindings = readArtifactTypeBindings(node);
      } else {
        compatibility = { status: "supported" };
        artifactTypeBindings = bindingCheck?.ok ? bindingCheck.bindings : {};
      }
    }

    drafts.set(node.id, {
      node,
      spec: resolvedExact,
      displaySpec,
      compatibility,
      artifactTypeBindings,
    });
  }

  for (const edge of document.edges) {
    const source = drafts.get(edge.from_node);
    const target = drafts.get(edge.to_node);
    if (!source || !target) continue;
    const disabled = edge.enabled === false;
    if (
      !(disabled && source.node.kind === "call") &&
      source.compatibility.status === "supported" &&
      source.spec &&
      !source.spec.outputs.some((port) => port.name === edge.from_port)
    ) {
      source.compatibility = {
        status: "invalid",
        issues: [
          "A saved connection points at an output this step no longer has.",
        ],
        ...compatibilityEndpoints(source.node, document.edges),
        persistedNode: structuredClone(source.node),
      };
    }
    if (
      !(disabled && target.node.kind === "call") &&
      target.compatibility.status === "supported" &&
      target.spec &&
      !hasInputPort(target.spec, edge.to_port)
    ) {
      target.compatibility = {
        status: "invalid",
        issues: [
          "A saved connection points at an input this step no longer has.",
        ],
        ...compatibilityEndpoints(target.node, document.edges),
        persistedNode: structuredClone(target.node),
      };
    }
  }

  for (const origin of document.origins) {
    const target = drafts.get(origin.to_node);
    if (
      target?.compatibility.status === "supported" &&
      target.spec &&
      !hasInputPort(target.spec, origin.to_port)
    ) {
      target.compatibility = {
        status: "invalid",
        issues: [
          `A saved value points at input “${origin.to_port}”, which this step no longer has.`,
        ],
        ...compatibilityEndpoints(target.node, document.edges),
        persistedNode: structuredClone(target.node),
      };
    }
  }

  const resolveStep: CollectionStepResolver = (nodeId) => {
    const draft = drafts.get(nodeId);
    if (!draft || draft.compatibility.status !== "supported" || !draft.spec) {
      return null;
    }
    const spec: CallNodeSpec = draft.spec;
    return {
      inputs: bindableInputPorts(spec),
      outputs: spec.outputs,
      output_schema: spec.output_schema,
      port_steps: spec.port_steps,
    };
  };

  const { edges: edgeModeRepairs, origins: originModeRepairs } =
    solveCollectionModeRepairs(document.edges, document.origins, resolveStep);

  const mappedPortsByNode = new Map<string, string[]>();
  const allMappedPortsByNode = new Map<string, string[]>();
  const mapDriversByInput = new Map<string, Set<string>>();
  const mappedNodeIds = new Set<string>();
  const authoringMappedNodeIds = new Set<string>();

  const recordMapDriver = (
    nodeId: string,
    portName: string,
    driverId: string,
    active: boolean,
  ) => {
    const target = drafts.get(nodeId);
    if (
      !target?.spec ||
      target.compatibility.status !== "supported" ||
      !hasInputPort(target.spec, portName)
    )
      return;
    if (!supportsMappedOutputs(target.spec, portName)) {
      if (active) {
        target.compatibility = {
          status: "invalid",
          issues: [
            target.node.kind === "call"
              ? `Input “${portName}” cannot run per item. Check the step’s outputs and connections inside the Graph.`
              : `Input “${portName}” cannot run per item. Each output field must be an artifact port that produces one item.`,
          ],
          ...compatibilityEndpoints(target.node, document.edges),
          persistedNode: structuredClone(target.node),
        };
      }
      return;
    }
    authoringMappedNodeIds.add(nodeId);
    const allPorts = allMappedPortsByNode.get(nodeId) ?? [];
    allPorts.push(portName);
    allMappedPortsByNode.set(nodeId, allPorts);

    const key = inputDriverKey(nodeId, portName);
    const inputDrivers = mapDriversByInput.get(key) ?? new Set<string>();
    inputDrivers.add(driverId);
    mapDriversByInput.set(key, inputDrivers);

    if (active) {
      mappedNodeIds.add(nodeId);
      const activePorts = mappedPortsByNode.get(nodeId) ?? [];
      activePorts.push(portName);
      mappedPortsByNode.set(nodeId, activePorts);
    }
  };

  for (const edge of document.edges) {
    const mode = edgeModeRepairs.get(edge.id) ?? edge.collection_mode;
    if (mode !== "map") continue;
    recordMapDriver(
      edge.to_node,
      edge.to_port,
      `edge:${edge.id}`,
      edge.enabled !== false,
    );
  }
  for (const origin of document.origins) {
    const mode = originModeRepairs.get(origin.id) ?? origin.collection_mode;
    if (mode !== "map") continue;
    recordMapDriver(
      origin.to_node,
      origin.to_port,
      `origin:${origin.id}`,
      true,
    );
  }

  const nodes = new Map<string, ResolvedNodeSemantics>();
  for (const [nodeId, draft] of drafts) {
    const mappedInputPorts = mappedPortsByNode.get(nodeId) ?? [];
    const allMappedInputPorts = allMappedPortsByNode.get(nodeId) ?? [];
    const runsPerItem = mappedInputPorts.length > 0;
    const outputsWidenedForAuthoring = allMappedInputPorts.length > 0;
    const portSpec = draft.spec ?? draft.displaySpec;
    nodes.set(nodeId, {
      nodeId,
      node: draft.node,
      spec: draft.spec,
      displaySpec: draft.displaySpec,
      compatibility: draft.compatibility,
      artifactTypeBindings: draft.artifactTypeBindings,
      mappedInputPorts,
      allMappedInputPorts,
      runsPerItem,
      outputsWidenedForAuthoring,
      effectiveOutputShapes: outputShapesMap(portSpec, mappedInputPorts),
      authoringOutputShapes: outputShapesMap(portSpec, allMappedInputPorts),
    });
  }

  /** The shapes at the two ends of `edge`, a sequence where a step repeats. */
  const edgeShapes = (
    edge: AuthoredGraphEdge,
    sourcePort: Port | null,
    targetPort: Port | null,
  ): { sourceShape: Port["shape"]; targetShape: Port["shape"] } => {
    const inputDrivers = mapDriversByInput.get(
      inputDriverKey(edge.to_node, edge.to_port),
    );
    const hasOtherMapDriver =
      inputDrivers !== undefined &&
      [...inputDrivers].some((driverId) => driverId !== `edge:${edge.id}`);
    return {
      sourceShape: sourcePort
        ? (nodes
            .get(edge.from_node)
            ?.authoringOutputShapes.get(sourcePort.name) ?? sourcePort.shape)
        : "one",
      targetShape: targetPort
        ? hasOtherMapDriver
          ? "many"
          : targetPort.shape
        : "one",
    };
  };

  // A callee can change a port's shape under a connection that still names it.
  // A mode that no longer fits, and that no repair explains, marks the call node
  // as broken, so the Graph still opens and the connection can be redrawn.
  for (const edge of document.edges) {
    if (edge.enabled === false) continue;
    const source = nodes.get(edge.from_node);
    const target = nodes.get(edge.to_node);
    if (!source?.spec || !target?.spec) continue;
    const calls = [
      { end: target, side: "Input", port: edge.to_port },
      { end: source, side: "Output", port: edge.from_port },
    ].filter(({ end }) => end.node.kind === "call");
    if (calls.length === 0) continue;
    const sourcePort = source.spec.outputs.find(
      (port) => port.name === edge.from_port,
    );
    const targetPort = findInputPort(target.spec, edge.to_port);
    if (!sourcePort || !targetPort) continue;
    const { sourceShape, targetShape } = edgeShapes(
      edge,
      sourcePort,
      targetPort,
    );
    const mode = edgeModeRepairs.get(edge.id) ?? edge.collection_mode;
    if (
      collectionModesForShapes(
        sourceShape,
        targetPort,
        targetShape,
        target.spec,
      ).includes(mode)
    )
      continue;
    for (const { end, side, port } of calls) {
      const issue = `${side} “${port}” changed on “${end.spec?.title}”. Connect it again.`;
      const issues =
        end.compatibility.status === "invalid" ? end.compatibility.issues : [];
      if (issues.includes(issue)) continue;
      nodes.set(end.nodeId, {
        ...end,
        compatibility: {
          status: "invalid",
          issues: [...issues, issue],
          ...compatibilityEndpoints(end.node, document.edges),
          persistedNode: structuredClone(end.node),
        },
      });
    }
  }

  const edges = new Map<string, ResolvedEdgeSemantics>();
  for (const edge of document.edges) {
    const collectionMode = edgeModeRepairs.get(edge.id) ?? edge.collection_mode;
    const sourceNode = nodes.get(edge.from_node);
    const targetNode = nodes.get(edge.to_node);
    const sourceSupported =
      sourceNode?.compatibility.status === "supported" &&
      sourceNode.spec !== null;
    const targetSupported =
      targetNode?.compatibility.status === "supported" &&
      targetNode.spec !== null;
    const sourcePort = sourceSupported
      ? (sourceNode.spec.outputs.find((port) => port.name === edge.from_port) ??
        null)
      : null;
    const targetPort = targetSupported
      ? (findInputPort(targetNode.spec, edge.to_port) ?? null)
      : null;

    const { sourceShape, targetShape } = edgeShapes(
      edge,
      sourcePort,
      targetPort,
    );

    const allowedCollectionModes =
      sourcePort && targetPort && targetNode?.spec
        ? collectionModesForShapes(
            sourceShape,
            targetPort,
            targetShape,
            targetNode.spec,
          )
        : [];

    edges.set(edge.id, {
      edgeId: edge.id,
      edge,
      collectionMode,
      sourcePort,
      targetPort,
      sourceShape,
      targetShape,
      allowedCollectionModes,
    });
  }

  const origins = new Map<string, ResolvedOriginSemantics>();
  for (const origin of document.origins) {
    const collectionMode =
      originModeRepairs.get(origin.id) ?? origin.collection_mode;
    const targetNode = nodes.get(origin.to_node);
    const targetSupported =
      targetNode?.compatibility.status === "supported" &&
      targetNode.spec !== null;
    const targetPort = targetSupported
      ? (findInputPort(targetNode.spec, origin.to_port) ?? null)
      : null;
    const valueShape: Port["shape"] =
      "item_refs" in origin.value ? "many" : "one";
    const allowedCollectionModes =
      targetPort && targetNode?.spec
        ? originCollectionModes(targetPort, valueShape, targetNode.spec)
        : [];
    origins.set(origin.id, {
      originId: origin.id,
      origin,
      collectionMode,
      targetPort,
      valueShape,
      allowedCollectionModes,
    });
  }

  return {
    nodes,
    edges,
    origins,
    edgeModeRepairs,
    originModeRepairs,
    mappedNodeIds,
    authoringMappedNodeIds,
  };
}

/**
 * Effective rendered shape of a node's output port, falling back to `port.shape`
 * when the node is not present in `semantics`.
 */
export function effectiveOutputPortShape(
  semantics: ResolvedGraphSemantics | null | undefined,
  nodeId: string,
  port: Port,
): Port["shape"] {
  return (
    semantics?.nodes.get(nodeId)?.effectiveOutputShapes.get(port.name) ??
    port.shape
  );
}
