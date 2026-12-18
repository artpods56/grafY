// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_NODE_TYPE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { CellExecutionAppendixOutput } from "../../cell-canvas/cell-contracts";
import { cellToWorldOrigin } from "../../cell-canvas/cell-model";
import {
  OUTPUT_CARD_FOOTPRINT_CELLS,
  OUTPUT_CARD_GAP_CELLS,
  planOutputPortClick,
  useOutputPortClick,
  type OutputPortClickDeps,
} from "./output-port-click";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const STEP = { id: "step", col: 4, row: 2, widthCells: 12, heightCells: 8 };

function viewer(id: string): ArtifactViewerNode {
  return {
    id,
    type: ARTIFACT_VIEWER_NODE_TYPE,
    position: { x: 0, y: 0 },
    data: { layout: null, mode: "artifact", artifactRef: null },
  };
}

function link(
  target: string,
  sourcePortName: string,
  extra: Partial<ArtifactViewerEdge["data"]> = {},
): ArtifactViewerEdge {
  return {
    id: `edge-${target}`,
    type: ARTIFACT_VIEWER_EDGE_TYPE,
    source: STEP.id,
    target,
    data: { sourcePortName, ...extra },
  } as ArtifactViewerEdge;
}

function viewers(
  nodes: ArtifactViewerNode[],
  edges: ArtifactViewerEdge[],
): ArtifactViewerCanvasState {
  return {
    nodes,
    edges,
    annotations: [],
  } as unknown as ArtifactViewerCanvasState;
}

describe("planOutputPortClick", () => {
  it("reveals the output card fed by that port", () => {
    expect(
      planOutputPortClick({
        stepId: STEP.id,
        port: "text",
        viewers: viewers(
          [viewer("other"), viewer("card")],
          [link("other", "blocks"), link("card", "text")],
        ),
        cards: [STEP],
      }),
    ).toEqual({ kind: "reveal", cardId: "card" });
  });

  it("prefers a card fed the whole output over a projected one", () => {
    expect(
      planOutputPortClick({
        stepId: STEP.id,
        port: "text",
        viewers: viewers(
          [viewer("field"), viewer("whole")],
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
      planOutputPortClick({
        stepId: STEP.id,
        port: "text",
        viewers: viewers([], [link("gone", "text")]),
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

  it("moves the placed card off a card already beside the step", () => {
    const blocker = {
      id: "blocker",
      col: STEP.col + STEP.widthCells + OUTPUT_CARD_GAP_CELLS,
      row: STEP.row,
      widthCells: 10,
      heightCells: 10,
    };
    const plan = planOutputPortClick({
      stepId: STEP.id,
      port: "text",
      viewers: viewers([], []),
      cards: [STEP, blocker],
    });
    expect(plan?.kind).toBe("place");
    if (plan?.kind !== "place") return;
    const col = plan.origin.x / 25;
    const row = plan.origin.y / 25;
    const overlaps =
      col < blocker.col + blocker.widthCells &&
      blocker.col < col + OUTPUT_CARD_FOOTPRINT_CELLS.widthCells &&
      row < blocker.row + blocker.heightCells &&
      blocker.row < row + OUTPUT_CARD_FOOTPRINT_CELLS.heightCells;
    expect(overlaps).toBe(false);
  });

  it("does nothing for a step that is not on the canvas", () => {
    expect(
      planOutputPortClick({
        stepId: "missing",
        port: "text",
        viewers: viewers([], []),
        cards: [STEP],
      }),
    ).toBeNull();
  });
});

describe("useOutputPortClick", () => {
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

  function mount(initial: OutputPortClickDeps) {
    const handlers: Array<ReturnType<typeof useOutputPortClick>> = [];
    function Probe(props: OutputPortClickDeps) {
      handlers.push(useOutputPortClick(props));
      return null;
    }
    const root = createRoot(document.createElement("div"));
    roots.push(root);
    const render = (deps: OutputPortClickDeps) =>
      React.act(() => root.render(React.createElement(Probe, deps)));
    render(initial);
    return { click: () => handlers.at(-1)!(STEP.id, TEXT), render };
  }

  function handle() {
    return {
      fitCards: vi.fn(),
      viewportHandle: { getViewport: () => ({ x: 0, y: 0, zoom: 0.8 }) },
    } as unknown as CellCanvasHandle & { fitCards: ReturnType<typeof vi.fn> };
  }

  it("holds and centres the bound card at the current zoom", () => {
    const canvas = handle();
    const selectOnly = vi.fn();
    const placeOutputCard = vi.fn(() => null);
    const beforeReveal = vi.fn();
    const { click } = mount({
      artifactViewers: viewers([viewer("card")], [link("card", "text")]),
      cards: [STEP],
      canvasSelection: { selectOnly },
      cellCanvasHandle: canvas,
      placeOutputCard,
      beforeReveal,
    });
    click();
    click();
    expect(beforeReveal).toHaveBeenCalledTimes(2);
    expect(selectOnly).toHaveBeenCalledWith({ viewerIds: ["card"] });
    expect(canvas.fitCards).toHaveBeenCalledWith(["card"], 0.3, 0.8, "glide");
    expect(placeOutputCard).not.toHaveBeenCalled();
  });

  it("places a card beside the step and centres it once the canvas has it", () => {
    const canvas = handle();
    const placeOutputCard = vi.fn(() => "placed");
    const deps: OutputPortClickDeps = {
      artifactViewers: viewers([], []),
      cards: [STEP],
      canvasSelection: { selectOnly: vi.fn() },
      cellCanvasHandle: canvas,
      placeOutputCard,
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

  it("opens Review for a reviewable output instead of revealing a card", () => {
    const canvas = handle();
    const selectOnly = vi.fn();
    const placeOutputCard = vi.fn(() => null);
    const beforeReveal = vi.fn();
    const openReview = vi.fn(() => true);
    const { click } = mount({
      artifactViewers: viewers([viewer("card")], [link("card", "text")]),
      cards: [STEP],
      canvasSelection: { selectOnly },
      cellCanvasHandle: canvas,
      placeOutputCard,
      beforeReveal,
      openReview,
    });
    click();
    expect(openReview).toHaveBeenCalledWith(STEP.id, TEXT);
    expect(beforeReveal).not.toHaveBeenCalled();
    expect(selectOnly).not.toHaveBeenCalled();
    expect(placeOutputCard).not.toHaveBeenCalled();
  });

  it("keeps reveal for an output Review does not read", () => {
    const canvas = handle();
    const selectOnly = vi.fn();
    const { click } = mount({
      artifactViewers: viewers([viewer("card")], [link("card", "text")]),
      cards: [STEP],
      canvasSelection: { selectOnly },
      cellCanvasHandle: canvas,
      placeOutputCard: vi.fn(() => null),
      openReview: () => false,
    });
    click();
    expect(selectOnly).toHaveBeenCalledWith({ viewerIds: ["card"] });
  });
});
