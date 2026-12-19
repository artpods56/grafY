import type { SavedGraphDocument } from "@/lib/api";

import {
  annotationsFromPresentation,
  serializeAnnotations,
  type AnnotationNode,
} from "../authoring/annotations";
import {
  hydrateNodeLayout,
  serializeNodeLayout,
  type WorkflowNodeLayout,
} from "../authoring/node-layout";
import type {
  WorkflowEdgeProjection,
  WorkflowEdgeRouteOffset,
  WorkflowEdgeRouteOption,
  WorkflowNode,
  XYPosition,
} from "../authoring/types";
import {
  ARTIFACT_CARD_LAYOUT_BOUNDS,
  type ArtifactCardValue,
} from "./artifact-card";
import type { ArtifactViewerBinding } from "./artifact-interactions";
import { pruneSavedViews, type SavedPresentationView } from "./saved-views";

export { pruneSavedViews, type SavedPresentationView } from "./saved-views";

export type GraphPresentation = NonNullable<SavedGraphDocument["presentation"]>;

export const ARTIFACT_VIEWER_NODE_TYPE = "grafyArtifactViewerNode";
export const ARTIFACT_VIEWER_EDGE_TYPE = "grafyArtifactViewerEdge";
export const ARTIFACT_VIEWER_INPUT_HANDLE = "artifact-viewer-input";

export interface ArtifactViewerNodeData {
  layout: WorkflowNodeLayout | null;
  mode: string | null;
  /** Optional user-friendly card title; falls back to the artifact type label. */
  title?: string | null;
  /** A node-less card: the artifacts it presents, in the order it passes them. */
  artifactRef?: ArtifactCardValue | null;
}

export interface ArtifactViewerNode {
  id: string;
  type?: typeof ARTIFACT_VIEWER_NODE_TYPE;
  position: XYPosition;
  selected?: boolean;
  data: ArtifactViewerNodeData;
}

export interface ArtifactViewerEdgeUpdate {
  projection?: WorkflowEdgeProjection | null;
}

export interface ArtifactViewerEdgeData {
  sourcePortName: string;
  projection?: WorkflowEdgeProjection;
  projectionTitle?: string;
  routeOffset?: WorkflowEdgeRouteOffset;
  routeOptions?: readonly WorkflowEdgeRouteOption[];
}

export interface ArtifactViewerEdge {
  id: string;
  type?: typeof ARTIFACT_VIEWER_EDGE_TYPE;
  source: string;
  target: string;
  targetHandle?: string | null;
  selected?: boolean;
  data?: ArtifactViewerEdgeData;
}

export type CanvasWorkflowNode = WorkflowNode;

/**
 * The artifact cards on the canvas. Whose cards they are is not recorded here: the
 * workbench replaces this state whole whenever the active graph changes, so a graph id
 * kept alongside the cards would be a second copy of a fact the transition already owns.
 */
export interface ArtifactViewerCanvasState {
  nodes: ArtifactViewerNode[];
  edges: ArtifactViewerEdge[];
  bindings: ArtifactViewerBinding[];
  annotations: AnnotationNode[];
  /**
   * Saved Stage views. They ride along with the cards so every card edit, which
   * replaces the whole presentation, sends them back instead of wiping them.
   */
  views: readonly SavedPresentationView[];
}

export function emptyGraphPresentation(): GraphPresentation {
  return { viewers: [], links: [], bindings: [], annotations: [], views: [] };
}

export function presentationFromArtifactViewers(
  state: Pick<
    ArtifactViewerCanvasState,
    "nodes" | "edges" | "bindings" | "annotations" | "views"
  >,
): GraphPresentation {
  const cardIds = new Set(state.nodes.map((node) => node.id));
  return {
    viewers: state.nodes.map((node) => ({
      id: node.id,
      position: { x: node.position.x, y: node.position.y },
      layout: serializeNodeLayout(
        node.data.layout,
        ARTIFACT_CARD_LAYOUT_BOUNDS,
      ),
      mode: node.data.mode,
      ...(node.data.title?.trim() ? { title: node.data.title.trim() } : {}),
      artifact_ref: node.data.artifactRef,
    })),
    links: state.edges.map((edge) => ({
      id: edge.id,
      source_node_id: edge.source,
      source_port_name: edge.data?.sourcePortName ?? "",
      target_viewer_id: edge.target,
      projection: edge.data?.projection
        ? { path: [...edge.data.projection.path] }
        : null,
      route_offset: edge.data?.routeOffset
        ? { x: edge.data.routeOffset.x, y: edge.data.routeOffset.y }
        : null,
    })),
    bindings: state.bindings.map((binding) => ({
      id: binding.id,
      source_viewer_id: binding.sourceViewerId,
      target_viewer_id: binding.targetViewerId,
      mappings: binding.mappings.flatMap((mapping) => {
        const sourceField = mapping.sourceField.trim();
        const targetField = mapping.targetField.trim();
        if (!sourceField || !targetField) return [];
        return [{ source_field: sourceField, target_field: targetField }];
      }),
      effects: [...binding.effects],
      empty_selection: binding.emptySelection,
    })),
    annotations: serializeAnnotations(state.annotations),
    views: [
      ...pruneSavedViews(
        state.views,
        { card: (id) => !cardIds.has(id) },
        state,
      ),
    ],
  };
}

