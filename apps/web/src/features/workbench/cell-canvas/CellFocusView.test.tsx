// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageCardPreview } from "../artifacts/artifact-renderers/image-card-preview";
import { CellCanvas } from "./CellCanvas";
import { CellFocusView } from "./CellFocusView";
import { focusFitFor } from "./card-focus";
import type { CellCardSurfaceData } from "./cell-contracts";
import { CELL_SIZE, type CellCardModel, type CellGraph } from "./cell-model";

/** The mocked dialog's `onOpenChange`, so its Close double can call it. */
const dialogClose = vi.hoisted(() => ({
  current: null as ((open: boolean) => void) | null,
}));

vi.mock("@base-ui/react/dialog", () => ({
  Dialog: {
    Root: ({
      open,
      onOpenChange,
      children,
    }: {
      open: boolean;
      onOpenChange?: (open: boolean) => void;
      children: React.ReactNode;
    }) => {
      dialogClose.current = onOpenChange ?? null;
      return open ? <>{children}</> : null;
    },
    Portal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    Backdrop: (props: React.ComponentProps<"div">) => <div {...props} />,
    Popup: React.forwardRef<
      HTMLDivElement,
      React.ComponentProps<"div"> & { initialFocus?: unknown }
    >(function MockPopup({ initialFocus: _initialFocus, ...props }, ref) {
      return <div ref={ref} {...props} />;
    }),
    Title: ({
      children,
      hidden,
    }: {
      children: React.ReactNode;
      hidden?: boolean;
      render?: React.ReactElement;
    }) => <span hidden={hidden}>{children}</span>,
    Close: ({
      render,
      children,
    }: {
      render?: React.ReactElement<{
        children?: React.ReactNode;
        onClick?: () => void;
      }>;
      children?: React.ReactNode;
    }) => {
      const onClick = () => dialogClose.current?.(false);
      return render ? (
        React.cloneElement(render, { onClick }, children)
      ) : (
        <button type="button" onClick={onClick}>
          {children}
        </button>
      );
    },
  },
}));

vi.mock("@/components/ui/button", () => ({
  IconButton: ({
    label,
    children,
    ...props
  }: React.ComponentProps<"button"> & {
    label: string;
    size?: string;
    variant?: string;
    xstyle?: unknown;
  }) => {
    const rest = { ...props };
    delete rest.size;
    delete rest.variant;
    delete rest.xstyle;
    return (
      <button type="button" aria-label={label} {...rest}>
        {children}
      </button>
    );
  },
  Button: ({
    children,
    ...props
  }: React.ComponentProps<"button"> & {
    size?: string;
    variant?: string;
    xstyle?: unknown;
  }) => {
    const rest = { ...props };
    delete rest.size;
    delete rest.variant;
    delete rest.xstyle;
    return (
      <button type="button" {...rest}>
        {children}
      </button>
    );
  },
}));

const mountedRoots: Array<{ root: Root; host: HTMLElement }> = [];
let resizeCallbacks: Array<() => void> = [];

class MockResizeObserver {
  private readonly callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    resizeCallbacks.push(callback);
  }
  observe() {}
  disconnect() {
    resizeCallbacks = resizeCallbacks.filter((cb) => cb !== this.callback);
  }
}

function mount(element: React.ReactElement): HTMLElement {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver =
    MockResizeObserver as unknown as typeof ResizeObserver;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(element);
  });
  mountedRoots.push({ root, host });
  return host;
}

afterEach(() => {
  resizeCallbacks = [];
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.host.remove();
  }
});

const PORTRAIT_IMAGE_CARD: CellCardModel = {
  id: "img-1",
  title: "JPEG image",
  subtitle: "image.jpeg",
  kind: "artifact",
  col: 0,
  row: 0,
  widthCells: 14,
  heightCells: 26,
  ports: [],
};

const OPERATOR_CARD: CellCardModel = {
  id: "op-1",
  title: "Operator",
  subtitle: "op.test",
  kind: "operator",
  col: 16,
  row: 0,
  widthCells: 12,
  heightCells: 12,
  ports: [],
};

