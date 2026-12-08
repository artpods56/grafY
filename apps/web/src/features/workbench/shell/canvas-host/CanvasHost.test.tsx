// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const canvas = vi.hoisted(() => ({
  rootPointerDown: vi.fn(),
  props: [] as Array<Record<string, unknown>>,
}));

// The canvas root takes every press it sees (a marquee or a pan); this
// stand-in records them.
vi.mock("./PresenceAwareCellCanvas", () => ({
  PresenceAwareCellCanvas: ({
    children,
    ...props
  }: {
    children?: React.ReactNode;
  } & Record<string, unknown>) => {
    canvas.props.push(props);
    return (
      <div data-cell-canvas="true" onPointerDown={canvas.rootPointerDown}>
        {children}
      </div>
    );
  },
}));
vi.mock("../../cell-canvas/ContextualNodeDiscovery", () => ({
  CellContextualNodeDiscovery: () => <div data-testid="discovery" />,
}));
vi.mock("../../cell-canvas/CellPipeInspector", () => ({
  CellPipeInspector: () => <div data-testid="pipe-inspector" />,
}));

import { CanvasHost, type CanvasHostProps } from "./CanvasHost";
import { isOnCanvasPane } from "./canvas-dom-contract";
import type {
  CanvasDiscoveryOverlay,
  CanvasHostCanvasProps,
} from "./useCanvasController";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  canvas.rootPointerDown.mockReset();
  canvas.props.length = 0;
  document.body.replaceChildren();
});

const canvasProps = { graphId: "graph-1" } as unknown as CanvasHostCanvasProps;

async function render(
  props: Partial<CanvasHostProps>,
  children: React.ReactNode,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <CanvasHost
        canvas={canvasProps}
        selectionLinks={null}
        discovery={null}
        pipeInspector={null}
        {...props}
      >
        {children}
      </CanvasHost>,
    );
  });
}

function press(target: Element): void {
  act(() => {
    target.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
  });
}

function el(selector: string): Element {
  const found = document.querySelector(selector);
  if (!found) throw new Error(`No element for ${selector}`);
  return found;
}

/** A dock menu: Base UI portals its popup to the body. */
function PortalledMenu() {
  return createPortal(
    <button type="button" data-testid="menu-item">
      Rectangle
    </button>,
    document.body,
  );
}

describe("CanvasHost", () => {
  it("hands the canvas the controller's props", async () => {
    await render({}, null);

    expect(canvas.props.at(-1)).toMatchObject({ graphId: "graph-1" });
  });

  it("keeps a press on its chrome from reaching the canvas root", async () => {
    await render(
      {},
      <aside aria-label="Canvas actions">
        <button type="button" data-testid="dock-button">
          Add step
        </button>
      </aside>,
    );

    press(el('[data-testid="dock-button"]'));
    expect(canvas.rootPointerDown).not.toHaveBeenCalled();

    press(el('[data-cell-canvas="true"]'));
    expect(canvas.rootPointerDown).toHaveBeenCalledTimes(1);
  });

  it("keeps a press inside a menu its chrome portals from panning", async () => {
    // React carries a portal's events up the component tree, not the DOM.
    await render({}, <PortalledMenu />);

    const item = el('[data-testid="menu-item"]');
    expect(item.closest('[data-cell-canvas="true"]')).toBeNull();
    press(item);
    expect(canvas.rootPointerDown).not.toHaveBeenCalled();
  });

  it("marks its chrome as not canvas, and as no place to wheel-pan", async () => {
    await render({}, <button type="button" data-testid="zoom" />);

    const zoom = el('[data-testid="zoom"]');
    expect(zoom.closest('[data-cell-canvas="true"]')).not.toBeNull();
    expect(isOnCanvasPane(zoom)).toBe(false);
    expect(zoom.closest("[data-cell-nowheel]")).not.toBeNull();
  });

  it("draws the overlays inside the canvas, the chrome last", async () => {
    const discovery = {
      key: "discovery",
      props: {},
    } as unknown as CanvasDiscoveryOverlay;
    await render(
      {
        overlays: <div data-testid="selection-bar" />,
        discovery,
        pipeInspector: {} as CanvasHostProps["pipeInspector"],
      },
      <div data-testid="dock" />,
    );

    const root = el('[data-cell-canvas="true"]');
    const order = [...root.querySelectorAll("[data-testid]")].map((node) =>
      node.getAttribute("data-testid"),
    );
    expect(order).toEqual([
      "selection-bar",
      "discovery",
      "pipe-inspector",
      "dock",
    ]);
  });

  it("still draws its chrome before there is a scene to draw", async () => {
    await render({ canvas: null }, <div data-testid="dock" />);

    expect(document.querySelector('[data-cell-canvas="true"]')).toBeNull();
    const dock = el('[data-testid="dock"]');
    expect(dock.closest('[data-cell-canvas-chrome="true"]')).not.toBeNull();
    expect(canvas.props).toHaveLength(0);
  });

  describe("a card's Settings link", () => {
    const PROJECT = "/workspaces/team/projects/p";

    function click(target: Element, init: MouseEventInit = {}): MouseEvent {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        ...init,
      });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    }

    afterEach(() => {
      vi.restoreAllMocks();
      window.history.replaceState(null, "", "/");
    });

    it("opens ?settings=keys in place, with no navigation and no new tab", async () => {
      window.history.replaceState(null, "", `${PROJECT}?graph=g`);
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const historyLength = window.history.length;
      // The vault footer link as `CellVaultCredential` draws it.
      await render(
        {
          overlays: (
            <a
              href={`${PROJECT}?settings=keys`}
              target="_blank"
              rel="noreferrer"
              data-testid="manage-keys"
            >
              <span data-testid="manage-keys-label">Manage keys</span>
            </a>
          ),
        },
        null,
      );

      const event = click(el('[data-testid="manage-keys-label"]'));

      expect(event.defaultPrevented).toBe(true);
      expect(open).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe(PROJECT);
      expect(new URL(window.location.href).searchParams.get("settings")).toBe(
        "keys",
      );
      expect(new URL(window.location.href).searchParams.get("graph")).toBe("g");
      expect(window.history.length).toBe(historyLength + 1);
    });

    it("leaves a modified click and a link elsewhere alone", async () => {
      window.history.replaceState(null, "", PROJECT);
      await render(
        {
          overlays: (
            <>
              <a href={`${PROJECT}?settings=packs`} data-testid="packs">
                Manage tool packs
              </a>
              <a href="https://docs.example/settings" data-testid="away">
                Docs
              </a>
            </>
          ),
        },
        null,
      );

      // What the host left alone, read before jsdom would try to navigate.
      const seen: boolean[] = [];
      const stop = (event: Event) => {
        seen.push(event.defaultPrevented);
        event.preventDefault();
      };
      document.addEventListener("click", stop);
      click(el('[data-testid="packs"]'), { metaKey: true });
      click(el('[data-testid="away"]'));
      document.removeEventListener("click", stop);

      expect(seen).toEqual([false, false]);
      expect(window.location.search).toBe("");
    });
  });
});
