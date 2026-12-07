import { expect, it } from "vitest";
import { cellGraphFromAuthoredDocument } from "@/features/workbench/cell-canvas/cell-document-adapter";
import {
  canvasNodesDocument,
  nodeFixtureRegistry,
  readNodeIds,
} from "./canvas-nodes";

it("defaults to Extract structured data and accepts an explicitly empty canvas", () => {
  expect(readNodeIds(null)).toEqual(["extract-structured"]);
  expect(readNodeIds("")).toEqual([]);
});

it("renders the requested catalog nodes and connects their schema ports", () => {
  const ids = readNodeIds(
    "schema-builder,extract-structured,schema-builder,unknown",
  );
  const { graph, surfaceById } = cellGraphFromAuthoredDocument(
    canvasNodesDocument(ids),
    nodeFixtureRegistry,
  );
  expect(graph.cards.map(({ id }) => id)).toEqual([
    "schema-builder",
    "extract-structured",
  ]);
  expect(Object.keys(surfaceById).sort()).toEqual([
    "extract-structured",
    "schema-builder",
  ]);
  expect(graph.pipes).toMatchObject([
    { sourceCardId: "schema-builder", targetCardId: "extract-structured" },
  ]);
  expect(canvasNodesDocument(["schema-builder"]).edges).toEqual([]);
});
