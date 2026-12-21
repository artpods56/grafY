// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { downstreamCandidatesFromOutput } from "../authoring/node-catalog";
import { portMetaForPort } from "../authoring/types";
import { artifactPortFixture } from "../test-fixtures";
import { bindableRegistry } from "./cell-config-fixtures.test-support";
import { CellContextualNodeDiscovery } from "./ContextualNodeDiscovery";
import { useCellCardState } from "./CellCanvasContext";

import {
  CellCanvas,
  DEFAULT_CELL_GLASS_LOOK,
  projectReadOnlyCard,
  type CellCanvasHandle,
} from "./CellCanvas";
import type {
  CellCardSurfaceData,
  CellExecutionAppendixOutput,
  CellRemotePeerState,
} from "./cell-contracts";
import {
  ARTIFACT_CARD_INPUT_PORT_ID,
  ARTIFACT_CARD_OUTPUT_PORT_ID,
  CELL_SIZE,
  artifactCardOutputRow,
  portAnchorCenter,
  punchedPipePoints,
  punchedPortCardCentre,
  punchedPortWorldCenter,
  type CellGraph,
} from "./cell-model";
import * as attachments from "./cell-pipe-attachments";
import * as router from "./cell-router";
import * as paths from "./pipe-path";
import { skeletonFitsOnCanvas } from "./discovery-slot";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The query string `useSearchParams` returns: null, as outside the App Router. */
const focusQuery = vi.hoisted(() => ({
  current: null as URLSearchParams | null,
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => focusQuery.current,
}));

/**
 * A memoized stand-in in front of the real operator card: it rerenders only
 * when CellCanvas hands the memo a changed prop, which is what the read-only
 * projection must guarantee. It draws the real card, so every other test in
 * this file still asserts against the real canvas.
 */
const cardRenders = vi.hoisted(() => ({ operator: 0 }));

vi.mock("./cards/CellOperatorCard", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("./cards/CellOperatorCard")>();
  const Original = actual.CellOperatorCard;
  const CellOperatorCard = React.memo(function CellOperatorCardSpy(
    props: React.ComponentProps<typeof Original>,
  ) {
    cardRenders.operator += 1;
    return <Original {...props} />;
  });
  return { ...actual, CellOperatorCard };
});

const roots = new Map<Root, HTMLElement>();

afterEach(() => {
  for (const [root, container] of roots) {
    React.act(() => root.unmount());
    container.remove();
  }
  roots.clear();
  document.body.innerHTML = "";
  focusQuery.current = null;
});

const TEST_GRAPH: CellGraph = {
  cards: [
    {
      id: "source",
      title: "Source",
      subtitle: "test.source",
      kind: "operator",
      col: 2,
      row: 2,
      widthCells: 12,
      heightCells: 6,
      resizable: true,
      ports: [
        {
          id: "out",
          name: "Out",
          direction: "output",
          rowOffset: 2,
          artifactTypeId: "scalar.text",
          shape: "one",
        },
      ],
    },
    {
      id: "sink",
      title: "Sink",
      subtitle: "test.sink",
      kind: "operator",
      col: 18,
      row: 2,
      widthCells: 12,
      heightCells: 6,
      resizable: true,
      ports: [
        {
          id: "in",
          name: "In",
          direction: "input",
          rowOffset: 2,
          artifactTypeId: "scalar.text",
          shape: "one",
          required: true,
        },
      ],
    },
  ],
  pipes: [
    {
      id: "pipe-1",
      sourceCardId: "source",
      sourcePortId: "out",
      targetCardId: "sink",
      targetPortId: "in",
      enabled: true,
    },
  ],
};

const TEST_SURFACES: Record<string, CellCardSurfaceData> = {
  source: { kind: "operator", configFields: [] },
  sink: { kind: "operator", configFields: [] },
};

