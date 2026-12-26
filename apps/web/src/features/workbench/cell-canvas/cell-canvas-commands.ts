/**
 * What a gesture on the canvas writes to the document.
 *
 * A scene draws steps, cards, notes and Graph frames in one id space, and a drag
 * can take any mix of them. These functions tell them apart again and return the
 * flat commands of ADR 0041, one batch per gesture: apply a batch as a whole, so
 * a frame never arrives in pieces.
 */
import { ARTIFACT_CARD_LAYOUT_BOUNDS } from "../artifacts/artifact-card";
import { clampNoteLayout } from "../authoring/annotations";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type AuthoredGraphOrigin,
  type GraphCommand,
} from "../authoring/graph-document";
import type { CanvasMemberRef } from "../authoring/graph-frames";
import { graphMemberIds } from "../authoring/graph-frames";
import { serializeNodeLayout } from "../authoring/node-layout";
import { wouldCreateCycle } from "../authoring/project-graphs";

import type { CellResizeCommit } from "./cell-contracts";
import { CELL_SIZE, cellToWorldOrigin } from "./cell-model";
import {
  graphCommandsFromCellDelete,
  graphCommandsFromCellMoves,
  graphCommandsFromCellResize,
} from "./cell-operator-adapter";
import { graphIdOfFrameCard } from "./graph-frame-cards";
import type { CellMembershipChange } from "./graph-membership";

interface CellMove {
  readonly cardId: string;
  readonly col: number;
  readonly row: number;
}

/**
 * The batch one drop writes: `move_nodes`, `move_cards` and `move_notes`
 * together, `move_empty_graph` for an empty frame, and `assign_to_graph` when the
 * drop crossed a frame. A frame with members is where they are, so its own move
 * says nothing.
 */
export function graphCommandsFromCellMovesForDocument(
  document: AuthoredGraphDocument,
  moves: readonly CellMove[],
  membership?: CellMembershipChange | null,
): GraphCommand[] {
  const nodeIds = idsOf(document.nodes);
  const cardIds = idsOf(document.cards);
  const noteIds = idsOf(document.notes);
  const cards = moves.filter((move) => cardIds.has(move.cardId));
  const notes = moves.filter((move) => noteIds.has(move.cardId));
  const commands = graphCommandsFromCellMoves(
    moves.filter((move) => nodeIds.has(move.cardId)),
  );
  if (cards.length)
    commands.push({
      kind: "move_cards",
      positions: cards.map(({ cardId, col, row }) => ({
        card_id: cardId,
        ...cellToWorldOrigin(col, row),
      })),
    });
  if (notes.length)
    commands.push({
      kind: "move_notes",
      positions: notes.map(({ cardId, col, row }) => ({
        note_id: cardId,
        ...cellToWorldOrigin(col, row),
      })),
    });
  for (const { cardId, col, row } of moves) {
    const graphId = graphIdOfFrameCard(cardId);
    if (
      graphId === null ||
      !document.graphs.some((graph) => graph.id === graphId) ||
      graphMemberIds(document, graphId).length
    )
      continue;
    commands.push({
      kind: "move_empty_graph",
      graph_id: graphId,
      position: cellToWorldOrigin(col, row),
    });
  }
  if (membership)
    commands.push(...graphCommandsFromMembership(document, membership));
  return commands;
}

function idsOf(items: readonly { readonly id: string }[]): ReadonlySet<string> {
  return new Set(items.map((item) => item.id));
}

/** What the scene ids stand for, leaving out frames and what is gone. */
export function canvasMemberRefs(
  document: AuthoredGraphDocument,
  cardIds: readonly string[],
): CanvasMemberRef[] {
  const kinds = [
    ["node", idsOf(document.nodes)],
    ["card", idsOf(document.cards)],
    ["note", idsOf(document.notes)],
  ] as const;
  return cardIds.flatMap((id): CanvasMemberRef[] => {
    const found = kinds.find(([, ids]) => ids.has(id));
    return found ? [{ kind: found[0], id }] : [];
  });
}

export function graphCommandsFromMembership(
  document: AuthoredGraphDocument,
  { cardIds, graphId }: CellMembershipChange,
): GraphCommand[] {
  const members = canvasMemberRefs(document, cardIds);
  if (!members.length) return [];
  return [{ kind: "assign_to_graph", graph_id: graphId, members }];
}

/** Whether the server would take the change: calls must not come to form a circle. */
export function canAssignToGraph(
  document: AuthoredGraphDocument,
  change: CellMembershipChange,
): boolean {
  const { graphId } = change;
  if (graphId === null) return true;
  const moved = new Set(change.cardIds);
  const calls = document.nodes.filter(
    (node) => node.kind === "call" && moved.has(node.id),
  );
  if (!calls.length) return true;
  const after = graphCommandsFromMembership(document, change).reduce(
    applyGraphCommandNormalized,
    document,
  );
  return calls.every(
    (call) => !wouldCreateCycle(after, graphId, call.operator_id),
  );
}

/** The size a resize leaves a step, a card or a note at. Frames have none. */
export function graphCommandsFromCellResizeForDocument(
  document: AuthoredGraphDocument,
  commit: CellResizeCommit,
): GraphCommand[] {
  const { cardId } = commit;
  const node = document.nodes.find((candidate) => candidate.id === cardId);
  if (node) return graphCommandsFromCellResize(commit, node.layout);
  const width = commit.widthCells * CELL_SIZE;
  const height = commit.heightCells * CELL_SIZE;
  const card = document.cards.find((candidate) => candidate.id === cardId);
  if (card)
    return [
      {
        kind: "update_card",
        card_id: cardId,
        update: {
          layout: serializeNodeLayout(
            {
              width,
              bodyHeight: height,
              appendixHeight: card.layout?.appendix_height ?? undefined,
            },
            ARTIFACT_CARD_LAYOUT_BOUNDS,
          ),
        },
      },
    ];
  if (!document.notes.some((note) => note.id === cardId)) return [];
  return [
    {
      kind: "update_note",
      note_id: cardId,
      update: { layout: clampNoteLayout({ width, height }) },
    },
  ];
}

/**
 * Take steps, cards, notes and the wires between steps off the canvas.
 *
 * A frame is left out: whether its members go too is a question for the person.
 * So are the lines into a card and from a held value, which keep a snapshot.
 */
export function graphCommandsFromCellDeleteForDocument(
  document: AuthoredGraphDocument,
  cardIds: readonly string[],
  pipeIds: readonly string[],
): GraphCommand[] {
  const edgeIds = idsOf(document.edges);
  const nodeIds = idsOf(document.nodes);
  const artifactIds = idsOf(document.cards);
  const noteIds = idsOf(document.notes);
  const commands = graphCommandsFromCellDelete(
    cardIds.filter((id) => nodeIds.has(id)),
    pipeIds.filter((id) => edgeIds.has(id)),
  );
  const removedCards = cardIds.filter((id) => artifactIds.has(id));
  if (removedCards.length)
    commands.push({ kind: "remove_cards", card_ids: removedCards });
  const removedNotes = cardIds.filter((id) => noteIds.has(id));
  if (removedNotes.length)
    commands.push({ kind: "remove_notes", note_ids: removedNotes });
  return commands;
}

/** Say whether calls keep a held value (`constant`) or go without (`example`). */
export function graphCommandsFromOriginRole(
  originId: string,
  role: AuthoredGraphOrigin["role"],
): GraphCommand[] {
  return [{ kind: "update_origin", origin_id: originId, update: { role } }];
}
