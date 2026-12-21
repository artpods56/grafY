import { isSelectArea } from "../../authoring/tiff-window-commands";
import type { NodeSpec } from "@/lib/api/contract";
import type { ArtifactTypeSpec } from "@/lib/api";

import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "../../authoring/project-graphs";
import {
  isServiceProviderNode,
  resolvedPortArtifactType,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { topologicalOrder } from "../panels/steps/steps-model";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "../stage/stage-sources";
import {
  reviewableOutputs,
  type ReviewableOutput,
  type ReviewableStep,
} from "./reviewable";

/** The open Graph's steps with their artifact outputs, in Steps order. */
export function reviewableSteps(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
): ReviewableStep[] {
  const steps = nodes.filter((node) => {
    const spec = node.data.spec;
    return (
      !isServiceProviderNode(spec) &&
      spec.operator_id !== GRAPH_INPUT_OPERATOR_ID &&
      spec.operator_id !== GRAPH_OUTPUT_OPERATOR_ID
    );
  });
  const ordered = topologicalOrder(
    steps.map((node) => ({
      id: node.id,
      title: node.data.spec.title,
      operatorId: node.data.spec.operator_id,
      kind: "step" as const,
      position: node.position,
    })),
    edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      enabled: edge.data?.enabled !== false,
    })),
  );
  const byId = new Map(steps.map((node) => [node.id, node]));
  return ordered.flatMap((row) => {
    const node = byId.get(row.id);
    if (!node) return [];
    return [
      {
        id: node.id,
        title: node.data.spec.title,
        outputs: node.data.spec.outputs
          .filter((port) => port.kind !== "service")
          .map((port) => ({
            name: port.name,
            title: port.title ?? port.name,
            type: resolvedPortArtifactType(
              port,
              node.data.artifactTypeBindings,
            ),
          })),
      },
    ];
  });
}

/**
 * The Graph's reviewable outputs (§8.1), for the picker, the switch and the
 * clicks.
 *
 * A decision queue is left out. Its `resolved` port is the same table with the
 * answers applied and its `decisions` port is the audit trail, so Review over
 * either is a second reading of records the queue already walks one at a time,
 * with its own header, filters, and Save. The step stays in `reviewableSteps`
 * — the Runs panel's "What changed" reports a queue that ran.
 */
export function graphReviewableOutputs(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  artifactTypes: readonly ArtifactTypeSpec[],
): ReviewableOutput[] {
  const queueIds = new Set(
    nodes
      .filter(
        (node) =>
          node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      )
      .map((node) => node.id),
  );
  const steps = reviewableSteps(nodes, edges).filter(
    (step) => !queueIds.has(step.id),
  );
  const specs = new Map(nodes.map((node) => [node.id, node.data.spec]));
  return reviewableOutputs(steps, artifactTypes).filter(({ nodeId, port }) => {
    const spec = specs.get(nodeId);
    return !spec || !isAreaOutput(spec, port);
  });
}

/** A chosen area is edited on its scan. */
export function isAreaOutput(spec: NodeSpec, port: string) {
  if (port === "window") return isSelectArea(spec);
  return (
    spec.operator_id === "ocr.split_tiff_windows" && spec.operator_version === 2
  );
}
