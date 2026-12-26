import type { CanvasCard, NodeSpec } from "@/lib/api";

import { originBelongsToCard } from "../../artifacts/artifact-card";
import type { ArtifactCardNode } from "../../artifacts/card-presentation";
import type {
  AuthoredGraphDocument,
  AuthoredGraphOrigin,
  GraphCommand,
} from "../../authoring/graph-document";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import type { SchemaBuilderConversion } from "../../authoring/schema-builder-conversion";
import { createWorkflowNodeData } from "../../authoring/types";
import { sameValue } from "../commands/delete-undo";

export function schemaCardOrigins(
  document: AuthoredGraphDocument,
  card: ArtifactCardNode,
): AuthoredGraphOrigin[] {
  return document.origins.filter((origin) =>
    originBelongsToCard(origin, card.id, card.data.artifactRef),
  );
}

export function prepareSchemaBuilderCommands({
  nodeId,
  spec,
  card,
  plan,
  origins,
  idFor,
}: {
  nodeId: string;
  spec: NodeSpec;
  card: CanvasCard;
  plan: SchemaBuilderConversion;
  origins: readonly AuthoredGraphOrigin[];
  idFor: () => string;
}) {
  const builder = createWorkflowNodeData(spec);
  builder.config = { ...builder.config, ...plan.config };
  builder.inputPlugs = [];
  const commands: GraphCommand[] = [
    addNodeCommand(nodeId, builder, card.position, card.graph_id ?? null),
  ];
  if (origins.length)
    commands.push({
      kind: "remove_origins",
      origin_ids: origins.map(({ id }) => id),
    });

  for (const origin of origins) {
    commands.push({
      kind: "add_edge",
      edge: {
        id: `edge-${idFor()}`,
        from_node: nodeId,
        from_port: "json_schema",
        to_node: origin.to_node,
        to_port: origin.to_port,
        to_plug: origin.to_plug ?? null,
        collection_mode: origin.collection_mode,
        conversion_path: origin.conversion_path,
        enabled: true,
      },
    });
  }

  commands.push({ kind: "remove_cards", card_ids: [card.id] });

  // The card comes back first: an origin only keeps an owner the canvas has.
  const undo: GraphCommand[] = [
    { kind: "add_card", card },
    { kind: "remove_nodes", node_ids: [nodeId] },
    ...origins.map((origin): GraphCommand => ({ kind: "add_origin", origin })),
  ];
  return { commands, undo };
}

/** The part of the authored graph that removing this builder would erase. */
export function schemaBuilderState(
  document: AuthoredGraphDocument,
  nodeId: string,
) {
  const builder = document.nodes.find((node) => node.id === nodeId);
  if (!builder) return null;
  return {
    builder,
    edges: document.edges.filter(
      (edge) => edge.from_node === nodeId || edge.to_node === nodeId,
    ),
    origins: document.origins.filter((origin) => origin.to_node === nodeId),
  };
}

export function canUndoSchemaBuilderConversion(
  document: AuthoredGraphDocument,
  converted: NonNullable<ReturnType<typeof schemaBuilderState>>,
  origins: readonly AuthoredGraphOrigin[],
): boolean {
  const nodeId = converted.builder.id;
  if (!sameValue(schemaBuilderState(document, nodeId), converted)) return false;
  return origins.every((origin) => {
    const target = document.nodes.find((node) => node.id === origin.to_node);
    if (
      !target ||
      (origin.to_plug &&
        !target.input_plugs.some(
          (plug) => plug.id === origin.to_plug && plug.port === origin.to_port,
        ))
    ) {
      return false;
    }
    const occupiesInput = (
      binding: Pick<AuthoredGraphOrigin, "to_node" | "to_port" | "to_plug">,
    ) =>
      binding.to_node === origin.to_node &&
      binding.to_port === origin.to_port &&
      (binding.to_plug ?? null) === (origin.to_plug ?? null);
    return (
      !document.origins.some(
        (binding) => binding.id === origin.id || occupiesInput(binding),
      ) &&
      !document.edges.some(
        (edge) =>
          edge.from_node !== nodeId && edge.enabled && occupiesInput(edge),
      )
    );
  });
}