function mountCanvas(
  props: Partial<React.ComponentProps<typeof CellCanvas>> = {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.set(root, container);

  const render = (
    next: Partial<React.ComponentProps<typeof CellCanvas>> = props,
  ) => {
    React.act(() => {
      root.render(
        <CellCanvas graph={TEST_GRAPH} surfaceById={TEST_SURFACES} {...next} />,
      );
    });
  };
  render(props);
  return {
    container,
    render,
    unmount: () => {
      React.act(() => {
        root.unmount();
      });
    },
  };
}

const touch = (
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
  isPrimary = true,
) => {
  // The suite's PointerEvent shim is a bare MouseEvent: give the event the
  // fields the canvas reads off a finger.
  const event = new PointerEvent(type, {
    bubbles: true,
    button: 0,
    clientX,
    clientY,
  });
  Object.defineProperties(event, {
    isPrimary: { value: isPrimary },
    pointerId: { value: pointerId },
    pointerType: { value: "touch" },
  });
  return event;
};

describe("CellCanvas", () => {
  it("restores port detail when leaving overview zoom", () => {
    const ready = vi.fn<(handle: CellCanvasHandle | null) => void>();
    const { container } = mountCanvas({ onHandleReady: ready });
    const handle = ready.mock.calls[0]![0]!;
    const world = container.querySelector("[data-cell-viewport]")!;

    React.act(() => {
      handle.viewAt(100, 100, 0.2);
    });

    expect(world.hasAttribute("data-overview")).toBe(true);

    React.act(() => {
      handle.viewAt(100, 100, 0.35);
    });

    expect(world.hasAttribute("data-overview")).toBe(false);
  });

  it("keeps a distant operator mounted and reveals it when panning back", () => {
    const width = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockReturnValue(800);
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const ready = vi.fn<(handle: CellCanvasHandle | null) => void>();
    const { container } = mountCanvas({ onHandleReady: ready });
    width.mockRestore();
    height.mockRestore();
    const handle = ready.mock.calls[0]![0]!;
    const source = container.querySelector('[data-card-id="source"]')!;

    React.act(() => {
      handle.viewAt(5000, 5000, 1);
    });

    expect(source.closest("[data-operator-culled]")).not.toBeNull();

    React.act(() => {
      handle.viewAt(100, 100, 1);
    });

    expect(container.querySelector('[data-card-id="source"]')).toBe(source);
    expect(source.closest("[data-operator-culled]")).toBeNull();
  });

  it("zooms with the wheel without re-rendering a subscriber to an unchanged card", () => {
    const renderCard = vi.fn();
    function CardSubscriber() {
      const state = useCellCardState("source");
      renderCard(state);
      return null;
    }

    const { container } = mountCanvas({ children: <CardSubscriber /> });
    const canvas = container.querySelector<HTMLElement>("[data-cell-canvas]")!;
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const initialTransform = world.style.transform;
    expect(renderCard).toHaveBeenCalled();
    renderCard.mockClear();

    React.act(() => {
      canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    expect(world.style.transform).not.toBe(initialTransform);
    expect(renderCard).not.toHaveBeenCalled();
  });

  it.each(["viewer", "consumed", "canvas"])(
    "keeps Safari pinch ownership from gesturestart on the %s",
    (owner) => {
      const points = Object.getOwnPropertyDescriptor(
        navigator,
        "maxTouchPoints",
      );
      Object.defineProperty(navigator, "maxTouchPoints", {
        configurable: true,
        value: 0,
      });
      try {
        const { container } = mountCanvas({
          autoFitOnMount: false,
          exposeDebugApi: true,
          children: <div data-cell-interactive-viewport />,
        });
        const canvas = container.querySelector("[data-cell-canvas]")!;
        const viewer = container.querySelector(
          "[data-cell-interactive-viewport]",
        )!;
        const start = new MouseEvent("gesturestart", {
          bubbles: true,
          cancelable: true,
        });
        if (owner === "consumed") start.preventDefault();
        const change = Object.assign(
          new MouseEvent("gesturechange", { bubbles: true, cancelable: true }),
          { scale: 1.5 },
        );
        const end = new Event("gestureend", {
          bubbles: true,
          cancelable: true,
        });

        React.act(() => {
          (owner === "viewer" ? viewer : canvas).dispatchEvent(start);
          (owner === "canvas" ? viewer : canvas).dispatchEvent(change);
          canvas.dispatchEvent(end);
        });

        expect(change.defaultPrevented).toBe(owner === "canvas");
        expect(end.defaultPrevented).toBe(owner === "canvas");
        expect(window.__cellCanvas!.getViewport().zoom).toBe(
          owner === "canvas" ? 1.5 : 1,
        );
      } finally {
        if (points) Object.defineProperty(navigator, "maxTouchPoints", points);
        else Reflect.deleteProperty(navigator, "maxTouchPoints");
      }
    },
  );

  it("zooms around the pointer with a plain mouse wheel", () => {
    const { container } = mountCanvas({
      autoFitOnMount: false,
      exposeDebugApi: true,
    });
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    )!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);

    React.act(() => {
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -20,
          clientX: 200,
          clientY: 150,
          cancelable: true,
        }),
      );
    });

    const after = window.__cellCanvas!.getViewport();
    const expectedZoom = Math.exp(20 * 0.01);
    expect(after.zoom).toBeCloseTo(expectedZoom, 6);
    expect(after.x).toBeCloseTo(200 - 200 * expectedZoom, 6);
    expect(after.y).toBeCloseTo(150 - 150 * expectedZoom, 6);
  });

  it("keeps an unchanged artifact preview mounted without rendering it on zoom", () => {
    const readFilename = vi.fn(() => "note.txt");
    const { container } = mountCanvas({
      autoFitOnMount: false,
      onOpenInStage: vi.fn(),
      graph: {
        cards: [{ ...TEST_GRAPH.cards[0]!, kind: "artifact", ports: [] }],
        pipes: [],
      },
      surfaceById: {
        source: {
          kind: "artifact",
          previewKind: "file",
          artifactTypeId: "scalar.text",
          typeLabel: "Text",
          get filename() {
            return readFilename();
          },
        },
      },
    });
    const canvas = container.querySelector<HTMLElement>("[data-cell-canvas]")!;
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const initialTransform = world.style.transform;
    expect(readFilename).toHaveBeenCalled();
    readFilename.mockClear();
    React.act(() => {
      canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -5 }));
    });
    expect(world.style.transform).not.toBe(initialTransform);
    expect(readFilename).not.toHaveBeenCalled();
  });

  it("zooms an embedded map with the wheel and leaves the graph still", () => {
    const { container } = mountCanvas({
      autoFitOnMount: false,
      children: (
        <div data-cell-interactive-viewport="true">
          <div data-map-tiles="">tiles</div>
        </div>
      ),
    });
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const tiles = container.querySelector<HTMLElement>("[data-map-tiles]")!;
    const initial = world.style.transform;
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 40,
    });
    React.act(() => {
      tiles.dispatchEvent(wheel);
    });
    expect(wheel.defaultPrevented).toBe(true);
    expect(world.style.transform).toBe(initial);
  });

  it("scrolls discovery options to the list boundary and keeps Ctrl-wheel for canvas zoom", ({
    onTestFinished,
  }) => {
    document.documentElement.style.setProperty(
      "--grafy-mobile-overlay-top",
      "68px",
    );
    onTestFinished(() => {
      document.documentElement.style.removeProperty(
        "--grafy-mobile-overlay-top",
      );
    });
    const sourcePort = artifactPortFixture({
      name: "out",
      direction: "output",
    });
    const sourceMeta = portMetaForPort(sourcePort, sourcePort.shape);
    const candidates = downstreamCandidatesFromOutput({
      sourcePort,
      sourceMeta,
      registry: bindableRegistry,
      nodes: bindableRegistry.nodes,
    });
    const { container } = mountCanvas({
      autoFitOnMount: false,
      children: (
        <CellContextualNodeDiscovery
          sourcePoint={null}
          registry={bindableRegistry}
          session={{
            graphId: null,
            sourceNodeId: "source",
            sourceEndpoint: {
              kind: "port",
              direction: "output",
              portName: sourcePort.name,
              meta: sourceMeta,
            },
            sourcePortTitle: "Out",
            direction: "downstream",
            slot: { col: 16, row: 12, widthCells: 12, heightCells: 6 },
            candidates,
          }}
          canInsert
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
      ),
    });
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const list = container.querySelector<HTMLElement>('[role="listbox"]')!;
    const option = list.querySelector<HTMLElement>('[role="option"]')!;
    const initial = world.style.transform;
    // jsdom has no layout and Vitest stubs StyleX.
    list.style.overflowY = "auto";
    Object.defineProperties(list, {
      scrollHeight: { value: 200 },
      clientHeight: { value: 40 },
    });
    const wheel = { bubbles: true, cancelable: true, deltaY: 30 };
    list.scrollTop = 80;

    const down = new WheelEvent("wheel", wheel);
    React.act(() => {
      option.dispatchEvent(down);
    });

    expect(down.defaultPrevented).toBe(false);
    expect(world.style.transform).toBe(initial);

    list.scrollTop = 160;
    const atEnd = new WheelEvent("wheel", wheel);
    React.act(() => {
      option.dispatchEvent(atEnd);
    });

    expect(atEnd.defaultPrevented).toBe(true);
    expect(world.style.transform).toBe(initial);

    list.scrollTop = 80;
    const zoom = new WheelEvent("wheel", { ...wheel, ctrlKey: true });
    React.act(() => {
      option.dispatchEvent(zoom);
    });

    expect(zoom.defaultPrevented).toBe(true);
    expect(world.style.transform).not.toBe(initial);
    expect(world.style.transform).toContain("scale(0.");
  });

  it("scrolls a list inside a map until the list ends", () => {
    const { container } = mountCanvas({
      autoFitOnMount: false,
      children: (
        <div data-cell-interactive-viewport="true">
          <div data-map-list="" style={{ overflowY: "auto", height: "40px" }}>
            <div style={{ height: "200px" }} />
          </div>
        </div>
      ),
    });
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const list = container.querySelector<HTMLElement>("[data-map-list]")!;
    const initial = world.style.transform;
    let top = 0;
    Object.defineProperties(list, {
      scrollHeight: { value: 200 },
      clientHeight: { value: 40 },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = value;
        },
      },
    });

    const down = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 30,
    });
    React.act(() => {
      list.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(false);
    expect(world.style.transform).toBe(initial);

    top = 160;
    const atEnd = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 30,
    });
    React.act(() => {
      list.dispatchEvent(atEnd);
    });
    expect(atEnd.defaultPrevented).toBe(true);
    expect(world.style.transform).toBe(initial);
  });

  it.each(["pointerup", "pointercancel"])(
    "pans once per frame and applies the last move on %s",
    (endEvent) => {
      vi.useFakeTimers({
        toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
      });
      try {
        const { container } = mountCanvas({ autoFitOnMount: false });
        const canvas = container.querySelector("[data-cell-canvas]")!;
        const world = container.querySelector<HTMLElement>(
          "[data-cell-viewport]",
        )!;
        const initialTransform = world.style.transform;
        const move = (clientX: number, clientY: number) => {
          React.act(() => {
            window.dispatchEvent(
              new PointerEvent("pointermove", {
                pointerId: 7,
                clientX,
                clientY,
              }),
            );
          });
        };

        React.act(() => {
          canvas.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              pointerId: 7,
              button: 1,
            }),
          );
        });
        move(10, 5);
        move(20, 10);
        expect(world.style.transform).toBe(initialTransform);

        React.act(() => {
          vi.advanceTimersToNextFrame();
        });
        expect(world.style.transform).toBe(
          "translate3d(20px, 10px, 0) scale(1)",
        );

        move(35, 15);
        React.act(() => {
          window.dispatchEvent(new PointerEvent(endEvent, { pointerId: 7 }));
        });
        expect(world.style.transform).toBe(
          "translate3d(35px, 15px, 0) scale(1)",
        );

        move(55, 30);
        React.act(() => {
          vi.advanceTimersToNextFrame();
        });
        expect(world.style.transform).toBe(
          "translate3d(35px, 15px, 0) scale(1)",
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["Escape", "pointercancel", "lostpointercapture", "pan"])(
    "restores cards and pipes when %s interrupts a marquee",
    (reason) => {
      const onSelectionChange = vi.fn();
      const onRemoveCards = vi.fn();
      const onRemovePipes = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        onSelectionChange,
        onRemoveCards,
        onRemovePipes,
        selectedCardIds: new Set(["sink"]),
        selectedPipeIds: new Set(["pipe-1"]),
      });
      const canvas = container.querySelector("[data-cell-canvas]")!;
      React.act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            shiftKey: reason === "pointercancel",
          }),
        );
        window.dispatchEvent(
          new PointerEvent("pointermove", { clientX: 100, clientY: 100 }),
        );
      });
      expect(
        container
          .querySelector('[data-card-id="source"]')
          ?.getAttribute("data-selected"),
      ).toBe("true");

      React.act(() => {
        if (reason === "Escape")
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        else if (reason === "pan")
          canvas.dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, button: 1 }),
          );
        else window.dispatchEvent(new PointerEvent(reason));
        window.dispatchEvent(new PointerEvent("pointerup"));
      });

      expect(onSelectionChange).not.toHaveBeenCalled();
      expect(
        container
          .querySelector('[data-card-id="source"]')
          ?.getAttribute("data-selected"),
      ).toBe("false");
      expect(
        container
          .querySelector('[data-card-id="sink"]')
          ?.getAttribute("data-selected"),
      ).toBe("true");

      React.act(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" })),
      );

      expect(onRemoveCards).toHaveBeenCalledWith(["sink"]);
      expect(onRemovePipes).toHaveBeenCalledWith(["pipe-1"]);
    },
  );

  it.each([
    ["Delete", 1],
    ["Backspace", 1],
    ["f", 1],
    ["Delete", 100],
    ["Backspace", 100],
    ["f", 100],
  ] as const)(
    "protects the held selection from %s after a %i px background drag",
    (key, clientX) => {
      const ready = vi.fn<(handle: CellCanvasHandle | null) => void>();
      const onOpenInStage = vi.fn();
      const onRemoveCards = vi.fn();
      const onRemovePipes = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        onHandleReady: ready,
        onOpenInStage,
        onRemoveCards,
        onRemovePipes,
        selectedCardIds: new Set(["sink"]),
        selectedPipeIds: new Set(["pipe-1"]),
      });
      const canvas = container.querySelector("[data-cell-canvas]")!;
      React.act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
        );
        window.dispatchEvent(
          new PointerEvent("pointermove", { clientX, clientY: 0 }),
        );
      });

      const handle = ready.mock.calls[0]![0]!;
      React.act(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key })),
      );

      expect(onOpenInStage).not.toHaveBeenCalled();
      expect(onRemoveCards).not.toHaveBeenCalled();
      expect(onRemovePipes).not.toHaveBeenCalled();
      expect(handle.isMarqueeActive()).toBe(true);

      React.act(() => window.dispatchEvent(new PointerEvent("pointercancel")));

      expect(handle.isMarqueeActive()).toBe(false);
    },
  );

  it("selects a folded boundary pipe on an explicit click", () => {
    const onSelectionChange = vi.fn();
    const { container } = mountCanvas({
      wholePipeIds: new Set(),
      onSelectionChange,
    });
    const pipe = container.querySelector('[data-pipe-hit="pipe-1"]')!;

    React.act(() =>
      pipe.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      cardIds: new Set(),
      pipeIds: new Set(["pipe-1"]),
    });
  });

  it.each([
    { pipe: "visible", expected: ["pipe-1"] },
    { pipe: "folded boundary", expected: [] },
  ])(
    "uses the Shift marquee release point with a previously held $pipe pipe",
    ({ pipe, expected }) => {
      const onSelectionChange = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        onSelectionChange,
        selectedCardIds: new Set(["sink"]),
        selectedPipeIds: new Set(["pipe-1"]),
        wholePipeIds: pipe === "visible" ? new Set(["pipe-1"]) : new Set(),
      });
      const canvas = container.querySelector("[data-cell-canvas]")!;

      React.act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            shiftKey: true,
          }),
        );
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            clientX: 100,
            clientY: 100,
            shiftKey: true,
          }),
        );
      });

      expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
        cardIds: new Set(["source", "sink"]),
        pipeIds: new Set(expected),
      });
    },
  );

  it("selects notes without adding frames or muted notes", () => {
    const onSelectionChange = vi.fn();
    const note = {
      kind: "annotation",
      variant: "note",
      layer: "under-cards",
      color: "slate",
      title: "",
      bodyText: "Note",
    } as const;
    const cards = ["note", "muted", "frame"].map((id) => ({
      ...TEST_GRAPH.cards[0]!,
      id,
      ports: [],
    }));
    const { container } = mountCanvas({
      graph: { cards, pipes: [] },
      mutedCardIds: new Set(["muted"]),
      surfaceById: {
        note,
        muted: note,
        frame: { ...note, variant: "section" },
      },
      autoFitOnMount: false,
      onSelectionChange,
    });
    const canvas = container.querySelector("[data-cell-canvas]")!;

    React.act(() => {
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      window.dispatchEvent(
        new PointerEvent("pointerup", { clientX: 100, clientY: 100 }),
      );
    });

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      cardIds: new Set(["note"]),
      pipeIds: new Set(),
    });
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "1 selected",
    );
  });

  it.each(["Control", "Meta", "Alt"])(
    "reprojects a stationary marquee when %s changes",
    (key) => {
      const { container } = mountCanvas({
        autoFitOnMount: false,
        selectedCardIds: new Set(["source"]),
      });
      const canvas = container.querySelector("[data-cell-canvas]")!;
      const source = container.querySelector('[data-card-id="source"]')!;
      React.act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true }),
        );
        window.dispatchEvent(
          new PointerEvent("pointermove", { clientX: 100, clientY: 100 }),
        );
      });

      React.act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            ctrlKey: key === "Control",
            metaKey: key === "Meta",
            altKey: key === "Alt",
          }),
        );
      });

      expect(source.getAttribute("data-selected")).not.toBe("true");

      React.act(() => {
        window.dispatchEvent(new KeyboardEvent("keyup", { key }));
      });

      expect(source.getAttribute("data-selected")).toBe("true");
    },
  );

  it("updates the stationary marquee preview after a camera change away from the edge", () => {
    const ready = vi.fn<(handle: CellCanvasHandle | null) => void>();
    const onSelectionChange = vi.fn();
    const { container } = mountCanvas({
      autoFitOnMount: false,
      onHandleReady: ready,
      onSelectionChange,
    });
    const handle = ready.mock.calls[0]![0]!;
    const canvas = container.querySelector("[data-cell-canvas]")!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    const sink = container.querySelector('[data-card-id="sink"]')!;
    const endpoint = { clientX: 420, clientY: 100 };
    React.act(() => {
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 380,
          clientY: 40,
        }),
      );
      window.dispatchEvent(new PointerEvent("pointermove", endpoint));
    });
    expect(sink.getAttribute("data-selected")).not.toBe("true");

    React.act(() => {
      handle.viewAt(500, 300, 2, 500, 300);
    });

    expect(sink.getAttribute("data-selected")).toBe("true");

    React.act(() =>
      window.dispatchEvent(new PointerEvent("pointerup", endpoint)),
    );

    expect(onSelectionChange).toHaveBeenCalledWith(
      expect.objectContaining({ cardIds: new Set(["sink"]) }),
    );
  });

  it.each(["pointercancel", "pointerup"])(
    "extends a stationary marquee until %s",
    (end) => {
      vi.useFakeTimers();
      try {
        const { container } = mountCanvas({
          autoFitOnMount: false,
          exposeDebugApi: true,
        });
        const canvas = container.querySelector("[data-cell-canvas]")!;
        canvas.getBoundingClientRect = () => new DOMRect(0, 0, 440, 300);
        const endpoint = { clientX: 439, clientY: 100 };
        React.act(() => {
          canvas.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              clientX: 380,
              clientY: 50,
            }),
          );
          window.dispatchEvent(new PointerEvent("pointermove", endpoint));
        });
        const sink = container.querySelector('[data-card-id="sink"]')!;
        expect(sink.getAttribute("data-selected")).not.toBe("true");

        React.act(() => {
          vi.advanceTimersByTime(96);
        });

        expect(sink.getAttribute("data-selected")).toBe("true");
        const x = window.__cellCanvas!.getViewport().x;
        expect(x).toBeLessThan(-11);

        React.act(() => {
          window.dispatchEvent(new PointerEvent(end, endpoint));
          vi.advanceTimersByTime(96);
        });

        expect(window.__cellCanvas!.getViewport().x).toBe(x);
        expect(container.querySelector("[data-cell-marquee]")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("draws a marquee with a primary drag and selects what it touches", () => {
    const onSelectionChange = vi.fn();
    const onPaneClick = vi.fn();
    const { container } = mountCanvas({
      autoFitOnMount: false,
      onSelectionChange,
      onPaneClick,
    });
    const canvas = container.querySelector("[data-cell-canvas]")!;
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const before = world.style.transform;
    const corner = CELL_SIZE * 2 + 4;
    React.act(() => {
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 3,
          button: 0,
        }),
      );
    });
    expect(onPaneClick).toHaveBeenCalledTimes(1);
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 3,
          clientX: corner,
          clientY: corner,
        }),
      );
    });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(
      container
        .querySelector('[data-card-id="source"]')
        ?.getAttribute("data-selected"),
    ).toBe("true");

    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerId: 3,
          clientX: corner,
          clientY: corner,
        }),
      );
    });

    expect(onSelectionChange).toHaveBeenCalledOnce();
    expect(world.style.transform).toBe(before);
    expect([...onSelectionChange.mock.lastCall![0].cardIds]).toEqual([
      "source",
    ]);
  });

  it.each([
    [
      "a control that keeps its presses",
      "button",
      "translate3d(25px, 5px, 0) scale(1)",
    ],
    [
      "a text field, which keeps its own menu",
      "textarea",
      "translate3d(0px, 0px, 0) scale(1)",
    ],
  ])("right-drags from %s", (_name, selector, expected) => {
    const { container } = mountCanvas({
      autoFitOnMount: false,
      children: (
        <>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
          >
            field
          </button>
          <textarea onPointerDown={(event) => event.stopPropagation()} />
        </>
      ),
    });
    const target = container.querySelector(selector)!;
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const down = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerId: 11,
      button: 2,
    });
    React.act(() => {
      target.dispatchEvent(down);
    });
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 11,
          clientX: 25,
          clientY: 5,
        }),
      );
    });
    React.act(() => {
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 11 }));
    });
    expect(world.style.transform).toBe(expected);
    expect(down.defaultPrevented).toBe(selector === "button");
  });

  it("pans with the middle button from a control that keeps its presses", () => {
    const { container } = mountCanvas({
      autoFitOnMount: false,
      children: (
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
        >
          field
        </button>
      ),
    });
    const control = container.querySelector("button")!;
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    React.act(() => {
      control.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 9,
          button: 1,
        }),
      );
    });
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 9,
          clientX: 25,
          clientY: 5,
        }),
      );
    });
    React.act(() => {
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 9 }));
    });
    expect(world.style.transform).toBe("translate3d(25px, 5px, 0) scale(1)");
  });

  it("pans from a primary press while Space is held or the Hand tool is on", () => {
    const onSelectionChange = vi.fn();
    const { container, render } = mountCanvas({
      autoFitOnMount: false,
      selectedCardIds: new Set(["source"]),
      selectedPipeIds: new Set(),
      onSelectionChange,
    });
    const canvas = container.querySelector<HTMLElement>("[data-cell-canvas]")!;
    const world = container.querySelector<HTMLElement>("[data-cell-viewport]")!;
    const drag = (pointerId: number, dx: number) => {
      React.act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            pointerId,
            button: 0,
          }),
        );
      });
      React.act(() => {
        window.dispatchEvent(
          new PointerEvent("pointermove", { pointerId, clientX: dx }),
        );
      });
      React.act(() => {
        window.dispatchEvent(
          new PointerEvent("pointerup", { pointerId, clientX: dx }),
        );
      });
    };

    // A field keeps Space.
    const field = document.createElement("input");
    document.body.append(field);
    React.act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
    });
    expect(canvas.dataset.cellPanCover).toBeUndefined();

    React.act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
    });
    expect(canvas.dataset.cellPanCover).toBe("true");
    drag(5, 30);
    expect(world.style.transform).toBe("translate3d(30px, 0px, 0) scale(1)");
    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
    });
    expect(canvas.dataset.cellPanCover).toBeUndefined();

    render({
      autoFitOnMount: false,
      selectedCardIds: new Set(["source"]),
      selectedPipeIds: new Set(),
      onSelectionChange,
      handTool: true,
    });
    expect(canvas.dataset.cellPanCover).toBe("true");
    drag(6, 20);
    expect(world.style.transform).toBe("translate3d(50px, 0px, 0) scale(1)");
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("keeps a peer's outline mounted while it fades out", () => {
    vi.useFakeTimers();
    try {
      const peer: CellRemotePeerState = {
        actorId: "actor",
        displayName: "Ada",
        color: "#059669",
        cursor: null,
        activity: "moving_nodes",
        selectedCardIds: ["sink"],
        draggingCards: { sink: { col: 22, row: 2 } },
      };
      const { container, render } = mountCanvas({ remotePeers: [peer] });
      const selector = '[data-remote-drag-ghost="actor:sink"]';
      const outline = container.querySelector(selector);
      expect(outline?.hasAttribute("data-ending-style")).toBe(false);

      render({ remotePeers: [] });
      expect(container.querySelector(selector)).toBe(outline);
      expect(outline?.hasAttribute("data-ending-style")).toBe(true);

      render({ remotePeers: [peer] });
      React.act(() => vi.advanceTimersByTime(150));
      expect(container.querySelector(selector)).toBe(outline);
      expect(outline?.hasAttribute("data-ending-style")).toBe(false);

      render({ remotePeers: [] });
      React.act(() => vi.advanceTimersByTime(150));
      expect(container.querySelector(selector)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a settled card on the shared two-dimensional plane", () => {
    const { container } = mountCanvas({ autoFitOnMount: false });

    const card = container.querySelector<HTMLElement>('[data-card-id="sink"]')!;

    expect(card.style.transform).toBe("translate(450px, 50px)");
  });

  it("shows a peer at the latest cell immediately under reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      const peer: CellRemotePeerState = {
        actorId: "actor",
        displayName: "Ada",
        color: "#059669",
        cursor: null,
        activity: "moving_nodes",
        selectedCardIds: ["sink"],
        draggingCards: { sink: { col: 22, row: 2 } },
      };

      const { container } = mountCanvas({ remotePeers: [peer] });

      const card = container.querySelector<HTMLElement>(
        '[data-card-id="sink"]',
      )!;
      expect(card.style.transform).toBe("translate(550px, 50px)");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("animates the actual card during a remote drag and holds it across release", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.useFakeTimers();
    try {
      const peer: CellRemotePeerState = {
        actorId: "actor",
        displayName: "Ada",
        color: "#059669",
        cursor: null,
        activity: "moving_nodes",
        selectedCardIds: ["sink"],
        draggingCards: { sink: { col: 22, row: 2 } },
      };
      const { container, render } = mountCanvas({ remotePeers: [peer] });
      const card = container.querySelector<HTMLElement>(
        '[data-card-id="sink"]',
      );
      const readX = () =>
        Number(card?.style.transform.match(/translate\(([^p]+)px/)?.[1]);
      expect(readX()).toBe(450);

      React.act(() => vi.advanceTimersByTime(96));
      expect(readX()).toBeGreaterThan(450);
      expect(readX()).toBeLessThan(550);

      render({
        remotePeers: [{ ...peer, activity: "idle", draggingCards: {} }],
      });
      React.act(() => vi.advanceTimersByTime(64));
      expect(readX()).toBeGreaterThan(450);

      const committedGraph = {
        ...TEST_GRAPH,
        cards: TEST_GRAPH.cards.map((item) =>
          item.id === "sink" ? { ...item, col: 22 } : item,
        ),
      };
      render({ graph: committedGraph });
      React.act(() => vi.advanceTimersByTime(1000));
      expect(readX()).toBe(550);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  describe("touch", () => {
    const transformOf = (container: HTMLElement) =>
      container.querySelector<HTMLElement>("[data-cell-viewport]")!.style
        .transform;

    it("taps a plate to select its card and pans the plate without moving it", () => {
      const onSelectionChange = vi.fn();
      const onMoveCards = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        selectedCardIds: new Set(["source"]),
        selectedPipeIds: new Set(),
        onSelectionChange,
        onMoveCards,
      });
      const sinkPlate = container.querySelector(
        '[data-card-id="sink"] article',
      )!;
      React.act(() => {
        sinkPlate.dispatchEvent(touch("pointerdown", 4, 500, 120));
      });
      // Nothing changes until the finger lifts or travels.
      expect(onSelectionChange).not.toHaveBeenCalled();
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 4, 502, 121));
      });
      expect([...onSelectionChange.mock.calls[0]![0].cardIds]).toEqual([
        "sink",
      ]);

      onSelectionChange.mockClear();
      const before = transformOf(container);
      React.act(() => {
        sinkPlate.dispatchEvent(touch("pointerdown", 5, 500, 120));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 5, 540, 150));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 5, 540, 150));
      });
      expect(transformOf(container)).not.toBe(before);
      expect(transformOf(container)).toBe(
        "translate3d(40px, 30px, 0) scale(1)",
      );
      expect(onMoveCards).not.toHaveBeenCalled();
      expect(onSelectionChange).not.toHaveBeenCalled();
    });

    it("drags a card by its header", () => {
      const onDragCardsProgress = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        onDragCardsProgress,
      });
      const header = container.querySelector(
        '[data-card-id="sink"] [data-card-header="true"]',
      )!;
      React.act(() => {
        header.dispatchEvent(touch("pointerdown", 6, 500, 60));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 6, 600, 60));
      });
      expect(onDragCardsProgress).toHaveBeenCalledWith([
        expect.objectContaining({ cardId: "sink" }),
      ]);
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 6, 600, 60));
      });
      expect(transformOf(container)).toBe("translate3d(0px, 0px, 0) scale(1)");
    });

    it("pans from a header that cannot move its card", () => {
      const onDragCardsProgress = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        editable: false,
        onDragCardsProgress,
      });
      const header = container.querySelector(
        '[data-card-id="sink"] [data-card-header="true"]',
      )!;
      React.act(() => {
        header.dispatchEvent(touch("pointerdown", 6, 500, 60));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 6, 530, 80));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 6, 530, 80));
      });
      expect(onDragCardsProgress).not.toHaveBeenCalled();
      expect(transformOf(container)).toBe(
        "translate3d(30px, 20px, 0) scale(1)",
      );
    });

    it("keeps the selection through a background pan and clears it on a tap", () => {
      const onSelectionChange = vi.fn();
      const onPaneClick = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        selectedCardIds: new Set(["source"]),
        selectedPipeIds: new Set(),
        onSelectionChange,
        onPaneClick,
      });
      const canvas = container.querySelector("[data-cell-canvas]")!;
      React.act(() => {
        canvas.dispatchEvent(touch("pointerdown", 1, 900, 600));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 1, 930, 600));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointercancel", 1, 930, 600));
      });
      expect(onSelectionChange).not.toHaveBeenCalled();
      expect(onPaneClick).not.toHaveBeenCalled();

      React.act(() => {
        canvas.dispatchEvent(touch("pointerdown", 2, 900, 600));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 2, 900, 600));
      });
      expect(onPaneClick).toHaveBeenCalledTimes(1);
      expect([...onSelectionChange.mock.calls[0]![0].cardIds]).toEqual([]);
    });

    it.each([1, 2, "cancel"] as const)(
      "tracks a pinch across the grip and releases both fingers (%s first)",
      (first) => {
        const onResizeCard = vi.fn();
        const { container } = mountCanvas({
          autoFitOnMount: false,
          selectedCardIds: new Set(["sink", "source"]),
          onResizeCard,
        });
        const canvas = container.querySelector("[data-cell-canvas]")!;
        const grip = container.querySelector(
          '[data-resize-card-id="sink"][data-resize-grip="se"]',
        )!;
        React.act(() =>
          canvas.dispatchEvent(touch("pointerdown", 1, 100, 100)),
        );
        React.act(() => grip.dispatchEvent(touch("pointerdown", 2, 200, 100)));
        const otherGrip = container.querySelector(
          '[data-resize-card-id="source"][data-resize-grip="se"]',
        )!;
        React.act(() => {
          otherGrip.dispatchEvent(touch("pointerdown", 3, 210, 110));
          otherGrip.dispatchEvent(touch("pointercancel", 3, 210, 110));
          grip.dispatchEvent(touch("pointermove", 2, 300, 100));
        });

        React.act(() => {
          if (first === "cancel")
            grip.dispatchEvent(touch("pointercancel", 2, 300, 100));
          else if (first === 1)
            canvas.dispatchEvent(touch("pointerup", 1, 100, 100));
          else grip.dispatchEvent(touch("pointerup", 2, 300, 100));
        });

        expect(transformOf(container)).toBe(
          "translate3d(-100px, -100px, 0) scale(2)",
        );

        const remaining = first === 1 ? grip : canvas;
        const id = first === 1 ? 2 : 1;
        const x = first === 1 ? 310 : 110;
        React.act(() => {
          remaining.dispatchEvent(touch("pointermove", id, x, 100));
          remaining.dispatchEvent(touch("pointerup", id, x, 100));
          remaining.dispatchEvent(touch("pointermove", id, x + 50, 100));
        });

        expect(transformOf(container)).toBe(
          first === "cancel"
            ? "translate3d(-100px, -100px, 0) scale(2)"
            : "translate3d(-90px, -100px, 0) scale(2)",
        );
        expect(onResizeCard).not.toHaveBeenCalled();
      },
    );

    it("pinches about the midpoint and keeps panning with the finger left down", () => {
      const onSelectionChange = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        selectedCardIds: new Set(["source"]),
        selectedPipeIds: new Set(),
        onSelectionChange,
      });
      const canvas = container.querySelector("[data-cell-canvas]")!;
      React.act(() => {
        canvas.dispatchEvent(touch("pointerdown", 1, 1000, 600));
      });
      React.act(() => {
        canvas.dispatchEvent(touch("pointerdown", 2, 1100, 600));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 2, 1150, 600));
        window.dispatchEvent(touch("pointermove", 1, 950, 600));
      });
      // Frames are batched; lifting a finger commits the pinch.
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 1, 950, 600));
      });
      // World (1050, 600) stays under the midpoint at zoom 2.
      expect(transformOf(container)).toBe(
        "translate3d(-1050px, -600px, 0) scale(2)",
      );
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 2, 1160, 610));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 2, 1160, 610));
      });
      expect(transformOf(container)).toBe(
        "translate3d(-1040px, -590px, 0) scale(2)",
      );
      expect(onSelectionChange).not.toHaveBeenCalled();
    });

    it("leaves a press on a control inside the plate to the control", () => {
      const onMoveCards = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        onMoveCards,
      });
      const plate = container.querySelector('[data-card-id="sink"] article')!;
      const control = document.createElement("div");
      control.className = "nopan";
      plate.append(control);
      const before = transformOf(container);
      React.act(() => {
        control.dispatchEvent(touch("pointerdown", 3, 500, 120));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 3, 560, 160));
        window.dispatchEvent(touch("pointerup", 3, 560, 160));
      });
      expect(transformOf(container)).toBe(before);
      expect(onMoveCards).not.toHaveBeenCalled();
      expect(
        container
          .querySelector('[data-card-id="sink"]')
          ?.getAttribute("data-selected"),
      ).toBe("true");
    });

    it("pans from a list row a finger may pan from, though it is a button", () => {
      const { container } = mountCanvas({ autoFitOnMount: false });
      const plate = container.querySelector('[data-card-id="sink"] article')!;
      const row = document.createElement("button");
      row.setAttribute("data-cell-touch-pan", "true");
      plate.append(row);
      React.act(() => {
        row.dispatchEvent(touch("pointerdown", 6, 500, 120));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 6, 540, 150));
        window.dispatchEvent(touch("pointerup", 6, 540, 150));
      });
      expect(transformOf(container)).toBe(
        "translate3d(40px, 30px, 0) scale(1)",
      );
    });

    it("pans from an unfocused textarea and yields once focused", () => {
      const { container } = mountCanvas({ autoFitOnMount: false });
      const plate = container.querySelector('[data-card-id="sink"] article')!;
      const area = document.createElement("textarea");
      plate.append(area);
      React.act(() => {
        area.dispatchEvent(touch("pointerdown", 11, 500, 120));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 11, 548, 130));
        window.dispatchEvent(touch("pointerup", 11, 548, 130));
      });
      expect(transformOf(container)).toBe(
        "translate3d(48px, 10px, 0) scale(1)",
      );

      area.focus();
      const beforeFocusedDrag = transformOf(container);
      React.act(() => {
        area.dispatchEvent(touch("pointerdown", 12, 500, 120));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointermove", 12, 560, 160));
        window.dispatchEvent(touch("pointerup", 12, 560, 160));
      });
      expect(transformOf(container)).toBe(beforeFocusedDrag);
    });

    it("keeps the chooser a port tap opened through the click the lift still owes", () => {
      const { container } = mountCanvas({
        autoFitOnMount: false,
        editable: true,
        onConnect: () => {},
      });
      const port = container.querySelector(
        '[data-port-id="in"][data-port-direction="input"]',
      )!;
      React.act(() => {
        port.dispatchEvent(touch("pointerdown", 8, 300, 100));
      });
      React.act(() => {
        window.dispatchEvent(touch("pointerup", 8, 300, 100));
      });
      expect(document.querySelector("[data-port-chooser-row]")).not.toBeNull();
      // The tap's click arrives after the dialog, on its backdrop.
      const backdrop = document.body;
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      React.act(() => {
        backdrop.dispatchEvent(click);
      });
      expect(click.defaultPrevented).toBe(true);
      expect(document.querySelector("[data-port-chooser-row]")).not.toBeNull();
    });
  });

  it("renders cards, emits selection changes on click, and syncs controlled selection without loops", () => {
    const onSelectionChange = vi.fn();
    const { container, render } = mountCanvas({
      selectedCardIds: new Set(["source"]),
      selectedPipeIds: new Set(),
      onSelectionChange,
    });

    const sourceCard = container.querySelector<HTMLElement>(
      '[data-card-id="source"]',
    );
    const sinkCard = container.querySelector<HTMLElement>(
      '[data-card-id="sink"]',
    );
    expect(sourceCard?.getAttribute("data-selected")).toBe("true");
    expect(sinkCard?.getAttribute("data-selected")).toBe("false");
    expect(onSelectionChange).not.toHaveBeenCalled();

    React.act(() => {
      const sinkHeader = sinkCard?.querySelector('[data-card-header="true"]');
      sinkHeader?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
    });

    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    const latest = onSelectionChange.mock.calls[0]?.[0];
    expect([...latest.cardIds]).toEqual(["sink"]);
    expect([...latest.pipeIds]).toEqual([]);

    // Updating controlled selection from parent syncs state without re-emitting.
    onSelectionChange.mockClear();
    render({
      selectedCardIds: new Set(["sink"]),
      selectedPipeIds: new Set(["pipe-1"]),
      onSelectionChange,
    });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(
      container
        .querySelector('[data-card-id="sink"]')
        ?.getAttribute("data-selected"),
    ).toBe("true");
  });

  it("changes pipe tones across card selections without rebuilding paths or anchors", () => {
    const graph = {
      cards: [
        ...TEST_GRAPH.cards,
        { ...TEST_GRAPH.cards[1]!, id: "other", row: 12 },
      ],
      pipes: [
        ...TEST_GRAPH.pipes,
        { ...TEST_GRAPH.pipes[0]!, id: "pipe-2", targetCardId: "other" },
      ],
    };
    const surfaceById = { ...TEST_SURFACES, other: TEST_SURFACES.sink! };
    const props = { graph, surfaceById };
    const route = vi.spyOn(router, "routeCellGraph");
    const trace = vi.spyOn(paths, "pipePath");
    const solve = vi.spyOn(attachments, "solvePipeAttachmentAnchors");
    try {
      const { container, render } = mountCanvas(props);
      const tones = () =>
        graph.pipes.map(({ id }) =>
          container
            .querySelector(`[data-pipe="${id}"]`)!
            .getAttribute("data-pipe-tone"),
        );
      for (const spy of [route, trace, solve]) {
        expect(spy).toHaveBeenCalled();
        spy.mockClear();
      }

      render({ ...props, selectedCardIds: new Set(["sink"]) });
      expect(tones()).toEqual(["highlighted", "dimmed"]);

      render({ ...props, selectedCardIds: new Set(["other"]) });
      expect(tones()).toEqual(["dimmed", "highlighted"]);

      render({ ...props, selectedCardIds: new Set() });
      expect(tones()).toEqual([null, null]);
      expect(route).not.toHaveBeenCalled();
      expect(trace).not.toHaveBeenCalled();
      expect(solve).not.toHaveBeenCalled();
    } finally {
      route.mockRestore();
      trace.mockRestore();
      solve.mockRestore();
    }
  });

  it("disables resize grips and keyboard deletion when editable is false", () => {
    const onRemoveCards = vi.fn();
    const onRemovePipes = vi.fn();
    const { container } = mountCanvas({
      editable: false,
      selectedCardIds: new Set(["source"]),
      selectedPipeIds: new Set(["pipe-1"]),
      onRemoveCards,
      onRemovePipes,
    });

    expect(
      container
        .querySelector('[data-cell-canvas="true"]')
        ?.getAttribute("data-editable"),
    ).toBe("false");
    expect(container.querySelector("[data-resize-edge]")).toBeNull();

    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    });
    expect(onRemoveCards).not.toHaveBeenCalled();
    expect(onRemovePipes).not.toHaveBeenCalled();
  });

  it.each(["inert", "consumed", "composing"])(
    "preserves selection for %s Escape",
    (reason) => {
      const onSelectionChange = vi.fn();
      const { container } = mountCanvas({
        selectedCardIds: new Set(["source"]),
        onSelectionChange,
      });
      if (reason === "inert") container.setAttribute("inert", "");
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        cancelable: true,
        isComposing: reason === "composing",
      });
      if (reason === "consumed") escape.preventDefault();

      React.act(() => {
        window.dispatchEvent(escape);
      });

      expect(onSelectionChange).not.toHaveBeenCalled();
    },
  );

  it("leaves the canvas alone when a key arrives from inside a dialog", () => {
    const onRemoveCards = vi.fn();
    const onSelectionChange = vi.fn();
    mountCanvas({
      selectedCardIds: new Set(["source"]),
      onRemoveCards,
      onSelectionChange,
    });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inside = document.createElement("button");
    dialog.appendChild(inside);
    document.body.append(dialog);

    for (const key of ["Backspace", "Delete", "Escape"]) {
      React.act(() => {
        inside.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      });
    }
    expect(onRemoveCards).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();

    // The same keys on the canvas do fire, so the guard is what stopped them.
    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    });
    expect(onRemoveCards).toHaveBeenCalledWith(["source"]);
    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onSelectionChange).toHaveBeenCalled();

    dialog.remove();
  });

  it("renders remote peer cursors and keeps onHandleReady referentially stable across viewport moves", () => {
    const onHandleReady = vi.fn<(handle: CellCanvasHandle | null) => void>();
    const peers: CellRemotePeerState[] = [
      {
        actorId: "actor-1",
        displayName: "Ada",
        color: "#059669",
        cursor: { x: 250, y: 120 },
        activity: "moving_nodes",
        selectedCardIds: ["sink"],
        draggingCards: { sink: { col: 20, row: 3 } },
      },
    ];

    const { container } = mountCanvas({
      remotePeers: peers,
      onHandleReady,
    });

    expect(
      container.querySelector('[data-remote-peer-cursor="actor-1"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-remote-drag-ghost="actor-1:sink"]'),
    ).not.toBeNull();

    const handleCalls = onHandleReady.mock.calls.filter(
      ([arg]) => arg !== null,
    );
    expect(handleCalls).toHaveLength(1);
    const handle = handleCalls[0]?.[0];
    expect(handle).toBeTruthy();
    expect(handle?.viewportHandle.isMoving()).toBe(false);

    React.act(() => {
      handle?.viewAt(100, 100, 0.75);
      expect(handle?.viewportHandle.isMoving()).toBe(true);
    });
    expect(handle?.viewportHandle.isMoving()).toBe(false);

    // Pan/zoom updates viewport state without replacing CellCanvasHandle.
    expect(
      onHandleReady.mock.calls.filter(([arg]) => arg !== null),
    ).toHaveLength(1);
    expect(handle?.viewportHandle.getViewport().zoom).toBe(0.75);
  });

  it("leaves recessed wells in the glass when selected", () => {
    const { container } = mountCanvas({
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
    });
    expect(container.querySelector("[data-cell-well]")).not.toBeNull();
    expect(
      container
        .querySelector('[data-port-id="out"]')
        ?.getAttribute("data-port-well"),
    ).toBeNull();
  });

  it("punches ports into the cards and runs pipes into the holes by default", () => {
    const { container } = mountCanvas();
    // The frost runs unbroken: the only wells are the cards' own holes.
    const wells = [...container.querySelectorAll("[data-cell-well]")];
    expect(wells).toHaveLength(2);
    for (const well of wells) {
      expect(well.closest("[data-punched-socket]")).not.toBeNull();
    }

    const out = container.querySelector<HTMLElement>('[data-port-id="out"]');
    const input = container.querySelector<HTMLElement>('[data-port-id="in"]');
    expect(out?.getAttribute("data-port-well")).toBe("punched");
    // Source: 12 cells wide, so its output's hole is at 300 - 22 = 278.
    expect(out?.style.left).toBe(`${278 - 12}px`);
    expect(input?.style.left).toBe(`${22 - 12}px`);
    expect(
      out?.querySelector('[data-punched-socket="connected"]'),
    ).not.toBeNull();
    expect(container.querySelector("[data-port-stem]")).toBeNull();

    // The routed pipe is carried on from the gutter into both holes.
    const path = container
      .querySelector('[data-pipe="pipe-1"] path')
      ?.getAttribute("d");
    expect(path?.startsWith("M328,112.5")).toBe(true);
    expect(path?.endsWith("L472,112.5")).toBe(true);

    // The pipe seen in the holes is that same pipe, sharp: the through layer
    // redraws its path above the frost, clipped to the two discs the plates
    // cut — the frost is bored under the card, like the plate.
    const through = container.querySelector(
      '[data-pipe-through="pipe-1"] path',
    );
    expect(through?.getAttribute("d")).toBe(path);
    const restingClip = container.querySelector(
      "clipPath#cell-stage-through-resting",
    );
    expect(restingClip?.children).toHaveLength(1);
    expect(restingClip?.firstElementChild?.tagName).toBe("path");
    expect(restingClip?.firstElementChild?.getAttribute("d")).toBe(
      "M318 112.5a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z " +
        "M462 112.5a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z",
    );
  });

  it("routes a flush artifact corner output into its hole instead of docking it when punched", () => {
    const outputRow = artifactCardOutputRow(6);
    const [source, sink] = TEST_GRAPH.cards;
    const flush: CellGraph = {
      cards: [
        {
          ...source!,
          ports: [
            {
              ...source!.ports[0]!,
              id: ARTIFACT_CARD_OUTPUT_PORT_ID,
              rowOffset: outputRow,
            },
          ],
        },
        {
          ...sink!,
          col: source!.col + source!.widthCells,
          ports: [{ ...sink!.ports[0]!, rowOffset: outputRow }],
        },
      ],
      pipes: [
        { ...TEST_GRAPH.pipes[0]!, sourcePortId: ARTIFACT_CARD_OUTPUT_PORT_ID },
      ],
    };
    const pipeId = flush.pipes[0]!.id;

    // In the gutter the two ports share a row, so the seam bridges them.
    const recessed = mountCanvas({
      graph: flush,
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
    });
    expect(
      recessed.container.querySelector(`[data-docked-join="${pipeId}"]`),
    ).not.toBeNull();

    // Punched, the output sits in the corner, below the row's midline: no
    // bridge, a routed pipe that ends in the corner hole.
    const punched = mountCanvas({
      graph: flush,
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "punched" },
    });
    expect(
      punched.container.querySelector(`[data-docked-join="${pipeId}"]`),
    ).toBeNull();
    const corner = punchedPortWorldCenter(
      flush.cards[0]!,
      flush.cards[0]!.ports[0]!,
    );
    const path = punched.container
      .querySelector(`[data-pipe="${pipeId}"] path`)
      ?.getAttribute("d");
    expect(path?.startsWith(`M${corner.x},${corner.y}`)).toBe(true);
  });

  it("runs a staggered punched pipe down the seam between touching cards", () => {
    const [source, sink] = TEST_GRAPH.cards;
    const { container } = mountCanvas({
      graph: {
        ...TEST_GRAPH,
        cards: [source!, { ...sink!, col: 14, row: 3 }],
      },
      look: { ...DEFAULT_CELL_GLASS_LOOK, corners: "sharp" },
    });
    expect(
      container.querySelector('[data-pipe="pipe-1"] path')?.getAttribute("d"),
    ).toBe("M328,112.5 L350,112.5 L350,137.5 L372,137.5");
    expect(container.querySelector('[data-pipe-hit="pipe-1"]')).not.toBeNull();
  });

  it("runs a docked pipe under the punched wells and routes it when the cards separate", () => {
    const [source, sink] = TEST_GRAPH.cards;
    const output = source!.ports[0]!;
    const graph: CellGraph = {
      cards: [
        { ...source!, ports: [{ ...output, shape: "many" }] },
        {
          ...sink!,
          kind: "artifact",
          col: source!.col + source!.widthCells,
          ports: [
            {
              id: ARTIFACT_CARD_INPUT_PORT_ID,
              name: "feed",
              direction: "input",
              rowOffset: output.rowOffset,
              artifactTypeId: output.artifactTypeId,
              shape: "one",
            },
          ],
        },
      ],
      pipes: [
        {
          ...TEST_GRAPH.pipes[0]!,
          targetPortId: ARTIFACT_CARD_INPUT_PORT_ID,
        },
      ],
    };
    const props = {
      graph,
      surfaceById: {
        source: { kind: "operator", configFields: [] },
        sink: {
          kind: "artifact",
          previewKind: "file",
          artifactTypeId: output.artifactTypeId,
          typeLabel: "Text",
          filename: "note.txt",
        },
      },
    } satisfies Partial<React.ComponentProps<typeof CellCanvas>>;
    const { container, render } = mountCanvas({
      ...props,
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
    });
    const join = () => container.querySelector('[data-docked-join="pipe-1"]');
    const paths = () =>
      Array.from(join()?.querySelectorAll("path") ?? [], (path) =>
        path.getAttribute("d"),
      );
    expect(paths()).toEqual([
      "M-6,-2.65 C-4,-2.65 4,0 6,0",
      "M-6,2.65 C-4,2.65 4,0 6,0",
    ]);

    render(props);
    expect(join()?.getAttribute("aria-label")).toBe(
      "Docked pipe out to artifact-viewer-input",
    );
    expect(join()?.querySelector("[data-docked-strands]")).toBeNull();
    expect(
      container.querySelector('[data-pipe="pipe-1"] path')?.getAttribute("d"),
    ).toBe("M328,112.5 L372,112.5");
    const feed = container.querySelector(
      `[data-port-id="${ARTIFACT_CARD_INPUT_PORT_ID}"]`,
    );
    expect(feed?.querySelector('[data-port-ring="single"]')).not.toBeNull();
    // The socket paints no stub of its own: the docked pipe runs under the
    // card and shows through the hole cut in the plate.
    expect(feed?.querySelector("[data-cell-well-stub]")).toBeNull();
    // What shows through is the pipe itself: the through layer redraws the
    // same path above the frost, clipped to the holes' discs.
    expect(
      container
        .querySelector('[data-pipe-through="pipe-1"] path')
        ?.getAttribute("d"),
    ).toBe(
      container.querySelector('[data-pipe="pipe-1"] path')?.getAttribute("d"),
    );
    expect(
      feed?.querySelector('[data-punched-socket="connected"]'),
    ).not.toBeNull();

    render({
      ...props,
      graph: {
        ...graph,
        cards: [graph.cards[0]!, { ...graph.cards[1]!, col: 18 }],
      },
    });
    expect(join()).toBeNull();
    expect(
      container.querySelector('[data-pipe="pipe-1"] path')?.getAttribute("d"),
    ).toMatch(/^M328,/);
  });

  it("glows a punched port's hole on hover, with no pipe until a drag", () => {
    const { container } = mountCanvas({
      graph: { ...TEST_GRAPH, pipes: [] },
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "punched" },
    });
    const input = container.querySelector<HTMLElement>('[data-port-id="in"]');
    const glow = () =>
      input?.querySelector("[data-port-glow]")?.getAttribute("data-port-glow");
    expect(glow()).toBe("off");
    React.act(() => {
      input?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(glow()).toBe("on");
    expect(input?.querySelector("[data-cell-well-stub]")).toBeNull();
    React.act(() => {
      input?.dispatchEvent(
        new PointerEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(glow()).toBe("off");
  });

  it("snaps a connection drag to a punched hole's centre", () => {
    const onConnect = vi.fn();
    const graph: CellGraph = { ...TEST_GRAPH, pipes: [] };
    const { container } = mountCanvas({
      graph,
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "punched" },
      onConnect,
    });
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    );
    canvas!.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    const out = container.querySelector<HTMLElement>('[data-port-id="out"]');
    const viewport = container.querySelector<HTMLElement>(
      '[data-cell-viewport="true"]',
    );
    const match =
      /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\(([\d.]+)\)/.exec(
        viewport?.style.transform ?? "",
      );
    expect(match).not.toBeNull();
    const [vx, vy, zoom] = [
      Number(match![1]),
      Number(match![2]),
      Number(match![3]),
    ];
    // A world point inside the sink's hole (472, 112.5) but outside the old
    // gutter snap radius (437.5, 112.5 is 30.5 away).
    const toClient = (x: number, y: number) => ({
      clientX: vx + x * zoom,
      clientY: vy + y * zoom,
    });
    React.act(() => {
      out?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          ...toClient(328, 112.5),
        }),
      );
    });
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          ...toClient(470, 114),
        }),
      );
    });
    expect(
      container
        .querySelector('[data-port-id="in"]')
        ?.getAttribute("data-port-hot"),
    ).toBe("true");
    // The hole under the drag glows; the pipe being wired is drawn by the
    // connection preview layer, not by the socket.
    const target = container.querySelector('[data-port-id="in"]');
    expect(
      target?.querySelector("[data-port-glow]")?.getAttribute("data-port-glow"),
    ).toBe("on");
    expect(target?.querySelector("[data-cell-well-stub]")).toBeNull();
    // The pipe being wired is already in the source's hole, and runs on under
    // the cards: its plane sits over the frost (z 2) and under the cards (z 4).
    expect(
      out?.querySelector('[data-punched-socket="connected"]'),
    ).not.toBeNull();
    const preview = container.querySelector<HTMLElement>(
      '[data-cell-connection-preview="true"]',
    );
    expect(preview).not.toBeNull();
    const world = container.querySelector('[data-cell-viewport="true"]');
    expect(
      preview!.compareDocumentPosition(world!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 1,
          ...toClient(470, 114),
        }),
      );
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("completes synchronous port wiring within one tick without staying armed", () => {
    const onConnect = vi.fn();
    const graph: CellGraph = { ...TEST_GRAPH, pipes: [] };
    const { container } = mountCanvas({
      graph,
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "punched" },
      onConnect,
    });
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    )!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    const out = container.querySelector<HTMLElement>('[data-port-id="out"]')!;
    const viewport = container.querySelector<HTMLElement>(
      '[data-cell-viewport="true"]',
    )!;
    const match =
      /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\(([\d.]+)\)/.exec(
        viewport.style.transform,
      )!;
    const [vx, vy, zoom] = [
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
    ];
    const toClient = (x: number, y: number) => ({
      clientX: vx + x * zoom,
      clientY: vy + y * zoom,
    });

    React.act(() => {
      out.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 21,
          ...toClient(328, 112.5),
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 21,
          ...toClient(470, 114),
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 21,
          ...toClient(470, 114),
        }),
      );
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect).toHaveBeenCalledWith({
      sourceCardId: "source",
      sourcePortId: "out",
      targetCardId: "sink",
      targetPortId: "in",
    });
    expect(
      container.querySelector('[data-cell-connection-preview="true"]'),
    ).toBeNull();
  });

  it("lands the wire's drop card in the nearest free space when a card is in the way", () => {
    const onConnectDropEmpty = vi.fn();
    const { container } = mountCanvas({
      graph: { ...TEST_GRAPH, pipes: [] },
      autoFitOnMount: false,
      onConnectDropEmpty,
    });
    const out = container.querySelector<HTMLElement>('[data-port-id="out"]')!;
    const event = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        pointerId: 22,
        clientX: x,
        clientY: y,
      });
    React.act(() => out.dispatchEvent(event("pointerdown", 350, 112)));
    React.act(() => window.dispatchEvent(event("pointermove", 850, 400)));
    expect(container.querySelector("[data-discovery-skeleton]")).toBeTruthy();
    // Like a dragged card, the drop card has a landing outline in its cell.
    expect(
      container.querySelector('[data-cell-ghost="wire-drop"]'),
    ).toBeTruthy();
    // Over a card it follows the pointer and the outline keeps to free space.
    React.act(() => window.dispatchEvent(event("pointermove", 400, 150)));
    expect(container.textContent).not.toContain("No space");
    expect(
      container.querySelector('[data-cell-ghost="wire-drop"]'),
    ).toBeTruthy();
    React.act(() => window.dispatchEvent(event("pointerup", 400, 150)));
    expect(onConnectDropEmpty).toHaveBeenCalledOnce();
    const { slot } = onConnectDropEmpty.mock.calls[0]![0];
    expect(skeletonFitsOnCanvas(slot, TEST_GRAPH.cards)).toBe(true);
    expect(container.querySelector("[data-discovery-skeleton]")).toBeNull();
  });

  it("updates lastConnectDropEmpty synchronously when a wire drops on empty space", () => {
    const onConnectDropEmpty = vi.fn();
    const { container } = mountCanvas({
      graph: { ...TEST_GRAPH, pipes: [] },
      autoFitOnMount: false,
      exposeDebugApi: true,
      onConnectDropEmpty,
    });
    const out = container.querySelector<HTMLElement>('[data-port-id="out"]')!;

    React.act(() => {
      out.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 22,
          clientX: 350,
          clientY: 112.5,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 22,
          clientX: 700,
          clientY: 400,
        }),
      );
      expect(window.__cellCanvas?.lastConnectDropEmpty).toMatchObject({
        sourceCardId: "source",
        sourcePortId: "out",
        clientPoint: { x: 700, y: 400 },
      });
      expect(onConnectDropEmpty).toHaveBeenCalledTimes(1);
    });
  });

  it("consumes Escape without deselecting a card just picked up", () => {
    const onSelectionChange = vi.fn();
    const { container } = mountCanvas({ onSelectionChange });
    const sinkHeader = container.querySelector<HTMLElement>(
      '[data-card-id="sink"] [data-card-header="true"]',
    )!;

    React.act(() => {
      sinkHeader.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 23,
        }),
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(
      container
        .querySelector('[data-card-id="sink"]')
        ?.getAttribute("data-selected"),
    ).toBe("true");
    const lastSelection = onSelectionChange.mock.calls.at(-1)?.[0];
    expect([...lastSelection.cardIds]).toEqual(["sink"]);
  });

  it("applies pan offset before a wheel zoom that arrives ahead of the animation frame", () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    try {
      const { container } = mountCanvas({
        autoFitOnMount: false,
        exposeDebugApi: true,
      });
      const canvas = container.querySelector<HTMLElement>(
        '[data-cell-canvas="true"]',
      )!;
      canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);

      React.act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 1,
            pointerId: 24,
            clientX: 0,
            clientY: 0,
          }),
        );
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 24,
            clientX: 40,
            clientY: 0,
          }),
        );
        canvas.dispatchEvent(
          new WheelEvent("wheel", {
            ctrlKey: true,
            deltaY: -20,
            clientX: 200,
            clientY: 150,
            cancelable: true,
          }),
        );
      });

      const afterZoom = window.__cellCanvas!.getViewport();
      const expectedZoom = Math.exp(20 * 0.01);
      expect(afterZoom.zoom).toBeCloseTo(expectedZoom, 6);
      expect(afterZoom.x).toBeCloseTo(200 - ((200 - 40) / 1) * expectedZoom, 6);

      React.act(() => {
        vi.advanceTimersToNextFrame();
      });
      expect(window.__cellCanvas!.getViewport()).toEqual(afterZoom);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["ArrowLeft", 11, 6],
    ["ArrowRight", 13, 6],
    ["ArrowUp", 12, 5],
    ["ArrowDown", 12, 7],
  ] as const)(
    "resizes a selected card by one cell with %s",
    (key, widthCells, heightCells) => {
      const onResizeCard = vi.fn();
      const { container } = mountCanvas({
        onResizeCard,
        selectedCardIds: new Set(["source"]),
      });
      const grip = container.querySelector<HTMLElement>(
        '[data-resize-card-id="source"]',
      )!;
      grip.focus();
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
      });

      React.act(() => {
        grip.dispatchEvent(event);
      });

      expect(document.activeElement).toBe(grip);
      expect(grip.getAttribute("aria-label")).toBe("Resize Source");
      expect(event.defaultPrevented).toBe(true);
      expect(onResizeCard).toHaveBeenCalledExactlyOnceWith({
        cardId: "source",
        widthCells,
        heightCells,
      });
    },
  );

  it.each(["lostpointercapture", "pointercancel"])(
    "cancels the resize and accepts arrow keys after %s",
    (interruption) => {
      const onResizeCard = vi.fn();
      const { container } = mountCanvas({
        autoFitOnMount: false,
        onResizeCard,
        selectedCardIds: new Set(["source"]),
      });
      const grip = container.querySelector<HTMLElement>(
        '[data-resize-card-id="source"]',
      )!;
      grip.focus();
      React.act(() => {
        grip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        grip.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, clientX: 50 }),
        );
      });
      expect(grip.getAttribute("aria-valuenow")).toBe("14");

      React.act(() => {
        grip.dispatchEvent(new PointerEvent(interruption, { bubbles: true }));
      });

      expect(grip.getAttribute("aria-valuenow")).toBe("12");
      expect(onResizeCard).not.toHaveBeenCalled();

      React.act(() => {
        grip.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }),
        );
      });

      expect(onResizeCard).toHaveBeenCalledExactlyOnceWith({
        cardId: "source",
        widthCells: 13,
        heightCells: 6,
      });
    },
  );

  it("shows a blocked edge and stops a resize at a muted neighbour", () => {
    const onResizeCard = vi.fn();
    const { container } = mountCanvas({
      autoFitOnMount: false,
      onResizeCard,
      selectedCardIds: new Set(["source"]),
      mutedCardIds: new Set(["sink"]),
    });
    const grip = container.querySelector('[data-resize-card-id="source"]')!;
    const end = { bubbles: true, clientX: 550, clientY: 200 };
    React.act(() => {
      grip.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 350,
          clientY: 200,
        }),
      );
    });

    React.act(() => {
      grip.dispatchEvent(new PointerEvent("pointermove", end));
    });

    expect(grip.getAttribute("data-resize-blocked")).toBe("e");

    React.act(() => {
      grip.dispatchEvent(new PointerEvent("pointerup", end));
    });

    expect(onResizeCard).toHaveBeenCalledExactlyOnceWith({
      cardId: "source",
      widthCells: 16,
      heightCells: 6,
    });
    expect(grip.hasAttribute("data-resize-blocked")).toBe(false);
  });

  it("checks a hidden graph member's current position before committing a drag", () => {
    const onMoveCards = vi.fn();
    const onDragCardsProgress = vi.fn();
    const hidden = { ...TEST_GRAPH.cards[0]!, id: "hidden", col: 60 };
    const props = { autoFitOnMount: false, onMoveCards, onDragCardsProgress };
    const { container, render } = mountCanvas({
      ...props,
      allCards: [...TEST_GRAPH.cards, hidden],
    });
    const header = container.querySelector(
      '[data-card-id="sink"] [data-card-header]',
    )!;
    React.act(() => {
      header.dispatchEvent(touch("pointerdown", 6, 500, 60));
      window.dispatchEvent(touch("pointermove", 6, 900, 60));
    });
    expect(onDragCardsProgress).toHaveBeenLastCalledWith([
      { cardId: "sink", col: 34, row: 2 },
    ]);

    render({
      ...props,
      allCards: [...TEST_GRAPH.cards, { ...hidden, col: 34 }],
    });
    React.act(() => {
      window.dispatchEvent(touch("pointerup", 6, 900, 60));
    });

    expect(onMoveCards).not.toHaveBeenCalled();
    expect(onDragCardsProgress).toHaveBeenLastCalledWith(null);
  });

  it("cancels card drag and resize on pointercancel without committing", () => {
    const onMoveCards = vi.fn();
    const onResizeCard = vi.fn();
    const { container } = mountCanvas({
      autoFitOnMount: false,
      selectedCardIds: new Set(["source"]),
      onMoveCards,
      onResizeCard,
    });
    const sinkHeader = container.querySelector<HTMLElement>(
      '[data-card-id="sink"] [data-card-header="true"]',
    )!;

    React.act(() => {
      sinkHeader.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 25,
          clientX: 500,
          clientY: 80,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 25,
          clientX: 600,
          clientY: 180,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointercancel", { pointerId: 25 }),
      );
    });
    expect(onMoveCards).not.toHaveBeenCalled();

    const grip = container.querySelector<HTMLElement>(
      '[data-resize-grip="se"][data-resize-card-id="sink"]',
    )!;
    React.act(() => {
      grip.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 26,
          clientX: 350,
          clientY: 200,
        }),
      );
      grip.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 26,
          clientX: 450,
          clientY: 250,
        }),
      );
      grip.dispatchEvent(
        new PointerEvent("pointercancel", {
          bubbles: true,
          pointerId: 26,
          clientX: 450,
          clientY: 250,
        }),
      );
    });
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("clears drag progress when unmounted mid-drag", () => {
    const onDragCardsProgress = vi.fn();
    const { container, unmount } = mountCanvas({
      autoFitOnMount: false,
      onDragCardsProgress,
    });
    const sinkHeader = container.querySelector<HTMLElement>(
      '[data-card-id="sink"] [data-card-header="true"]',
    )!;

    React.act(() => {
      sinkHeader.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 27,
          clientX: 500,
          clientY: 80,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 27,
          clientX: 550,
          clientY: 130,
        }),
      );
    });
    expect(onDragCardsProgress).toHaveBeenCalledWith(expect.any(Array));

    onDragCardsProgress.mockClear();
    unmount();
    expect(onDragCardsProgress).toHaveBeenCalledWith(null);
  });
});

