import type { ArtifactRef, NodeSpec } from "@/lib/api/contract";
import { boundConfigFieldsInDocument } from "./config-input-ports";
import type { AuthoredGraphDocument, GraphCommand } from "./graph-document";
import { addEdgeCommand, addNodeCommand } from "./graph-document-adapter";
import type { WorkflowNodeData, XYPosition } from "./types";
import type { TiffWindow } from "../artifacts/tiff-window";

export type ScanSource =
  | { kind: "output"; nodeId: string; port: string }
  | { kind: "artifact"; ref: ArtifactRef; cardId?: string };
export function isSelectArea(spec: NodeSpec) {
  return (
    spec.operator_id === "image.select_tiff_window" &&
    spec.operator_version === 1
  );
}
export function hasBoundAreaField(
  nodeId: string,
  document: AuthoredGraphDocument,
) {
  const bound = boundConfigFieldsInDocument(nodeId, document);
  return ["scope", "page", "col", "row", "width", "height"].some((field) =>
    bound.has(field),
  );
}

export function tiffWindowCommands(
  input: (
    | {
        kind: "create";
        source: ScanSource;
        data: WorkflowNodeData;
        position: XYPosition;
        /** The Graph the step joins, or null for the open canvas. */
        graphId: string | null;
        linkId: string;
      }
    | { kind: "edit"; data: WorkflowNodeData }
  ) & { nodeId: string; window: TiffWindow; whole: boolean; canEdit: boolean },
): GraphCommand[] {
  const { nodeId, data, window, whole } = input;
  if (
    !input.canEdit ||
    !isSelectArea(data.spec) ||
    data.compatibility.status !== "supported"
  )
    return [];
  const config = {
    ...window,
    scope: whole ? "Whole TIFF page" : "Selected area",
  };
  if (input.kind === "edit")
    return Object.entries(config).flatMap(([field, value]) =>
      data.config[field] === value
        ? []
        : [
            {
              kind: "update_node_configuration",
              node_id: nodeId,
              field,
              value,
            },
          ],
    );
  const { source, position, graphId, linkId } = input;
  const add = addNodeCommand(
    nodeId,
    { ...data, config: { ...data.config, ...config } },
    position,
    graphId,
  );
  if (source.kind === "output")
    return [
      add,
      addEdgeCommand(
        {
          source: source.nodeId,
          sourcePort: source.port,
          target: nodeId,
          targetPort: "tiff",
          targetPlug: null,
        },
        { enabled: true, collectionMode: "direct" },
        linkId,
      ),
    ];
  return [
    add,
    {
      kind: "add_origin",
      origin: {
        id: linkId,
        to_node: nodeId,
        to_port: "tiff",
        role: "constant",
        value: source.ref,
        collection_mode: "direct",
        conversion_path: [],
        ...(source.cardId ? { source_card_ids: [source.cardId] } : {}),
      },
    },
  ];
}
