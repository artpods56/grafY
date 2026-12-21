// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { paneWindowControls } from "../../artifacts/presentation/pane-window-controls";
import { canvasKeysReachingWindow } from "../../test/canvas-keys";
import { commandsOn } from "../commands/registry";
import {
  COLLAPSED_RAIL_SIZE,
  computePaneFlipTransform,
  layoutMaximizedCollapse,
  layoutSplitTree,
  ratioForSplitKey,
  SplitTreeRenderer,
  type SplitTreeRendererProps,
} from "./SplitTreeRenderer";
import type { SplitNode, StagePane, StageView } from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return {
    container,
    rerender: (next: React.ReactElement) => React.act(() => root.render(next)),
  };
}

const leaf = (paneId: string): SplitNode => ({ kind: "leaf", paneId });

function split(
  id: string,
  axis: "row" | "col",
  first: SplitNode,
  second: SplitNode,
  ratio = 0.5,
): SplitNode {
  return { kind: "split", id, axis, ratio, first, second };
}

function viewOf(
  root: SplitNode,
  options: Partial<Pick<StageView, "activePaneId" | "maximizedPaneId">> = {},
): StageView {
  const panes: Record<string, StagePane> = {};
  const collect = (node: SplitNode) => {
    if (node.kind === "leaf") {
      panes[node.paneId] = {
        id: node.paneId,
        source: { kind: "card", cardId: `card-${node.paneId}` },
      };
      return;
    }
    collect(node.first);
    collect(node.second);
  };
  collect(root);
  return {
    id: "view",
    root,
    panes,
    activePaneId: options.activePaneId ?? Object.keys(panes)[0]!,
    maximizedPaneId: options.maximizedPaneId ?? null,
    coordinator: null,
  };
}

function props(
  view: StageView,
  overrides: Partial<SplitTreeRendererProps> = {},
): SplitTreeRendererProps {
  return {
    view,
    compact: false,
    onActivatePane: vi.fn(),
    onResizeSplit: vi.fn(),
    renderPane: (pane, meta) => (
      <p data-body={pane.id} data-count={meta.paneCount}>
        {pane.id}
        {meta.isActive ? " active" : ""}
        {meta.isMaximized ? " maximized" : ""}
      </p>
    ),
    ...overrides,
  };
}