describe("CellCanvas artifact sequences", () => {
  const artifactCard = (id: string, col: number, row: number) => ({
    id,
    title: "PNG image",
    subtitle: "",
    kind: "artifact" as const,
    col,
    row,
    widthCells: 10,
    heightCells: 8,
    resizable: true,
    ports: [],
  });
  const image = (itemCount = 1): CellCardSurfaceData => ({
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "file.png",
    typeLabel: "PNG image",
    ...(itemCount > 1
      ? {
          itemCount,
          stackItems: Array.from({ length: itemCount }, (_, index) => ({
            artifactId: `item-${index}`,
            label: `#${index + 1}`,
          })),
        }
      : {}),
  });
  // `left` and `stack` sit flush side by side; `loose` stands apart.
  const graph: CellGraph = {
    cards: [
      artifactCard("left", 2, 2),
      artifactCard("stack", 12, 2),
      artifactCard("loose", 40, 2),
    ],
    pipes: [],
  };
  const surfaces = { left: image(), stack: image(3), loose: image() };

  function worldToClient(container: HTMLElement) {
    const viewport = container.querySelector<HTMLElement>(
      '[data-cell-viewport="true"]',
    );
    const match =
      /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\(([\d.]+)\)/.exec(
        viewport?.style.transform ?? "",
      );
    expect(match).not.toBeNull();
    const [vx, vy, zoom] = [
      Number(match![1]),
      Number(match![2]),
      Number(match![3]),
    ];
    return (x: number, y: number) => ({
      clientX: vx + x * zoom,
      clientY: vy + y * zoom,
    });
  }

  // The stack alone in its rows, with open canvas either side.
  const openGraph: CellGraph = {
    cards: [artifactCard("stack", 12, 2), artifactCard("other", 12, 20)],
    pipes: [],
  };
  const openSurfaces = { stack: image(3), other: image() };

  async function expandStack(container: HTMLElement) {
    const trigger = container.querySelector<HTMLButtonElement>(
      "[data-artifact-stack-count]",
    );
    React.act(() => trigger?.click());
    await React.act(async () => vi.dynamicImportSettled());
  }

  it.each(["mouse", "pen", "touch"])(
    "resizes an open spread with a primary %s pointer",
    async (pointerType) => {
      const { container } = mountCanvas({
        graph: openGraph,
        surfaceById: { stack: image(6), other: image() },
        autoFitOnMount: false,
      });
      await expandStack(container);
      const grip = container.querySelector("[data-sequence-resize]")!;
      const before = Number(grip.getAttribute("aria-valuenow"));
      const down = new PointerEvent("pointerdown", {
        bubbles: true,
        clientX: 500,
      });
      Object.defineProperties(down, {
        pointerType: { value: pointerType },
        isPrimary: { value: true },
      });

      React.act(() => grip.dispatchEvent(down));
      React.act(() =>
        grip.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 500 + 10 * CELL_SIZE,
          }),
        ),
      );
      React.act(() =>
        grip.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })),
      );

      expect(Number(grip.getAttribute("aria-valuenow"))).toBe(before + 1);
      expect(grip.hasAttribute("data-sequence-resizing")).toBe(false);
    },
  );

  it.each(["item", "grip"])(
    "keeps the selection when a second finger taps the spread grip and the %s lifts first",
    async (first) => {
      const onSelectionChange = vi.fn();
      const { container } = mountCanvas({
        graph: openGraph,
        surfaceById: { stack: image(6), other: image() },
        autoFitOnMount: false,
        selectedCardIds: new Set(["stack"]),
        onSelectionChange,
      });
      await expandStack(container);
      const item = container.querySelector("[data-sequence-item]")!;
      const grip = container.querySelector("[data-sequence-resize]")!;
      React.act(() => item.dispatchEvent(touch("pointerdown", 1, 100, 100)));
      onSelectionChange.mockClear();

      React.act(() =>
        grip.dispatchEvent(touch("pointerdown", 2, 200, 100, false)),
      );
      if (first === "item")
        React.act(() => item.dispatchEvent(touch("pointerup", 1, 100, 100)));
      React.act(() =>
        grip.dispatchEvent(touch("pointerup", 2, 200, 100, false)),
      );
      if (first === "grip")
        React.act(() => item.dispatchEvent(touch("pointerup", 1, 100, 100)));

      expect(onSelectionChange).not.toHaveBeenCalled();
      expect(grip.hasAttribute("data-sequence-resizing")).toBe(false);
    },
  );

  it("pinches without clearing the selection when a second finger lands on a spread grip", async () => {
    const onSelectionChange = vi.fn();
    const { container } = mountCanvas({
      graph: openGraph,
      surfaceById: { stack: image(6), other: image() },
      autoFitOnMount: false,
      exposeDebugApi: true,
      selectedCardIds: new Set(["stack"]),
      onSelectionChange,
    });
    await expandStack(container);
    const canvas = container.querySelector("[data-cell-canvas]")!;
    const grip = container.querySelector("[data-sequence-resize]")!;
    const before = window.__cellCanvas!.getViewport();
    onSelectionChange.mockClear();

    React.act(() => canvas.dispatchEvent(touch("pointerdown", 1, 100, 100)));
    React.act(() =>
      grip.dispatchEvent(touch("pointerdown", 2, 200, 100, false)),
    );
    React.act(() =>
      grip.dispatchEvent(touch("pointermove", 2, 300, 100, false)),
    );
    React.act(() => canvas.dispatchEvent(touch("pointerup", 1, 100, 100)));
    React.act(() => grip.dispatchEvent(touch("pointerup", 2, 300, 100, false)));

    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(window.__cellCanvas!.getViewport().zoom).toBeCloseTo(
      before.zoom * 2,
    );
    expect(grip.hasAttribute("data-sequence-resizing")).toBe(false);
  });

  it("closes an open spread when isolation mutes its card", async () => {
    const view = mountCanvas({
      graph: openGraph,
      surfaceById: openSurfaces,
    });
    await expandStack(view.container);
    expect(
      view.container.querySelector('[data-artifact-sequence-spread="stack"]'),
    ).not.toBeNull();

    view.render({
      graph: openGraph,
      surfaceById: openSurfaces,
      mutedCardIds: new Set(["stack"]),
    });

    expect(
      view.container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
  });

  it("spreads a stack in place from its header count and closes it on Escape", async () => {
    const { container } = mountCanvas({
      graph: openGraph,
      surfaceById: openSurfaces,
    });
    const count = container.querySelector<HTMLElement>(
      '[data-card-id="stack"] [data-card-header="true"] [data-artifact-stack-count="3"]',
    );
    expect(count?.tagName).toBe("BUTTON");
    expect(count?.hasAttribute("disabled")).toBe(false);
    await expandStack(container);
    const spread = container.querySelector<HTMLElement>(
      '[data-artifact-sequence-spread="stack"]',
    );
    expect(spread).not.toBeNull();
    expect(spread?.querySelectorAll("[data-sequence-item]")).toHaveLength(3);
    // The collapsed card gives way to its spread, so nothing peeks out.
    expect(container.querySelector('[data-card-id="stack"]')).toBeNull();
    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
    expect(container.querySelector('[data-card-id="stack"]')).not.toBeNull();
  });

  it("cancels an active resize when Escape closes an open sequence spread", async () => {
    const onResizeCard = vi.fn();
    const spreadWithResizable: CellGraph = {
      cards: [
        artifactCard("stack", 12, 2),
        {
          id: "other",
          title: "Other",
          subtitle: "test.other",
          kind: "operator",
          col: 12,
          row: 20,
          widthCells: 12,
          heightCells: 6,
          resizable: true,
          ports: [],
        },
      ],
      pipes: [],
    };
    const { container } = mountCanvas({
      graph: spreadWithResizable,
      surfaceById: {
        stack: image(3),
        other: { kind: "operator", configFields: [] },
      },
      selectedCardIds: new Set(["other"]),
      autoFitOnMount: false,
      onResizeCard,
    });
    await expandStack(container);
    const grip = container.querySelector<HTMLElement>(
      '[data-resize-grip="se"][data-resize-card-id="other"]',
    )!;
    React.act(() => {
      grip.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 31,
          clientX: 550,
          clientY: 700,
        }),
      );
      grip.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 31,
          clientX: 650,
          clientY: 750,
        }),
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      grip.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 31,
          clientX: 650,
          clientY: 750,
        }),
      );
    });
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
    expect(onResizeCard).not.toHaveBeenCalled();
  });

  it("stays open when the canvas background is clicked and closes via the Stack button", async () => {
    const { container } = mountCanvas({
      graph: openGraph,
      surfaceById: openSurfaces,
    });
    await expandStack(container);
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).not.toBeNull();
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    )!;
    React.act(() => {
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 9,
          clientX: 5,
          clientY: 5,
        }),
      );
    });
    // Clicking the canvas keeps the spread open so another card can be dragged into it.
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).not.toBeNull();
    React.act(() => {
      container
        .querySelector<HTMLElement>('[data-sequence-collapse="true"]')
        ?.click();
    });
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
  });

  it.each([
    { mutedId: "stack", restore: false },
    { mutedId: "stack", restore: true },
    { mutedId: "other", restore: false },
  ])(
    "withdraws a spread insertion when isolation mutes $mutedId during a drag (restore $restore)",
    async ({ mutedId, restore }) => {
      const onMoveCards = vi.fn();
      const onInsertArtifactCardIntoSequence = vi.fn();
      const props = {
        graph: openGraph,
        surfaceById: openSurfaces,
        autoFitOnMount: false,
        canMergeArtifactCards: () => true,
        onInsertArtifactCardIntoSequence,
        onMoveCards,
      };
      const { container, render } = mountCanvas(props);
      await expandStack(container);
      const header = container.querySelector(
        '[data-card-id="other"] [data-card-header="true"]',
      )!;
      const slot = { clientX: 32 * CELL_SIZE, clientY: 6 * CELL_SIZE };
      React.act(() =>
        header.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            clientX: 15 * CELL_SIZE,
            clientY: 21 * CELL_SIZE,
          }),
        ),
      );
      React.act(() =>
        window.dispatchEvent(new PointerEvent("pointermove", slot)),
      );
      expect(
        container.querySelector("[data-sequence-external-insert]"),
      ).not.toBeNull();

      render({ ...props, mutedCardIds: new Set([mutedId]) });
      if (restore) render(props);

      expect(
        container.querySelector("[data-sequence-external-insert]"),
      ).toBeNull();

      if (mutedId === "stack")
        expect(
          container.querySelector(
            '[data-cell-ghost="other"]:not([data-ending-style])',
          ),
        ).not.toBeNull();

      React.act(() =>
        window.dispatchEvent(new PointerEvent("pointerup", slot)),
      );

      expect(onInsertArtifactCardIntoSequence).not.toHaveBeenCalled();
      if (mutedId === "other") expect(onMoveCards).not.toHaveBeenCalled();
      else
        expect(onMoveCards).toHaveBeenCalledExactlyOnceWith([
          { cardId: "other", col: 29, row: 5 },
        ]);
    },
  );

  it("inserts a compatible canvas card dropped onto an open spread at the hovered slot", async () => {
    const onInsertArtifactCardIntoSequence = vi.fn();
    const onMoveCards = vi.fn();
    const dragInGraph: CellGraph = {
      cards: [artifactCard("stack", 12, 2), artifactCard("loose", 12, 16)],
      pipes: [],
    };
    const { container } = mountCanvas({
      graph: dragInGraph,
      surfaceById: { stack: image(3), loose: image() },
      canMergeArtifactCards: (source, target) =>
        source === "loose" && target === "stack",
      onInsertArtifactCardIntoSequence,
      onMoveCards,
    });
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    )!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    await expandStack(container);
    const toClient = worldToClient(container);
    const looseHeader = container.querySelector<HTMLElement>(
      '[data-card-id="loose"] [data-card-header="true"]',
    )!;
    React.act(() => {
      looseHeader.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 12,
          ...toClient(15 * 25, 17 * 25),
        }),
      );
    });
    // Drop between slot 0 (cols 12..22) and slot 1 (cols 22..32) -> slot 1, index 1.
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 12,
          ...toClient(22 * 25, 6 * 25),
        }),
      );
    });
    expect(
      container.querySelector('[data-sequence-external-insert="1"]'),
    ).not.toBeNull();
    // The drop joins the sequence, so no grid landing is shown under it.
    expect(
      container.querySelector(
        '[data-cell-ghost="loose"]:not([data-ending-style])',
      ),
    ).toBeNull();
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 12,
          ...toClient(22 * 25, 6 * 25),
        }),
      );
    });
    expect(onInsertArtifactCardIntoSequence).toHaveBeenCalledWith(
      "loose",
      "stack",
      1,
    );
    expect(onMoveCards).not.toHaveBeenCalled();
  });

  it("moves an expanded spread via its top drag handle through onMoveCards", async () => {
    const onMoveCards = vi.fn();
    const { container } = mountCanvas({
      graph: openGraph,
      surfaceById: openSurfaces,
      onMoveCards,
    });
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    );
    canvas!.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    await expandStack(container);
    const handle = container.querySelector<HTMLElement>(
      '[data-sequence-move="true"]',
    );
    expect(handle).not.toBeNull();
    const toClient = worldToClient(container);
    React.act(() => {
      handle!.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 11,
          ...toClient(500, 100),
        }),
      );
    });
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 11,
          ...toClient(500 + 3 * 25, 100 + 2 * 25),
        }),
      );
    });
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 11,
          ...toClient(500 + 3 * 25, 100 + 2 * 25),
        }),
      );
    });
    expect(onMoveCards).toHaveBeenCalledWith([
      { cardId: "stack", col: 15, row: 4 },
    ]);
  });

  it.each([
    { occupant: "visible", col: 12 },
    { occupant: "hidden", col: 12 },
    { occupant: "visible", col: 32 },
    { occupant: "hidden", col: 32 },
  ])(
    "cancels a spread drop when a $occupant card occupies column $col at release",
    async ({ occupant, col }) => {
      const onMoveCards = vi.fn();
      const stack = artifactCard("stack", 12, 2);
      const props = {
        surfaceById: openSurfaces,
        autoFitOnMount: false,
        onMoveCards,
      };
      const { container, render } = mountCanvas({
        ...props,
        graph: { cards: [stack], pipes: [] },
      });
      await expandStack(container);
      const handle = container.querySelector("[data-sequence-move]")!;
      const toClient = worldToClient(container);
      const start = { bubbles: true, ...toClient(500, 100) };
      const end = { bubbles: true, ...toClient(500, 100 + 18 * CELL_SIZE) };
      React.act(() => {
        handle.dispatchEvent(new PointerEvent("pointerdown", start));
        window.dispatchEvent(new PointerEvent("pointermove", end));
      });
      expect(
        container.querySelector('[data-sequence-move-ghost="12,20"]'),
      ).not.toBeNull();

      // The first and last slots cover columns 12 and 32 respectively.
      const allCards = [stack, artifactCard("other", col, 20)];
      render({
        ...props,
        allCards,
        graph: { cards: occupant === "hidden" ? [stack] : allCards, pipes: [] },
      });
      React.act(() => window.dispatchEvent(new PointerEvent("pointerup", end)));

      expect(onMoveCards).not.toHaveBeenCalled();
      expect(container.querySelector("[data-sequence-move-ghost]")).toBeNull();
      expect(container.querySelector("[data-sequence-move]")).toBe(handle);
    },
  );

  it("disables the count of a stack boxed in too tightly to spread", () => {
    // `left` sits flush against it and `loose` 18 cells to its right.
    const { container } = mountCanvas({ graph, surfaceById: surfaces });
    const count = container.querySelector<HTMLElement>(
      '[data-artifact-stack-count="3"]',
    );
    expect(count?.hasAttribute("disabled")).toBe(true);
    expect(count?.getAttribute("title")).toBe(
      "Move card into open space to spread",
    );
    React.act(() => count?.click());
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
  });

  it("closes the spread when its card is left holding one item", async () => {
    const { container, render } = mountCanvas({
      graph: openGraph,
      surfaceById: openSurfaces,
    });
    await expandStack(container);
    render({
      graph: openGraph,
      surfaceById: { ...openSurfaces, stack: image() },
    });
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
    render({ graph: openGraph, surfaceById: openSurfaces });
    expect(
      container.querySelector("[data-artifact-sequence-spread]"),
    ).toBeNull();
  });

  it("offers one merge button for a whole flush run", () => {
    const onMergeArtifactCardRun = vi.fn();
    const runGraph: CellGraph = {
      cards: [
        artifactCard("left", 2, 2),
        artifactCard("stack", 12, 2),
        artifactCard("right", 22, 2),
        artifactCard("loose", 40, 2),
      ],
      pipes: [],
    };
    const { container } = mountCanvas({
      graph: runGraph,
      surfaceById: { ...surfaces, right: image() },
      canMergeArtifactCards: () => true,
      onMergeArtifactCards: () => {},
      onMergeArtifactCardRun,
    });
    const outlines = container.querySelectorAll(
      "[data-artifact-merge-suggestion]",
    );
    expect(
      [...outlines].map((outline) =>
        outline.getAttribute("data-artifact-merge-suggestion"),
      ),
    ).toEqual(["left|stack|right"]);
    const buttons = container.querySelectorAll<HTMLElement>(
      "[data-artifact-merge-button]",
    );
    expect(buttons).toHaveLength(1);
    const button = buttons[0]!;
    expect(button.textContent).toBe("Stack 5");
    expect(button.getAttribute("data-cell-canvas-chrome")).toBe("true");
    // Under the run's middle, on the plates' bottom edge.
    const anchor = button.parentElement!;
    expect(anchor.style.left).toBe(`${17 * 25}px`);
    expect(anchor.style.top).toBe(`${10 * 25 - 4}px`);
    React.act(() => button.click());
    expect(onMergeArtifactCardRun).toHaveBeenCalledWith(
      ["left", "stack", "right"],
      "left",
    );
  });

  it("offers nothing on a read-only canvas", () => {
    const { container } = mountCanvas({
      graph,
      surfaceById: surfaces,
      editable: false,
      canMergeArtifactCards: () => true,
      onMergeArtifactCards: () => {},
      onMergeArtifactCardRun: () => {},
    });
    expect(
      container.querySelector("[data-artifact-merge-suggestion]"),
    ).toBeNull();
  });

  it("cancels a move when isolation mutes the dragged card before release", () => {
    const onMoveCards = vi.fn();
    const onDragCardsProgress = vi.fn();
    const props = {
      graph,
      surfaceById: surfaces,
      autoFitOnMount: false,
      onMoveCards,
      onDragCardsProgress,
    };
    const { container, render } = mountCanvas(props);
    const header = container.querySelector(
      '[data-card-id="loose"] [data-card-header="true"]',
    )!;
    const landing = { clientX: 800, clientY: 400 };
    React.act(() =>
      header.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 1050,
          clientY: 60,
        }),
      ),
    );
    React.act(() =>
      window.dispatchEvent(new PointerEvent("pointermove", landing)),
    );
    expect(onDragCardsProgress).toHaveBeenLastCalledWith(expect.any(Array));

    render({ ...props, mutedCardIds: new Set(["loose"]) });
    React.act(() =>
      window.dispatchEvent(new PointerEvent("pointerup", landing)),
    );

    expect(onMoveCards).not.toHaveBeenCalled();
    expect(onDragCardsProgress).toHaveBeenLastCalledWith(null);
  });

  it("suspends a merge under a stationary pointer while Control is held", () => {
    const onMergeArtifactCards = vi.fn();
    const onMoveCards = vi.fn();
    const { container } = mountCanvas({
      graph,
      surfaceById: surfaces,
      autoFitOnMount: false,
      canMergeArtifactCards: () => true,
      onMergeArtifactCards,
      onMoveCards,
    });
    const header = container.querySelector(
      '[data-card-id="loose"] [data-card-header="true"]',
    )!;
    const point = { clientX: 400, clientY: 120 };
    React.act(() => {
      header.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 1050,
          clientY: 60,
        }),
      );
      window.dispatchEvent(new PointerEvent("pointermove", point));
    });
    expect(
      container.querySelector("[data-artifact-merge-target]"),
    ).not.toBeNull();

    React.act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Control", ctrlKey: true }),
      );
    });

    expect(container.querySelector("[data-artifact-merge-target]")).toBeNull();

    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", { ...point, ctrlKey: true }),
      );
    });

    expect(onMergeArtifactCards).not.toHaveBeenCalled();
    expect(onMoveCards).toHaveBeenCalledOnce();
  });

  it.each(["before pickup", "before release"])(
    "keeps a stack muted %s as an obstacle only",
    (when) => {
      const onMergeArtifactCards = vi.fn();
      const onMoveCards = vi.fn();
      const props = {
        graph,
        surfaceById: surfaces,
        autoFitOnMount: false,
        canMergeArtifactCards: () => true,
        onMergeArtifactCards,
        onMoveCards,
      };
      const muted = { ...props, mutedCardIds: new Set(["stack"]) };
      const { container, render } = mountCanvas(
        when === "before pickup" ? muted : props,
      );
      const header = container.querySelector(
        '[data-card-id="loose"] [data-card-header="true"]',
      )!;
      React.act(() =>
        header.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            clientX: 1050,
            clientY: 60,
          }),
        ),
      );
      React.act(() =>
        window.dispatchEvent(
          new PointerEvent("pointermove", { clientX: 400, clientY: 120 }),
        ),
      );
      if (when === "before release") {
        expect(
          container.querySelector("[data-artifact-merge-target]"),
        ).not.toBeNull();

        render(muted);
      }

      expect(
        container.querySelector("[data-artifact-merge-target]"),
      ).toBeNull();

      React.act(() =>
        window.dispatchEvent(
          new PointerEvent("pointerup", { clientX: 400, clientY: 120 }),
        ),
      );

      expect(onMergeArtifactCards).not.toHaveBeenCalled();
      expect(onMoveCards).toHaveBeenCalledOnce();
      const [landing] = onMoveCards.mock.calls[0]![0];
      expect(
        landing.col + 10 <= 12 ||
          landing.col >= 22 ||
          landing.row + 8 <= 2 ||
          landing.row >= 10,
      ).toBe(true);
    },
  );

  it("commits the final pointer sample before a new pan", () => {
    const onMoveCards = vi.fn();
    const { container } = mountCanvas({
      graph,
      surfaceById: surfaces,
      autoFitOnMount: false,
      onMoveCards,
    });
    const header = container.querySelector(
      '[data-card-id="loose"] [data-card-header="true"]',
    )!;
    const canvas = container.querySelector("[data-cell-canvas]")!;
    React.act(() =>
      header.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 1050,
          clientY: 60,
        }),
      ),
    );

    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 1075, clientY: 60 }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", { clientX: 1125, clientY: 60 }),
      );
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 1 }),
      );
    });

    expect(onMoveCards).toHaveBeenCalledExactlyOnceWith([
      { cardId: "loose", col: 43, row: 2 },
    ]);
  });

  it("merges a card dropped onto a sequence instead of moving it", () => {
    const onMergeArtifactCards = vi.fn();
    const onMoveCards = vi.fn();
    const { container } = mountCanvas({
      graph,
      surfaceById: surfaces,
      canMergeArtifactCards: (source, target) =>
        source === "loose" && target === "stack",
      onMergeArtifactCards,
      onMoveCards,
    });
    const canvas = container.querySelector<HTMLElement>(
      '[data-cell-canvas="true"]',
    );
    canvas!.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    const toClient = worldToClient(container);
    // A card is picked up by its header.
    const loose = container.querySelector<HTMLElement>(
      '[data-card-id="loose"] [data-card-header="true"]',
    );
    React.act(() => {
      loose?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 3,
          ...toClient(1050, 60),
        }),
      );
    });
    // Over the stack's plate.
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 3,
          ...toClient(400, 120),
        }),
      );
    });
    const target = container.querySelector(
      '[data-artifact-merge-target="stack"]',
    );
    expect(target).not.toBeNull();
    expect(target?.textContent).toContain("Merge into sequence (4)");
    React.act(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 3,
          ...toClient(400, 120),
        }),
      );
    });
    expect(onMergeArtifactCards).toHaveBeenCalledWith(
      "loose",
      "stack",
      "target-first",
    );
    expect(onMoveCards).not.toHaveBeenCalled();
    expect(container.querySelector("[data-artifact-merge-target]")).toBeNull();
  });
});

