// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec } from "@/lib/api";
import { nodeSpecFixture, packFixture, taskFixture } from "../../test-fixtures";
import { canvasMenuTarget, wantsNativeMenu } from "./canvas-menu-target";
import type { CanvasMenuRequest } from "./canvas-menu-target";
import { CanvasContextMenu, selectionMenuIds } from "./CanvasContextMenu";
import type { CommandContext } from "../commands/command-state";
import { cardFacts, testContext } from "../commands/command-test-context";
import {
  buildCommands,
  type CommandHandlers,
} from "../commands/useWorkbenchCommands";
import { useCanvasMenuTrigger } from "./useCanvasMenuTrigger";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** A CellCanvas pane with a card, a pipe and canvas chrome. */
function canvasMarkup(): string {
  return `
    <div data-cell-canvas="true">
      <div class="viewport">
        <div data-cell-card="true" data-card-id="node-1">
          <header><span class="title">Split text</span></header>
          <div class="port" data-cell-port="text-target"></div>
          <input aria-label="Separator" />
        </div>
        <svg><path data-pipe-hit="edge-1" class="edge-path" /></svg>
        <button data-edge-selector-pill="edge-1" class="chip">Map</button>
      </div>
      <div data-cell-canvas-chrome="true"><button class="zoom">+</button></div>
    </div>
    <div class="outside"></div>`;
}

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function el(selector: string): Element {
  const found = document.querySelector(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
}

describe("canvasMenuTarget", () => {
  it("names what a right-click landed on", () => {
    document.body.innerHTML = canvasMarkup();

    expect(canvasMenuTarget(el(".title"))).toEqual({
      kind: "node",
      nodeId: "node-1",
    });
    // A port belongs to its card.
    expect(canvasMenuTarget(el(".port"))).toEqual({
      kind: "node",
      nodeId: "node-1",
    });
    expect(canvasMenuTarget(el(".edge-path"))).toEqual({
      kind: "edge",
      edgeId: "edge-1",
    });
    expect(canvasMenuTarget(el(".viewport"))).toEqual({
      kind: "pane",
    });
    expect(canvasMenuTarget(el(".chip"))).toEqual({
      kind: "edge",
      edgeId: "edge-1",
    });
    expect(canvasMenuTarget(el(".zoom"))).toBeNull();
    expect(canvasMenuTarget(el(".outside"))).toBeNull();
  });

  it("identifies cards, pills, docked joins, pane, and chrome on the cell canvas", () => {
    document.body.innerHTML = `
      <div data-cell-canvas="true">
        <div data-cell-card="true" data-card-id="card-1"><span class="card-title">OCR</span></div>
        <div data-edge-selector-pill="edge-1"><span class="pill-text">text</span></div>
        <button data-docked-join="edge-2"><span class="join-line"></span></button>
        <svg><path data-pipe-hit="edge-3" /></svg>
        <div data-cell-canvas-chrome="true"><button class="toolbar-btn">Run</button></div>
        <div class="cell-empty"></div>
      </div>`;

    expect(canvasMenuTarget(el(".card-title"))).toEqual({
      kind: "node",
      nodeId: "card-1",
    });
    expect(canvasMenuTarget(el(".pill-text"))).toEqual({
      kind: "edge",
      edgeId: "edge-1",
    });
    expect(canvasMenuTarget(el(".join-line"))).toEqual({
      kind: "edge",
      edgeId: "edge-2",
    });
    expect(canvasMenuTarget(el('[data-pipe-hit="edge-3"]'))).toEqual({
      kind: "edge",
      edgeId: "edge-3",
    });
    expect(canvasMenuTarget(el(".cell-empty"))).toEqual({ kind: "pane" });
    expect(canvasMenuTarget(el(".toolbar-btn"))).toBeNull();
  });

  it("leaves text fields to the browser's own menu", () => {
    document.body.innerHTML = canvasMarkup();

    expect(wantsNativeMenu(el("input"))).toBe(true);
    expect(wantsNativeMenu(el(".title"))).toBe(false);
  });
});

function renderTrigger(): {
  onOpen: ReturnType<typeof vi.fn>;
  section: HTMLElement;
} {
  const onOpen = vi.fn<(request: CanvasMenuRequest) => void>();
  function Canvas() {
    const trigger = useCanvasMenuTrigger(onOpen);
    return (
      <section
        data-testid="canvas"
        onPointerDownCapture={trigger.onPointerDownCapture}
        onContextMenu={trigger.onContextMenu}
        onKeyDown={trigger.onKeyDown}
        dangerouslySetInnerHTML={{ __html: canvasMarkup() }}
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(<Canvas />));
  return { onOpen, section: el('[data-testid="canvas"]') as HTMLElement };
}

function pointer(
  target: Element,
  type: string,
  init: {
    x: number;
    y: number;
    button?: number;
    pointerType?: string;
    pointerId?: number;
  },
): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.x,
    clientY: init.y,
    button: init.button ?? 2,
  });
  Object.defineProperties(event, {
    pointerType: { value: init.pointerType ?? "mouse" },
    pointerId: { value: init.pointerId ?? 1 },
    isPrimary: { value: true },
  });
  React.act(() => {
    target.dispatchEvent(event);
  });
}