function render(view: StageView, overrides?: Partial<SplitTreeRendererProps>) {
  const html = renderToStaticMarkup(
    <SplitTreeRenderer {...props(view, overrides)} />,
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}

function separators(root: ParentNode) {
  return [...root.querySelectorAll('[role="separator"]')];
}

function paneCell(root: ParentNode, paneId: string): HTMLElement {
  const cell = root.querySelector<HTMLElement>(
    `[data-stage-pane-id="${paneId}"]`,
  );
  if (!cell) throw new Error(`No pane ${paneId}`);
  return cell;
}

function isHidden(cell: HTMLElement) {
  return cell.getAttribute("aria-hidden") === "true";
}

function keyDown(element: Element, key: string) {
  React.act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

describe("layoutSplitTree", () => {
  it("places a nested row and column split as fractions of the area", () => {
    const layout = layoutSplitTree(
      split(
        "outer",
        "row",
        leaf("a"),
        split("inner", "col", leaf("b"), leaf("c")),
        0.4,
      ),
    );
    expect(layout.panes).toEqual([
      { paneId: "a", rect: { x: 0, y: 0, w: 0.4, h: 1 } },
      { paneId: "b", rect: { x: 0.4, y: 0, w: 0.6, h: 0.5 } },
      { paneId: "c", rect: { x: 0.4, y: 0.5, w: 0.6, h: 0.5 } },
    ]);
    expect(layout.dividers.map((d) => [d.splitId, d.axis, d.ratio])).toEqual([
      ["outer", "row", 0.4],
      ["inner", "col", 0.5],
    ]);
  });

  it("clamps a stored ratio before laying out", () => {
    const layout = layoutSplitTree(
      split("s", "row", leaf("a"), leaf("b"), 0.95),
    );
    expect(layout.dividers[0]?.ratio).toBe(0.8);
  });
});

describe("ratioForSplitKey", () => {
  it("steps by 0.05, jumps to the bounds, and resets on Enter", () => {
    expect(ratioForSplitKey("ArrowRight", 0.5)).toBeCloseTo(0.55);
    expect(ratioForSplitKey("ArrowDown", 0.5)).toBeCloseTo(0.55);
    expect(ratioForSplitKey("ArrowLeft", 0.5)).toBeCloseTo(0.45);
    expect(ratioForSplitKey("ArrowUp", 0.5)).toBeCloseTo(0.45);
    expect(ratioForSplitKey("ArrowLeft", 0.2)).toBe(0.2);
    expect(ratioForSplitKey("Home", 0.6)).toBe(0.2);
    expect(ratioForSplitKey("End", 0.6)).toBe(0.8);
    expect(ratioForSplitKey("Enter", 0.7)).toBe(0.5);
    expect(ratioForSplitKey("a", 0.7)).toBeNull();
  });
});

describe("layoutMaximizedCollapse", () => {
  it("puts a maximized pane's sibling on its own side", () => {
    const layout = layoutMaximizedCollapse(
      split("s", "row", leaf("a"), leaf("b")),
      "b",
    );
    expect(layout).toEqual({
      insets: { left: COLLAPSED_RAIL_SIZE, top: 0, right: 0, bottom: 0 },
      rails: [
        {
          paneIds: ["a"],
          side: "left",
          offset: 0,
          crossStart: 0,
          crossEnd: 0,
        },
      ],
    });
  });

  it("cuts one rail per split on the way to the maximized pane", () => {
    const layout = layoutMaximizedCollapse(
      split(
        "outer",
        "row",
        leaf("a"),
        split("inner", "col", leaf("b"), leaf("c")),
      ),
      "c",
    );
    expect(layout).toEqual({
      insets: {
        left: COLLAPSED_RAIL_SIZE,
        top: COLLAPSED_RAIL_SIZE,
        right: 0,
        bottom: 0,
      },
      rails: [
        {
          paneIds: ["a"],
          side: "left",
          offset: 0,
          crossStart: 0,
          crossEnd: 0,
        },
        {
          paneIds: ["b"],
          side: "top",
          offset: 0,
          crossStart: COLLAPSED_RAIL_SIZE,
          crossEnd: 0,
        },
      ],
    });
  });

  it("stands in for a whole sibling subtree with one rail", () => {
    const layout = layoutMaximizedCollapse(
      split(
        "outer",
        "row",
        leaf("a"),
        split("inner", "col", leaf("b"), leaf("c")),
      ),
      "a",
    );
    expect(layout).toEqual({
      insets: { left: 0, top: 0, right: COLLAPSED_RAIL_SIZE, bottom: 0 },
      rails: [
        {
          paneIds: ["b", "c"],
          side: "right",
          offset: 0,
          crossStart: 0,
          crossEnd: 0,
        },
      ],
    });
  });

  it("returns null for a pane the tree does not hold", () => {
    expect(
      layoutMaximizedCollapse(split("s", "row", leaf("a"), leaf("b")), "z"),
    ).toBeNull();
  });
});

describe("SplitTreeRenderer on a desktop", () => {
  it("renders a single pane full size with no divider", () => {
    const host = render(viewOf(leaf("a")));
    expect(separators(host)).toHaveLength(0);
    const cell = paneCell(host, "a");
    expect(cell.getAttribute("data-stage-pane-active")).toBe("true");
    expect(cell.style.width).toBe("100%");
    expect(cell.textContent).toBe("a active");
  });

  it("renders a two-pane row split with a vertical separator", () => {
    const host = render(viewOf(split("s", "row", leaf("a"), leaf("b"), 0.3)));
    const [divider] = separators(host);
    expect(divider?.getAttribute("aria-orientation")).toBe("vertical");
    expect(divider?.getAttribute("aria-valuenow")).toBe("30");
    expect(divider?.getAttribute("aria-valuemin")).toBe("20");
    expect(divider?.getAttribute("aria-valuemax")).toBe("80");
    expect(divider?.getAttribute("aria-label")).toBe("Resize split panes");
    expect(divider?.getAttribute("tabindex")).toBe("0");
    expect(paneCell(host, "a").getAttribute("data-stage-pane-active")).toBe(
      "true",
    );
    expect(paneCell(host, "b").hasAttribute("data-stage-pane-active")).toBe(
      false,
    );
  });

  it("renders a three-pane nested row and column split", () => {
    const host = render(
      viewOf(
        split(
          "outer",
          "row",
          leaf("a"),
          split("inner", "col", leaf("b"), leaf("c")),
        ),
      ),
    );
    expect(
      separators(host).map((d) => d.getAttribute("aria-orientation")),
    ).toEqual(["vertical", "horizontal"]);
    expect(host.querySelectorAll("[data-stage-pane-id]")).toHaveLength(3);
    expect(paneCell(host, "c").querySelector("p")?.dataset.count).toBe("3");
  });

  it("renders a four-pane grid with three separators", () => {
    const host = render(
      viewOf(
        split(
          "outer",
          "row",
          split("left", "col", leaf("a"), leaf("c"), 0.6),
          split("right", "col", leaf("b"), leaf("d")),
        ),
      ),
    );
    const found = separators(host);
    expect(found.map((d) => d.getAttribute("aria-orientation"))).toEqual([
      "vertical",
      "horizontal",
      "horizontal",
    ]);
    expect(found.map((d) => d.getAttribute("aria-valuenow"))).toEqual([
      "50",
      "60",
      "50",
    ]);
    expect(host.querySelectorAll("[data-stage-pane-id]")).toHaveLength(4);
  });

  it("keeps keys on the resize handle away from the canvas", () => {
    const view = viewOf(split("s", "row", leaf("a"), leaf("b")));
    const { container } = mount(<SplitTreeRenderer {...props(view)} />);
    const handle = container.querySelector<HTMLElement>('[role="separator"]')!;

    const keys = canvasKeysReachingWindow(handle);

    expect(keys).toEqual([]);
  });

  it("keeps all registered canvas and selection shortcuts off the canvas", () => {
    const view = viewOf(split("s", "row", leaf("a"), leaf("b")));
    const { container } = mount(<SplitTreeRenderer {...props(view)} />);
    const handle = separators(container)[0]!;
    const shortcuts = commandsOn("kbd")
      .filter(({ group }) => group === "canvas" || group === "selection")
      .flatMap(({ shortcut }) => shortcut ?? []);
    const escaped = vi.fn();
    window.addEventListener("keydown", escaped);
    try {
      for (const shortcut of shortcuts) {
        for (const key of [shortcut.key ?? "", ...(shortcut.alsoKeys ?? [])]) {
          handle.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              code: shortcut.code,
              ctrlKey: shortcut.mod,
              altKey: shortcut.alt,
              shiftKey: shortcut.shift,
              bubbles: true,
            }),
          );
        }
      }

      expect(escaped).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", escaped);
    }
  });

  it("resizes from the keyboard and resets on a double click", () => {
    const onResizeSplit = vi.fn();
    const { container } = mount(
      <SplitTreeRenderer
        {...props(viewOf(split("s", "row", leaf("a"), leaf("b"), 0.5)), {
          onResizeSplit,
        })}
      />,
    );
    const divider = separators(container)[0]!;
    const windowKeys = vi.fn();
    window.addEventListener("keydown", windowKeys);
    keyDown(divider, "ArrowRight");
    keyDown(divider, "ArrowLeft");
    window.removeEventListener("keydown", windowKeys);
    React.act(() => {
      divider.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onResizeSplit.mock.calls[0]?.[0]).toBe("s");
    expect(onResizeSplit.mock.calls[0]?.[1]).toBeCloseTo(0.55);
    expect(onResizeSplit.mock.calls[1]?.[1]).toBeCloseTo(0.45);
    expect(onResizeSplit.mock.calls[2]).toEqual(["s", 0.5]);
    // The divider keeps its arrows from paging a review behind it.
    expect(windowKeys).not.toHaveBeenCalled();
  });

  it("activates a pane on a press inside it, once", () => {
    const onActivatePane = vi.fn();
    const { container } = mount(
      <SplitTreeRenderer
        {...props(viewOf(split("s", "row", leaf("a"), leaf("b"))), {
          onActivatePane,
        })}
      />,
    );
    const press = (paneId: string) =>
      React.act(() => {
        paneCell(container, paneId)
          .querySelector("p")!
          .dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
    press("a");
    press("b");
    expect(onActivatePane.mock.calls).toEqual([["b"]]);
  });

  it("shows only the maximized pane and keeps the others mounted", () => {
    const host = render(
      viewOf(split("s", "row", leaf("a"), leaf("b")), { maximizedPaneId: "b" }),
    );
    expect(separators(host)).toHaveLength(0);
    expect(isHidden(paneCell(host, "a"))).toBe(true);
    expect(isHidden(paneCell(host, "b"))).toBe(false);
    expect(paneCell(host, "b").style.height).toBe("100%");
    expect(paneCell(host, "b").textContent).toBe("b maximized");
  });

  it("collapses the other pane to a named rail beside the maximized one", () => {
    const host = render(
      viewOf(split("s", "row", leaf("a"), leaf("b")), { maximizedPaneId: "b" }),
      {
        paneLabel: (pane) => `Scan ${pane.id}`,
        onRestoreSplit: () => undefined,
      },
    );
    const rail = host.querySelector('[data-stage-collapsed-rail="left"]');
    expect(rail).not.toBeNull();
    const segment = rail?.querySelector(
      "button[data-stage-collapsed-pane='a']",
    );
    expect(segment?.getAttribute("aria-label")).toBe("Show Scan a");
    expect(segment?.textContent).toContain("Scan a");
    // The maximized pane leaves room for the rail and its hairline.
    expect(paneCell(host, "b").style.left).toBe(`${COLLAPSED_RAIL_SIZE + 1}px`);
    expect(paneCell(host, "b").style.width).toBe(
      `calc(100% - ${COLLAPSED_RAIL_SIZE + 1}px)`,
    );
    // The rail hugs the edge it was cut from.
    expect(rail).toHaveProperty("style.left", "0px");
  });

  it("restores the split from a collapsed rail", () => {
    const onRestoreSplit = vi.fn();
    const { container } = mount(
      <SplitTreeRenderer
        {...props(
          viewOf(split("s", "row", leaf("a"), leaf("b")), {
            maximizedPaneId: "b",
          }),
          { onRestoreSplit },
        )}
      />,
    );
    const segment = container.querySelector<HTMLButtonElement>(
      "button[data-stage-collapsed-pane='a']",
    )!;
    React.act(() => segment.click());
    expect(onRestoreSplit).toHaveBeenCalledTimes(1);
  });

  it("gives every pane of a collapsed subtree its own rail segment", () => {
    const host = render(
      viewOf(
        split(
          "outer",
          "row",
          leaf("a"),
          split("inner", "col", leaf("b"), leaf("c")),
        ),
        {
          maximizedPaneId: "a",
        },
      ),
      {
        paneLabel: (pane) => `Scan ${pane.id}`,
        onRestoreSplit: () => undefined,
      },
    );
    const rail = host.querySelector('[data-stage-collapsed-rail="right"]');
    expect(rail).not.toBeNull();
    const segments = [
      ...rail!.querySelectorAll("button[data-stage-collapsed-pane]"),
    ];
    expect(segments.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Show Scan b",
      "Show Scan c",
    ]);
    // The right rail gives up the pixel it shares with the content.
    expect(rail).toHaveProperty(
      "style.left",
      `calc(100% - ${COLLAPSED_RAIL_SIZE - 1}px)`,
    );
  });

  it("keeps a pane's element when a sibling splits off it", () => {
    const { container, rerender } = mount(
      <SplitTreeRenderer {...props(viewOf(leaf("a")))} />,
    );
    const before = paneCell(container, "a").querySelector("p");
    rerender(
      <SplitTreeRenderer
        {...props(viewOf(split("s", "row", leaf("a"), leaf("b"))))}
      />,
    );
    expect(paneCell(container, "a").querySelector("p")).toBe(before);
  });
});

describe("SplitTreeRenderer flow highlight", () => {
  it("outlines only the pane the Data flow tile points at", () => {
    const host = render(viewOf(split("s", "row", leaf("a"), leaf("b"))), {
      highlightedPaneId: "b",
    });
    const highlighted = paneCell(host, "b");
    expect(highlighted.getAttribute("data-stage-pane-flow-highlighted")).toBe(
      "true",
    );
    expect(
      paneCell(host, "a").hasAttribute("data-stage-pane-flow-highlighted"),
    ).toBe(false);
    expect(highlighted.className).not.toBe(paneCell(host, "a").className);
  });

  it("never outlines a hidden pane", () => {
    const host = render(
      viewOf(split("s", "row", leaf("a"), leaf("b")), { maximizedPaneId: "a" }),
      { highlightedPaneId: "b" },
    );
    expect(
      paneCell(host, "b").hasAttribute("data-stage-pane-flow-highlighted"),
    ).toBe(false);
  });
});

describe("SplitTreeRenderer pane drag", () => {
  const three = () =>
    viewOf(
      split("s", "row", leaf("a"), split("inner", "col", leaf("b"), leaf("c"))),
    );

  function pointer(type: string, x: number, y: number): Event {
    const Ctor = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    return new Ctor(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: x,
      clientY: y,
      pointerId: 1,
    } as PointerEventInit);
  }

  function draggable(overrides: Partial<SplitTreeRendererProps> = {}) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    return props(three(), {
      renderPane: (pane, meta) => (
        <header
          data-head={pane.id}
          data-draggable={meta.onHeaderDragStart ? "" : undefined}
          onPointerDown={meta.onHeaderDragStart}
        >
          <span data-title={pane.id}>{pane.id}</span>
          <button type="button">Split</button>
        </header>
      ),
      ...overrides,
    });
  }

  it("keeps the initiating pointer when another presses and cancels", () => {
    const onMovePane = vi.fn();
    const { container } = mount(
      <SplitTreeRenderer {...draggable({ onMovePane })} />,
    );
    const first = container.querySelector("[data-title=c]")!;
    const second = container.querySelector("[data-title=a]")!;
    const area = container.querySelector<HTMLElement>(
      "[data-stage-split-area]",
    )!;
    const capture = vi.fn();
    area.setPointerCapture = capture;
    function send(
      target: EventTarget,
      type: string,
      id: number,
      x: number,
      y: number,
    ) {
      const event = Object.assign(
        new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }),
        { pointerId: id },
      );
      React.act(() => {
        target.dispatchEvent(event);
      });
    }
    send(first, "pointerdown", 1, 750, 450);

    send(second, "pointerdown", 2, 250, 300);
    send(window, "pointermove", 1, 500, 592);
    send(window, "pointercancel", 2, 0, 0);
    send(window, "pointerup", 1, 500, 592);

    expect(capture).toHaveBeenCalledWith(1);
    expect(onMovePane).toHaveBeenCalledWith("c", {
      kind: "root",
      side: "bottom",
    });
  });

  it("drags a pane by its header across the bottom of the Stage", () => {
    const onMovePane = vi.fn();
    const { container } = mount(
      <SplitTreeRenderer {...draggable({ onMovePane })} />,
    );
    const title = container.querySelector("[data-title='c']")!;
    React.act(() => {
      title.dispatchEvent(pointer("pointerdown", 750, 450));
    });
    React.act(() => {
      window.dispatchEvent(pointer("pointermove", 760, 470));
    });
    React.act(() => {
      window.dispatchEvent(pointer("pointermove", 500, 592));
    });
    const preview = container.querySelector("[data-stage-drop-preview]");
    expect(preview?.getAttribute("data-stage-drop-kind")).toBe("root");
    expect(preview?.textContent).toBe("Dock across bottom");
    expect(
      paneCell(container, "c").getAttribute("data-stage-pane-dragging"),
    ).toBe("true");

    React.act(() => {
      window.dispatchEvent(pointer("pointerup", 500, 592));
    });
    expect(onMovePane).toHaveBeenCalledWith("c", {
      kind: "root",
      side: "bottom",
    });
    expect(container.querySelector("[data-stage-drop-preview]")).toBeNull();
    expect(
      paneCell(container, "c").hasAttribute("data-stage-pane-dragging"),
    ).toBe(false);
  });

  it("leaves a press on a header control to that control, and Escape cancels", () => {
    const onMovePane = vi.fn();
    const { container } = mount(
      <SplitTreeRenderer {...draggable({ onMovePane })} />,
    );
    const button = container.querySelector("[data-head='c'] button")!;
    React.act(() => {
      button.dispatchEvent(pointer("pointerdown", 750, 450));
      window.dispatchEvent(pointer("pointermove", 250, 300));
    });
    expect(container.querySelector("[data-stage-drop-preview]")).toBeNull();

    React.act(() => {
      container
        .querySelector("[data-title='c']")!
        .dispatchEvent(pointer("pointerdown", 750, 450));
    });
    React.act(() => {
      window.dispatchEvent(pointer("pointermove", 250, 300));
    });
    expect(container.querySelector("[data-stage-drop-preview]")).not.toBeNull();
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    React.act(() => {
      document.body.dispatchEvent(escape);
    });
    // Escape ended the drag and never reached the Stage as Close.
    expect(escape.defaultPrevented).toBe(true);
    expect(container.querySelector("[data-stage-drop-preview]")).toBeNull();
    React.act(() => {
      window.dispatchEvent(pointer("pointerup", 250, 300));
    });
    expect(onMovePane).not.toHaveBeenCalled();
  });

  it("offers no drag on compact, while maximized, or without a handler", () => {
    const onMovePane = vi.fn();
    for (const overrides of [
      { onMovePane, compact: true },
      { onMovePane, view: { ...three(), maximizedPaneId: "a" } },
      {},
    ] satisfies Partial<SplitTreeRendererProps>[]) {
      const host = render(three(), {
        ...draggable(),
        ...overrides,
      });
      expect(host.querySelector("[data-draggable]")).toBeNull();
    }
    const host = render(three(), { ...draggable(), onMovePane });
    expect(host.querySelectorAll("[data-draggable]")).toHaveLength(3);
  });

  it("keeps every pane's element when a drop rearranges the tree", () => {
    const { container, rerender } = mount(
      <SplitTreeRenderer {...props(three())} />,
    );
    const before = ["a", "b", "c"].map((id) =>
      paneCell(container, id).querySelector("p"),
    );
    rerender(
      <SplitTreeRenderer
        {...props(
          viewOf(
            split(
              "dock",
              "col",
              split("inner", "row", leaf("a"), leaf("b")),
              leaf("c"),
              0.65,
            ),
          ),
        )}
      />,
    );
    expect(
      ["a", "b", "c"].map((id) => paneCell(container, id).querySelector("p")),
    ).toEqual(before);
  });

  it("previews the true post-drop layout live during drag and suppresses no-op root edges", () => {
    const onMovePane = vi.fn();
    // Three columns: a (50%), b (25%), c (25%) — same shape as 3 side-by-side panes.
    const threeCols = viewOf(
      split(
        "outer",
        "row",
        leaf("a"),
        split("inner", "row", leaf("b"), leaf("c")),
      ),
    );
    const { container } = mount(
      <SplitTreeRenderer {...draggable({ view: threeCols, onMovePane })} />,
    );

    // Drag middle pane `b` over the bottom band of right pane `c` (Move below).
    const titleB = container.querySelector("[data-title='b']")!;
    React.act(() => {
      titleB.dispatchEvent(pointer("pointerdown", 500, 100));
    });
    React.act(() => {
      window.dispatchEvent(pointer("pointermove", 520, 120));
    });
    // Pointer at (875, 520) is inside frozen `c` (x: 750..1000, y: 0..600) bottom 28% band,
    // away from the outer 24px Stage edge.
    React.act(() => {
      window.dispatchEvent(pointer("pointermove", 875, 520));
    });

    const preview = container.querySelector<HTMLElement>(
      "[data-stage-drop-preview]",
    );
    expect(preview?.textContent).toBe("Move below");
    // Once `b` leaves the middle column, `c` and `b` share the full right 50% (not 25%!).
    expect(preview?.style.left).toBe("50%");
    expect(preview?.style.width).toBe("50%");
    expect(preview?.style.top).toBe("50%");
    expect(preview?.style.height).toBe("50%");
    expect(paneCell(container, "c").style.width).toBe("calc(50% - 1px)");
    expect(paneCell(container, "c").style.height).toBe("50%");
    expect(paneCell(container, "b").style.width).toBe("calc(50% - 1px)");
    expect(paneCell(container, "b").style.top).toBe("calc(50% + 1px)");

    // Cancelling with Escape restores the original 3-column layout.
    React.act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(container.querySelector("[data-stage-drop-preview]")).toBeNull();
    expect(paneCell(container, "c").style.width).toBe("calc(25% - 1px)");
    expect(paneCell(container, "c").style.height).toBe("100%");

    // Dragging `a` (already docked full-left) onto Stage's outer left edge is a no-op: no preview.
    const titleA = container.querySelector("[data-title='a']")!;
    React.act(() => {
      titleA.dispatchEvent(pointer("pointerdown", 200, 100));
    });
    React.act(() => {
      window.dispatchEvent(pointer("pointermove", 8, 300));
    });
    expect(container.querySelector("[data-stage-drop-preview]")).toBeNull();
    React.act(() => {
      window.dispatchEvent(pointer("pointerup", 8, 300));
    });
    expect(onMovePane).not.toHaveBeenCalled();
  });
});

