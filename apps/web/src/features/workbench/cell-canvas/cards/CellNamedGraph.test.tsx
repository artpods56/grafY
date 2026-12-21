// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CellCardModel } from "../cell-model";
import type { NamedGraphPresentation } from "../named-graph-presentation";
import {
  CellAnnotationCard,
  type CellAnnotationCardProps,
} from "./CellAnnotationCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const frame: CellCardModel = {
  id: "graph",
  title: "Read a scan",
  subtitle: "",
  kind: "annotation",
  col: 3,
  row: 2,
  widthCells: 16,
  heightCells: 5,
  ports: [],
};
const capsule: CellCardModel = {
  ...frame,
  ports: [
    {
      id: "file",
      name: "Scan or PDF",
      direction: "input",
      rowOffset: 3,
      artifactTypeId: "image.raster",
      shape: "one",
    },
    {
      id: "lines",
      name: "Text blocks",
      direction: "output",
      rowOffset: 3,
      artifactTypeId: "scalar.text",
      shape: "many",
    },
  ],
};

describe("Named graph on the canvas", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    React.act(() => root.unmount());
    host.remove();
  });

  function render(
    state: Partial<NamedGraphPresentation> = {},
    props: Partial<CellAnnotationCardProps> = {},
  ) {
    const graph: NamedGraphPresentation = {
      active: true,
      isolated: false,
      collapsed: false,
      canRun: true,
      canCopyLink: true,
      onRun: vi.fn(),
      onToggleIsolate: vi.fn(),
      onToggleCollapsed: vi.fn(),
      onCopyLink: vi.fn(),
      summary: {
        steps: 4,
        completed: 2,
        failed: 1,
        working: 1,
        result: "Text blocks · 48",
      },
      portTypeLabel: (port) =>
        port.direction === "input" ? "Raster image" : "List of Text value",
      ...state,
    };
    const shortcuts = vi.fn();
    const drag = vi.fn();
    React.act(() =>
      root.render(
        <div onKeyDown={shortcuts} onKeyUp={shortcuts} onClick={shortcuts}>
          <CellAnnotationCard
            card={graph.collapsed ? capsule : frame}
            surface={{
              kind: "annotation",
              variant: "section",
              title: frame.title,
              color: "slate",
              bodyText: "",
              memberIds: ["ocr"],
              layer: "under-cards",
            }}
            namedGraph={graph}
            onCardPointerDown={drag}
            {...props}
          />
        </div>,
      ),
    );
    return { graph, shortcuts, drag };
  }

  function action(name: string) {
    const button = host.querySelector<HTMLButtonElement>(
      `[data-graph-action="${name}"]`,
    );
    if (!button) throw new Error(`Missing ${name} action`);
    return button;
  }

  it("keeps the annotation identity, dispatches all four actions and shields the canvas", () => {
    const { graph, drag, shortcuts } = render({}, { onTitleChange: vi.fn() });
    expect(
      host.querySelector(
        '[data-card-id="graph"][data-annotation-variant="section"][data-graph-collapsed="false"]',
      ),
    ).not.toBeNull();
    expect(action("collapse").getAttribute("aria-expanded")).toBe("true");
    for (const [id, handler] of [
      ["run", graph.onRun],
      ["isolate", graph.onToggleIsolate],
      ["collapse", graph.onToggleCollapsed],
      ["copy", graph.onCopyLink],
    ] as const) {
      const button = action(id);
      expect(button.getAttribute("aria-label")).toContain(frame.title);
      React.act(() => {
        button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        button.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
        );
        button.dispatchEvent(
          new KeyboardEvent("keyup", { key: "f", bubbles: true }),
        );
        button.click();
        button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(handler).toHaveBeenCalledOnce();
    }
    expect(drag).not.toHaveBeenCalled();
    expect(shortcuts).not.toHaveBeenCalled();
    expect(host.querySelector("[data-annotation-editor]")).toBeNull();
    expect(host.querySelector("[data-graph-progress]")).toBeNull();
  });

  it("keeps expansion and exit available when running and copying are unavailable", () => {
    const { graph } = render(
      { collapsed: true, isolated: true, canRun: false, canCopyLink: false },
      { selected: true },
    );
    expect(
      host.querySelector(
        '[data-graph-collapsed="true"][data-graph-isolated="true"]',
      ),
    ).not.toBeNull();
    expect(action("collapse").getAttribute("aria-label")).toBe(
      "Expand Read a scan",
    );
    expect(action("collapse").getAttribute("aria-expanded")).toBe("false");
    expect(action("isolate").getAttribute("aria-label")).toBe(
      "Exit isolation for Read a scan",
    );
    expect(host.querySelector("[data-cell-resize-grip]")).toBeNull();
    React.act(() => {
      action("run").click();
      action("copy").click();
      action("isolate").click();
      action("collapse").click();
    });
    expect(graph.onRun).not.toHaveBeenCalled();
    expect(graph.onCopyLink).not.toHaveBeenCalled();
    expect(graph.onToggleCollapsed).toHaveBeenCalledOnce();
    expect(graph.onToggleIsolate).toHaveBeenCalledOnce();
  });

  it("aligns typed, read-only ports with both bores and retains failures alongside progress and results", () => {
    render({ collapsed: true }, { well: "punched" });
    const status = host.querySelector('[role="status"]')?.textContent;
    expect(status).toContain("2 of 4 steps complete");
    expect(status).toContain("1 running");
    expect(status).toContain("1 failed");
    expect(host.querySelector("[data-graph-result]")?.textContent).toContain(
      "Text blocks · 48",
    );
    expect(
      host
        .querySelector('[data-graph-port="file"]')
        ?.getAttribute("aria-label"),
    ).toBe("Input · Scan or PDF · Raster image");
    expect(
      host
        .querySelector('[data-graph-port="lines"]')
        ?.getAttribute("aria-label"),
    ).toBe("Output · Text blocks · List of Text value");
    expect(
      host.querySelector(
        "[data-port-id], [data-input-port-name], [data-input-node-id]",
      ),
    ).toBeNull();
    const sockets = Array.from(
      host.querySelectorAll('[data-punched-socket="connected"]'),
    );
    expect(sockets.map((socket) => socket.parentElement?.style.left)).toEqual([
      "22px",
      "378px",
    ]);
    expect(sockets.map((socket) => socket.parentElement?.style.top)).toEqual([
      "87.5px",
      "87.5px",
    ]);
    const mask = host.querySelector<HTMLElement>(
      "[data-card-id] > [aria-hidden=true]",
    )?.style.maskImage;
    expect(mask).toContain("circle at 22px 87.5px");
    expect(mask).toContain("circle at 378px 87.5px");
  });

  it("leaves non-punched wells on the stage and omits the whole port layer for an empty graph", () => {
    render({ collapsed: true }, { well: "recessed" });
    expect(host.querySelector("[data-punched-socket]")).toBeNull();
    expect(host.querySelectorAll("[data-port-stem]")).toHaveLength(2);
    render(
      {
        collapsed: true,
        summary: {
          steps: 0,
          completed: 0,
          working: 0,
          failed: 0,
          result: null,
        },
      },
      { card: frame },
    );
    expect(host.querySelector("[data-graph-port]")).toBeNull();
    expect(host.textContent).toContain("No steps");
    expect(host.textContent).toContain("No results yet");
  });

  it.each(["Enter", "Escape"])(
    "keeps the graph name open on composing %s",
    (key) => {
      const onTitleChange = vi.fn();
      render({}, { selected: true, onTitleChange });
      React.act(() => {
        host
          .querySelector("[data-annotation-label]")!
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      const input = host.querySelector<HTMLInputElement>(
        '[aria-label="Graph name"]',
      )!;
      input.value = "Read a document";

      React.act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            isComposing: true,
            bubbles: true,
          }),
        );
      });

      expect(document.activeElement).toBe(input);
      expect(onTitleChange).not.toHaveBeenCalled();
    },
  );

  it("keeps a note in edit mode on IME Escape", () => {
    const onTextChange = vi.fn();
    render(
      {},
      {
        surface: {
          kind: "annotation",
          variant: "note",
          title: "",
          color: "slate",
          bodyText: "",
          memberIds: [],
          layer: "under-cards",
        },
        inlineEditingCardId: frame.id,
        onSetInlineEditingCardId: vi.fn(),
        onTextChange,
      },
    );
    const note = host.querySelector<HTMLTextAreaElement>("textarea")!;
    note.value = "Draft note";

    React.act(() => {
      note.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          keyCode: 229,
          bubbles: true,
        }),
      );
    });

    expect(document.activeElement).toBe(note);
    expect(onTextChange).not.toHaveBeenCalled();
  });

  it("still edits the name in place and keeps colour swatches in the menu", async () => {
    const onTitleChange = vi.fn();
    const onColorChange = vi.fn();
    const { shortcuts } = render(
      {},
      { selected: true, onTitleChange, onColorChange },
    );
    expect(
      host.querySelector("[data-cell-card-toolbar], [data-annotation-swatch]"),
    ).toBeNull();
    React.act(() => {
      host
        .querySelector("[data-annotation-label]")
        ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const input = host.querySelector<HTMLInputElement>(
      '[aria-label="Graph name"]',
    );
    expect(document.activeElement).toBe(input);
    if (!input) throw new Error("Missing name editor");
    React.act(() => {
      input.value = "Read a document";
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onTitleChange).toHaveBeenCalledWith("graph", "Read a document");
    await React.act(async () => action("colour").click());
    const swatch = document.querySelector<HTMLElement>(
      '[data-annotation-swatch="blue"]',
    );
    expect(swatch).not.toBeNull();
    await React.act(async () => swatch?.click());
    expect(onColorChange).toHaveBeenCalledWith("graph", "#0369a1");
    expect(shortcuts).not.toHaveBeenCalled();
  });
});