describe("useCanvasMenuTrigger", () => {
  it("opens on a right click and leaves a right drag to panning", () => {
    const { onOpen } = renderTrigger();

    pointer(el(".viewport"), "pointerdown", { x: 100, y: 80 });
    pointer(document.body, "pointerup", { x: 102, y: 81 });
    expect(onOpen).toHaveBeenCalledWith({
      point: { x: 102, y: 81 },
      target: { kind: "pane" },
    });

    onOpen.mockClear();
    pointer(el(".title"), "pointerdown", { x: 100, y: 80 });
    pointer(document.body, "pointerup", { x: 160, y: 120 });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps a right drag a pan when it returns to its origin", () => {
    const { onOpen } = renderTrigger();
    pointer(el(".viewport"), "pointerdown", { x: 100, y: 80 });

    pointer(document.body, "pointermove", { x: 107, y: 80 });
    pointer(document.body, "pointerup", { x: 100, y: 80 });

    expect(onOpen).not.toHaveBeenCalled();
  });

  it("opens nothing after a right drag and eats the contextmenu that trails it", () => {
    const { onOpen } = renderTrigger();
    pointer(el(".viewport"), "pointerdown", { x: 100, y: 80 });
    pointer(document.body, "pointerup", { x: 180, y: 120 });
    const late = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    React.act(() => {
      el(".outside").dispatchEvent(late);
    });
    expect(late.defaultPrevented).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("prevents a trailing contextmenu fired after pointerup on a body portal", () => {
    const { onOpen } = renderTrigger();

    // Windows and Linux browsers fire contextmenu after pointerup, by which
    // time the opened menu's portal backdrop sits under the cursor outside the
    // canvas section.
    pointer(el(".viewport"), "pointerdown", { x: 100, y: 80 });
    pointer(document.body, "pointerup", { x: 100, y: 80 });
    expect(onOpen).toHaveBeenCalledTimes(1);

    const lateContextMenu = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    React.act(() => {
      el(".outside").dispatchEvent(lateContextMenu);
    });
    expect(lateContextMenu.defaultPrevented).toBe(true);

    // A later right-click in a text field still gets the native menu.
    pointer(el("input"), "pointerdown", { x: 10, y: 10 });
    const nativeInField = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    React.act(() => {
      el("input").dispatchEvent(nativeInField);
    });
    expect(nativeInField.defaultPrevented).toBe(false);
  });

  it("cancels the trailing suppressor when the next press starts in a text field", () => {
    renderTrigger();

    pointer(el(".viewport"), "pointerdown", { x: 100, y: 80 });
    pointer(document.body, "pointerup", { x: 100, y: 80 });

    // No trailing contextmenu arrived; the next right-press is in an input.
    pointer(el("input"), "pointerdown", { x: 10, y: 10 });
    const nativeInField = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    React.act(() => {
      el("input").dispatchEvent(nativeInField);
    });
    expect(nativeInField.defaultPrevented).toBe(false);
  });

  it("keeps the browser's menu in text fields and on chrome over the canvas", () => {
    const { onOpen } = renderTrigger();

    pointer(el("input"), "pointerdown", { x: 10, y: 10 });
    pointer(document.body, "pointerup", { x: 10, y: 10 });
    const native = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    React.act(() => {
      el("input").dispatchEvent(native);
    });

    expect(onOpen).not.toHaveBeenCalled();
    expect(native.defaultPrevented).toBe(false);

    const onCanvas = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    React.act(() => {
      el(".title").dispatchEvent(onCanvas);
    });
    expect(onCanvas.defaultPrevented).toBe(true);
  });

  it("answers a Mac Ctrl-click and the keyboard's menu keys", () => {
    const { onOpen } = renderTrigger();

    const ctrlClick = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
      clientX: 40,
      clientY: 50,
    });
    React.act(() => {
      el(".title").dispatchEvent(ctrlClick);
    });
    expect(onOpen).toHaveBeenLastCalledWith({
      point: { x: 40, y: 50 },
      target: { kind: "node", nodeId: "node-1" },
    });

    const node = el('[data-cell-card="true"]') as HTMLElement;
    node.tabIndex = 0;
    node.focus();
    React.act(() => {
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(onOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { kind: "node", nodeId: "node-1" } }),
    );

    // The dock and the zoom pill sit inside the canvas; their keys stay theirs.
    onOpen.mockClear();
    const zoom = el(".zoom") as HTMLElement;
    zoom.focus();
    const onChrome = new KeyboardEvent("keydown", {
      key: "ContextMenu",
      bubbles: true,
      cancelable: true,
    });
    React.act(() => {
      zoom.dispatchEvent(onChrome);
    });
    expect(onOpen).not.toHaveBeenCalled();
    expect(onChrome.defaultPrevented).toBe(false);
  });

  it("opens while the finger is held still, never on a tap or a pan", () => {
    vi.useFakeTimers();
    try {
      const { onOpen } = renderTrigger();
      const pane = el(".viewport");
      const touch = { pointerType: "touch", button: 0 };

      // A tap.
      pointer(pane, "pointerdown", { x: 50, y: 50, ...touch });
      pointer(document.body, "pointerup", { x: 50, y: 50, ...touch });
      React.act(() => void vi.advanceTimersByTime(600));
      expect(onOpen).not.toHaveBeenCalled();

      // At eight pixels the canvas starts a pan, even if the finger rests afterward.
      pointer(pane, "pointerdown", { x: 50, y: 50, ...touch });
      pointer(document.body, "pointermove", { x: 58, y: 50, ...touch });
      React.act(() => void vi.advanceTimersByTime(600));
      pointer(document.body, "pointerup", { x: 58, y: 50, ...touch });
      expect(onOpen).not.toHaveBeenCalled();

      // A canceled touch cannot open a menu later.
      pointer(pane, "pointerdown", { x: 50, y: 50, ...touch });
      pointer(document.body, "pointercancel", { x: 50, y: 50, ...touch });
      React.act(() => void vi.advanceTimersByTime(600));
      expect(onOpen).not.toHaveBeenCalled();

      // A second finger cancels the hold before a pinch.
      pointer(pane, "pointerdown", { x: 50, y: 50, ...touch });
      pointer(document.body, "pointerdown", {
        x: 90,
        y: 50,
        ...touch,
        pointerId: 2,
      });
      React.act(() => void vi.advanceTimersByTime(600));
      expect(onOpen).not.toHaveBeenCalled();

      // The menu opens before the finger lifts.
      pointer(pane, "pointerdown", { x: 50, y: 50, ...touch });
      React.act(() => void vi.advanceTimersByTime(600));
      expect(onOpen).toHaveBeenCalledExactlyOnceWith({
        point: { x: 50, y: 50 },
        target: { kind: "pane" },
        touch: true,
      });

      pointer(document.body, "pointermove", { x: 61, y: 50, ...touch });
      pointer(document.body, "pointerup", { x: 61, y: 50, ...touch });
      expect(onOpen).toHaveBeenCalledTimes(1);

      // The tap the lift stands for does not reach the canvas.
      const tap = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      React.act(() => {
        pane.dispatchEvent(tap);
      });
      expect(tap.defaultPrevented).toBe(true);
      React.act(() => void vi.advanceTimersByTime(600));
    } finally {
      vi.useRealTimers();
    }
  });
});

