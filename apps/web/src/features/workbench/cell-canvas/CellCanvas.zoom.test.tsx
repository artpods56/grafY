// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CellCanvas, type CellCanvasHandle } from "./CellCanvas";
import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellGraph } from "./cell-model";
import { FADE_SETTLE_MS, LIVE_FADE_CARD_LIMIT } from "./use-fade-zoom";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const GRAPH: CellGraph = {
  cards: [
    {
      id: "rows",
      title: "Table",
      subtitle: "table.table",
      kind: "artifact",
      col: 2,
      row: 2,
      widthCells: 12,
      heightCells: 9,
      resizable: true,
      ports: [],
    },
  ],
  pipes: [],
};

/** One card more than a graph whose fade follows every zoom step. */
const LARGE_GRAPH: CellGraph = {
  cards: Array.from({ length: LIVE_FADE_CARD_LIMIT + 1 }, (_, index) => ({
    ...GRAPH.cards[0]!,
    id: index === 0 ? "rows" : `rows-${index}`,
    col: 2 + index * 14,
  })),
  pipes: [],
};

const SURFACES: Record<string, CellCardSurfaceData> = {
  rows: {
    kind: "artifact",
    previewKind: "table",
    artifactTypeId: "table.table",
    typeLabel: "Table",
    tableHeaders: ["name", "score"],
    tableRows: [["alpha", "0.91"]],
  },
};

let root: Root;
let container: HTMLDivElement;
let handle: CellCanvasHandle;

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1200);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  React.act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(props: Partial<React.ComponentProps<typeof CellCanvas>> = {}) {
  React.act(() => {
    root.render(
      <CellCanvas
        graph={GRAPH}
        surfaceById={SURFACES}
        autoFitOnMount={false}
        onHandleReady={(next) => {
          if (next) handle = next;
        }}
        {...props}
      />,
    );
  });
}

function zoomTo(zoom: number) {
  React.act(() => {
    handle.viewAt(200, 200, zoom);
  });
}

function element(selector: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}

const plate = () => element('[data-artifact-preview="table"]');

function doubleClick(target: Element) {
  React.act(() => {
    target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
}

describe("CellCanvas far zoom", () => {
  it("makes a card's interior inert below reading zoom and wakes it above", () => {
    mount();
    zoomTo(1);
    const table = element("table");

    expect(plate().hasAttribute("inert")).toBe(false);

    zoomTo(0.3);

    expect(plate().hasAttribute("inert")).toBe(true);
    expect(element("table")).toBe(table);

    zoomTo(0.52);

    expect(plate().hasAttribute("inert")).toBe(true);

    zoomTo(0.54);

    expect(plate().hasAttribute("inert")).toBe(false);
    expect(element("table")).toBe(table);
  });

  it("zooms the canvas when a plain wheel turns over a far nowheel table", () => {
    mount();
    zoomTo(0.25);
    const cell = element("td");
    cell.classList.add("nowheel");
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -40,
    });

    React.act(() => {
      cell.dispatchEvent(wheel);
    });

    expect(wheel.defaultPrevented).toBe(true);
    expect(handle.viewportHandle.getViewport().zoom).toBeGreaterThan(0.25);
  });

  it("lets a plain wheel inside a readable nowheel region stay there", () => {
    mount();
    zoomTo(0.8);
    const cell = element("td");
    cell.classList.add("nowheel");
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -40,
    });

    React.act(() => {
      cell.dispatchEvent(wheel);
    });

    expect(handle.viewportHandle.getViewport().zoom).toBe(0.8);
  });

  it("keeps the card being typed in awake", () => {
    mount({ inlineEditingCardId: "rows" });

    zoomTo(0.3);

    expect(plate().hasAttribute("inert")).toBe(false);
  });

  it("drops the header actions and resize grip of a far held card", () => {
    mount({ selectedCardIds: new Set(["rows"]) });
    zoomTo(1);

    expect(
      container.querySelector("[data-card-header-actions]"),
    ).not.toBeNull();

    zoomTo(0.3);

    expect(container.querySelector("[data-card-header-actions]")).toBeNull();
    expect(container.querySelector("[data-cell-resize-grip]")).toBeNull();
  });

  it("flies to a far card on double-click instead of opening it", () => {
    const onOpenInStage = vi.fn();
    mount({ onOpenInStage });
    zoomTo(0.25);

    doubleClick(element('[data-card-header="true"]'));

    expect(handle.viewportHandle.getViewport().zoom).toBe(1);
    expect(onOpenInStage).not.toHaveBeenCalled();
  });

  it("leaves a readable card's double-click to the card", () => {
    const onOpenInStage = vi.fn();
    mount({ onOpenInStage });
    zoomTo(0.8);

    doubleClick(element('[data-card-header="true"]'));

    expect(handle.viewportHandle.getViewport().zoom).toBe(0.8);
    expect(onOpenInStage).toHaveBeenCalledWith(["rows"]);
  });

  it("sets the type's fade on the world plane beside its transform", () => {
    mount();
    const world = element("[data-cell-viewport]");

    zoomTo(0.25);

    expect(world.style.getPropertyValue("--cell-micro-text-opacity")).toBe("0");
    expect(world.style.getPropertyValue("--cell-title-opacity")).toBe("0.13");

    zoomTo(0.7);

    expect(world.style.getPropertyValue("--cell-micro-text-opacity")).toBe("1");
    expect(world.style.getPropertyValue("--cell-title-opacity")).toBe("1");
  });

  it("holds a large graph's fade while the zoom moves and applies it at rest", () => {
    vi.useFakeTimers();
    mount({ graph: LARGE_GRAPH });
    const world = element("[data-cell-viewport]");
    const microText = () =>
      world.style.getPropertyValue("--cell-micro-text-opacity");
    zoomTo(1);
    React.act(() => vi.advanceTimersByTime(FADE_SETTLE_MS));

    zoomTo(0.8);
    React.act(() => vi.advanceTimersByTime(FADE_SETTLE_MS - 1));
    zoomTo(0.6);
    React.act(() => vi.advanceTimersByTime(FADE_SETTLE_MS - 1));

    expect(world.style.transform).toContain("scale(0.6)");
    expect(microText()).toBe("1");

    React.act(() => vi.advanceTimersByTime(1));

    expect(microText()).toBe("0.71");
  });

  it("brings a large graph's titles back when its interiors wake", () => {
    vi.useFakeTimers();
    mount({ graph: LARGE_GRAPH });
    const world = element("[data-cell-viewport]");
    const title = () => world.style.getPropertyValue("--cell-title-opacity");
    zoomTo(0.2);
    React.act(() => vi.advanceTimersByTime(FADE_SETTLE_MS));

    zoomTo(0.5);

    expect(title()).toBe("0");

    zoomTo(0.6);

    expect(title()).toBe("1");
  });
});