describe("SplitTreeRenderer on compact", () => {
  it("renders one pane full size with no switcher", () => {
    const host = render(viewOf(leaf("a")), { compact: true });
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    expect(paneCell(host, "a").style.height).toBe("100%");
  });

  it("offers each pane and Both for two panes, stacked by default", () => {
    const host = render(viewOf(split("s", "row", leaf("a"), leaf("b"))), {
      compact: true,
      paneLabel: (pane) => `Scan ${pane.id}`,
    });
    const group = host.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute("aria-label")).toBe("Shown pane");
    expect(group?.textContent).toBe("Scan aScan bBoth");
    expect(separators(host)).toHaveLength(0);
    expect(isHidden(paneCell(host, "a"))).toBe(false);
    expect(isHidden(paneCell(host, "b"))).toBe(false);
    expect(paneCell(host, "a").style.height).toBe("45%");
  });

  it("collapses the first pane to a strip while editing", () => {
    const host = render(viewOf(split("s", "row", leaf("a"), leaf("b"))), {
      compact: true,
      compactEditing: true,
    });
    expect(paneCell(host, "a").style.height).toBe("96px");
  });

  it("falls back to Pane N labels and leaves Both out past two panes", () => {
    const host = render(
      viewOf(
        split(
          "outer",
          "row",
          leaf("a"),
          split("inner", "col", leaf("b"), leaf("c")),
        ),
        {
          activePaneId: "b",
        },
      ),
      { compact: true },
    );
    expect(host.querySelector('[role="radiogroup"]')?.textContent).toBe(
      "Pane 1Pane 2Pane 3",
    );
    expect(isHidden(paneCell(host, "a"))).toBe(true);
    expect(isHidden(paneCell(host, "b"))).toBe(false);
    expect(isHidden(paneCell(host, "c"))).toBe(true);
  });

  it("switches panes while keeping both mounted", () => {
    const onActivatePane = vi.fn();
    const base = viewOf(split("s", "row", leaf("a"), leaf("b")));
    const element = (view: StageView) => (
      <SplitTreeRenderer {...props(view, { compact: true, onActivatePane })} />
    );
    const { container, rerender } = mount(element(base));
    const bodyA = paneCell(container, "a").querySelector("p");
    const radio = (name: string) =>
      [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (option) => option.textContent === name,
      )!;

    React.act(() => radio("Pane 2").click());
    expect(onActivatePane).toHaveBeenCalledWith("b");
    rerender(element({ ...base, activePaneId: "b" }));
    expect(isHidden(paneCell(container, "a"))).toBe(true);
    expect(isHidden(paneCell(container, "b"))).toBe(false);
    expect(paneCell(container, "a").querySelector("p")).toBe(bodyA);

    React.act(() => radio("Both").click());
    expect(isHidden(paneCell(container, "a"))).toBe(false);
    expect(isHidden(paneCell(container, "b"))).toBe(false);
  });

  it("hides the switcher while a pane is maximized", () => {
    const host = render(
      viewOf(split("s", "row", leaf("a"), leaf("b")), { maximizedPaneId: "a" }),
      { compact: true },
    );
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    expect(isHidden(paneCell(host, "b"))).toBe(true);
  });
});