function testRegistry(): NodeRegistry {
  return {
    areas: [
      { slug: "documents", title: "Documents" },
      { slug: "tables", title: "Tables" },
    ],
    tasks: [
      taskFixture({
        slug: "read_document",
        area: "documents",
        title: "Read text from a document",
        operator_ids: ["ocr.read"],
        pack_slugs: ["document_ocr"],
      }),
      taskFixture({
        slug: "reshape_data",
        area: "tables",
        title: "Reshape data",
        operator_ids: ["table.filter", "table.blocked"],
        pack_slugs: ["essentials"],
      }),
    ],
    packs: [
      packFixture({ slug: "essentials", title: "Essentials" }),
      packFixture({ slug: "document_ocr", title: "Document OCR" }),
    ],
    plugins: [
      {
        slug: "builtin",
        title: "Built-in",
        origin: "builtin",
        entry_kind: "plugin",
      },
      {
        slug: "ocr",
        title: "OCR",
        origin: "builtin",
        entry_kind: "plugin",
      },
    ],
    nodes: [
      nodeSpecFixture({
        operator_id: "ocr.read",
        plugin_slug: "ocr",
        pack_slugs: ["document_ocr"],
        task_slugs: ["read_document"],
        title: "Read document",
        description: "Extract text from a scan",
      }),
      nodeSpecFixture({
        operator_id: "table.filter",
        plugin_slug: "builtin",
        pack_slugs: ["essentials"],
        task_slugs: ["reshape_data"],
        title: "Filter rows",
        description: "Keep matching rows",
      }),
      nodeSpecFixture({
        operator_id: "table.blocked",
        plugin_slug: "builtin",
        pack_slugs: ["essentials"],
        task_slugs: ["reshape_data"],
        title: "Disabled step",
        description: "Unavailable right now",
        runnable: false,
      }),
    ],
    artifact_types: [],
    artifact_conversions: [],
  };
}