export function artifactViewersFromPresentation(
  presentation: GraphPresentation | null | undefined,
): ArtifactViewerCanvasState {
  const viewers = presentation?.viewers ?? [];
  const nodes: ArtifactViewerNode[] = [];
  const nodeIds = new Set<string>();
  for (const viewer of viewers) {
    if (!viewer.id || nodeIds.has(viewer.id)) continue;
    const x = viewer.position?.x;
    const y = viewer.position?.y;
    if (
      typeof x !== "number" ||
      !Number.isFinite(x) ||
      typeof y !== "number" ||
      !Number.isFinite(y)
    ) {
      continue;
    }
    nodeIds.add(viewer.id);
    nodes.push({
      id: viewer.id,
      type: ARTIFACT_VIEWER_NODE_TYPE,
      position: { x, y },
      data: {
        layout: hydrateNodeLayout(
          viewer.layout ?? null,
          ARTIFACT_CARD_LAYOUT_BOUNDS,
        ),
        mode: viewer.mode ?? null,
        title: viewer.title ?? null,
        artifactRef: viewer.artifact_ref,
      },
    });
  }

  const edges: ArtifactViewerEdge[] = [];
  const edgeIds = new Set<string>();
  const connectedViewerIds = new Set<string>();
  for (const link of presentation?.links ?? []) {
    if (
      !link.id ||
      edgeIds.has(link.id) ||
      !link.source_node_id ||
      !link.source_port_name ||
      !nodeIds.has(link.target_viewer_id) ||
      connectedViewerIds.has(link.target_viewer_id)
    ) {
      continue;
    }
    edgeIds.add(link.id);
    connectedViewerIds.add(link.target_viewer_id);
    const projectionPath = link.projection?.path;
    const routeOffset = link.route_offset;
    edges.push({
      id: link.id,
      type: ARTIFACT_VIEWER_EDGE_TYPE,
      source: link.source_node_id,
      target: link.target_viewer_id,
      targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
      data: {
        sourcePortName: link.source_port_name,
        ...(projectionPath?.length
          ? { projection: { path: [...projectionPath] } }
          : {}),
        ...(routeOffset &&
        typeof routeOffset.x === "number" &&
        typeof routeOffset.y === "number"
          ? { routeOffset: { x: routeOffset.x, y: routeOffset.y } }
          : {}),
      },
    });
  }

  const bindings: ArtifactViewerBinding[] = [];
  const bindingIds = new Set<string>();
  for (const binding of presentation?.bindings ?? []) {
    if (
      !binding.id ||
      bindingIds.has(binding.id) ||
      !nodeIds.has(binding.source_viewer_id) ||
      !nodeIds.has(binding.target_viewer_id) ||
      binding.source_viewer_id === binding.target_viewer_id
    ) {
      continue;
    }
    const mappings = (binding.mappings ?? []).flatMap((mapping) =>
      mapping.source_field && mapping.target_field
        ? [
            {
              sourceField: mapping.source_field,
              targetField: mapping.target_field,
            },
          ]
        : [],
    );
    const effects = [...new Set(binding.effects ?? [])].filter(
      (effect): effect is ArtifactViewerBinding["effects"][number] =>
        effect === "filter" || effect === "highlight" || effect === "focus",
    );
    if (effects.length === 0) continue;
    bindingIds.add(binding.id);
    bindings.push({
      id: binding.id,
      sourceViewerId: binding.source_viewer_id,
      targetViewerId: binding.target_viewer_id,
      mappings,
      effects,
      emptySelection: binding.empty_selection ?? "show_all",
    });
  }

  const annotations = annotationsFromPresentation(presentation);

  // A view whose card pane names a card this presentation dropped would be
  // refused on the next save, so it is pruned the way the room prunes it.
  const views = pruneSavedViews(
    presentation?.views ?? [],
    {
      card: (id) => !nodeIds.has(id),
    },
    { nodes, edges },
  );

  return { nodes, edges, bindings, annotations, views };
}

/** The canvas furniture of one Graph. Presentation lives per Graph. */
export function presentationFromGraphDocument(
  document: SavedGraphDocument,
): GraphPresentation {
  const presentation = document.presentation;
  if (!presentation) return emptyGraphPresentation();
  return {
    viewers: [...presentation.viewers],
    links: [...presentation.links],
    bindings: [...presentation.bindings],
    annotations: [...presentation.annotations],
    views: [...presentation.views],
  };
}