describe("pane FLIP transitions", () => {
  it("computes translate-only for equal-size swaps, translate+scale for resizes, and null for negligible moves", () => {
    expect(
      computePaneFlipTransform(
        { left: 0, top: 0, width: 400, height: 600 },
        { left: 400, top: 0, width: 400, height: 600 },
      ),
    ).toBe("translate3d(-400px, 0px, 0)");

    expect(
      computePaneFlipTransform(
        { left: 400, top: 0, width: 400, height: 600 },
        { left: 0, top: 390, width: 800, height: 210 },
      ),
    ).toBe(`translate3d(400px, -390px, 0) scale(0.5, ${600 / 210})`);

    expect(
      computePaneFlipTransform(
        { left: 10, top: 20, width: 400, height: 600 },
        { left: 10.5, top: 20.5, width: 401, height: 599 },
      ),
    ).toBeNull();

    expect(
      computePaneFlipTransform(
        { left: 0, top: 0, width: 400, height: 600 },
        { left: 0, top: 0, width: 0, height: 600 },
      ),
    ).toBeNull();
  });

  it("animates both panes smoothly when they swap places", () => {
    const boxes: Record<string, DOMRect> = {
      a: new DOMRect(0, 0, 400, 600),
      b: new DOMRect(400, 0, 400, 600),
    };
    const animateCalls: { paneId: string; keyframes: unknown }[] = [];
    const origAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = function mockAnimate(
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    ) {
      const paneId = this.getAttribute("data-stage-pane-id") ?? "";
      animateCalls.push({ paneId, keyframes });
      return {
        cancel: vi.fn(),
        onfinish: null,
        oncancel: null,
      } as unknown as Animation;
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function mockRect(this: HTMLElement) {
        const paneId = this.getAttribute("data-stage-pane-id");
        if (paneId && boxes[paneId]) return boxes[paneId];
        return new DOMRect(0, 0, 800, 600);
      },
    );

    try {
      const { rerender } = mount(
        <SplitTreeRenderer
          {...props(viewOf(split("s", "row", leaf("a"), leaf("b"))))}
        />,
      );
      expect(animateCalls).toHaveLength(0);

      // Swap a and b
      boxes.a = new DOMRect(400, 0, 400, 600);
      boxes.b = new DOMRect(0, 0, 400, 600);
      rerender(
        <SplitTreeRenderer
          {...props(viewOf(split("s", "row", leaf("b"), leaf("a"))))}
        />,
      );

      expect(
        [...animateCalls].sort((x, y) => x.paneId.localeCompare(y.paneId)),
      ).toEqual([
        {
          paneId: "a",
          keyframes: [
            { transform: "translate3d(-400px, 0px, 0)" },
            { transform: "translate3d(0, 0, 0)" },
          ],
        },
        {
          paneId: "b",
          keyframes: [
            { transform: "translate3d(400px, 0px, 0)" },
            { transform: "translate3d(0, 0, 0)" },
          ],
        },
      ]);
    } finally {
      HTMLElement.prototype.animate = origAnimate;
    }
  });
});

