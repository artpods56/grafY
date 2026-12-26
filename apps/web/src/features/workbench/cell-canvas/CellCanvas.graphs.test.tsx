// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CellCanvas } from "./CellCanvas";
import type { CellCardSurfaceData } from "./cell-contracts";
import { CELL_SIZE, type CellGraph } from "./cell-model";
import { withGraphFrames } from "./graph-frame-cards";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => null,
}));

const roots = new Map<Root, HTMLElement>();

afterEach(() => {
  vi.useRealTimers();
  for (const [root, container] of roots) {
    React.act(() => root.unmount());
    container.remove();
  }
  roots.clear();
  document.body.innerHTML = "";
});

/** An empty frame at cols 0..16, rows 0..8; `outside` is beside it. */
const GRAPH: CellGraph = {
  cards: [
    {
      id: "graph:ingest",
      title: "Ingest",
      subtitle: "",
      kind: "graph",
      col: 0,
      row: 0,
      widthCells: 16,
      heightCells: 8,
      resizable: false,
      ports: [],
    },
    {
      id: "inside",
      title: "Inside",
      subtitle: "test.inside",
      kind: "operator",
      col: 3,
      row: 4,
      widthCells: 10,
      heightCells: 6,
      resizable: true,
      ports: [],
    },
    {
      id: "outside",
      title: "Outside",
      subtitle: "test.outside",
      kind: "operator",
      col: 40,
      row: 4,
      widthCells: 10,
      heightCells: 6,
      resizable: true,
      ports: [],
    },
  ],
  pipes: [],
};

const SURFACES = {
  "graph:ingest": {
    kind: "graph",
    graphId: "ingest",
    name: "Ingest",
    color: "slate",
    memberIds: [],
    callerCount: 0,
    callability: [],
    ports: [],
  },
  inside: { kind: "operator", configFields: [] },
  outside: { kind: "operator", configFields: [] },
} satisfies Record<string, CellCardSurfaceData>;

function mount(props: Partial<React.ComponentProps<typeof CellCanvas>>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.set(root, container);
  React.act(() => {
    root.render(
      <CellCanvas
        graph={GRAPH}
        surfaceById={SURFACES}
        autoFitOnMount={false}
        {...props}
      />,
    );
  });
  return container;
}

/** Press `target`, drag it by whole cells, release, and let the settle finish. */
function drag(
  target: Element,
  pointerId: number,
  cols: number,
  rows: number,
  duringDrag?: () => void,
): void {
  const press = { x: 100, y: 100 };
  React.act(() => {
    target.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerId,
        clientX: press.x,
        clientY: press.y,
      }),
    );
  });
  React.act(() => {
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId,
        clientX: press.x + cols * CELL_SIZE,
        clientY: press.y + rows * CELL_SIZE,
      }),
    );
  });
  if (duringDrag) {
    React.act(() => {
      vi.advanceTimersToNextFrame();
    });
    duringDrag();
  }
  React.act(() => {
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId,
        clientX: press.x + cols * CELL_SIZE,
        clientY: press.y + rows * CELL_SIZE,
      }),
    );
  });
  for (let frame = 0; frame < 90; frame += 1) {
    React.act(() => {
      vi.advanceTimersToNextFrame();
    });
  }
}

const header = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-card-id="${id}"] [data-card-header="true"]`)!;

function namedScene(memberIds: readonly string[], cards = GRAPH.cards) {
  const surfaceById = {
    ...SURFACES,
    "graph:ingest": { ...SURFACES["graph:ingest"], memberIds },
    right: SURFACES.inside,
  };
  return {
    graph: { cards: withGraphFrames(cards, surfaceById), pipes: [] },
    surfaceById,
  };
}

describe("Graph frames on the canvas", () => {
  it("stretches the frame during a member drag without writing a separate resize", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const container = mount({
      ...namedScene(["inside", "outside"]),
      onMoveCards,
      onResizeCard,
    });
    const frame = container.querySelector<HTMLElement>(
      '[data-card-id="graph:ingest"]',
    )!;
    const width = Number.parseFloat(frame.style.width);
    drag(header(container, "outside"), 1, 6, 0, () => {
      expect(Number.parseFloat(frame.style.width)).toBeGreaterThan(width);
      expect(onMoveCards).not.toHaveBeenCalled();
    });
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "outside", col: 46, row: 4 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("drags only the members even when another step sits between them", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const cards = [
      ...GRAPH.cards,
      { ...GRAPH.cards[1]!, id: "right", col: 60 },
    ];
    const container = mount({
      ...namedScene(["inside", "right"], cards),
      onMoveCards,
      onResizeCard,
    });
    const frame = container.querySelector('[data-card-id="graph:ingest"]')!;
    expect(frame.querySelector("[data-cell-resize-grip]")).toBeNull();
    drag(frame, 1, 5, 2);
    expect(onMoveCards).toHaveBeenCalledTimes(1);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "graph:ingest", col: 6, row: 3 },
      { cardId: "inside", col: 8, row: 6 },
      { cardId: "right", col: 65, row: 6 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("allows a non-member to straddle the frame edge without snapping or resizing", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const container = mount({
      ...namedScene(["inside"]),
      onMoveCards,
      onResizeCard,
    });
    // The member ends at 13 and the frame at 15. The outsider lands at 14.
    drag(header(container, "outside"), 2, -26, 0);
    expect(onMoveCards).toHaveBeenCalledTimes(1);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "outside", col: 14, row: 4 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("keeps an empty graph empty when a card is dropped across its border", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const container = mount({
      ...namedScene([]),
      onMoveCards,
      onResizeCard,
    });
    drag(header(container, "outside"), 3, -16, 0);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "outside", col: 24, row: 4 },
    ]);
    drag(container.querySelector('[data-card-id="graph:ingest"]')!, 4, 5, 2);
    expect(onMoveCards).toHaveBeenLastCalledWith([
      { cardId: "graph:ingest", col: 5, row: 2 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("reports a drop that crosses a frame together with the move", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const cards = [
      ...GRAPH.cards,
      { ...GRAPH.cards[1]!, id: "right", col: 60 },
    ];
    const container = mount({
      ...namedScene(["inside", "right"], cards),
      onMoveCards,
      canAssignToGraph: () => true,
    });
    const frame = () =>
      container.querySelector('[data-card-id="graph:ingest"]')!;

    drag(header(container, "outside"), 2, -10, 0, () => {
      expect(frame().getAttribute("data-graph-drop-target")).toBe("true");
      expect(onMoveCards).not.toHaveBeenCalled();
    });

    const [moves, membership] = onMoveCards.mock.calls[0]!;
    expect(moves).toEqual([{ cardId: "outside", col: 30, row: 4 }]);
    expect(membership).toEqual({ cardIds: ["outside"], graphId: "ingest" });
    expect(frame().hasAttribute("data-graph-drop-target")).toBe(false);
  });

  it("lets a press between the steps of a Graph reach the canvas", () => {
    const container = mount(namedScene(["inside", "outside"]));
    const frame = container.querySelector<HTMLElement>(
      '[data-card-id="graph:ingest"]',
    )!;

    expect(frame.querySelector("[data-cell-resize-grip]")).toBeNull();
    expect(frame.querySelector("[data-graph-name]")?.textContent).toBe(
      "Ingest",
    );
  });
});
