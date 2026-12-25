import { tiffWindowIssue, type WindowSizes } from "./tiff-window-inputs";
import { inputPlugsForPort } from "../authoring/input-plugs";
import { isCollectionNode } from "../authoring/collection-spec";
import { validateConfig } from "../config-ui/config-schema";
import { boundConfigFields } from "../authoring/config-input-ports";
import { isProjectGraphCallSpec } from "../authoring/project-graphs";
import {
  isServiceProviderNode,
  portHasInstancePlugs,
  type WorkflowEdge,
  type WorkflowNode,
  workflowNodeIsSupported,
} from "../authoring/types";
import type { Port, RunTargetInput, CanvasOrigin } from "@/lib/api";

export type { WorkflowNode } from "../authoring/types";

/**
 * Which nodes a person is asking to become fresh. Every Run demands the same
 * thing — the named instances and the stale part of what they read — so the
 * scope only chooses the names; it never changes what is sent to the server.
 */
export type RunScope = "all" | "selected" | "selected-with-dependencies";

export interface ExecutionSubgraph {
  nodeIds: ReadonlySet<string>;
  nodes: readonly WorkflowNode[];
  edges: readonly WorkflowEdge[];
}

/** The words a person reads for one port: its title, or its name in words. */
function portWords(port: Port): string {
  const title = port.title?.trim();
  return title ? title : port.name.replaceAll("_", " ");
}

export interface MissingRequiredInput {
  nodeId: string;
  nodeTitle: string;
  portLabel: string;
  /** A slot in a multi-input port, counted from 1; null for the port itself. */
  slot: number | null;
}

export interface ExecutionValidationIssue {
  nodeId: string | null;
  message: string;
}

function originSatisfiesSlot(
  origin: CanvasOrigin,
  nodeId: string,
  portName: string,
  plugId: string | null,
): boolean {
  return (
    origin.to_node === nodeId &&
    origin.to_port === portName &&
    (origin.to_plug ?? null) === plugId
  );
}

/**
 * The settings of `nodeId` that an enabled edge or an origin fills
 * (`config.<field>`), which its typed config no longer has to satisfy.
 */
export function boundConfigFieldsFor(
  nodeId: string,
  edges: readonly WorkflowEdge[],
  origins: readonly CanvasOrigin[],
): ReadonlySet<string> {
  const ports: string[] = [];
  for (const edge of edges) {
    if (edge.target !== nodeId || edge.data?.enabled === false) continue;
    if (edge.targetPort) ports.push(edge.targetPort);
  }
  for (const origin of origins) {
    if (origin.to_node === nodeId) ports.push(origin.to_port);
  }
  return boundConfigFields(ports);
}

export function selectedNodeAndAncestorIds(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  explicitSelectedNodeIds?: ReadonlySet<string>,
): Set<string> {
  const knownNodeIds = new Set(nodes.map((node) => node.id));
  const executionNodeIds = explicitSelectedNodeIds
    ? new Set(
        nodes
          .filter((node) => explicitSelectedNodeIds.has(node.id))
          .map((node) => node.id),
      )
    : new Set(nodes.filter((node) => node.selected).map((node) => node.id));
  const pendingNodeIds = [...executionNodeIds];

  while (pendingNodeIds.length) {
    const targetNodeId = pendingNodeIds.shift();
    if (targetNodeId === undefined) continue;

    for (const edge of edges) {
      if (
        edge.data?.enabled === false ||
        edge.target !== targetNodeId ||
        !knownNodeIds.has(edge.source) ||
        executionNodeIds.has(edge.source)
      ) {
        continue;
      }
      executionNodeIds.add(edge.source);
      pendingNodeIds.push(edge.source);
    }
  }

  return executionNodeIds;
}

/**
 * The steps a Run of the whole canvas, or of one Graph on it, asks for.
 *
 * A Graph drawn only to be called leaves its inputs open, so its steps cannot
 * run where they stand. A Run of the canvas leaves those steps out, with every
 * step of the same Graph that reads them. A loose step with an open input stays
 * in, because there it is a mistake to report, and asking for one Graph asks for
 * all of it. The server decides the same way (`canvas_run_targets` in core).
 */