describe("captured split resize", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  function begin() {
    vi.useFakeTimers();
    const onResizeSplit = vi.fn();
    const view = viewOf(split("s", "row", leaf("a"), leaf("b")));
    const { container, rerender } = mount(
      <SplitTreeRenderer {...props(view, { onResizeSplit })} />,
    );
    const area = container.querySelector<HTMLElement>(
      "[data-stage-split-area]",
    )!;
    const measure = vi
      .spyOn(area, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(100, 0, 1000, 600));
    const paneMeasure = vi.spyOn(
      paneCell(container, "a"),
      "getBoundingClientRect",
    );
    const handle = container.querySelector<HTMLElement>('[role="separator"]')!;
    Object.assign(handle, {
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => false,
    });
    function send(type: string, clientX: number, pointerId = 1) {
      const event = Object.assign(
        new MouseEvent(type, { bubbles: true, clientX }),
        { pointerId },
      );
      React.act(() => {
        handle.dispatchEvent(event);
      });
    }
    send("pointerdown", 604);
    return { measure, paneMeasure, send, onResizeSplit, rerender, view };
  }

  it.each(["compact", "document capture loss"])(
    "rolls back the preview and removes listeners on %s",
    (reason) => {
      const { send, onResizeSplit, view, rerender } = begin();
      send("pointermove", 704);
      React.act(() => {
        vi.advanceTimersToNextFrame();
      });

      if (reason === "compact") {
        rerender(
          <SplitTreeRenderer
            {...props(view, { onResizeSplit, compact: true })}
          />,
        );
      } else {
        React.act(() => {
          document.dispatchEvent(
            Object.assign(new Event("lostpointercapture"), { pointerId: 1 }),
          );
        });
      }
      send("pointerup", 804);

      expect(onResizeSplit.mock.calls).toEqual([
        ["s", 0.6],
        ["s", 0.5],
      ]);
    },
  );

  it("uses the grab offset and coalesces samples without measuring panes", () => {
    const { send, onResizeSplit, measure, paneMeasure } = begin();

    send("pointermove", 654);
    send("pointermove", 704);
    send("pointermove", 800, 2);
    React.act(() => {
      vi.advanceTimersToNextFrame();
    });

    expect(onResizeSplit.mock.calls).toEqual([["s", 0.6]]);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(paneMeasure).not.toHaveBeenCalled();

    send("pointermove", 754);
    send("pointerup", 804);
    React.act(() => {
      vi.advanceTimersToNextFrame();
    });

    expect(onResizeSplit.mock.calls).toEqual([
      ["s", 0.6],
      ["s", 0.7],
    ]);
    expect(paneMeasure).toHaveBeenCalledTimes(1);
  });

  it.each(["Escape", "pointercancel", "lostpointercapture"])(
    "restores the original split on %s",
    (reason) => {
      const { send, onResizeSplit } = begin();
      send("pointermove", 704);
      React.act(() => {
        vi.advanceTimersToNextFrame();
      });
      send("pointermove", 800);

      if (reason === "Escape")
        React.act(() => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: reason }));
        });
      else send(reason, 800);
      React.act(() => {
        vi.advanceTimersToNextFrame();
      });

      expect(onResizeSplit.mock.calls).toEqual([
        ["s", 0.6],
        ["s", 0.5],
      ]);
    },
  );
});