describe("punched pipe geometry", () => {
  const card = TEST_GRAPH.cards[1]!;
  const port = card.ports[0]!;

  it("centres a punched port 22px inside its card on its row", () => {
    expect(punchedPortWorldCenter(card, port)).toEqual({ x: 472, y: 112.5 });
    expect(
      punchedPortWorldCenter(
        TEST_GRAPH.cards[0]!,
        TEST_GRAPH.cards[0]!.ports[0]!,
      ),
    ).toEqual({ x: 328, y: 112.5 });
    expect(punchedPortWorldCenter(card, port, { x: 10, y: -5 })).toEqual({
      x: 482,
      y: 107.5,
    });
  });

  it("grows a sideways end into the hole and leads a vertical end in", () => {
    const source = { x: 332, y: 112.5 };
    const target = { x: 468, y: 162.5 };
    expect(
      punchedPipePoints(
        [
          { x: 362.5, y: 112.5 },
          { x: 400, y: 112.5 },
          { x: 400, y: 162.5 },
          { x: 437.5, y: 162.5 },
        ],
        source,
        target,
      ),
    ).toEqual([source, { x: 400, y: 112.5 }, { x: 400, y: 162.5 }, target]);
    // An end that leaves its gutter cell downward keeps it and gains a lead-in.
    expect(
      punchedPipePoints(
        [
          { x: 362.5, y: 112.5 },
          { x: 362.5, y: 162.5 },
          { x: 437.5, y: 162.5 },
        ],
        source,
        target,
      ),
    ).toEqual([source, { x: 362.5, y: 112.5 }, { x: 362.5, y: 162.5 }, target]);
  });

  it("pins an artifact card's output hole 22px in from its right and bottom while keeping its input on its row midline", () => {
    const card = {
      id: "photo",
      kind: "artifact" as const,
      title: "JPEG image",
      subtitle: "",
      col: 2,
      row: 4,
      widthCells: 10,
      heightCells: 8,
      ports: [],
    };
    const output = {
      id: ARTIFACT_CARD_OUTPUT_PORT_ID,
      name: "artifact",
      direction: "output" as const,
      rowOffset: artifactCardOutputRow(8),
      artifactTypeId: "image.jpeg",
      shape: "one" as const,
    };
    // Card box 50..300 × 100..300: output sits 22px in from right and bottom.
    expect(punchedPortCardCentre(card, output)).toEqual({ x: 228, y: 178 });
    expect(punchedPortWorldCenter(card, output)).toEqual({ x: 278, y: 278 });
    expect(portAnchorCenter(card, output, true)).toEqual({ x: 278, y: 278 });
    // A resize moves it with the corner.
    expect(
      punchedPortCardCentre({ widthCells: 12, heightCells: 10 }, output),
    ).toEqual({ x: 278, y: 228 });
    // Recessed and flat, it keeps its row's gutter cell.
    expect(portAnchorCenter(card, output, false)).toEqual({
      x: 312.5,
      y: 262.5,
    });
    // The feed's hole stays on its row midline so it aligns with operator outputs.
    expect(
      punchedPortCardCentre(card, {
        ...output,
        id: ARTIFACT_CARD_INPUT_PORT_ID,
        direction: "input",
        rowOffset: 2,
      }),
    ).toEqual({ x: 22, y: 62.5 });
    // Any other output stays on its row midline.
    expect(
      punchedPortWorldCenter(card, { ...output, id: "out", rowOffset: 3 }),
    ).toEqual({ x: 278, y: 187.5 });
  });

  it("leaves a corner hole horizontally and steps to the gutter row outside the card", () => {
    // The hole (278, 278) sits 15.5px below its gutter row (262.5).
    const source = { x: 278, y: 278 };
    const target = { x: 432, y: 212.5 };
    // Off sideways into a vertical turn: the first run slides onto the hole's row.
    expect(
      punchedPipePoints(
        [
          { x: 312.5, y: 262.5 },
          { x: 362.5, y: 262.5 },
          { x: 362.5, y: 212.5 },
          { x: 412.5, y: 212.5 },
        ],
        source,
        target,
      ),
    ).toEqual([source, { x: 362.5, y: 278 }, { x: 362.5, y: 212.5 }, target]);
    // Straight across with no turn: a step in the gutter column, past the card.
    expect(
      punchedPipePoints(
        [
          { x: 312.5, y: 262.5 },
          { x: 412.5, y: 262.5 },
        ],
        source,
        { x: 432, y: 262.5 },
      ),
    ).toEqual([
      source,
      { x: 312.5, y: 278 },
      { x: 312.5, y: 262.5 },
      { x: 432, y: 262.5 },
    ]);
    // Off downward: the vertical run stretches to the hole's row.
    expect(
      punchedPipePoints(
        [
          { x: 312.5, y: 262.5 },
          { x: 312.5, y: 337.5 },
          { x: 412.5, y: 337.5 },
        ],
        source,
        { x: 432, y: 337.5 },
      ),
    ).toEqual([
      source,
      { x: 312.5, y: 278 },
      { x: 312.5, y: 337.5 },
      { x: 432, y: 337.5 },
    ]);
  });
});

