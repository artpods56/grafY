import { singleInputRef } from "./single-input-ref";
import type { ArtifactViewerEdge } from "../artifacts/artifact-viewer";
import type { ArtifactOriginEdge } from "../artifacts/artifact-origin-edge";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import {
  workflowNodeIsSupported,
  type WorkflowNode,
  type WorkflowNodeConfig,
} from "../authoring/types";
import { readTiffWindow, type TiffWindow } from "../artifacts/tiff-window";
import type { TiffWindowSelection } from "../artifacts/TiffWindowSelector";

type ConfigPatch = (nodeId: string, patch: WorkflowNodeConfig) => void;

function legacyOperator(node?: WorkflowNode) {
  const spec = node?.data.spec;
  return (
    spec?.operator_version === 1 &&
    (spec.operator_id === "ocr.detect_tiff_text" ||
      spec.operator_id === "ocr.split_tiff_windows")
  );
}

export function legacyTiffSelectionFor(
  node: WorkflowNode,
  onOperatorConfigChange: ConfigPatch,
): TiffWindowSelection | null {
  if (!legacyOperator(node) || !workflowNodeIsSupported(node.data)) return null;
  const window = readTiffWindow(node.data.config);
  if (!window) return null;
  const { scope, strategy } = node.data.config;
  return {
    window,
    ...(scope === "Whole TIFF page" ? { wholePage: true } : {}),
    ...(strategy === "Single crop" ? { singleCrop: true } : {}),
    onChange: (next: TiffWindow) => {
      onOperatorConfigChange(node.id, {
        page: next.page,
        col: next.col,
        row: next.row,
        width: next.width,
        height: next.height,
      });
    },
  };
}

/** The one node whose `tiff` input this card feeds, or null when it is not exactly one. */
export function legacySingleTiffConsumer(
  cardId: string,
  edges: readonly ArtifactOriginEdge[],
  nodesById: ReadonlyMap<string, WorkflowNode>,
): string | null {
  const targets = new Set<string>();
  for (const edge of edges) {
    if (edge.source !== cardId || edge.targetPort !== "tiff") continue;
    if (legacyOperator(nodesById.get(edge.target))) targets.add(edge.target);
  }
  if (targets.size !== 1) return null;
  return [...targets][0] ?? null;
}

export function legacyLinkedTiffWindow(
  cardId: string,
  edges: readonly ArtifactViewerEdge[],
  nodesById: ReadonlyMap<string, WorkflowNode>,
  document: AuthoredGraphDocument,
  onOperatorConfigChange: ConfigPatch,
):
  | {
      artifactId: string;
      artifactType?: string;
      schemaVersion?: number;
      selection: TiffWindowSelection;
    }
  | undefined {
  const producers = new Set(
    edges.filter((edge) => edge.target === cardId).map((edge) => edge.source),
  );
  if (producers.size !== 1) return undefined;
  const producerId = [...producers][0];
  if (!producerId) return undefined;
  const producer = nodesById.get(producerId);
  if (!producer) return undefined;
  const selection = legacyTiffSelectionFor(producer, onOperatorConfigChange);
  if (!selection) return undefined;
  const lead = singleInputRef("tiff", producerId, nodesById, document, "fresh");
  if (
    !lead ||
    lead.schema_version !== 1 ||
    !["file.tiff", "image.virtual_raster"].includes(lead.artifact_type)
  )
    return undefined;
  return {
    artifactId: lead.artifact_id,
    artifactType: lead.artifact_type,
    schemaVersion: lead.schema_version,
    selection,
  };
}