function renderMenu(
  request: CanvasMenuRequest,
  context: CommandContext,
  options: { registry?: NodeRegistry | null } = {},
): {
  handlers: Record<string, ReturnType<typeof vi.fn>>;
  onAddNode: ReturnType<
    typeof vi.fn<(spec: NodeSpec, at?: { x: number; y: number }) => void>
  >;
  labels: string[];
} {
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {};
  const spy = new Proxy(handlers, {
    get: (target, key: string) => (target[key] ??= vi.fn()),
  }) as CommandHandlers;
  const onAddNode =
    vi.fn<(spec: NodeSpec, at?: { x: number; y: number }) => void>();
  const commands = buildCommands(context, spy);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(
      <CanvasContextMenu
        request={request}
        commands={commands}
        registry={
          options.registry === undefined ? testRegistry() : options.registry
        }
        at={{ x: 40, y: 60 }}
        onAddNode={onAddNode}
        onClose={() => undefined}
      />,
    );
  });
  return { handlers, onAddNode, labels: menuLabels() };
}

function menuLabels(): string[] {
  return Array.from(document.querySelectorAll('[role="menuitem"]')).map(
    (item) => item.textContent ?? "",
  );
}

function menuItem(label: string): HTMLElement {
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((candidate) => candidate.textContent === label);
  if (!item) throw new Error(`No menu item ${label}`);
  return item;
}

const pane: CanvasMenuRequest = {
  point: { x: 120, y: 120 },
  target: { kind: "pane" },
};

