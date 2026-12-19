import { createUuid } from "../authoring/uuid";
import type {
  AnnotationColor,
  AnnotationLayout,
} from "../authoring/annotations";
import type { ArtifactCardValue } from "./artifact-card";
import type {
  ArtifactViewerCanvasState,
  ArtifactViewerEdgeUpdate,
} from "./artifact-viewer";
import { pruneSavedViews } from "./saved-views";
import type { WorkflowEdgeRouteOffset } from "../authoring/types";

/**
 * The presentation-only edits a person makes to artifact cards and sticky notes on the
 * canvas. Each one takes the current presentation and returns the next one: no fetching,
 * no room traffic, no React. Workbench.tsx owns when they run and where they are sent.
 */

export function withViewerLayout(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  layout: ArtifactViewerCanvasState["nodes"][number]["data"]["layout"],
): ArtifactViewerCanvasState {
  return {
    ...state,
    nodes: state.nodes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, layout } } : node,
    ),
  };
}

export function withViewerMode(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  mode: string,
): ArtifactViewerCanvasState {
  return {
    ...state,
    nodes: state.nodes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, mode } } : node,
    ),
  };
}

export function withViewerTitle(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  title: string | null,
): ArtifactViewerCanvasState {
  const normalized = title?.trim() || null;
  return {
    ...state,
    nodes: state.nodes.map((node) =>
      node.id === nodeId
        ? { ...node, data: { ...node.data, title: normalized } }
        : node,
    ),
  };
}

/** Freeze the shown output onto one card. */
export interface ViewerArtifactRefUpdate {
  readonly nodeId: string;
  readonly artifactRef: ArtifactCardValue | null | undefined;
}

/**
 * Writes the output a linked card shows onto the card itself, which is how an
 * unlink keeps the picture while dropping the live link. Nothing is saved to
 * the Workspace Library: the card carries the reference, and a card that keeps
 * its link resolves its producer instead. Title, position, layout, mode and
 * every other field of the card are left exactly as they were.
 */
export function withViewerArtifactRef(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  artifactRef: ArtifactCardValue | null | undefined,
): ArtifactViewerCanvasState {
  return withViewerArtifactRefs(state, [{ nodeId, artifactRef }]);
}

/** {@link withViewerArtifactRef} for several cards in one commit. */
export function withViewerArtifactRefs(
  state: ArtifactViewerCanvasState,
  updates: readonly ViewerArtifactRefUpdate[],
): ArtifactViewerCanvasState {
  if (updates.length === 0) return state;
  const refs = new Map(
    updates.map(({ nodeId, artifactRef }) => [nodeId, artifactRef]),
  );
  let changed = false;
  const nodes = state.nodes.map((node) => {
    if (!refs.has(node.id)) return node;
    changed = true;
    return { ...node, data: { ...node.data, artifactRef: refs.get(node.id) } };
  });
  return changed ? { ...state, nodes } : state;
}

export function withViewerEdge(
  state: ArtifactViewerCanvasState,
  edgeId: string,
  update: ArtifactViewerEdgeUpdate,
): ArtifactViewerCanvasState {
  return {
    ...state,
    edges: state.edges.map((edge) => {
      if (edge.id !== edgeId) return edge;
      const nextProjection =
        update.projection === undefined
          ? edge.data?.projection
          : (update.projection ?? undefined);
      return {
        ...edge,
        data: {
          ...edge.data,
          sourcePortName: edge.data?.sourcePortName ?? "",
          projection: nextProjection,
        },
      };
    }),
  };
}

export function withViewerEdgeRoute(
  state: ArtifactViewerCanvasState,
  edgeId: string,
  routeOffset: WorkflowEdgeRouteOffset,
): ArtifactViewerCanvasState {
  return {
    ...state,
    edges: state.edges.map((edge) =>
      edge.id === edgeId
        ? {
            ...edge,
            data: {
              ...edge.data,
              sourcePortName: edge.data?.sourcePortName ?? "",
              routeOffset,
            },
          }
        : edge,
    ),
  };
}

/** Stores a link: an existing id keeps its place, a new one joins the end. */
export function withViewerBindingSaved(
  state: ArtifactViewerCanvasState,
  binding: ArtifactViewerCanvasState["bindings"][number],
): ArtifactViewerCanvasState {
  if (!state.bindings.some((candidate) => candidate.id === binding.id)) {
    return { ...state, bindings: [...state.bindings, binding] };
  }
  return {
    ...state,
    bindings: state.bindings.map((candidate) =>
      candidate.id === binding.id ? binding : candidate,
    ),
  };
}

