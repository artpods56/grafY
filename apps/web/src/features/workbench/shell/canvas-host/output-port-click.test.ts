// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ARTIFACT_CARD_EDGE_TYPE,
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "../../artifacts/card-presentation";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { CellExecutionAppendixOutput } from "../../cell-canvas/cell-contracts";
import { cellToWorldOrigin } from "../../cell-canvas/cell-model";
import {
  OUTPUT_CARD_GAP_CELLS,
  planOutputPlacement,
  usePlaceOutputPort,
  type OutputPlacementDeps,
} from "./output-port-click";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const STEP = { id: "step", col: 4, row: 2, widthCells: 12, heightCells: 8 };

function cardNode(id: string): ArtifactCardNode {
  return {
    id,
    type: ARTIFACT_CARD_NODE_TYPE,
    position: { x: 0, y: 0 },
    data: { layout: null, mode: "artifact", artifactRef: null },
  };
}

function link(
  target: string,
  sourcePortName: string,
  extra: Partial<ArtifactCardEdge["data"]> = {},
): ArtifactCardEdge {
  return {
    id: `edge-${target}`,
    type: ARTIFACT_CARD_EDGE_TYPE,
    source: STEP.id,
    target,
    data: { sourcePortName, ...extra },
  } as ArtifactCardEdge;
}

function makeCardLayer(
  nodes: ArtifactCardNode[],
  edges: ArtifactCardEdge[],
): ArtifactCardCanvasState {
  return {
    nodes,
    edges,
    notes: [],
  } as unknown as ArtifactCardCanvasState;
}

describe("planOutputPlacement", () => {
  it("reveals the output card fed by that port", () => {
    expect(
      planOutputPlacement({
        stepId: STEP.id,
        port: "text",
        cardLayer: makeCardLayer(
          [cardNode("other"), cardNode("card")],
          [link("other", "blocks"), link("card", "text")],
        ),
        cards: [STEP],
      }),
    ).toEqual({ kind: "reveal", cardId: "card" });
  });

  it("prefers a card fed the whole output over a projected one", () => {
    expect(
      planOutputPlacement({
        stepId: STEP.id,
        port: "text",
        cardLayer: makeCardLayer(
          [cardNode("field"), cardNode("whole")],
          [
            link("field", "text", { projection: { path: ["title"] } }),
            link("whole", "text"),
          ],
        ),
        cards: [STEP],
      }),
    ).toEqual({ kind: "reveal", cardId: "whole" });
  });

  it("ignores a link whose card is gone and places one beside the step", () => {
    expect(
      planOutputPlacement({
        stepId: STEP.id,
        port: "text",
        cardLayer: makeCardLayer([], [link("gone", "text")]),
        cards: [STEP],
      }),
    ).toEqual({
      kind: "place",
      origin: cellToWorldOrigin(
        STEP.col + STEP.widthCells + OUTPUT_CARD_GAP_CELLS,
        STEP.row,
      ),
    });
  });

  it.each([
    ["text", 10, 6, 0, 0],
    ["table", 24, 14, 11, 0],
    ["eval-summary", 24, 14, 0, 7],
    ["map", 18, 14, 11, 6],
    ["image", 10, 14, 0, 10],
  ] as const)(
    "leaves room for a %s output to render",
    (previewKind, width, height, dx, dy) => {
      const blocker = {
        id: "blocker",
        col: STEP.col + STEP.widthCells + OUTPUT_CARD_GAP_CELLS + dx,
        row: STEP.row + dy,
        widthCells: 10,
        heightCells: 10,
      };
      const plan = planOutputPlacement({
        stepId: STEP.id,
        port: "output",
        previewKind,
        cardLayer: makeCardLayer([], []),
        cards: [STEP, blocker],
      });
      expect(plan?.kind).toBe("place");
      if (plan?.kind !== "place") return;
      const col = plan.origin.x / 25;
      const row = plan.origin.y / 25;
      const overlaps =
        col <= blocker.col + blocker.widthCells &&
        blocker.col <= col + width &&
        row <= blocker.row + blocker.heightCells &&
        blocker.row <= row + height;
      expect(overlaps).toBe(false);
    },
  );

  it("uses free space beyond the graph if the local search is exhausted", () => {
    const crowded = {
      id: "group",
      col: -70,
      row: -80,
      widthCells: 180,
      heightCells: 165,
    };
    const plan = planOutputPlacement({
      stepId: STEP.id,
      port: "output",
      previewKind: "table",
      cardLayer: makeCardLayer([], []),
      cards: [STEP, crowded],
    });
    expect(plan).toEqual({
      kind: "place",
      origin: cellToWorldOrigin(
        crowded.col + crowded.widthCells + OUTPUT_CARD_GAP_CELLS,
        STEP.row,
      ),
    });
  });

  it("does nothing for a step that is not on the canvas", () => {
    expect(
      planOutputPlacement({
        stepId: "missing",
        port: "text",
        cardLayer: makeCardLayer([], []),
        cards: [STEP],
      }),
    ).toBeNull();
  });
});

