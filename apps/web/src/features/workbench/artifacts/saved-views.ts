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

/** The presentation before its producer links are pruned, in either representation. */
type ViewResults =
  | Pick<NonNullable<SavedGraphDocument["presentation"]>, "viewers" | "links">
  | {
      readonly nodes: readonly {
        id: string;
        data: { title?: string | null; artifactRef?: unknown };
      }[];
      readonly edges: readonly {
        source: string;
        target: string;
        data?: { sourcePortName: string; projection?: unknown };
      }[];
    };

export type ResultCardForOutput = (
  nodeId: string,
  port: string,
) => string | null;

/** Projected cards show a different value. Multiple matching cards have no preferred id. */
export function namedResultCards(results: ViewResults): ResultCardForOutput {
  const named = new Set<string>();
  const cards = new Map<string, string | null>();
  function add(nodeId: string, port: string, cardId: string) {
    if (!named.has(cardId)) return;
    const key = JSON.stringify([nodeId, port]);
    cards.set(key, cards.has(key) ? null : cardId);
  }
  if ("viewers" in results) {
    for (const card of results.viewers) {
      if (card.title?.trim() && !card.artifact_ref) named.add(card.id);
    }
    for (const link of results.links) {
      if (!link.projection)
        add(link.source_node_id, link.source_port_name, link.target_viewer_id);
    }
  } else {
    for (const card of results.nodes) {
      if (card.data.title?.trim() && !card.data.artifactRef) named.add(card.id);
    }
    for (const edge of results.edges) {
      if (edge.data && !edge.data.projection)
        add(edge.source, edge.data.sourcePortName, edge.target);
    }
  }
  return (nodeId, port) => cards.get(JSON.stringify([nodeId, port])) ?? null;
}

export function bindViewResults(
  view: SavedPresentationView,
  cardForOutput?: ResultCardForOutput,
): SavedPresentationView {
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

/**
 * Bind legacy outputs before their links vanish. Losing a coordinator removes
 * its slots, leaving the independent panes and their splits in place.
 */
export function pruneSavedViews(
  views: readonly SavedPresentationView[],
  gone: {
    readonly node?: (nodeId: string) => boolean;
    readonly card?: (cardId: string) => boolean;
  },
  results?: ViewResults,
): readonly SavedPresentationView[] {
  if (!views.length) return views;
  const cardForOutput = results && namedResultCards(results);
  const nodeGone = gone.node ?? (() => false);
  const cardGone = gone.card ?? (() => false);
  let changed = false;
  const kept: SavedPresentationView[] = [];
  for (const original of views) {
    const view = bindViewResults(original, cardForOutput);
    if (view !== original) changed = true;
    const lostCoordinator =
      view.coordinator_node_id && nodeGone(view.coordinator_node_id);
    const dropped = new Set<string>();
    for (const pane of view.panes) {
      const source = pane.source;
      if (source.kind === "review-slot") {
        if (lostCoordinator) dropped.add(pane.id);
        continue;
      }
      if (source.kind === "flow") continue;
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
    if (dropped.size === 0 && !lostCoordinator) {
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
