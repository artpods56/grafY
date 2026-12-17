import { createUuid } from "../../authoring/uuid";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { addEdgeCommand } from "../../authoring/graph-document-adapter";
import type { ContextualRouteChoice } from "../../authoring/node-catalog";
import type { NodeSpec } from "@/lib/api";

/**
 * Adding Make table under an Extracted data output also connects the Answer
 * format the extraction itself reads, in the same command — a format the
 * picker can offer lists from the moment the card lands. The copy is an
 * ordinary edge or origin of its own, so both wires stay free to rewire.
 */

/** The operator that pairs its `data` drop with the format beside it. */
const MAKE_TABLE_OPERATOR_ID = "table.from_structured";
const EXTRACT_STRUCTURED_OPERATOR_ID = "extract.structured";

/** The output the extraction hands over, and the port the format rides in on. */
const DATA_PORT_NAME = "data";
const FORMAT_PORT_NAME = "json_schema";

export function siblingAnswerFormatCommands({
  operatorId,
  spec,
  choice,
  upstream,
  sourceNodeId,
  sourceOperatorId,
  sourcePortName,
  newNodeId,
  document,
}: {
  readonly operatorId: string;
  readonly spec: Pick<NodeSpec, "inputs">;
  readonly choice: Pick<ContextualRouteChoice, "candidatePort">;
  readonly upstream: boolean;
  readonly sourceNodeId: string;
  readonly sourceOperatorId?: string;
  readonly sourcePortName?: string;
  readonly newNodeId: string;
  readonly document: AuthoredGraphDocument;
}): GraphCommand[] {
  // Only Make table, only downstream from Extract structured data's `data`
  // output into Make table's `data` input: a format is copied nowhere else.
  if (upstream) return [];
  if (operatorId !== MAKE_TABLE_OPERATOR_ID) return [];
  if (choice.candidatePort.name !== DATA_PORT_NAME) return [];
  if (sourcePortName !== DATA_PORT_NAME) return [];
  const resolvedSourceOperatorId =
    sourceOperatorId ??
    document.nodes.find((node) => node.id === sourceNodeId)?.operator_id;
  if (resolvedSourceOperatorId !== EXTRACT_STRUCTURED_OPERATOR_ID) return [];
  if (!spec.inputs.some((port) => port.name === FORMAT_PORT_NAME)) return [];

  const edge = document.edges.find(
    (candidate) =>
      candidate.to_node === sourceNodeId &&
      candidate.to_port === FORMAT_PORT_NAME &&
      candidate.enabled !== false,
  );
  if (edge) {
    return [
      addEdgeCommand(
        {
          source: edge.from_node,
          sourcePort: edge.from_port,
          target: newNodeId,
          targetPort: FORMAT_PORT_NAME,
          targetPlug: null,
        },
        {
          enabled: true,
          collectionMode: edge.collection_mode,
          projection: edge.projection
            ? { path: [...edge.projection.path] }
            : undefined,
          conversionPath: edge.conversion_path.map((conversion) => ({
            id: conversion.id,
            version: conversion.version,
          })),
        },
        `edge-${createUuid()}`,
      ),
    ];
  }

  const origin = document.origins.find(
    (candidate) =>
      candidate.to_node === sourceNodeId &&
      candidate.to_port === FORMAT_PORT_NAME,
  );
  if (origin) {
    return [
      {
        kind: "add_origin",
        origin: {
          ...origin,
          id: `origin-${createUuid()}`,
          to_node: newNodeId,
          to_port: FORMAT_PORT_NAME,
          to_plug: null,
        },
      },
    ];
  }
  // The extraction has no format yet: nothing to copy, `data` connects alone.
  return [];
}
