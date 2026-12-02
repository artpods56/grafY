import type { CellDockedJoin } from "./cell-contracts";
import {
  CELL_SIZE,
  type CellCardModel,
  type CellGraph,
  type CellPipeModel,
  type CellPort,
  punchedPortCardCentre,
  punchedPortWorldCenter,
  findPipeEndPort,
  type RoutedCellPipe,
  type WorldPoint,
} from "./cell-model";

/** Both wells have the same inset from their facing card edges. */
export function seamPipePoints(
  source: WorldPoint,
  target: WorldPoint,
): WorldPoint[] {
  if (source.y === target.y) return [source, target];
  const seamX = (source.x + target.x) / 2;
  return [source, { x: seamX, y: source.y }, { x: seamX, y: target.y }, target];
}

function pipeEndpoints(
  pipe: CellPipeModel,
  cardsById: ReadonlyMap<string, CellCardModel>,
) {
  const sourceCard = cardsById.get(pipe.sourceCardId);
  const targetCard = cardsById.get(pipe.targetCardId);
  if (!sourceCard || !targetCard) return null;

  const sourcePort = findPipeEndPort(
    sourceCard.ports,
    pipe.sourcePortId,
    "output",
  );
  const targetPort = findPipeEndPort(
    targetCard.ports,
    pipe.targetPortId,
    "input",
  );
  if (sourcePort?.direction !== "output" || targetPort?.direction !== "input") {
    return null;
  }
  return { sourceCard, sourcePort, targetCard, targetPort };
}

export function isPortPairDocked(
  sourceCard: CellCardModel,
  sourcePort: CellPort,
  targetCard: CellCardModel,
  targetPort: CellPort,
): boolean {
  return (
    sourcePort.direction === "output" &&
    targetPort.direction === "input" &&
    sourceCard.col + sourceCard.widthCells === targetCard.col &&
    sourceCard.row + sourcePort.rowOffset ===
      targetCard.row + targetPort.rowOffset
  );
}

/**
 * A punched hole off its row's midline, as the artifact card's corner output
 * is: a flush seam bridges midline to midline, so it cannot dock there and the
 * pipe routes into the hole instead.
 */
function isPunchedOffMidline(card: CellCardModel, port: CellPort): boolean {
  const midline = (port.rowOffset + 0.5) * CELL_SIZE;
  return Math.abs(punchedPortCardCentre(card, port).y - midline) >= 0.5;
}

export function detectCellDockedJoins(
  graph: CellGraph,
  resolveColor: (artifactTypeId: string, port?: CellPort) => string,
  { punched = false }: { punched?: boolean } = {},
): {
  dockedJoins: CellDockedJoin[];
  routablePipes: CellPipeModel[];
  dockedPipeIds: Set<string>;
  seamPipeIds: Set<string>;
  seamRoutes: Map<string, RoutedCellPipe>;
} {
  const cardsById = new Map(graph.cards.map((card) => [card.id, card]));
  const dockedJoins: CellDockedJoin[] = [];
  const routablePipes: CellPipeModel[] = [];
  const dockedPipeIds = new Set<string>();
  const seamPipeIds = new Set<string>();
  const seamRoutes = new Map<string, RoutedCellPipe>();

  for (const pipe of graph.pipes) {
    const ends = pipeEndpoints(pipe, cardsById);
    if (!ends) {
      routablePipes.push(pipe);
      continue;
    }

    const { sourceCard, sourcePort, targetCard, targetPort } = ends;
    const docked =
      isPortPairDocked(sourceCard, sourcePort, targetCard, targetPort) &&
      !(
        punched &&
        (isPunchedOffMidline(sourceCard, sourcePort) ||
          isPunchedOffMidline(targetCard, targetPort))
      );
    const touching =
      sourceCard.col + sourceCard.widthCells === targetCard.col &&
      sourceCard.row < targetCard.row + targetCard.heightCells &&
      targetCard.row < sourceCard.row + sourceCard.heightCells;
    if (docked || (punched && touching)) seamPipeIds.add(pipe.id);
    else routablePipes.push(pipe);
    if (punched && (touching || docked)) {
      seamRoutes.set(pipe.id, {
        id: pipe.id,
        points: seamPipePoints(
          punchedPortWorldCenter(sourceCard, sourcePort),
          punchedPortWorldCenter(targetCard, targetPort),
        ),
        cellPath: [],
        sourceExit: "right",
        targetExit: "left",
        depth: 0,
      });
    }
    if (!docked) continue;

    const seamCol = targetCard.col;
    const row = sourceCard.row + sourcePort.rowOffset;
    const sourceSequence = sourcePort.shape === "many";
    const targetSequence = targetPort.shape === "many";
    dockedPipeIds.add(pipe.id);
    dockedJoins.push({
      pipeId: pipe.id,
      sourceCardId: pipe.sourceCardId,
      sourcePortId: pipe.sourcePortId,
      targetCardId: pipe.targetCardId,
      targetPortId: pipe.targetPortId,
      seamCol,
      row,
      seamPoint: { x: seamCol * CELL_SIZE, y: (row + 0.5) * CELL_SIZE },
      color: resolveColor(sourcePort.artifactTypeId, sourcePort),
      sequence: sourceSequence || targetSequence,
      sourceSequence,
      targetSequence,
      enabled: pipe.enabled ?? true,
      projectionLabel: pipe.projectionLabel ?? null,
      conversionLabel: pipe.conversionLabel ?? null,
    });
  }

  return { dockedJoins, routablePipes, dockedPipeIds, seamPipeIds, seamRoutes };
}
