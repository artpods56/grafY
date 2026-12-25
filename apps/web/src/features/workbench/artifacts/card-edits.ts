import { createUuid } from "../authoring/uuid";
import type { CanvasColor, NoteLayout } from "../authoring/annotations";
import type { ArtifactCardValue } from "./artifact-card";
import {
  cardEdgeId,
  type ArtifactCardCanvasState,
  type ArtifactCardEdgeUpdate,
} from "./card-presentation";
import { pruneViews } from "./saved-views";
import type { WorkflowEdgeRouteOffset } from "../authoring/types";

/**
 * The edits a person makes to artifact cards and notes on the canvas. Each one takes the
 * card layer and returns the next one: no fetching, no room traffic, no React.
 * `cardLayerCommands` turns the difference into the commands that write it.
 */

export function withCardLayout(
  state: ArtifactCardCanvasState,
  nodeId: string,
  layout: ArtifactCardCanvasState["nodes"][number]["data"]["layout"],
): ArtifactCardCanvasState {
  return {
    ...state,
    nodes: state.nodes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, layout } } : node,
    ),
  };
}

export function withCardMode(
  state: ArtifactCardCanvasState,
  nodeId: string,
  mode: string,
): ArtifactCardCanvasState {
  return {
    ...state,
    nodes: state.nodes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, mode } } : node,
    ),
  };
}

export function withCardTitle(
  state: ArtifactCardCanvasState,
  nodeId: string,
  title: string | null,
): ArtifactCardCanvasState {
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
export interface CardArtifactRefUpdate {
  readonly nodeId: string;
  readonly artifactRef: ArtifactCardValue | null | undefined;
}

/**
 * Writes the output a linked card shows onto the card itself, which is how an
 * unlink keeps the picture. The reference counts once the card's line is gone:
 * a card that keeps its line shows its producer instead. Nothing is saved to
 * the Workspace Library, and every other field of the card is left as it was.
 */
export function withCardArtifactRef(
  state: ArtifactCardCanvasState,
  nodeId: string,
  artifactRef: ArtifactCardValue | null | undefined,
): ArtifactCardCanvasState {
  return withCardArtifactRefs(state, [{ nodeId, artifactRef }]);
}

/** {@link withCardArtifactRef} for several cards in one commit. */
export function withCardArtifactRefs(
  state: ArtifactCardCanvasState,
  updates: readonly CardArtifactRefUpdate[],
): ArtifactCardCanvasState {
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

export function withCardEdge(
  state: ArtifactCardCanvasState,
  edgeId: string,
  update: ArtifactCardEdgeUpdate,
): ArtifactCardCanvasState {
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

export function withCardEdgeRoute(
  state: ArtifactCardCanvasState,
  edgeId: string,
  routeOffset: WorkflowEdgeRouteOffset,
): ArtifactCardCanvasState {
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
export function withCardBindingSaved(
  state: ArtifactCardCanvasState,
  binding: ArtifactCardCanvasState["bindings"][number],
): ArtifactCardCanvasState {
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
export function withoutCardBinding(
  state: ArtifactCardCanvasState,
  bindingId: string,
): ArtifactCardCanvasState {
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
export function withoutCard(
  state: ArtifactCardCanvasState,
  nodeId: string,
): ArtifactCardCanvasState {
  return {
    ...state,
    nodes: state.nodes.filter((node) => node.id !== nodeId),
    edges: state.edges.filter(
      (edge) => edge.source !== nodeId && edge.target !== nodeId,
    ),
    bindings: state.bindings.filter(
      (binding) =>
        binding.sourceCardId !== nodeId && binding.targetCardId !== nodeId,
    ),
    views: pruneViews(state.views, [], { cardIds: new Set([nodeId]) }),
  };
}

export function withNoteLayout(
  state: ArtifactCardCanvasState,
  nodeId: string,
  layout: NoteLayout,
): ArtifactCardCanvasState {
  return {
    ...state,
    notes: state.notes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, layout } } : node,
    ),
  };
}

export function withNoteText(
  state: ArtifactCardCanvasState,
  nodeId: string,
  text: string,
): ArtifactCardCanvasState {
  return {
    ...state,
    notes: state.notes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, text } } : node,
    ),
  };
}

export function withNoteColor(
  state: ArtifactCardCanvasState,
  nodeId: string,
  color: CanvasColor,
): ArtifactCardCanvasState {
  return {
    ...state,
    notes: state.notes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, color } } : node,
    ),
  };
}

export function withoutNote(
  state: ArtifactCardCanvasState,
  nodeId: string,
): ArtifactCardCanvasState {
  return {
    ...state,
    notes: state.notes.filter((node) => node.id !== nodeId),
  };
}

export function duplicateArtifactCards(
  state: ArtifactCardCanvasState,
  artifactCardIds: ReadonlyMap<string, string>,
  nodeIds: ReadonlyMap<string, string>,
): ArtifactCardCanvasState {
  return {
    ...state,
    bindings: [
      ...state.bindings,
      ...state.bindings.flatMap((binding) => {
        const sourceCardId = artifactCardIds.get(binding.sourceCardId);
        const targetCardId = artifactCardIds.get(binding.targetCardId);
        if (!sourceCardId || !targetCardId) return [];
        return [
          {
            ...binding,
            id: `card-binding-${createUuid()}`,
            sourceCardId,
            targetCardId,
          },
        ];
      }),
    ],
    edges: [
      ...state.edges,
      ...state.edges.flatMap((edge) => {
        const target = artifactCardIds.get(edge.target);
        if (!target) return [];
        return [
          {
            ...edge,
            id: cardEdgeId(target),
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
        const id = artifactCardIds.get(node.id);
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