/** Drops one link and leaves the cards it joined alone. */
export function withoutViewerBinding(
  state: ArtifactViewerCanvasState,
  bindingId: string,
): ArtifactViewerCanvasState {
  return {
    ...state,
    bindings: state.bindings.filter((binding) => binding.id !== bindingId),
  };
}

/**
 * Removing a card also removes the wiring that only it could show: its edges, the
 * bindings that named it, and nothing else. Origins are dropped by the caller, which
 * is the module that owns the authored document.
 */
export function withoutViewer(
  state: ArtifactViewerCanvasState,
  nodeId: string,
): ArtifactViewerCanvasState {
  return {
    ...state,
    nodes: state.nodes.filter((node) => node.id !== nodeId),
    edges: state.edges.filter(
      (edge) => edge.source !== nodeId && edge.target !== nodeId,
    ),
    bindings: state.bindings.filter(
      (binding) =>
        binding.sourceViewerId !== nodeId && binding.targetViewerId !== nodeId,
    ),
    views: pruneSavedViews(state.views, { card: (id) => id === nodeId }),
  };
}

/**
 * A deleted workflow node leaves its card links and saved-view panes behind because
 * nothing else prunes them.
 * Every `remove_nodes` goes through this, whichever gesture produced it, so a card never
 * keeps pointing at a node the document dropped. It mirrors what the room does to its own
 * head in `GraphPresentationDocument.prune_for_removed_nodes`.
 */
export function withoutViewerEdgesFromNodes(
  state: ArtifactViewerCanvasState,
  removedNodeIds: Iterable<string>,
): ArtifactViewerCanvasState {
  const removed = new Set(removedNodeIds);
  if (!removed.size) return state;
  const edges = state.edges.filter((edge) => !removed.has(edge.source));
  const views = pruneSavedViews(
    state.views,
    { node: (id) => removed.has(id) },
    state,
  );
  if (edges.length === state.edges.length && views === state.views) {
    return state;
  }
  return { ...state, edges, views };
}

export function withAnnotationLayout(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  layout: AnnotationLayout,
): ArtifactViewerCanvasState {
  return {
    ...state,
    annotations: state.annotations.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, layout } } : node,
    ),
  };
}

export function withAnnotationText(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  text: string,
): ArtifactViewerCanvasState {
  return {
    ...state,
    annotations: state.annotations.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, text } } : node,
    ),
  };
}

export function withAnnotationTitle(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  title: string,
): ArtifactViewerCanvasState {
  return {
    ...state,
    annotations: state.annotations.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, title } } : node,
    ),
  };
}

export function withAnnotationColor(
  state: ArtifactViewerCanvasState,
  nodeId: string,
  color: AnnotationColor,
): ArtifactViewerCanvasState {
  return {
    ...state,
    annotations: state.annotations.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, color } } : node,
    ),
  };
}

export function withoutAnnotation(
  state: ArtifactViewerCanvasState,
  nodeId: string,
): ArtifactViewerCanvasState {
  return {
    ...state,
    annotations: state.annotations.filter((node) => node.id !== nodeId),
  };
}

export function duplicateArtifactViewers(
  state: ArtifactViewerCanvasState,
  viewerIds: ReadonlyMap<string, string>,
  nodeIds: ReadonlyMap<string, string>,
): ArtifactViewerCanvasState {
  return {
    ...state,
    bindings: [
      ...state.bindings,
      ...state.bindings.flatMap((binding) => {
        const sourceViewerId = viewerIds.get(binding.sourceViewerId);
        const targetViewerId = viewerIds.get(binding.targetViewerId);
        if (!sourceViewerId || !targetViewerId) return [];
        return [
          {
            ...binding,
            id: `artifact-viewer-binding-${createUuid()}`,
            sourceViewerId,
            targetViewerId,
          },
        ];
      }),
    ],
    edges: [
      ...state.edges,
      ...state.edges.flatMap((edge) => {
        const target = viewerIds.get(edge.target);
        if (!target) return [];
        return [
          {
            ...edge,
            id: `artifact-viewer-edge-${createUuid()}`,
            source: nodeIds.get(edge.source) ?? edge.source,
            target,
            selected: false,
          },
        ];
      }),
    ],
    nodes: [
      ...state.nodes.map((node) => ({ ...node, selected: false })),
      ...state.nodes.flatMap((node) => {
        const id = viewerIds.get(node.id);
        if (!id) return [];
        return [
          {
            ...node,
            id,
            position: { x: node.position.x + 36, y: node.position.y + 36 },
            selected: true,
            data: {
              layout: node.data.layout,
              mode: node.data.mode,
              ...(node.data.title ? { title: node.data.title } : {}),
              artifactRef: node.data.artifactRef,
            },
          },
        ];
      }),
    ],
  };
}