export function wholeRunSteps(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  origins: readonly CanvasOrigin[],
  graphId: string | null = null,
): readonly WorkflowNode[] {
  if (graphId !== null) return nodes.filter((node) => node.graphId === graphId);
  const activeEdges = edges.filter((edge) => edge.data?.enabled !== false);
  const fed = new Set([
    ...activeEdges.map((edge) =>
      JSON.stringify([edge.target, edge.targetPort]),
    ),
    ...origins.map((origin) =>
      JSON.stringify([origin.to_node, origin.to_port]),
    ),
  ]);
  const graphOf = new Map(nodes.map((node) => [node.id, node.graphId ?? null]));
  const pending = nodes
    .filter(
      (node) =>
        node.graphId &&
        !isProjectGraphCallSpec(node.data.spec) &&
        node.data.spec.inputs.some(
          (port) =>
            port.required && !fed.has(JSON.stringify([node.id, port.name])),
        ),
    )
    .map((node) => node.id);
  const waiting = new Set<string>();
  while (pending.length > 0) {
    const nodeId = pending.pop()!;
    if (waiting.has(nodeId)) continue;
    waiting.add(nodeId);
    for (const edge of activeEdges)
      if (
        edge.source === nodeId &&
        graphOf.get(edge.target) === graphOf.get(nodeId)
      )
        pending.push(edge.target);
  }
  return nodes.filter((node) => !waiting.has(node.id));
}

export function executionSubgraphFor(
  scope: RunScope,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  explicitSelectedNodeIds?: ReadonlySet<string>,
): ExecutionSubgraph {
  const activeEdges = edges.filter((edge) => edge.data?.enabled !== false);
  let nodeIds: Set<string>;

  if (scope === "all") {
    nodeIds = new Set(nodes.map((node) => node.id));
  } else if (scope === "selected-with-dependencies") {
    nodeIds = selectedNodeAndAncestorIds(
      nodes,
      activeEdges,
      explicitSelectedNodeIds,
    );
  } else {
    nodeIds = explicitSelectedNodeIds
      ? new Set(
          nodes
            .filter((node) => explicitSelectedNodeIds.has(node.id))
            .map((node) => node.id),
        )
      : new Set(nodes.filter((node) => node.selected).map((node) => node.id));
  }

  const executionNodes = nodes.filter((node) => nodeIds.has(node.id));
  let executionEdges: WorkflowEdge[];

  if (scope === "all") {
    executionEdges = activeEdges;
  } else if (scope === "selected-with-dependencies") {
    executionEdges = activeEdges.filter(
      (edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target),
    );
  } else {
    executionEdges = activeEdges.filter((edge) => nodeIds.has(edge.target));
  }

  return {
    nodeIds,
    nodes: executionNodes,
    edges: executionEdges,
  };
}

export function missingRequiredInputsFor(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  origins: readonly CanvasOrigin[] = [],
): MissingRequiredInput[] {
  return nodes.flatMap((node) =>
    node.data.spec.inputs.flatMap((port): MissingRequiredInput[] => {
      if (portHasInstancePlugs(port)) {
        if (!port.required) return [];
        const plugs = inputPlugsForPort(node.data.inputPlugs, port.name);
        if (!plugs.length) {
          return [
            {
              nodeId: node.id,
              nodeTitle: node.data.spec.title,
              portLabel: portWords(port),
              slot: null,
            },
          ];
        }
        const filled = plugs.map(
          (plug) =>
            edges.some(
              (edge) =>
                edge.data?.enabled !== false &&
                edge.target === node.id &&
                (edge.targetPlug ?? null) === plug.id,
            ) ||
            origins.some((origin) =>
              originSatisfiesSlot(origin, node.id, port.name, plug.id),
            ),
        );
        // A collection keeps a spare plug for its next member; empty plugs
        // are left out of the run, so it only needs one member to be ready.
        if (isCollectionNode(node)) {
          return filled.some(Boolean)
            ? []
            : [
                {
                  nodeId: node.id,
                  nodeTitle: node.data.spec.title,
                  portLabel: portWords(port),
                  slot: null,
                },
              ];
        }
        return plugs.flatMap((plug, index) =>
          filled[index]
            ? []
            : [
                {
                  nodeId: node.id,
                  nodeTitle: node.data.spec.title,
                  portLabel: portWords(port),
                  slot: index + 1,
                },
              ],
        );
      }
      if (!port.required) return [];
      return edges.some(
        (edge) =>
          edge.data?.enabled !== false &&
          edge.target === node.id &&
          edge.targetPort === port.name,
      ) ||
        origins.some((origin) =>
          originSatisfiesSlot(origin, node.id, port.name, null),
        )
        ? []
        : [
            {
              nodeId: node.id,
              nodeTitle: node.data.spec.title,
              portLabel: portWords(port),
              slot: null,
            },
          ];
    }),
  );
}

