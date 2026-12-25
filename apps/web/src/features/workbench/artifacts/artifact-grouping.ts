import type { CanvasOrigin } from "@/lib/api";
import {
  ARTIFACT_CARD_EDGE_TYPE,
  CARD_INPUT_HANDLE_ID,
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardCanvasState,
  type ArtifactCardNode,
} from "./card-presentation";
import {
  artifactCardMediaHeight,
  artifactCardValue,
  cardArtifactRefs,
  collectArtifactCardRefs,
  DEFAULT_ARTIFACT_CARD_WIDTH,
  DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
  DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
  isGeoMapArtifact,
  isTableArtifact,
  type ArtifactCardValue,
} from "./artifact-card";
import { createUuid } from "../authoring/uuid";

/** Replacing these cards must not remove or reinterpret a saved connection. */
/** A feed from a producer into the card. Collect snapshots that output and drops the feed. */
function isProducerFeed(
  edge: ArtifactCardCanvasState["edges"][number],
  cardIds: ReadonlySet<string>,
): boolean {
  return (
    edge.type === ARTIFACT_CARD_EDGE_TYPE &&
    edge.targetHandle === CARD_INPUT_HANDLE_ID &&
    cardIds.has(edge.target)
  );
}

export function artifactGroupingDisabledReason({
  cards,
  state,
  origins,
  values,
  allowProducerFeeds = false,
}: {
  cards: readonly ArtifactCardNode[];
  state: ArtifactCardCanvasState;
  origins: readonly CanvasOrigin[];
  /** Live output of a card that follows a producer, when it has no stored ref. */
  values?: Readonly<Record<string, ArtifactCardValue>>;
  /** Collect snapshots a producer feed. Ungroup leaves that link alone. */
  allowProducerFeeds?: boolean;
}): string | null {
  const ids = new Set(cards.map((card) => card.id));
  const artifactIds = new Set(
    cards.flatMap((card) =>
      cardArtifactRefs(values?.[card.id] ?? card.data.artifactRef).map(
        (ref) => ref.artifact_id,
      ),
    ),
  );
  const linked = state.edges.some((edge) => {
    if (!ids.has(edge.source) && !ids.has(edge.target)) return false;
    if (allowProducerFeeds && isProducerFeed(edge, ids)) return false;
    return true;
  });
  if (
    linked ||
    state.bindings.some(
      (binding) =>
        ids.has(binding.sourceCardId) || ids.has(binding.targetCardId),
    ) ||
    origins.some((origin) =>
      origin.source_card_ids != null
        ? origin.source_card_ids.some((id) => id !== null && ids.has(id))
        : cardArtifactRefs(origin.value).some((ref) =>
            artifactIds.has(ref.artifact_id),
          ),
    )
  )
    return "Disconnect these artifacts before grouping or ungrouping.";
  return null;
}

/** Replace the selected, unconnected cards with one ordered sequence. */
export function collectArtifactCards({
  state,
  origins,
  values,
}: {
  state: ArtifactCardCanvasState;
  origins: readonly CanvasOrigin[];
  /** Live output of a card that follows a producer, when it has no stored ref. */
  values?: Readonly<Record<string, ArtifactCardValue>>;
}): ArtifactCardCanvasState {
  const selected = state.nodes.filter((node) => node.selected);
  if (
    artifactGroupingDisabledReason({
      cards: selected,
      state,
      origins,
      values,
      allowProducerFeeds: true,
    })
  )
    return state;
  const cards = selected.flatMap((node) => {
    const value = values?.[node.id] ?? node.data.artifactRef;
    return value ? [{ position: node.position, value }] : [];
  });
  if (cards.length !== selected.length || cards.length < 1) return state;
  const refs = collectArtifactCardRefs(cards);
  if (!refs) return state;
  const value = artifactCardValue(refs, null, { asSequence: true });
  if (!value) return state;
  const leadLayout = selected[0]?.data.layout;
  const stackLayout = leadLayout
    ? {
        ...leadLayout,
        width: leadLayout.width ?? DEFAULT_ARTIFACT_CARD_WIDTH,
      }
    : { width: DEFAULT_ARTIFACT_CARD_WIDTH };
  const stack: ArtifactCardNode = {
    id: `card-${createUuid()}`,
    type: ARTIFACT_CARD_NODE_TYPE,
    // Cards from two Graphs have no one frame to stand in together.
    graphId: selected.every((node) => node.graphId === selected[0]?.graphId)
      ? selected[0]?.graphId
      : null,
    position: {
      x: Math.min(...selected.map((node) => node.position.x)),
      y: Math.min(...selected.map((node) => node.position.y)),
    },
    selected: true,
    data: {
      layout: stackLayout,
      mode: null,
      artifactRef: value,
    },
  };
  const removed = new Set(selected.map((node) => node.id));
  return {
    ...state,
    nodes: [...state.nodes.filter((node) => !node.selected), stack],
    edges: state.edges.filter(
      (edge) => !removed.has(edge.source) && !removed.has(edge.target),
    ),
  };
}

