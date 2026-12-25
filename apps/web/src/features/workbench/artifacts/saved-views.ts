/**
 * The Views a Project saves on its canvas. This module imports no React, no
 * DOM and no other workbench module, so the authoring document, the card edits
 * and the Stage can all share it without a cycle.
 */

import type { CanvasCard, ProjectView } from "@/lib/api";

/** The most Views one Project keeps; the server refuses the next one. */
export const MAX_SAVED_VIEWS = 100;

type ViewSplitNode = ProjectView["root"];

export type ResultCardForOutput = (
  nodeId: string,
  port: string,
) => string | null;

/**
 * The named card that shows a whole output. A card with a projection shows a
 * different value, and two matching cards leave no preferred one.
 */
export function namedResultCards(
  cards: readonly Pick<CanvasCard, "id" | "title" | "source">[],
): ResultCardForOutput {
  const cardByOutput = new Map<string, string | null>();
  for (const { id, title, source } of cards) {
    if (!title?.trim() || source?.kind !== "output" || source.projection)
      continue;
    const key = JSON.stringify([source.node_id, source.port]);
    cardByOutput.set(key, cardByOutput.has(key) ? null : id);
  }
  return (nodeId, port) =>
    cardByOutput.get(JSON.stringify([nodeId, port])) ?? null;
}

/** The View with its output panes moved to the cards that show those outputs. */
export function bindViewResults(
  view: ProjectView,
  cardForOutput?: ResultCardForOutput,
): ProjectView {
  if (!cardForOutput) return view;
  let changed = false;
  const panes = view.panes.map((pane) => {
    const { source } = pane;
    if (source.kind !== "output") return pane;
    const cardId = cardForOutput(source.node_id, source.port);
    if (!cardId) return pane;
    changed = true;
    return { ...pane, source: { kind: "card" as const, card_id: cardId } };
  });
  return changed ? { ...view, panes } : view;
}

export interface RemovedCanvasItems {
  readonly nodeIds?: ReadonlySet<string>;
  readonly cardIds?: ReadonlySet<string>;
  readonly graphIds?: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The Views without the panes that lost what they show, as the server prunes
 * them (`prune_views` in Core). `cards` are the cards from before the removal:
 * an output pane whose step goes away moves to the card that shows it. A View
 * that loses its coordinator keeps its other panes, and one with no pane left
 * goes away.
 */
export function pruneViews(
  views: readonly ProjectView[],
  cards: readonly CanvasCard[],
  removed: RemovedCanvasItems,
): readonly ProjectView[] {
  if (!views.length) return views;
  const { nodeIds = NONE, cardIds = NONE, graphIds = NONE } = removed;
  const cardForOutput = namedResultCards(cards);
  let changed = false;
  const kept: ProjectView[] = [];
  for (const view of views) {
    const lostCoordinator =
      !!view.coordinator_node_id && nodeIds.has(view.coordinator_node_id);
    const dropped = new Set<string>();
    let rebound = false;
    const panes = view.panes.map((pane) => {
      const { source } = pane;
      if (source.kind === "output" && nodeIds.has(source.node_id)) {
        const cardId = cardForOutput(source.node_id, source.port);
        if (cardId && !cardIds.has(cardId)) {
          rebound = true;
          return {
            ...pane,
            source: { kind: "card" as const, card_id: cardId },
          };
        }
      }
      if (
        (source.kind === "review-slot" && lostCoordinator) ||
        (source.kind === "card" && cardIds.has(source.card_id)) ||
        (source.kind === "live-tool" &&
          source.graph_id &&
          graphIds.has(source.graph_id)) ||
        ("node_id" in source && source.node_id && nodeIds.has(source.node_id))
      ) {
        dropped.add(pane.id);
      }
      return pane;
    });
    if (!lostCoordinator && !rebound && dropped.size === 0) {
      kept.push(view);
      continue;
    }
    changed = true;
    const root = withoutSplitLeaves(view.root, dropped);
    if (root === null) continue;
    kept.push({
      ...view,
      ...(lostCoordinator
        ? {
            coordinator_kind: "none" as const,
            coordinator_node_id: null,
            coordinator_port: null,
          }
        : {}),
      root,
      panes: panes
        .filter((pane) => !dropped.has(pane.id))
        .map((pane) => {
          const { source } = pane;
          if (source.kind !== "live-tool" || !source.target_map_pane_ids)
            return pane;
          return {
            ...pane,
            source: {
              ...source,
              target_map_pane_ids: source.target_map_pane_ids.filter(
                (id) => !dropped.has(id),
              ),
            },
          };
        }),
    });
  }
  return changed ? kept : views;
}

function withoutSplitLeaves(
  node: ViewSplitNode,
  dropped: ReadonlySet<string>,
): ViewSplitNode | null {
  if (node.kind === "leaf") return dropped.has(node.pane_id) ? null : node;
  const first = withoutSplitLeaves(node.first, dropped);
  const second = withoutSplitLeaves(node.second, dropped);
  if (first === null) return second;
  if (second === null) return first;
  return { ...node, first, second };
}