describe("CellCanvas ports that share an id across directions", () => {
  const imagePort = (direction: "input" | "output") => ({
    id: "image",
    name: "image",
    direction,
    rowOffset: 2,
    artifactTypeId: "image.raster",
    shape: "one" as const,
  });
  const operator = (
    id: string,
    col: number,
    ports: ReturnType<typeof imagePort>[],
  ) => ({
    id,
    title: id,
    subtitle: "",
    kind: "operator" as const,
    col,
    row: 2,
    widthCells: 10,
    heightCells: 6,
    ports,
  });
  const cards = [
    operator("source", 0, [imagePort("output")]),
    operator("editor", 16, [imagePort("input"), imagePort("output")]),
    operator("sink", 32, [imagePort("input")]),
  ];
  const surfaces: Record<string, CellCardSurfaceData> = {
    source: { kind: "operator", configFields: [] },
    editor: { kind: "operator", configFields: [] },
    sink: { kind: "operator", configFields: [] },
  };
  const pipeInto = {
    id: "into",
    sourceCardId: "source",
    sourcePortId: "image",
    targetCardId: "editor",
    targetPortId: "image",
  };
  const pipeOut = {
    id: "out",
    sourceCardId: "editor",
    sourcePortId: "image",
    targetCardId: "sink",
    targetPortId: "image",
  };
  const editorPort = (container: HTMLElement, direction: string) =>
    container.querySelector<HTMLElement>(
      `[data-port-card-id="editor"][data-port-direction="${direction}"]`,
    );

  afterEach(() => vi.restoreAllMocks());

  it("renders both ports with unique keys and tracks each side's pipe apart", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container, render } = mountCanvas({
      graph: { cards, pipes: [pipeInto] },
      surfaceById: surfaces,
    });
    expect(
      errors.mock.calls.some((call) => String(call[0]).includes("same key")),
    ).toBe(false);
    expect(
      container.querySelectorAll('[data-port-card-id="editor"]'),
    ).toHaveLength(2);
    expect(editorPort(container, "input")?.dataset.portConnected).toBe("true");
    expect(editorPort(container, "output")?.dataset.portConnected).toBe(
      "false",
    );

    render({ graph: { cards, pipes: [pipeOut] }, surfaceById: surfaces });
    expect(editorPort(container, "input")?.dataset.portConnected).toBe("false");
    expect(editorPort(container, "output")?.dataset.portConnected).toBe("true");
    // Both pipes route: one into the left side, one out of the right.
    render({
      graph: { cards, pipes: [pipeInto, pipeOut] },
      surfaceById: surfaces,
    });
    expect(editorPort(container, "input")?.dataset.portConnected).toBe("true");
    expect(editorPort(container, "output")?.dataset.portConnected).toBe("true");
    expect(
      errors.mock.calls.some((call) => String(call[0]).includes("same key")),
    ).toBe(false);
  });
});

