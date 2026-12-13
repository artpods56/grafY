/**
 * Saved Stage views as the Graph's presentation stores them. This module
 * imports no React, no DOM and no other workbench module, so the authoring
 * document, the card edits and the Stage can all share it without a cycle.
 */

import type { SavedGraphDocument } from "@/lib/api";

/** A team-shared Stage layout saved in the Graph's presentation (`?view=<id>`). */
export type SavedPresentationView = NonNullable<
  SavedGraphDocument["presentation"]
>["views"][number];

type SavedViewSplitNode = SavedPresentationView["root"];

/**
 * The views that survive removing steps or cards: each pane on a removed step
 * or card goes, its split collapses onto the sibling, and a view goes once no
 * pane is left or its coordinator step is gone. It mirrors the room's own
 * `_prune_views`, so a presentation the client sends never names something the
 * server would refuse.
 */
export function pruneSavedViews(
  views: readonly SavedPresentationView[],
  gone: {
    readonly node?: (nodeId: string) => boolean;
    readonly card?: (cardId: string) => boolean;
  },
): readonly SavedPresentationView[] {
  const nodeGone = gone.node ?? (() => false);
  const cardGone = gone.card ?? (() => false);
  let changed = false;
  const kept: SavedPresentationView[] = [];
  for (const view of views) {
    if (view.coordinator_node_id && nodeGone(view.coordinator_node_id)) {
      changed = true;
      continue;
    }
    const dropped = new Set<string>();
    for (const pane of view.panes) {
      const source = pane.source;
      // A review slot and the data-flow map name no step or card, so a
      // removal never takes them. Every other source but a card points at a
      // step (output, node, decision queue, live tool) and goes with it.
      if (source.kind === "review-slot" || source.kind === "flow") continue;
      if (source.kind === "card") {
        if (cardGone(source.card_id)) dropped.add(pane.id);
      } else if (
        !(source.kind === "live-tool" && source.graph_id) &&
        source.node_id &&
        nodeGone(source.node_id)
      ) {
        dropped.add(pane.id);
      }
    }
    if (dropped.size === 0) {
      kept.push(view);
      continue;
    }
    changed = true;
    const root = withoutSplitLeaves(view.root, dropped);
    if (root === null) continue;
    kept.push({
      ...view,
      root,
      panes: view.panes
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
  node: SavedViewSplitNode,
  dropped: ReadonlySet<string>,
): SavedViewSplitNode | null {
  if (node.kind === "leaf") return dropped.has(node.pane_id) ? null : node;
  const first = withoutSplitLeaves(node.first, dropped);
  const second = withoutSplitLeaves(node.second, dropped);
  if (first === null) return second;
  if (second === null) return first;
  return { ...node, first, second };
}
