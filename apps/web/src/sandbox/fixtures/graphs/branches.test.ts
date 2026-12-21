import { describe, expect, it } from "vitest";
import { portsCanConnect } from "@/features/workbench/authoring/connection-routes";
import { portMetaForPort } from "@/features/workbench/authoring/types";
import { cellGraphFromAuthoredDocument } from "@/features/workbench/cell-canvas/cell-document-adapter";
import {
  portCell,
  type CellCardModel,
  type CellCoord,
  type CellPipeModel,
  type CellPort,
} from "@/features/workbench/cell-canvas/cell-model";
import { routeCellGraph } from "@/features/workbench/cell-canvas/cell-router";
import { BRANCH_NODE_IDS, branchesDocument } from "./branches";
import { nodeFixtureRegistry } from "./canvas-nodes";

const scene = cellGraphFromAuthoredDocument(
  branchesDocument,
  nodeFixtureRegistry,
);
const cardsById = new Map(scene.graph.cards.map((card) => [card.id, card]));

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing ${label}`);
  return value;
}

function node(id: string) {
  return required(
    branchesDocument.nodes.find((candidate) => candidate.id === id),
    `node ${id}`,
  );
}

function card(id: string): CellCardModel {
  return required(cardsById.get(id), `card ${id}`);
}

function pipe(id: string): CellPipeModel {
  return required(
    scene.graph.pipes.find((candidate) => candidate.id === id),
    `pipe ${id}`,
  );
}

function port(
  cardId: string,
  portId: string,
  direction: CellPort["direction"],
): CellPort {
  return required(
    card(cardId).ports.find(
      (candidate) =>
        candidate.id === portId && candidate.direction === direction,
    ),
    `${direction} port ${portId} on ${cardId}`,
  );
}

function registryPort(
  nodeId: string,
  portId: string,
  direction: CellPort["direction"],
) {
  const authored = node(nodeId);
  const spec = required(
    nodeFixtureRegistry.nodes.find(
      (candidate) =>
        candidate.operator_id === authored.operator_id &&
        candidate.operator_version === authored.operator_version,
    ),
    `registry spec ${nodeId}`,
  );
  const ports = direction === "output" ? spec.outputs : spec.inputs;
  return required(
    ports.find((candidate) => candidate.name === portId),
    `${direction} registry port ${portId} on ${nodeId}`,
  );
}

function endpointCell(pipe: CellPipeModel, end: "source" | "target") {
  const source = end === "source";
  const cardId = source ? pipe.sourceCardId : pipe.targetCardId;
  const portId = source ? pipe.sourcePortId : pipe.targetPortId;
  return portCell(
    card(cardId),
    port(cardId, portId, source ? "output" : "input"),
  );
}

describe("branches fixture", () => {
  it("preserves identifiers and recorded operators", () => {
    expect(
      branchesDocument.nodes.map(({ id, operator_id }) => [id, operator_id]),
    ).toEqual([
      [BRANCH_NODE_IDS.text, "text.input"],
      [BRANCH_NODE_IDS.contactSchema, "schema.builder"],
      [BRANCH_NODE_IDS.companySchema, "schema.builder"],
      [BRANCH_NODE_IDS.contactExtract, "extract.structured"],
      [BRANCH_NODE_IDS.companyExtract, "extract.structured"],
    ]);
    expect([
      card(BRANCH_NODE_IDS.contactSchema).title,
      card(BRANCH_NODE_IDS.companySchema).title,
    ]).toEqual(["Schema Builder", "Schema Builder"]);
    expect(scene.graph.pipes).toMatchObject(
      branchesDocument.edges.map((edge) => ({
        id: edge.id,
        sourceCardId: edge.from_node,
        sourcePortId: edge.from_port,
        targetCardId: edge.to_node,
        targetPortId: edge.to_port,
      })),
    );
    expect(Object.keys(scene.surfaceById).sort()).toEqual(
      branchesDocument.nodes.map(({ id }) => id).sort(),
    );
  });

  it("keeps every adapted pipe compatible with its registry ports", () => {
    for (const edge of branchesDocument.edges) {
      const source = registryPort(edge.from_node, edge.from_port, "output");
      const target = registryPort(edge.to_node, edge.to_port, "input");
      expect(
        portsCanConnect(portMetaForPort(source), portMetaForPort(target)),
        edge.id,
      ).toBe(true);
      expect(pipe(edge.id).incompatible).not.toBe(true);
      expect(port(edge.to_node, edge.to_port, "input")).toMatchObject({
        id: edge.to_port,
        direction: "input",
      });
    }
  });

  it("preserves geometry with disjoint cards and wire gutters", () => {
    const cards = scene.graph.cards;
    expect(cards.map(({ id, col, row }) => [id, col, row])).toEqual([
      [BRANCH_NODE_IDS.text, 0, 10],
      [BRANCH_NODE_IDS.contactSchema, 18, 0],
      [BRANCH_NODE_IDS.companySchema, 18, 24],
      [BRANCH_NODE_IDS.contactExtract, 36, 4],
      [BRANCH_NODE_IDS.companyExtract, 36, 26],
    ]);
    for (const [index, left] of cards.entries()) {
      for (const right of cards.slice(index + 1)) {
        const separated =
          left.col + left.widthCells <= right.col ||
          right.col + right.widthCells <= left.col ||
          left.row + left.heightCells <= right.row ||
          right.row + right.heightCells <= left.row;
        expect(separated, `${left.id} overlaps ${right.id}`).toBe(true);
      }
    }
    const columns = [...new Set(cards.map(({ col }) => col))].sort(
      (a, b) => a - b,
    );
    for (const [index, col] of columns.entries()) {
      const previous = columns[index - 1];
      if (previous === undefined) continue;
      const previousRight = Math.max(
        ...cards
          .filter((candidate) => candidate.col === previous)
          .map((candidate) => candidate.col + candidate.widthCells),
      );
      expect(col - previousRight).toBeGreaterThanOrEqual(4);
    }
    expect(node(BRANCH_NODE_IDS.contactSchema).config).not.toEqual(
      node(BRANCH_NODE_IDS.companySchema).config,
    );
  });

  it("routes around a middle card with underCards avoid", () => {
    const adapted = pipe("shared-text-to-contact");
    const routed = required(
      routeCellGraph(scene.graph, {
        exits: "side",
        underCards: "avoid",
        depth: true,
      }).pipes.get(adapted.id),
      `routed ${adapted.id}`,
    );
    const obstacle = card(BRANCH_NODE_IDS.contactSchema);
    const source = endpointCell(adapted, "source");
    const target = endpointCell(adapted, "target");
    const inColumns = ({ col }: CellCoord) =>
      col >= obstacle.col && col < obstacle.col + obstacle.widthCells;
    const inRows = (row: number) =>
      row >= obstacle.row && row < obstacle.row + obstacle.heightCells;
    expect([source.row, target.row].every(inRows)).toBe(true);
    expect(
      routed.cellPath.some((cell) => inColumns(cell) && inRows(cell.row)),
    ).toBe(false);
    expect(
      routed.cellPath.some((cell) => inColumns(cell) && !inRows(cell.row)),
    ).toBe(true);
    expect(routed.cellPath.length).toBeGreaterThan(2);
  });
});
