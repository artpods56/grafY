import { nearestFreeSpot } from "./cleanup/search";
import {
  ARTIFACT_CARD_OUTPUT_PORT_ID,
  FIRST_PORT_ROW,
  type CellCardModel,
} from "./cell-model";
import type { CellOriginLink } from "./cell-pipe-adapter";

type DirectCard = CellCardModel & {
  originSource: NonNullable<CellCardModel["originSource"]>;
};

/** A label for the references held directly on a port. These boxes exist only
 * in the scene. The pipe edits the original input, including its list mode. */
export function directOriginCards(
  content: readonly CellCardModel[],
  links: readonly CellOriginLink[],
): DirectCard[] {
  const sources: DirectCard[] = [];
  if (!links.some((link) => link.direct)) return sources;
  const byId = new Map(content.map((card) => [card.id, card]));
  const obstacles = content.map((card) => ({
    row: card.row,
    col: card.col,
    width: card.widthCells,
    height: card.heightCells,
  }));
  for (const link of links) {
    const direct = link.direct;
    if (!direct?.names.length) continue;
    const target = byId.get(link.targetCardId);
    const input = target?.ports.find(
      (port) => port.direction === "input" && port.id === link.targetPortId,
    );
    if (!target || !input || byId.has(link.sourceCardId)) continue;
    const width = 10;
    const height = 3;
    const col = target.col - width - 4;
    const row = target.row + input.rowOffset - FIRST_PORT_ROW;
    const point = nearestFreeSpot({ col, row, width, height }, obstacles, {
      gap: 1,
      keepsGap: true,
      maxCol: col,
    });
    obstacles.push({ ...point, width, height });
    sources.push({
      id: link.sourceCardId,
      kind: "origin",
      originSource: {
        targetCardId: target.id,
        pipeId: link.id,
        names: direct.names,
      },
      subtitle: direct.names[0]!,
      title: direct.sequence
        ? `${direct.typeLabel} · ${direct.names.length} ${direct.names.length === 1 ? "item" : "items"}`
        : direct.typeLabel,
      ...point,
      widthCells: width,
      heightCells: height,
      ports: [
        {
          id: ARTIFACT_CARD_OUTPUT_PORT_ID,
          name: direct.typeLabel,
          direction: "output",
          rowOffset: FIRST_PORT_ROW,
          artifactTypeId: direct.artifactTypeId,
          artifactSchemaVersion: direct.schemaVersion,
          shape: direct.sequence ? "many" : "one",
        },
      ],
    });
  }
  return sources;
}