describe("CellCanvas stack transitions", () => {
  const artifactCard = (id: string, col: number, row: number) => ({
    id,
    title: "PNG image",
    subtitle: "",
    kind: "artifact" as const,
    col,
    row,
    widthCells: 10,
    heightCells: 8,
    resizable: true,
    ports: [],
  });
  const image = (itemCount = 1): CellCardSurfaceData => ({
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "file.png",
    typeLabel: "PNG image",
    imageUrl: "https://example.test/top.png",
    ...(itemCount > 1
      ? {
          itemCount,
          stackImageUrls: ["https://example.test/2.png"],
          stackItems: Array.from({ length: itemCount }, (_, index) => ({
            artifactId: `item-${index}`,
            label: `#${index + 1}`,
          })),
        }
      : {}),
  });

  let frames: FrameRequestCallback[] = [];
  let now = 1000;
  function enableMotion() {
    frames = [];
    now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  }
  /** Runs every pending frame well after any spring has landed. */
  function flushFrames() {
    for (let round = 0; round < 10 && frames.length > 0; round += 1) {
      now += 2000;
      const pending = frames;
      frames = [];
      React.act(() => {
        for (const frame of pending) frame(now);
      });
    }
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  });

  function worldToClient(container: HTMLElement) {
    const viewport = container.querySelector<HTMLElement>(
      '[data-cell-viewport="true"]',
    );
    const match =
      /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\(([\d.]+)\)/.exec(
        viewport?.style.transform ?? "",
      );
    const [vx, vy, zoom] = [
      Number(match![1]),
      Number(match![2]),
      Number(match![3]),
    ];
    return (x: number, y: number) => ({
      clientX: vx + x * zoom,
      clientY: vy + y * zoom,
    });
  }

  const graph: CellGraph = {
    cards: [artifactCard("stack", 12, 2), artifactCard("loose", 40, 2)],
    pipes: [],
  };

  for (const stackStyle of ["fan", "deck"] as const) {
    it(`lifts the target, readies the held card and tucks it under on drop (${stackStyle})`, () => {
      enableMotion();
      const onMergeArtifactCards = vi.fn();
      const { container } = mountCanvas({
        graph,
        surfaceById: { stack: image(3), loose: image() },
        look: { ...DEFAULT_CELL_GLASS_LOOK, stackStyle },
        canMergeArtifactCards: (source, target) =>
          source === "loose" && target === "stack",
        onMergeArtifactCards,
      });
      const canvas = container.querySelector<HTMLElement>(
        '[data-cell-canvas="true"]',
      );
      canvas!.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
      const toClient = worldToClient(container);
      const header = container.querySelector<HTMLElement>(
        '[data-card-id="loose"] [data-card-header="true"]',
      );
      React.act(() => {
        header!.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            pointerId: 3,
            ...toClient(1050, 60),
          }),
        );
      });
      React.act(() => {
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            pointerId: 3,
            ...toClient(400, 120),
          }),
        );
      });
      const stackCard = () =>
        container.querySelector<HTMLElement>('[data-card-id="stack"]');
      const looseCard = () =>
        container.querySelector<HTMLElement>('[data-card-id="loose"]');
      expect(stackCard()?.dataset.mergeHover).toBe("true");
      expect(stackCard()?.dataset.stackStyle).toBe(stackStyle);
      expect(looseCard()?.dataset.merging).toBe("true");

      React.act(() => {
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            pointerId: 3,
            ...toClient(400, 120),
          }),
        );
      });
      expect(onMergeArtifactCards).toHaveBeenCalledWith(
        "loose",
        "stack",
        "target-first",
      );
      expect(stackCard()?.dataset.mergeHover).toBe("false");
      // The dropped card is drawn as its tuck until it lands under the stack.
      const tuck = container.querySelector<HTMLElement>(
        '[data-stack-tuck="loose"]',
      );
      expect(tuck).not.toBeNull();
      expect(tuck!.dataset.stackTuckStyle).toBe(stackStyle);
      expect(tuck!.dataset.stackTuckSlot).toBe("1");
      expect(looseCard()).toBeNull();
      flushFrames();
      expect(container.querySelector("[data-stack-tuck]")).toBeNull();
    });
  }

  it("draws no tuck when motion is reduced", () => {
    const onMergeArtifactCardRun = vi.fn();
    const { container } = mountCanvas({
      graph: {
        cards: [artifactCard("a", 2, 2), artifactCard("b", 12, 2)],
        pipes: [],
      },
      surfaceById: { a: image(), b: image() },
      canMergeArtifactCards: () => true,
      onMergeArtifactCards: () => {},
      onMergeArtifactCardRun,
    });
    React.act(() =>
      container
        .querySelector<HTMLElement>("[data-artifact-merge-button]")!
        .click(),
    );
    expect(onMergeArtifactCardRun).toHaveBeenCalledWith(["a", "b"], "a");
    expect(container.querySelector("[data-stack-tuck]")).toBeNull();
  });

  it("glides a flush run's later cards under its first on Stack N", () => {
    enableMotion();
    const onMergeArtifactCardRun = vi.fn();
    const { container } = mountCanvas({
      graph: {
        cards: [
          artifactCard("a", 2, 2),
          artifactCard("b", 12, 2),
          artifactCard("c", 22, 2),
        ],
        pipes: [],
      },
      surfaceById: { a: image(), b: image(), c: image() },
      look: { ...DEFAULT_CELL_GLASS_LOOK, stackStyle: "deck" },
      canMergeArtifactCards: () => true,
      onMergeArtifactCards: () => {},
      onMergeArtifactCardRun,
    });
    React.act(() =>
      container
        .querySelector<HTMLElement>("[data-artifact-merge-button]")!
        .click(),
    );
    expect(onMergeArtifactCardRun).toHaveBeenCalledWith(["a", "b", "c"], "a");
    const tucks = [
      ...container.querySelectorAll<HTMLElement>("[data-stack-tuck]"),
    ];
    expect(tucks.map((tuck) => tuck.dataset.stackTuck)).toEqual(["b", "c"]);
    expect(tucks.map((tuck) => tuck.dataset.stackTuckSlot)).toEqual(["1", "2"]);
    // They start where they stood and land on the anchor's back slots.
    expect(tucks[0]!.style.transform).toContain(
      `translate3d(${12 * 25 + 4}px, ${2 * 25 + 20}px, 0)`,
    );
    expect(container.querySelector('[data-card-id="b"]')).toBeNull();
    expect(container.querySelector('[data-card-id="a"]')).not.toBeNull();
    flushFrames();
    expect(container.querySelector("[data-stack-tuck]")).toBeNull();
  });

  it("swings a new back out, rebounds the plate, and folds a leaving back away", () => {
    enableMotion();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const stackGraph: CellGraph = {
      cards: [artifactCard("stack", 12, 2)],
      pipes: [],
    };
    const { container, render } = mountCanvas({
      graph: stackGraph,
      surfaceById: { stack: image() },
    });
    const back = () =>
      container.querySelector<HTMLElement>("[data-artifact-stack-back]");
    const stackCard = () =>
      container.querySelector<HTMLElement>('[data-card-id="stack"]');
    expect(back()).toBeNull();

    render({ graph: stackGraph, surfaceById: { stack: image(2) } });
    expect(back()?.dataset.stackBackState).toBe("entering");
    expect(stackCard()?.dataset.stackRebound).toBe("true");
    React.act(() => vi.advanceTimersByTime(400));
    expect(stackCard()?.dataset.stackRebound).toBe("false");

    // 2 -> 1: the back stays a moment, folding back under the plate.
    render({ graph: stackGraph, surfaceById: { stack: image() } });
    expect(back()?.dataset.stackBackState).toBe("exiting");
    React.act(() => vi.advanceTimersByTime(200));
    expect(back()).toBeNull();
  });

  it("drops a leaving back at once when motion is reduced", () => {
    const stackGraph: CellGraph = {
      cards: [artifactCard("stack", 12, 2)],
      pipes: [],
    };
    const { container, render } = mountCanvas({
      graph: stackGraph,
      surfaceById: { stack: image(2) },
    });
    expect(
      container.querySelector("[data-artifact-stack-back]"),
    ).not.toBeNull();
    render({ graph: stackGraph, surfaceById: { stack: image() } });
    expect(container.querySelector("[data-artifact-stack-back]")).toBeNull();
  });

  it("expands a multi-page PDF card into a read-only page spread and collapses back", async () => {
    const pdfCard = artifactCard("pdf-doc", 2, 2);
    const pdfSurface: CellCardSurfaceData = {
      kind: "artifact",
      previewKind: "pdf",
      artifactTypeId: "file.pdf",
      typeLabel: "PDF document",
      filename: "manual.pdf",
      imageUrl: "https://example.test/pdf/pages/0",
      stackImageUrls: [
        "https://example.test/pdf/pages/1",
        "https://example.test/pdf/pages/2",
      ],
      stackItems: [
        {
          artifactId: "doc-1:page-0",
          imageUrl: "https://example.test/pdf/pages/0",
          label: "Page 1",
        },
        {
          artifactId: "doc-1:page-1",
          imageUrl: "https://example.test/pdf/pages/1",
          label: "Page 2",
        },
        {
          artifactId: "doc-1:page-2",
          imageUrl: "https://example.test/pdf/pages/2",
          label: "Page 3",
        },
      ],
    };
    const onReorder = vi.fn();
    const onExtract = vi.fn();
    const onRemoveItem = vi.fn();
    const { container } = mountCanvas({
      graph: { cards: [pdfCard], pipes: [] },
      surfaceById: { "pdf-doc": pdfSurface },
      editable: true,
      onReorderArtifactCardItem: onReorder,
      onExtractArtifactCardItem: onExtract,
      onRemoveArtifactCardItem: onRemoveItem,
    });

    const expandButton = container.querySelector<HTMLButtonElement>(
      'button[data-artifact-stack-count="3"]',
    );
    expect(expandButton?.textContent).toBe("3 pages");

    React.act(() => {
      expandButton?.click();
    });
    await React.act(async () => vi.dynamicImportSettled());

    const spread = container.querySelector<HTMLElement>(
      '[data-artifact-sequence-spread="pdf-doc"]',
    );
    expect(spread).not.toBeNull();
    expect(spread?.getAttribute("aria-label")).toBe(
      "PDF document pages, 3 pages",
    );
    expect(spread?.querySelectorAll("[data-sequence-item]")).toHaveLength(3);
    expect(
      spread
        ?.querySelector('[data-sequence-item="0"] img')
        ?.getAttribute("src"),
    ).toBe("https://example.test/pdf/pages/0");
    expect(
      spread
        ?.querySelector('[data-sequence-item="1"] img')
        ?.getAttribute("src"),
    ).toBe("https://example.test/pdf/pages/1");
    expect(
      spread
        ?.querySelector('[data-sequence-item="2"] img')
        ?.getAttribute("src"),
    ).toBe("https://example.test/pdf/pages/2");

    // Collapse back into the PDF card.
    const collapseButton = spread?.querySelector<HTMLButtonElement>(
      'button[data-sequence-collapse="true"]',
    );
    expect(collapseButton?.getAttribute("aria-label")).toBe("Collapse pages");
    React.act(() => {
      collapseButton?.click();
    });
    expect(
      container.querySelector('[data-artifact-sequence-spread="pdf-doc"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[data-artifact-stack-count="3"]'),
    ).not.toBeNull();
    expect(onReorder).not.toHaveBeenCalled();
    expect(onExtract).not.toHaveBeenCalled();
    expect(onRemoveItem).not.toHaveBeenCalled();
  });
});