/** Replace a stack with its individual references, laid out in sequence order. */
export function ungroupArtifactCard({
  state,
  origins,
  nodeId,
}: {
  state: ArtifactCardCanvasState;
  origins: readonly CanvasOrigin[];
  nodeId: string;
}): ArtifactCardCanvasState {
  const stack = state.nodes.find((node) => node.id === nodeId);
  const value = stack?.data.artifactRef;
  if (
    !stack ||
    !value ||
    !("item_refs" in value) ||
    artifactGroupingDisabledReason({ cards: [stack], state, origins })
  )
    return state;
  if (!value.item_refs.length) return state;
  const table = isTableArtifact(value);
  const map = isGeoMapArtifact(value);
  const width = table
    ? Math.max(
        stack.data.layout?.width ?? DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
        DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
      )
    : map
      ? Math.max(
          stack.data.layout?.width ?? DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
          DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
        )
      : (stack.data.layout?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH);
  const savedBodyHeight = stack.data.layout?.bodyHeight;
  const bodyHeight =
    savedBodyHeight ??
    (table
      ? DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT
      : map
        ? DEFAULT_ARTIFACT_MAP_BODY_HEIGHT
        : artifactCardMediaHeight(width));
  const inheritedLayout =
    savedBodyHeight !== undefined
      ? { width, bodyHeight: savedBodyHeight }
      : { width };
  const columns = Math.ceil(Math.sqrt(value.item_refs.length));
  const cards = value.item_refs.map((ref, index): ArtifactCardNode => ({
    id: `card-${createUuid()}`,
    type: ARTIFACT_CARD_NODE_TYPE,
    graphId: stack.graphId,
    selected: true,
    position: {
      x: stack.position.x + (index % columns) * (Math.max(width, 300) + 64),
      y: stack.position.y + Math.floor(index / columns) * (bodyHeight + 88),
    },
    data: { layout: { ...inheritedLayout }, mode: null, artifactRef: ref },
  }));
  return {
    ...state,
    nodes: [
      ...state.nodes
        .filter((node) => node.id !== nodeId)
        .map((node) => ({ ...node, selected: false })),
      ...cards,
    ],
  };
}

/** Arrange selected cards in reading order without changing artifact values. */
export function tidyArtifactCards(
  state: ArtifactCardCanvasState,
): ArtifactCardCanvasState {
  const selected = state.nodes.filter((node) => node.selected);
  if (selected.length < 2) return state;
  const _ = selected.sort(
    (a, b) => a.position.y - b.position.y || a.position.x - b.position.x,
  );
  const columns = Math.ceil(Math.sqrt(selected.length));
  const left = Math.min(...selected.map((node) => node.position.x));
  const top = Math.min(...selected.map((node) => node.position.y));
  const width = Math.max(
    ...selected.map(
      (node) => node.data.layout?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH,
    ),
  );
  const height = Math.max(
    ...selected.map(
      (node) =>
        artifactCardMediaHeight(
          node.data.layout?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH,
        ) + 24,
    ),
  );
  const positions = new Map(
    selected.map((node, index) => [
      node.id,
      {
        x: left + (index % columns) * (width + 64),
        y: top + Math.floor(index / columns) * (height + 64),
      },
    ]),
  );
  return {
    ...state,
    nodes: state.nodes.map((node) => {
      const position = positions.get(node.id);
      return position ? { ...node, position } : node;
    }),
  };
}
