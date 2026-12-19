// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CellCanvas } from "./CellCanvas";
import type { CellCardSurfaceData } from "./cell-contracts";
import { CELL_SIZE, type CellGraph } from "./cell-model";
import { withSectionFrames } from "./section-frames";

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

/** A section over cols 0..30, rows 0..20, holding `inside`; `outside` is beside it. */
const GRAPH: CellGraph = {
  cards: [
    {
      id: "section",
      title: "Ingest",
      subtitle: "section",
      kind: "annotation",
      col: 0,
      row: 0,
      widthCells: 30,
      heightCells: 20,
      resizable: true,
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
  section: {
    kind: "annotation",
    variant: "section",
    color: "slate",
    title: "Ingest",
    bodyText: "",
    layer: "under-cards",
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
    section: { ...SURFACES.section, memberIds },
    right: SURFACES.inside,
  };
  return {
    graph: { cards: withSectionFrames(cards, surfaceById), pipes: [] },
    surfaceById,
  };
}

describe("named graphs on the canvas", () => {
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
      '[data-card-id="section"]',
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
    const frame = container.querySelector('[data-card-id="section"]')!;
    expect(frame.querySelector("[data-cell-resize-grip]")).toBeNull();
    drag(frame, 1, 5, 2);
    expect(onMoveCards).toHaveBeenCalledTimes(1);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "section", col: 6, row: 4 },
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
    drag(container.querySelector('[data-card-id="section"]')!, 4, 5, 2);
    expect(onMoveCards).toHaveBeenLastCalledWith([
      { cardId: "section", col: 5, row: 2 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });
});

describe("sections on the canvas", () => {
  it("carries the cards inside it when it is dragged, and leaves the rest", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const container = mount({ onMoveCards });
    drag(container.querySelector('[data-card-id="section"]')!, 1, 5, 2);
    expect(onMoveCards).toHaveBeenCalledTimes(1);
    const moves = onMoveCards.mock.calls[0]![0] as {
      cardId: string;
      col: number;
      row: number;
    }[];
    expect(moves.sort((a, b) => a.cardId.localeCompare(b.cardId))).toEqual([
      { cardId: "inside", col: 8, row: 6 },
      { cardId: "section", col: 5, row: 2 },
    ]);
  });

  it("grows the section around a card dropped with its centre inside and its body over the edge", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const container = mount({ onMoveCards, onResizeCard });
    // `outside` spans cols 40..50. Sixteen cells left puts it on cols 24..34:
    // the centre (col 29) is inside the section, which ends at col 30.
    drag(header(container, "outside"), 2, -16, 0);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "outside", col: 24, row: 4 },
    ]);
    // It grows to the card's far edge plus a cell of air.
    expect(onResizeCard).toHaveBeenCalledWith({
      cardId: "section",
      widthCells: 35,
      heightCells: 20,
    });
  });

  it("does not let a card rest across the section's edge from outside", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const container = mount({ onMoveCards, onResizeCard });
    // Twelve cells left would land on cols 28..38 with its centre outside.
    drag(header(container, "outside"), 3, -12, 0);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "outside", col: 30, row: 4 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("leaves the section alone when a card is moved wholly inside it", () => {
    vi.useFakeTimers();
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const container = mount({ onMoveCards, onResizeCard });
    drag(header(container, "inside"), 4, 6, 4);
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "inside", col: 9, row: 8 },
    ]);
    expect(onResizeCard).not.toHaveBeenCalled();
  });
});
