/**
 * What the port chooser offers: every port on a card, and for each the ports
 * on other cards a pipe from it could join. It is the drag's own candidate set
 * (`wireCandidates`), so a pipe the chooser lists is one a drag could lay, and
 * the reverse.
 */

import type { CellCardSurfaceData } from "./cell-contracts";
import {
  allCardPorts,
  wireCandidates,
  type CellConnectionEnds,
} from "./cell-canvas-interaction-reducer";
import {
  isPortConnected,
  type CellCardModel,
  type CellPipeModel,
  type CellPort,
} from "./cell-model";

export interface PortChooserTarget {
  port: CellPort;
  connected: boolean;
  /** This very pipe is already on the canvas: choosing it would lay a twin. */
  piped: boolean;
  ends: CellConnectionEnds;
}

/** One other card and its ports that fit, nearest card first. */
export interface PortChooserCard {
  card: CellCardModel;
  targets: PortChooserTarget[];
}

export interface PortChooserSource {
  port: CellPort;
  connected: boolean;
  cards: PortChooserCard[];
  targetCount: number;
}

const NO_PORT_IDS: ReadonlySet<string> = new Set();

function pipeKey(ends: CellConnectionEnds): string {
  return [
    ends.sourceCardId,
    ends.sourcePortId,
    ends.targetCardId,
    ends.targetPortId,
  ].join("\u0000");
}

function cardCentre(card: CellCardModel) {
  return {
    x: card.col + card.widthCells / 2,
    y: card.row + card.heightCells / 2,
  };
}

export function portChooserSources(
  card: CellCardModel,
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
  canConnect: ((candidate: CellConnectionEnds) => boolean) | undefined,
  connectedPortIdsByCardId: ReadonlyMap<string, ReadonlySet<string>>,
  pipes: readonly CellPipeModel[],
): PortChooserSource[] {
  const laid = new Set(pipes.map(pipeKey));
  const from = cardCentre(card);
  const distance = (other: CellCardModel) => {
    const to = cardCentre(other);
    return Math.hypot(to.x - from.x, to.y - from.y);
  };
  const connected = (cardId: string, port: CellPort) =>
    isPortConnected(connectedPortIdsByCardId.get(cardId) ?? NO_PORT_IDS, port);

  return allCardPorts(card, surfaces[card.id]).map((port) => {
    const byCard = new Map<string, PortChooserCard>();
    const candidates = wireCandidates(
      card.id,
      port,
      cards,
      surfaces,
      canConnect,
    );
    for (const candidate of candidates) {
      let entry = byCard.get(candidate.card.id);
      if (!entry) {
        entry = { card: candidate.card, targets: [] };
        byCard.set(candidate.card.id, entry);
      }
      entry.targets.push({
        port: candidate.port,
        connected: connected(candidate.card.id, candidate.port),
        piped: laid.has(pipeKey(candidate.ends)),
        ends: candidate.ends,
      });
    }
    return {
      port,
      connected: connected(card.id, port),
      cards: [...byCard.values()].sort(
        (a, b) => distance(a.card) - distance(b.card),
      ),
      targetCount: candidates.length,
    };
  });
}