describe("CellCanvas output rows", () => {
  const TEXT_OUTPUT: CellExecutionAppendixOutput = {
    port: "out",
    label: "Text",
    count: 1,
    kind: "single",
    typeLabel: "Text value",
    typeKey: "scalar.text@1",
    artifactIds: ["text-1"],
  };
  const surfaces: Record<string, CellCardSurfaceData> = {
    ...TEST_SURFACES,
    source: {
      kind: "operator",
      configFields: [],
      appendix: {
        kind: "output",
        title: "Outputs",
        kindBadge: "Output",
        heightCells: 3,
        summaryText: "1 output",
        itemCount: 1,
        outputs: [TEXT_OUTPUT],
      },
    },
  };
  const canvasRows = (container: HTMLElement) =>
    container.querySelectorAll('[data-appendix-output="out"]');
  const canvasButtons = (container: HTMLElement) =>
    container.querySelectorAll<HTMLButtonElement>(
      'button[data-appendix-output-action="out"]',
    );

  it("draws plain rows when no handler is given", () => {
    const { container } = mountCanvas({ surfaceById: surfaces });
    expect(canvasRows(container)).toHaveLength(1);
    expect(canvasButtons(container)).toHaveLength(0);
  });

  it("places through a separate control and keeps only preview in read-only mode", () => {
    const onOutputPortClick = vi.fn();
    const onPlaceOutputPort = vi.fn();
    const props = {
      surfaceById: surfaces,
      onOutputPortClick,
      onPlaceOutputPort,
    };
    const { container, render } = mountCanvas({ ...props, editable: true });
    const place = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-appendix-output-place="out"]',
      );
    expect(place()).toBeTruthy();
    React.act(() => place()!.click());
    expect(onPlaceOutputPort).toHaveBeenCalledExactlyOnceWith(
      "source",
      TEXT_OUTPUT,
    );
    expect(onOutputPortClick).not.toHaveBeenCalled();
    render({ ...props, editable: false });
    expect(place()).toBeNull();
    React.act(() => canvasButtons(container)[0]!.click());
    expect(onOutputPortClick).toHaveBeenCalledExactlyOnceWith(
      "source",
      TEXT_OUTPUT,
    );
  });

  it("draws the row as a button that reports the card and output", () => {
    const onOutputPortClick = vi.fn();
    const { container } = mountCanvas({
      surfaceById: surfaces,
      onOutputPortClick,
    });
    const [row] = canvasButtons(container);
    expect(row).toBeDefined();
    expect(row!.dataset.cellTouchPan).toBe("true");
    React.act(() => row!.click());
    expect(onOutputPortClick).toHaveBeenCalledExactlyOnceWith(
      "source",
      TEXT_OUTPUT,
    );
  });
});