export function executionValidationIssue(
  scope: RunScope,
  executionNodes: readonly WorkflowNode[],
  executionEdges: readonly WorkflowEdge[],
  origins: readonly CanvasOrigin[] = [],
  allNodes: readonly WorkflowNode[] = executionNodes,
  sizes?: WindowSizes,
  allEdges: readonly WorkflowEdge[] = executionEdges,
): ExecutionValidationIssue | null {
  if (!executionNodes.length) {
    return {
      nodeId: null,
      message:
        scope !== "all"
          ? "Select a step to run."
          : "Add a step before running.",
    };
  }

  const incompatibleNode = executionNodes.find(
    (node) => !workflowNodeIsSupported(node.data),
  );
  if (incompatibleNode) {
    const compatibility = incompatibleNode.data.compatibility;
    const issue =
      compatibility.status === "supported"
        ? "The node is unavailable."
        : compatibility.issues.join(" ");
    return {
      nodeId: incompatibleNode.id,
      message: `Cannot run ${incompatibleNode.data.spec.title}: ${issue}`,
    };
  }

  if (executionNodes.every((node) => isServiceProviderNode(node.data.spec))) {
    return {
      nodeId: null,
      message:
        "Select a processing step to run. Providers run through the steps connected to them.",
    };
  }

  const byId = new Map(allNodes.map((n) => [n.id, n]));
  for (const node of executionNodes) {
    const crop = tiffWindowIssue(node, byId, allEdges, origins, sizes);
    if (crop) return { nodeId: node.id, message: crop };
    const issue = validateConfig(
      node.data.spec.config_schema,
      node.data.config,
      boundConfigFieldsFor(node.id, executionEdges, origins),
    )[0];
    if (!issue) continue;
    return {
      nodeId: node.id,
      message: `Cannot run ${node.data.spec.title}: ${issue.message}`,
    };
  }

  const executionNodeIds = new Set(executionNodes.map((node) => node.id));
  const incompatibleEdge = executionEdges.find(
    (edge) =>
      edge.data?.compatibilityIssues?.length &&
      executionNodeIds.has(edge.source) &&
      executionNodeIds.has(edge.target),
  );
  if (incompatibleEdge) {
    const targetTitle =
      executionNodes.find((node) => node.id === incompatibleEdge.target)?.data
        .spec.title ?? "a step";
    return {
      nodeId: incompatibleEdge.target,
      message: `A connection on ${targetTitle} cannot be run. ${incompatibleEdge.data?.compatibilityIssues?.join(" ")}`,
    };
  }

  const missingInputs = missingRequiredInputsFor(
    executionNodes,
    executionEdges,
    origins,
  );
  if (!missingInputs.length) return null;

  const [first] = missingInputs;
  if (!first) return null;
  const slot = first.slot === null ? "" : `item ${first.slot} of `;
  return {
    nodeId: first.nodeId,
    message: `${first.nodeTitle} needs ${slot}“${first.portLabel}” connected before it can run.`,
  };
}

/**
 * The demand a Run carries: the instances the person named, in canvas order.
 *
 * A Run never travels with a copy of the graph or with upstream values pinned
 * into the request. The server reads the live Project head, fingerprints these
 * instances and their upstream, and schedules only the part that is not fresh,
 * so naming the nodes is the whole ask and a selection reads whatever its
 * upstream already stored.
 */
export function runTargetsFor(
  execution: ExecutionSubgraph,
): readonly RunTargetInput[] {
  return execution.nodes
    .filter((node) => !isServiceProviderNode(node.data.spec))
    .map((node) => ({ node_id: node.id, call_path: [] }));
}
