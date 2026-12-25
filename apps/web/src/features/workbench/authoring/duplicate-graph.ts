import type { CanvasPoint } from "@/lib/api";

import type { AuthoredGraphDocument, GraphCommand } from "./graph-document";
import { frameCorner, graphMembers } from "./graph-frames";
import { nextDuplicateGraphName } from "./project-graphs";
import { createUuid } from "./uuid";

/** New ids for the copies of these items, by the id each one copies. */
function copyIds(
  items: readonly { readonly id: string }[],
  prefix: string,
): ReadonlyMap<string, string> {
  return new Map(items.map(({ id }) => [id, `${prefix}-${createUuid()}`]));
}

/**
 * The commands that draw a copy of a Graph with its frame's corner at
 * `position`, or an empty list when the canvas has no such Graph.
 *
 * The copy holds the steps, cards and notes that stand in the Graph, with what
 * ties them to each other. A wire from outside the Graph is left out, so the
 * port it fed is an open input of the copy. Provider keys are chosen per step
 * and live outside the canvas: the copy asks for them when it first runs.
 */
export function duplicateGraphCommands(
  canvas: AuthoredGraphDocument,
  graphId: string,
  copyId: string,
  position: CanvasPoint,
): GraphCommand[] {
  const source = canvas.graphs.find((graph) => graph.id === graphId);
  if (!source) return [];
  const { nodes, cards, notes } = graphMembers(canvas, graphId);
  const nodeIds = copyIds(nodes, "node");
  const cardIds = copyIds(cards, "card");
  const corner = frameCorner({ nodes, cards, notes }) ?? position;
  const moved = ({ x, y }: CanvasPoint): CanvasPoint => ({
    x: x + position.x - corner.x,
    y: y + position.y - corner.y,
  });

  const commands: GraphCommand[] = [
    {
      kind: "create_graph",
      graph: {
        id: copyId,
        name: nextDuplicateGraphName(canvas.graphs, source.name),
        color: source.color,
        empty_position: position,
      },
      members: [],
    },
  ];
  if (nodes.length > 0)
    commands.push({
      kind: "duplicate_nodes",
      duplicates: nodes.map((node) => ({
        source_node_id: node.id,
        node: {
          ...node,
          id: nodeIds.get(node.id)!,
          graph_id: copyId,
          position: moved(node.position),
        },
      })),
    });
  for (const card of cards) {
    const shown = card.source;
    const shownCopy =
      shown?.kind === "output" ? nodeIds.get(shown.node_id) : undefined;
    commands.push({
      kind: "add_card",
      card: {
        ...card,
        id: cardIds.get(card.id)!,
        graph_id: copyId,
        position: moved(card.position),
        source:
          shown?.kind === "output" && shownCopy
            ? { ...shown, node_id: shownCopy }
            : shown,
      },
    });
  }
  for (const note of notes)
    commands.push({
      kind: "add_note",
      note: {
        ...note,
        id: `annotation-${createUuid()}`,
        graph_id: copyId,
        position: moved(note.position),
      },
    });
  for (const edge of canvas.edges) {
    const from = nodeIds.get(edge.from_node);
    const to = nodeIds.get(edge.to_node);
    if (!from || !to) continue;
    commands.push({
      kind: "add_edge",
      edge: {
        ...edge,
        id: `edge-${createUuid()}`,
        from_node: from,
        to_node: to,
      },
    });
  }
  for (const origin of canvas.origins) {
    const to = nodeIds.get(origin.to_node);
    if (!to) continue;
    commands.push({
      kind: "add_origin",
      origin: {
        ...origin,
        id: `origin-${createUuid()}`,
        to_node: to,
        ...(origin.source_card_ids
          ? {
              source_card_ids: origin.source_card_ids.map(
                (id) => (id && cardIds.get(id)) || id,
              ),
            }
          : {}),
      },
    });
  }
  for (const binding of canvas.bindings) {
    const from = cardIds.get(binding.source_card_id);
    const to = cardIds.get(binding.target_card_id);
    if (!from || !to) continue;
    commands.push({
      kind: "upsert_binding",
      binding: {
        ...binding,
        id: `card-binding-${createUuid()}`,
        source_card_id: from,
        target_card_id: to,
      },
    });
  }
  return commands;
}