describe("projectReadOnlyCard", () => {
  const card = TEST_GRAPH.cards[0]!;

  it("projects a resizable card once and reuses that identity", () => {
    expect(card.resizable).toBe(true);
    const projected = projectReadOnlyCard(card);
    expect(projected).not.toBe(card);
    expect(projected.resizable).toBe(false);
    expect(projected.id).toBe(card.id);
    // An identical call on the same source model returns the same object:
    // that is what holds the memoized card across a canvas rerender.
    expect(projectReadOnlyCard(card)).toBe(projected);
  });

  it("returns a card that is already read-only unchanged", () => {
    const fixed = { ...card, resizable: false };
    expect(projectReadOnlyCard(fixed)).toBe(fixed);
    const unset = { ...card, resizable: undefined };
    expect(projectReadOnlyCard(unset)).toBe(unset);
  });

  it("projects a replaced card model afresh", () => {
    const replaced = { ...card, col: card.col + 1 };
    const projected = projectReadOnlyCard(replaced);
    expect(projected).not.toBe(projectReadOnlyCard(card));
    expect(projected.col).toBe(replaced.col);
    expect(projected.resizable).toBe(false);
  });
});

describe("read-only canvas card identity", () => {
  it("does not rerender a memoized card when the canvas rerenders unchanged", () => {
    const { render } = mountCanvas({ editable: false });
    const rendersAfterMount = cardRenders.operator;
    expect(rendersAfterMount).toBeGreaterThan(0);

    // An unrelated rerender: same graph object, same surfaces, same props.
    // The read-only projection keeps each card model's identity, so the
    // memoized card must not draw again.
    render();
    expect(cardRenders.operator).toBe(rendersAfterMount);
  });
});
