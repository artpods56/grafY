import type { NodeRegistry } from "@/lib/api";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import { artifactCardConnectionValue } from "../artifacts/artifact-connections";
import type { ArtifactViewerCanvasState } from "../artifacts/artifact-viewer";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { WorkflowNode } from "../authoring/types";
import type {
  CellNodeRunState,
  CellViewerImages,
} from "../cell-canvas/cell-document-adapter";
import {
  planCellGraphCleanup,
  type CellCleanupPlan,
} from "../cell-canvas/cell-graph-cleanup";
import type { CellCleanupParams } from "../cell-canvas/cleanup/contract";
import type { RoomInstanceState } from "../collaboration/protocol";
import {
  buildAppendixSpec,
  cellNodeStatus,
  viewerImagesFor,
} from "./workbench-cell-canvas";

export {
  buildCleanupUndoPlan,
  mergeCleanupUndoSnapshots,
} from "../cell-canvas/cell-graph-cleanup";

export function planWorkbenchCanvasCleanup({
  workspaceId,
  document,
  artifactViewers,
  registry,
  nodes,
  nodeInstanceStates,
  collapsedAppendices,
  configSections,
  imageNaturalSizes,
  selectedCardIds,
  resizeCards,
  params,
}: {
  workspaceId?: string | null;
  document: AuthoredGraphDocument;
  artifactViewers: ArtifactViewerCanvasState;
  registry: NodeRegistry;
  nodes: readonly WorkflowNode[];
  nodeInstanceStates: Readonly<Record<string, RoomInstanceState>>;
  collapsedAppendices: ReadonlySet<string>;
  configSections?: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  imageNaturalSizes?: ReadonlyMap<string, { width: number; height: number }>;
  selectedCardIds?: ReadonlySet<string>;
  resizeCards?: boolean;
  params?: Partial<CellCleanupParams>;
}): CellCleanupPlan {
  const nodeRunState: Record<string, CellNodeRunState> = {};
  for (const node of nodes) {
    const instance = nodeInstanceStates[node.id];
    const status = cellNodeStatus(node, instance);
    nodeRunState[node.id] = {
      ...status,
      appendix: buildAppendixSpec({
        node,
        status: status.status,
        instance,
        registry,
        workspaceId,
      }),
    };
  }

  const viewerOutputValues = new Map<
    string,
    { artifactTypeId: string; schemaVersion: number; shape: "one" | "many" }
  >();
  const viewerImages = new Map<string, CellViewerImages>();
  for (const card of artifactViewers.nodes) {
    const value = artifactCardConnectionValue(
      card,
      artifactViewers.edges,
      nodes,
    );
    const refs = cardArtifactRefs(value);
    if (!value || refs.length === 0) continue;
    viewerOutputValues.set(card.id, {
      artifactTypeId: value.artifact_type,
      schemaVersion: value.schema_version,
      shape: "item_refs" in value ? "many" : "one",
    });
    if (workspaceId) {
      viewerImages.set(
        card.id,
        viewerImagesFor(refs, workspaceId, registry, imageNaturalSizes),
      );
    }
  }

  return planCellGraphCleanup(document, artifactViewers, registry, {
    selectedCardIds,
    resizeCards,
    params,
    nodeRunState,
    collapsedAppendices,
    configSections,
    viewerImages,
    viewerOutputValues,
  });
}
