import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  indexGraph,
  resolvePortColor,
} from "./cell-canvas-interaction-reducer";
import { detectCellDockedJoins } from "./cell-docking";
import { DEFAULT_CELL_ROUTING as routing } from "./cell-look";
import type { CellCardModel, CellPipeModel, CellPort } from "./cell-model";
import { routeCellGraph } from "./cell-router";
import {
  computeRestingRoutes,
  routingGeometrySignature,
  stabilizeConnectedPorts,
} from "./cell-routing-cache";

vi.mock("./cell-docking", { spy: true });
vi.mock("./cell-router", { spy: true });

const output: CellPort = {
  id: "out",
  name: "Output",
  direction: "output",
  rowOffset: 1,
  artifactTypeId: "scalar.text",
  shape: "one",
};
const input: CellPort = { ...output, id: "in", direction: "input" };
const source: CellCardModel = {
  id: "source",
  title: "Source",
  subtitle: "",
  col: 0,
  row: 1,
  widthCells: 6,
  heightCells: 4,
  ports: [output],
};
const target: CellCardModel = {
  ...source,
  id: "target",
  col: 16,
  ports: [input],
};
const cards = [source, target];
const pipe: CellPipeModel = {
  id: "pipe",
  sourceCardId: source.id,
  sourcePortId: output.id,
  targetCardId: target.id,
  targetPortId: input.id,
};
const pipes = [pipe];

describe("computeRestingRoutes", () => {
  const previous = computeRestingRoutes(
    null,
    cards,
    pipes,
    resolvePortColor,
    false,
    routing,
  );

  beforeEach(() => {
    vi.mocked(detectCellDockedJoins).mockClear();
    vi.mocked(routeCellGraph).mockClear();
  });

  it("skips docking and routing for rebuilt models and changes to card text, status and resize controls", () => {
    const updated = cards.map((card) => ({
      ...card,
      title: "Edited",
      subtitle: "New subtitle",
      status: "done" as const,
      resizable: false,
      resizeBounds: { minWidthCells: 4, minHeightCells: 3 },
      ports: card.ports.map((port) => ({ ...port, name: "Renamed" })),
    }));

    const result = computeRestingRoutes(
      previous,
      updated,
      [
        {
          targetPortId: pipe.targetPortId,
          sourcePortId: pipe.sourcePortId,
          sourceCardId: pipe.sourceCardId,
          targetCardId: pipe.targetCardId,
          id: pipe.id,
        },
      ],
      resolvePortColor,
      false,
      { ...routing },
    );

    expect(result).toBe(previous);
    expect(result.layout.pipes.has(pipe.id)).toBe(true);
    expect(detectCellDockedJoins).not.toHaveBeenCalled();
    expect(routeCellGraph).not.toHaveBeenCalled();
  });

  it.each([
    { id: "renamed" },
    { col: 2 },
    { row: -3 },
    { heightCells: 7 },
    { widthCells: 7 },
    { ports: [output, input] },
    { ports: [{ ...output, rowOffset: 2 }] },
    { ports: [{ ...output, direction: "input" }] },
    { ports: [{ ...output, id: "renamed" }] },
    { ports: [{ ...output, shape: "many" }] },
    { ports: [{ ...output, artifactTypeId: "image.raster" }] },
  ] satisfies Partial<CellCardModel>[])(
    "reroutes after a card or port change (%j)",
    (change) => {
      const updated = [{ ...source, ...change }, target];

      const result = computeRestingRoutes(
        previous,
        updated,
        pipes,
        resolvePortColor,
        false,
        routing,
      );

      expect(result.signature).not.toBe(previous.signature);
      expect(routeCellGraph).toHaveBeenCalledTimes(1);
      expect(detectCellDockedJoins).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [true, routing],
    [false, { ...routing, exits: "side" }],
    [false, { ...routing, underCards: "avoid" }],
    [false, { ...routing, depth: false }],
  ] as const)("reroutes with punched=%s and routing %j", (punched, options) => {
    const result = computeRestingRoutes(
      previous,
      cards,
      pipes,
      resolvePortColor,
      punched,
      options,
    );

    expect(result.signature).not.toBe(previous.signature);
    expect(routeCellGraph).toHaveBeenCalledTimes(1);
  });

  it.each([
    { id: "renamed" },
    { sourceCardId: "another" },
    { sourcePortId: "another" },
    { targetCardId: "another" },
    { targetPortId: "another" },
    { enabled: false },
    { projectionLabel: "Title" },
    { conversionLabel: "Text" },
    { incompatible: true },
    { color: "red" },
    { sequence: true },
    { sourceSequence: true },
    { targetSequence: true },
  ])("refreshes routes and docking after a pipe edit (%j)", (change) => {
    const updated = [{ ...pipe, ...change }];

    const result = computeRestingRoutes(
      previous,
      cards,
      updated,
      resolvePortColor,
      false,
      routing,
    );

    expect(result.signature).not.toBe(previous.signature);
    expect(result.docking.routablePipes).toEqual(updated);
    expect(routeCellGraph).toHaveBeenCalledTimes(1);
  });

  it("adds a punched seam to the routed layout and drops it when disconnected", () => {
    const neighbor = { ...target, id: "neighbor", col: source.widthCells };
    const foreground = [...cards, neighbor];
    const seam = { ...pipe, id: "seam", targetCardId: neighbor.id };
    const previous = computeRestingRoutes(
      null,
      foreground,
      pipes,
      resolvePortColor,
      true,
      routing,
    );

    const connected = computeRestingRoutes(
      previous,
      foreground,
      [...pipes, seam],
      resolvePortColor,
      true,
      routing,
    );

    expect(connected.signature).not.toBe(previous.signature);
    expect(connected.docking.routablePipes).toEqual(pipes);
    expect(connected.layout.pipes.size).toBe(2);
    expect(connected.layout.pipes.get(seam.id)).toBe(
      connected.docking.seamRoutes.get(seam.id),
    );

    const disconnected = computeRestingRoutes(
      connected,
      foreground,
      pipes,
      resolvePortColor,
      true,
      routing,
    );

    expect(disconnected.layout.pipes.has(seam.id)).toBe(false);
    expect(disconnected.layout.pipes.has(pipe.id)).toBe(true);
  });

  it("uses the service color when a docked port changes kind without changing artifact type", () => {
    const neighbor = { ...target, col: source.widthCells };
    const previous = computeRestingRoutes(
      null,
      [source, neighbor],
      pipes,
      resolvePortColor,
      false,
      routing,
    );
    const service: CellPort = { ...output, kind: "service" };

    const result = computeRestingRoutes(
      previous,
      [{ ...source, ports: [service] }, neighbor],
      pipes,
      resolvePortColor,
      false,
      routing,
    );

    const join = result.docking.dockedJoins[0];
    expect(join?.color).toBe(resolvePortColor(service.artifactTypeId, service));
    expect(join?.color).not.toBe(previous.docking.dockedJoins[0]?.color);
  });

  it("preserves card, port and pipe order in the signature", () => {
    const both = { ...source, ports: [input, output] };
    const pair = [pipe, { ...pipe, id: "second" }];
    const original = routingGeometrySignature(
      [both, target],
      pair,
      false,
      routing,
    );

    const reorderedCards = routingGeometrySignature(
      [target, both],
      pair,
      false,
      routing,
    );
    const reorderedPorts = routingGeometrySignature(
      [{ ...both, ports: [output, input] }, target],
      pair,
      false,
      routing,
    );
    const reorderedPipes = routingGeometrySignature(
      [both, target],
      pair.toReversed(),
      false,
      routing,
    );

    expect(reorderedCards).not.toBe(original);
    expect(reorderedPorts).not.toBe(original);
    expect(reorderedPipes).not.toBe(original);
  });
});