describe("CellFocusView with focused image cards", () => {
  it("bounds an oversized portrait image card to the visible pane and hides the duplicate scale bar", () => {
    let renderedCells: { widthCells: number; heightCells: number } | null =
      null;
    const host = mount(
      <CellFocusView
        cards={[PORTRAIT_IMAGE_CARD]}
        candidates={[PORTRAIT_IMAGE_CARD]}
        fitFor={() => focusFitFor({ kind: "artifact", previewKind: "image" })}
        renderCard={(card, cells) => {
          renderedCells = cells;
          return (
            <ImageCardPreview
              imageUrl="/artifact/portrait.jpg"
              alt={card.title}
              focused
            />
          );
        }}
        onChange={() => {}}
      />,
    );

    const scroller = host.querySelector<HTMLElement>(
      "[data-cell-focus-scroll]",
    );
    if (!scroller) throw new Error("Missing focus scroller");
    scroller.style.padding = "0px";
    Object.defineProperty(scroller, "clientWidth", {
      value: 1200,
      configurable: true,
    });
    Object.defineProperty(scroller, "clientHeight", {
      value: 700,
      configurable: true,
    });
    act(() => {
      for (const callback of resizeCallbacks) callback();
    });

    // At 1.5x default desktop reading scale, 700px pane fits 18 cells (675px <= 700px),
    // instead of keeping the canvas card's 26 cells (975px > 700px).
    expect(renderedCells).toEqual({ widthCells: 32, heightCells: 18 });
    expect(renderedCells!.heightCells * CELL_SIZE * 1.5).toBeLessThanOrEqual(
      700,
    );
    expect(host.querySelector("[data-cell-focus-scale]")).toBeNull();
    expect(host.querySelector('button[aria-label="Fit image"]')).not.toBeNull();
    expect(host.querySelector("[data-image-viewport]")).not.toBeNull();
  });

  it("keeps the top-right reading-scale bar when comparing an image card with a non-image card", () => {
    const host = mount(
      <CellFocusView
        cards={[PORTRAIT_IMAGE_CARD, OPERATOR_CARD]}
        candidates={[PORTRAIT_IMAGE_CARD, OPERATOR_CARD]}
        fitFor={(card) =>
          card.id === PORTRAIT_IMAGE_CARD.id
            ? focusFitFor({ kind: "artifact", previewKind: "image" })
            : focusFitFor({ kind: "operator" })
        }
        renderCard={(card) => <div>{card.title}</div>}
        onChange={() => {}}
      />,
    );

    expect(host.querySelector("[data-cell-focus-scale]")).not.toBeNull();
  });
});

describe("CellCanvas with focus held by its host", () => {
  const graph: CellGraph = { cards: [OPERATOR_CARD], pipes: [] };
  const surfaces: Record<string, CellCardSurfaceData> = {
    [OPERATOR_CARD.id]: { kind: "operator", configFields: [] },
  };
  const selected = new Set([OPERATOR_CARD.id]);

  function mountControlled(focusedCardIds: readonly string[]) {
    const onFocusChange = vi.fn();
    const host = mount(
      <CellCanvas
        graph={graph}
        surfaceById={surfaces}
        selectedCardIds={selected}
        focusedCardIds={focusedCardIds}
        onFocusChange={onFocusChange}
      />,
    );
    return { host, onFocusChange };
  }

  it("asks the host to focus the held card on F, without a history entry", () => {
    const before = window.history.length;
    const href = window.location.href;
    const { onFocusChange } = mountControlled([]);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f" }));
    });
    expect(onFocusChange).toHaveBeenCalledExactlyOnceWith([OPERATOR_CARD.id]);
    expect(window.history.length).toBe(before);
    expect(window.location.href).toBe(href);
    // Nothing opens until the host says so.
    expect(document.querySelector("[data-cell-focus-view]")).toBeNull();
  });

  it("asks the host to focus a card whose header is double-clicked", () => {
    const before = window.history.length;
    const { host, onFocusChange } = mountControlled([]);
    const header = host.querySelector<HTMLElement>("[data-card-header]");
    if (!header) throw new Error("Missing card header");
    act(() => {
      header.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onFocusChange).toHaveBeenCalledExactlyOnceWith([OPERATOR_CARD.id]);
    expect(window.history.length).toBe(before);
  });

  it("draws the host's focus and asks the host to close it", () => {
    const before = window.history.length;
    const { onFocusChange } = mountControlled([OPERATOR_CARD.id]);
    expect(document.querySelector("[data-cell-focus-view]")).not.toBeNull();
    const close = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close focus"]',
    );
    if (!close) throw new Error("Missing close control");
    act(() => close.click());
    expect(onFocusChange).toHaveBeenCalledExactlyOnceWith([]);
    expect(window.history.length).toBe(before);
  });

  it("drops a focused id that names no card", () => {
    mountControlled(["gone"]);
    expect(document.querySelector("[data-cell-focus-view]")).toBeNull();
  });
});
