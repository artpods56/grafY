import type { NodeRegistry } from "@/lib/api";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import { artifactCardConnectionValue } from "../artifacts/artifact-connections";
import type { ArtifactCardCanvasState } from "../artifacts/card-presentation";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { WorkflowNode } from "../authoring/types";
import type {
  CellNodeRunState,
  CellCardImages,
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
  cardImagesFor,
} from "./workbench-cell-canvas";

export {
  buildCleanupUndoPlan,
  mergeCleanupUndoSnapshots,
} from "../cell-canvas/cell-graph-cleanup";

export function planWorkbenchCanvasCleanup({
  workspaceId,
  document,
  cardLayer,
  registry,
  nodes,
  nodeInstanceStates,
  collapsedAppendices,
  configSections,
  imageNaturalSizes,
  scopeGraphIds,
  selectedCardIds,
  resizeCards,
  params,
}: {
  workspaceId?: string | null;
  document: AuthoredGraphDocument;
  cardLayer: ArtifactCardCanvasState;
  registry: NodeRegistry;
  nodes: readonly WorkflowNode[];
  nodeInstanceStates: Readonly<Record<string, RoomInstanceState>>;
  collapsedAppendices: ReadonlySet<string>;
  configSections?: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  imageNaturalSizes?: ReadonlyMap<string, { width: number; height: number }>;
  /** Graphs to arrange inside; every other card keeps its place. */
  scopeGraphIds?: ReadonlySet<string>;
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

  const cardOutputValues = new Map<
    string,
    { artifactTypeId: string; schemaVersion: number; shape: "one" | "many" }
  >();
  const cardImages = new Map<string, CellCardImages>();
  for (const card of cardLayer.nodes) {
    const value = artifactCardConnectionValue(card, cardLayer.edges, nodes);
    const refs = cardArtifactRefs(value);
    if (!value || refs.length === 0) continue;
    cardOutputValues.set(card.id, {
      artifactTypeId: value.artifact_type,
      schemaVersion: value.schema_version,
      shape: "item_refs" in value ? "many" : "one",
    });
    if (workspaceId) {
      cardImages.set(
        card.id,
        cardImagesFor(refs, workspaceId, registry, imageNaturalSizes),
      );
    }
  }

  return planCellGraphCleanup(document, registry, {
    scopeGraphIds,
    selectedCardIds,
    resizeCards,
    params,
    nodeRunState,
    collapsedAppendices,
    configSections,
    cardImages,
    cardOutputValues,
  });
}
