// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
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