describe("usePlaceOutputPort", () => {
  const TEXT: CellExecutionAppendixOutput = {
    port: "text",
    label: "Text",
    count: 1,
    kind: "single",
    typeLabel: null,
    artifactIds: ["a"],
  };
  const roots: Root[] = [];

  afterEach(() => {
    React.act(() => {
      for (const root of roots.splice(0)) root.unmount();
    });
  });

  function mount(initial: OutputPlacementDeps) {
    const handlers: Array<ReturnType<typeof usePlaceOutputPort>> = [];
    function Probe(props: OutputPlacementDeps) {
      handlers.push(usePlaceOutputPort(props));
      return null;
    }
    const root = createRoot(document.createElement("div"));
    roots.push(root);
    const render = (deps: OutputPlacementDeps) =>
      React.act(() => root.render(React.createElement(Probe, deps)));
    render(initial);
    return { click: () => handlers.at(-1)!(STEP.id, TEXT), render, handlers };
  }

  function handle() {
    return {
      fitCards: vi.fn(),
      viewportHandle: { getViewport: () => ({ x: 0, y: 0, zoom: 0.8 }) },
    } as unknown as CellCanvasHandle & { fitCards: ReturnType<typeof vi.fn> };
  }

  it("keeps the handler and reveals a card linked since the last render", () => {
    const deps: OutputPlacementDeps = {
      cardLayer: makeCardLayer([], []),
      cards: [STEP],
      graphOf: () => null,
      canvasSelection: { selectOnly: vi.fn() },
      cellCanvasHandle: handle(),
      placeOutputCard: vi.fn(),
      reveal: vi.fn(),
    };
    const { render, handlers } = mount(deps);
    const place = handlers[0]!;

    render({
      ...deps,
      cardLayer: makeCardLayer([cardNode("card")], [link("card", "text")]),
    });
    place(STEP.id, TEXT);

    expect(handlers.at(-1)).toBe(place);
    expect(deps.reveal).toHaveBeenCalledWith("card");
    expect(deps.placeOutputCard).not.toHaveBeenCalled();
  });

  it("holds and centres the bound card at the current zoom", () => {
    const canvas = handle();
    const selectOnly = vi.fn();
    const placeOutputCard = vi.fn(() => null);
    const reveal = vi.fn();
    const { click } = mount({
      cardLayer: makeCardLayer([cardNode("card")], [link("card", "text")]),
      cards: [STEP, { ...STEP, id: "card" }],
      graphOf: () => null,
      canvasSelection: { selectOnly },
      cellCanvasHandle: canvas,
      placeOutputCard,
      reveal,
    });
    click();
    click();
    expect(reveal).toHaveBeenCalledTimes(2);
    expect(reveal).toHaveBeenCalledWith("card");
    expect(selectOnly).toHaveBeenCalledWith({ cardIds: ["card"] });
    expect(canvas.fitCards).toHaveBeenCalledWith(["card"], 0.3, 0.8, "glide");
    expect(placeOutputCard).not.toHaveBeenCalled();
  });

  it("places a card beside the step and centres it once the canvas has it", () => {
    const canvas = handle();
    const placeOutputCard = vi.fn(() => "placed");
    const deps: OutputPlacementDeps = {
      cardLayer: makeCardLayer([], []),
      cards: [STEP],
      graphOf: () => null,
      canvasSelection: { selectOnly: vi.fn() },
      cellCanvasHandle: canvas,
      placeOutputCard,
      reveal: vi.fn(),
    };
    const { click, render } = mount(deps);
    click();
    expect(placeOutputCard).toHaveBeenCalledWith(
      STEP.id,
      "text",
      cellToWorldOrigin(
        STEP.col + STEP.widthCells + OUTPUT_CARD_GAP_CELLS,
        STEP.row,
      ),
    );
    expect(deps.reveal).toHaveBeenCalledWith("placed");
    expect(canvas.fitCards).not.toHaveBeenCalled();
    render({
      ...deps,
      cards: [
        STEP,
        { id: "placed", col: 19, row: 2, widthCells: 10, heightCells: 6 },
      ],
    });
    expect(canvas.fitCards).toHaveBeenCalledExactlyOnceWith(
      ["placed"],
      0.3,
      0.8,
      "glide",
    );
  });

  it("unfolds a hidden bound card and waits for it before fitting", () => {
    const canvas = handle();
    const card = { ...STEP, id: "card" };
    const deps: OutputPlacementDeps = {
      cardLayer: makeCardLayer([cardNode("card")], [link("card", "text")]),
      cards: [STEP, card],
      visibleCards: [STEP],
      graphOf: () => null,
      canvasSelection: { selectOnly: vi.fn() },
      cellCanvasHandle: canvas,
      placeOutputCard: vi.fn(),
      reveal: vi.fn(),
    };
    const { click, render } = mount(deps);
    click();
    expect(deps.reveal).toHaveBeenCalledWith("card");
    expect(deps.placeOutputCard).not.toHaveBeenCalled();
    expect(canvas.fitCards).not.toHaveBeenCalled();
    render({ ...deps, visibleCards: [STEP, card] });
    expect(canvas.fitCards).toHaveBeenCalledExactlyOnceWith(
      ["card"],
      0.3,
      0.8,
      "glide",
    );
  });
});
