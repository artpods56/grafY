import type { ArtifactRef, NodeSpec } from "@/lib/api";

import { originBelongsToCard } from "../../artifacts/artifact-card";
import {
  ARTIFACT_VIEWER_NODE_TYPE,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type {
  AuthoredGraphDocument,
  AuthoredGraphOrigin,
  GraphCommand,
} from "../../authoring/graph-document";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import { reconcileSchemaFieldInputPlugs } from "../../authoring/input-plugs";
import { SCHEMA_BUILDER_INPUT_PORT } from "../../authoring/schema-builder";
import type { SchemaBuilderConversion } from "../../authoring/schema-builder-conversion";
import { createWorkflowNodeData } from "../../authoring/types";
import { CELL_SIZE } from "../../cell-canvas/cell-model";
import { artifactCardFootprint } from "../workbench-artifact-cards";

export function schemaCardOrigins(
  document: AuthoredGraphDocument,
  card: ArtifactViewerNode,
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
  children,
  idFor,
}: {
  nodeId: string;
  spec: NodeSpec;
  card: ArtifactViewerNode;
  plan: SchemaBuilderConversion;
  origins: readonly AuthoredGraphOrigin[];
  children: readonly {
    fieldId: string;
    fieldName: string;
    artifact: ArtifactRef;
  }[];
  idFor: () => string;
}) {
  const builder = createWorkflowNodeData(spec);
  builder.config = { ...builder.config, ...plan.config };
  builder.inputPlugs = reconcileSchemaFieldInputPlugs(
    builder.inputPlugs,
    plan.config.fields,
  );
  const commands: GraphCommand[] = [
    addNodeCommand(nodeId, builder, card.position),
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

  let y = card.position.y;
  const cards = children.map(
    ({ fieldId, fieldName, artifact }): ArtifactViewerNode => {
      const id = `artifact-viewer-${idFor()}`;
      const data = {
        artifactRef: artifact,
        layout: null,
        mode: null,
        title: Array.from(fieldName).slice(0, 160).join(""),
      };
      const { width, height } = artifactCardFootprint({ data });
      const child: ArtifactViewerNode = {
        id,
        type: ARTIFACT_VIEWER_NODE_TYPE,
        position: { x: card.position.x - width - 2 * CELL_SIZE, y },
        selected: false,
        data,
      };
      y += height + CELL_SIZE;
      commands.push({
        kind: "add_origin",
        origin: {
          id: `origin-${idFor()}`,
          to_node: nodeId,
          to_port: SCHEMA_BUILDER_INPUT_PORT,
          to_plug: fieldId,
          value: artifact,
          source_card_ids: [id],
          collection_mode: "direct",
          conversion_path: [],
        },
      });
      return child;
    },
  );

  const undo: GraphCommand[] = [
    { kind: "remove_nodes", node_ids: [nodeId] },
    ...origins.map((origin): GraphCommand => ({ kind: "add_origin", origin })),
  ];
  return { commands, cards, undo };
}

export function canUndoSchemaBuilderConversion(
  document: AuthoredGraphDocument,
  nodeId: string,
  origins: readonly AuthoredGraphOrigin[],
): boolean {
  if (!document.nodes.some((node) => node.id === nodeId)) return false;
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