describe("stabilizeConnectedPorts", () => {
  it("retains the map across index rebuilds even if the connections arrive in another order", () => {
    const second = { ...pipe, id: "second", targetPortId: "other" };
    const previous = indexGraph(
      { cards, pipes: [pipe, second] },
      {},
    ).connectedPortIdsByCardId;
    const next = indexGraph(
      { cards, pipes: [second, pipe] },
      {},
    ).connectedPortIdsByCardId;

    const first = stabilizeConnectedPorts(null, previous);
    const result = stabilizeConnectedPorts(first, next);

    expect(first).toBe(previous);
    expect(result).toBe(previous);
  });

  it("reuses unaffected port sets when adding and removing a connection", () => {
    const newTarget = { ...target, id: "another" };
    const second = { ...pipe, id: "second", targetCardId: newTarget.id };
    const previous = indexGraph({ cards, pipes }, {}).connectedPortIdsByCardId;
    const next = indexGraph(
      { cards: [...cards, newTarget], pipes: [...pipes, second] },
      {},
    ).connectedPortIdsByCardId;

    const result = stabilizeConnectedPorts(previous, next);

    expect(result).not.toBe(previous);
    expect(result.get(source.id)).toBe(previous.get(source.id));
    expect(result.get(target.id)).toBe(previous.get(target.id));
    expect(result.get(newTarget.id)).toEqual(new Set(["input:in"]));

    const restored = stabilizeConnectedPorts(
      result,
      indexGraph({ cards, pipes }, {}).connectedPortIdsByCardId,
    );

    expect(restored.has(newTarget.id)).toBe(false);
    expect(restored.get(target.id)).toBe(previous.get(target.id));
  });

  it("replaces a set when the connected port changes but the count stays the same", () => {
    const previous = indexGraph({ cards, pipes }, {}).connectedPortIdsByCardId;
    const next = indexGraph(
      { cards, pipes: [{ ...pipe, targetPortId: "other" }] },
      {},
    ).connectedPortIdsByCardId;

    const result = stabilizeConnectedPorts(previous, next);

    expect(result.get(source.id)).toBe(previous.get(source.id));
    expect(result.get(target.id)).toBe(next.get(target.id));
    expect(result.get(target.id)).toEqual(new Set(["input:other"]));
  });
});