describe("CanvasContextMenu", () => {
  it("offers the pane commands with a nested node selector that places a step where opened", () => {
    const { onAddNode, labels } = renderMenu(pane, testContext());
    expect(labels).toEqual([
      "Add step",
      "Note",
      "Select all",
      "Tidy up",
      "Fit to screen",
      "Copy link to this view",
    ]);

    // Open Add step -> Tables -> Filter rows.
    const addStep = menuItem("Add step");
    expect(addStep.getAttribute("aria-haspopup")).toBe("menu");
    React.act(() => addStep.click());
    expect(menuLabels()).toEqual(
      expect.arrayContaining(["All", "Documents", "Tables"]),
    );

    React.act(() => menuItem("Tables").click());
    expect(menuLabels()).toEqual(
      expect.arrayContaining(["Filter rows", "Disabled step"]),
    );
    expect(menuItem("Disabled step").getAttribute("aria-disabled")).toBe(
      "true",
    );

    React.act(() => menuItem("Filter rows").click());
    expect(onAddNode).toHaveBeenCalledTimes(1);
    expect(onAddNode).toHaveBeenCalledWith(
      expect.objectContaining({ operator_id: "table.filter" }),
      { x: 40, y: 60 },
    );
  });

  it("disables Add step when the catalog is missing or editing is blocked", () => {
    renderMenu(pane, testContext([], { registryReady: false }), {
      registry: null,
    });
    expect(menuItem("Add step").getAttribute("aria-disabled")).toBe("true");
    expect(menuItem("Add step").getAttribute("title")).toBe(
      "Wait until the steps have loaded.",
    );
  });

  it("prevents the browser context menu on the popup and modal backdrop", () => {
    renderMenu(pane, testContext());

    for (const selector of ['[role="menu"]', "[data-base-ui-inert]"]) {
      const target = document.querySelector(selector);
      if (!target) throw new Error(`Missing canvas menu element ${selector}`);
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      });
      React.act(() => {
        target.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it("keeps Layout settings and the Canvas lab for Operators and dev builds", () => {
    const plain = renderMenu(pane, testContext([], { canvasLab: true }));
    expect(plain.labels).not.toContain("Canvas lab");
    expect(plain.labels).not.toContain("Layout settings…");
    React.act(() => {
      for (const root of roots.splice(0)) root.unmount();
    });
    const { labels } = renderMenu(
      pane,
      testContext([], { devTools: true, canvasLab: true }),
    );
    expect(labels).toContain("Layout settings…");
    expect(labels).toContain("Canvas lab");
  });

  it("lists the same commands as the dock's selection section, Delete last", () => {
    const context = testContext([cardFacts(), cardFacts()], {
      group: { disabled: false },
    });
    const { handlers, labels } = renderMenu(
      { point: { x: 10, y: 10 }, target: { kind: "selection" } },
      context,
    );
    const commands = buildCommands(context, {});
    expect(labels).toEqual(
      selectionMenuIds(commands).map((id) => commands.label(id)),
    );
    expect(labels).toEqual([
      "Run 2 steps",
      "Group into a list",
      "Tidy up",
      "Duplicate",
      "Comment",
      "Show on canvas",
      "Delete",
    ]);
    React.act(() => menuItem("Tidy up").click());
    expect(handlers["canvas.tidyUp"]).toHaveBeenCalledTimes(1);
  });

  it("shows paste disabled with its reason until a fitting copy is held", () => {
    renderMenu(
      { point: { x: 10, y: 10 }, target: { kind: "node", nodeId: "node-1" } },
      testContext([cardFacts()], {
        settings: {
          canCopy: true,
          canPaste: false,
          pasteTitle: "Copy settings from a node first.",
        },
      }),
    );
    const paste = menuItem("Paste settings");
    expect(paste.getAttribute("aria-disabled")).toBe("true");
    expect(paste.getAttribute("title")).toBe(
      "Copy settings from a node first.",
    );
  });

  it("offers Edit and Remove connection on a pipe", () => {
    const { handlers, labels } = renderMenu(
      { point: { x: 10, y: 10 }, target: { kind: "edge", edgeId: "edge-1" } },
      testContext([], { pipeCount: 1 }),
    );
    expect(labels).toEqual(["Edit connection", "Remove connection"]);
    React.act(() => menuItem("Remove connection").click());
    expect(handlers["canvas.removeConnection"]).toHaveBeenCalledTimes(1);
  });
});
