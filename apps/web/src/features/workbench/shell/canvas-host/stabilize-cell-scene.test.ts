import { describe, expect, it, vi } from "vitest";

import type {
  CellCardModel,
  CellPipeModel,
  CellPort,
} from "../../cell-canvas/cell-model";
import {
  stabilizeCellScene,
  type WorkbenchCellScene,
} from "./stabilize-cell-scene";

const output: CellPort = {
  id: "out",
  name: "Result",
  direction: "output",
  rowOffset: 1,
  artifactTypeId: "file.png",
  shape: "one",
};

function scene(rawValue?: unknown): WorkbenchCellScene {
  const step: CellCardModel = {
    id: "step",
    title: "Step",
    subtitle: "",
    kind: "operator",
    status: "idle",
    col: 0,
    row: 0,
    widthCells: 12,
    heightCells: 5,
    resizable: true,
    resizeBounds: { minWidthCells: 4, minHeightCells: 3 },
    ports: [{ ...output }],
  };
  const previews: CellCardModel[] = ["left", "right"].map((id, row) => ({
    ...step,
    id,
    row: row * 10,
    col: 20,
    kind: "artifact",
    ports: [{ ...output, id: "in", direction: "input" }],
  }));
  const pipes = previews.map(({ id }) => ({
    id: `to-${id}`,
    sourceCardId: "step",
    sourcePortId: "out",
    targetCardId: id,
    targetPortId: "in",
  }));
  const artifact = {
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "file.png",
    typeLabel: "Image",
  } as const;
  return {
    graph: { cards: [step, ...previews], pipes },
    surfaceById: {
      step: {
        kind: "operator",
        configFields: [
          { id: "data", label: "Data", kind: "schema", value: "", rawValue },
        ],
      },
      left: { ...artifact },
      right: { ...artifact },
    },
  };
}

describe("stabilizeCellScene", () => {
  it("returns the first scene as built", () => {
    const next = scene();

    const result = stabilizeCellScene(null, next);

    expect(result).toBe(next);
  });

  it("reuses the entire scene across equal nested values and collections", () => {
    const callback = vi.fn();
    const previous = scene({
      callback,
      values: new Map([["key", [null, { value: undefined }]]]),
      ids: new Set(["a", "b"]),
    });
    const next = scene({
      ids: new Set(["b", "a"]),
      values: new Map([["key", [null, { value: undefined }]]]),
      callback,
    });

    const result = stabilizeCellScene(previous, next);

    expect(result).toBe(previous);
  });

  it.each([
    [{ value: undefined }, {}],
    [null, undefined],
    [new Map([["key", [1]]]), new Map([["key", [2]]])],
    [new Map([["a", undefined]]), new Map([["b", undefined]])],
    [new Set(["a"]), new Set(["b"])],
    [new Date(0), new Date(1)],
  ])("keeps a config edit local to its surface (%#)", (before, after) => {
    const previous = scene(before);
    const next = scene(after);

    const result = stabilizeCellScene(previous, next);

    expect(result.graph).toBe(previous.graph);
    expect(result.surfaceById.step).toBe(next.surfaceById.step);
    expect(result.surfaceById.left).toBe(previous.surfaceById.left);
    expect(result.surfaceById.right).toBe(previous.surfaceById.right);
  });

  it("uses the current callback even when all other props match", () => {
    const previous = scene();
    previous.surfaceById.step = { kind: "operator", onCancelRun: vi.fn() };
    const next = scene();
    const onCancelRun = vi.fn();
    next.surfaceById.step = { kind: "operator", onCancelRun };

    const result = stabilizeCellScene(previous, next);

    expect(result.surfaceById.step).toBe(next.surfaceById.step);
    expect(result.surfaceById.step).toMatchObject({ onCancelRun });
    expect(result.graph).toBe(previous.graph);
  });

  it("falls back to the new surface for cyclic input", () => {
    const a: unknown[] = [];
    const b: unknown[] = [];
    a.push(a);
    b.push(b);
    const previous = scene(a);
    const next = scene(b);

    const result = stabilizeCellScene(previous, next);

    expect(result.surfaceById.step).toBe(next.surfaceById.step);
  });

  it.each([
    { col: 2, row: 7 },
    { widthCells: 15, heightCells: 6 },
    { resizeBounds: { minWidthCells: 4, minHeightCells: 5 } },
    { resizable: false },
    { ports: [{ ...output, rowOffset: 3 }] },
    { ports: [{ ...output, name: "Changed" }] },
    { title: "Changed" },
    { subtitle: "Changed" },
    { status: "working" },
    { kind: "collection" },
  ] satisfies Partial<CellCardModel>[])(
    "applies a card edit without replacing its neighbors (%j)",
    (change) => {
      const previous = scene();
      const next = scene();
      next.graph.cards = next.graph.cards.map((card) =>
        card.id === "step" ? { ...card, ...change } : card,
      );

      const result = stabilizeCellScene(previous, next);

      expect(result.graph.cards[0]).toBe(next.graph.cards[0]);
      expect(result.graph.cards[0]).toMatchObject(change);
      expect(result.graph.cards[1]).toBe(previous.graph.cards[1]);
      expect(result.graph.cards[2]).toBe(previous.graph.cards[2]);
      expect(result.graph.pipes).toBe(previous.graph.pipes);
      expect(result.surfaceById).toBe(previous.surfaceById);
    },
  );

  it.each([
    { enabled: false },
    { projectionLabel: "Title" },
    { conversionLabel: "Text" },
    { sourcePortLabel: "Output" },
    { collectionMode: "map" },
    { incompatible: true },
    { removeLabel: "Disconnect" },
    { targetPortId: "other" },
  ] satisfies Partial<CellPipeModel>[])(
    "updates only the edited pipe (%j)",
    (change) => {
      const previous = scene();
      const next = scene();
      next.graph.pipes = next.graph.pipes.map((pipe, index) =>
        index === 0 ? { ...pipe, ...change } : pipe,
      );

      const result = stabilizeCellScene(previous, next);

      expect(result.graph.pipes[0]).toBe(next.graph.pipes[0]);
      expect(result.graph.pipes[1]).toBe(previous.graph.pipes[1]);
      expect(result.graph.cards).toBe(previous.graph.cards);
      expect(result.surfaceById).toBe(previous.surfaceById);
    },
  );

  it("follows the new order while sharing entries by id", () => {
    const previous = scene();
    const next = scene();
    next.graph.cards = next.graph.cards.toReversed();
    next.graph.pipes = next.graph.pipes.toReversed();

    const result = stabilizeCellScene(previous, next);

    expect(result.graph.cards[0]).toBe(previous.graph.cards[2]);
    expect(result.graph.pipes[0]).toBe(previous.graph.pipes[1]);
    expect(result.surfaceById).toBe(previous.surfaceById);
  });

  it("drops removed entries and accepts them again on reinsertion", () => {
    const previous = scene();
    const next = scene();
    next.graph.cards = next.graph.cards.slice(0, 2);
    next.graph.pipes = next.graph.pipes.slice(0, 1);
    delete next.surfaceById.right;

    const removed = stabilizeCellScene(previous, next);

    expect(removed).toEqual(next);
    expect(removed.graph.pipes[0]).toBe(previous.graph.pipes[0]);
    expect(removed.surfaceById.left).toBe(previous.surfaceById.left);

    const restored = stabilizeCellScene(removed, scene());

    expect(restored).toEqual(previous);
    expect(restored.surfaceById.left).toBe(removed.surfaceById.left);
  });
});