it("offers the same swap command from the pane menu as a center drop", async () => {
  const onMovePane = vi.fn();
  const view = viewOf(split("s", "row", leaf("a"), leaf("b")));
  const { container } = mount(
    <SplitTreeRenderer
      {...props(view, {
        onMovePane,
        renderPane: () => paneWindowControls({ onClose: vi.fn() }),
      })}
    />,
  );
  const trigger =
    container.querySelector<HTMLButtonElement>("[data-pane-menu]")!;
  const choose = async (label: string) => {
    const item = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent === label)!;
    await React.act(async () => item.click());
  };

  await React.act(async () => trigger.click());
  await choose("Move pane");
  await choose("Pane 2");
  await choose("Swap with Pane 2");

  expect(onMovePane).toHaveBeenCalledWith("a", {
    kind: "pane",
    paneId: "b",
    zone: "center",
  });
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Pane 2",
  );
});

it("retargets an interrupted swap from its current translated position", () => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  const original = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = animate as unknown as typeof original;
  vi.stubGlobal(
    "DOMMatrixReadOnly",
    class {
      a = 1;
      d = 1;
      e = -100;
      f = 0;
    },
  );
  let left = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return new DOMRect(
        this.dataset.stagePaneId === "a" ? left : 400 - left,
        0,
        400,
        600,
      );
    },
  );
  const first = (
    <SplitTreeRenderer
      {...props(viewOf(split("s", "row", leaf("a"), leaf("b"))))}
    />
  );
  try {
    const { container, rerender } = mount(first);
    left = 400;
    rerender(
      <SplitTreeRenderer
        {...props(viewOf(split("s", "row", leaf("b"), leaf("a"))))}
      />,
    );
    paneCell(container, "a").style.transform = "translateX(-100px)";
    animate.mockClear();
    left = 0;

    rerender(first);

    expect(animate).toHaveBeenCalledWith(
      [
        { transform: "translate3d(300px, 0px, 0)" },
        { transform: "translate3d(0, 0, 0)" },
      ],
      expect.anything(),
    );
  } finally {
    HTMLElement.prototype.animate = original;
  }
});
