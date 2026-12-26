// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CellCardModel } from "../cell-model";
import type { NamedGraphPresentation } from "../named-graph-presentation";
import type { GraphFrameSurfaceData } from "../cell-contracts";
import { CellAnnotationCard } from "./CellAnnotationCard";
import { CellNamedGraph, type CellNamedGraphProps } from "./CellNamedGraph";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const frame: CellCardModel = {
  id: "graph:scan",
  title: "Read a scan",
  subtitle: "",
  kind: "graph",
  col: 3,
  row: 2,
  widthCells: 16,
  heightCells: 5,
  ports: [],
};
const surface: GraphFrameSurfaceData = {
  kind: "graph",
  graphId: "scan",
  name: frame.title,
  color: "slate",
  memberIds: ["ocr"],
  callerCount: 0,
  callability: [],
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
    props: Partial<CellNamedGraphProps> = {},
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
          <CellNamedGraph
            card={graph.collapsed ? capsule : frame}
            surface={surface}
            graph={graph}
            editable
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

  it("names its Graph, dispatches all four actions and shields the canvas", () => {
    const { graph, drag, shortcuts } = render({ onRename: vi.fn() });
    expect(
      host.querySelector(
        '[data-card-kind="graph"][data-graph-id="scan"][data-graph-collapsed="false"]',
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
    expect(host.querySelector("[data-graph-name-editor]")).toBeNull();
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
      const onRename = vi.fn();
      render({ onRename }, { selected: true });
      React.act(() => {
        host
          .querySelector("[data-graph-name]")!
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
      expect(onRename).not.toHaveBeenCalled();
    },
  );

  it("keeps a note in edit mode on IME Escape", () => {
    const onTextChange = vi.fn();
    React.act(() =>
      root.render(
        <CellAnnotationCard
          card={{ ...frame, id: "note", kind: "annotation" }}
          surface={{ kind: "annotation", color: "slate", bodyText: "" }}
          inlineEditingCardId="note"
          onSetInlineEditingCardId={vi.fn()}
          onTextChange={onTextChange}
        />,
      ),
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

  it("edits the name in place and keeps colour swatches in the menu", async () => {
    const onRename = vi.fn();
    const onColorChange = vi.fn();
    const { shortcuts } = render(
      { onRename, onColorChange },
      { selected: true },
    );
    expect(
      host.querySelector("[data-cell-card-toolbar], [data-annotation-swatch]"),
    ).toBeNull();

    typeName("  Read a document ", "Enter");
    await React.act(async () => action("colour").click());
    const swatch = document.querySelector<HTMLElement>(
      '[data-annotation-swatch="blue"]',
    );
    await React.act(async () => swatch?.click());

    expect(onRename).toHaveBeenCalledWith("Read a document");
    expect(onColorChange).toHaveBeenCalledWith("#0369a1");
    expect(shortcuts).not.toHaveBeenCalled();
  });

  /** Open the name, type over it, and press `key`. */
  function typeName(name: string, key: "Enter" | "Escape") {
    React.act(() => {
      host
        .querySelector("[data-graph-name]")!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const field = host.querySelector<HTMLInputElement>(
      '[aria-label="Graph name"]',
    )!;
    expect(document.activeElement).toBe(field);
    React.act(() => {
      field.value = name;
      field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }

  it.each([
    ["Escape", "Something else"],
    ["Enter", "   "],
  ] as const)("keeps the old name on %s over “%s”", (key, name) => {
    const onRename = vi.fn();
    render({ onRename }, { selected: true });

    typeName(name, key);

    expect(onRename).not.toHaveBeenCalled();
    expect(host.querySelector("[data-graph-name]")?.textContent).toBe(
      frame.title,
    );
  });

  it("says how many steps elsewhere run the Graph", () => {
    render({}, { surface: { ...surface, callerCount: 1 } });
    const once = host.querySelector("[data-graph-callers]")?.textContent;
    render({}, { surface: { ...surface, callerCount: 3 } });
    const often = host.querySelector("[data-graph-callers]")?.textContent;
    render();

    expect(once).toBe("Used in 1 place");
    expect(often).toBe("Used in 3 places");
    expect(host.querySelector("[data-graph-callers]")).toBeNull();
  });

  it("explains why it cannot be called, and leads to the step in the way", async () => {
    const onShowStep = vi.fn();
    render(
      { onShowStep },
      {
        surface: {
          ...surface,
          callability: [
            {
              kind: "external_config_input",
              nodeId: "ocr",
              stepTitle: "Read text",
              reason: "a setting is fed from outside the Graph",
            },
          ],
        },
      },
    );
    const trigger = action("callability");
    expect(trigger.getAttribute("aria-label")).toBe(
      "“Read a scan” cannot be used as a step",
    );

    await React.act(async () => trigger.click());
    const issue = document.querySelector<HTMLElement>(
      '[data-callability-issue="external_config_input"]',
    );
    expect(issue?.textContent).toContain("Read text");
    expect(issue?.textContent).toContain(
      "a setting is fed from outside the Graph",
    );
    await React.act(async () => issue?.click());

    expect(onShowStep).toHaveBeenCalledWith("ocr");
  });

  async function openMore() {
    await React.act(async () => action("more").click());
    return (name: string) =>
      document.querySelector<HTMLElement>(
        `[role="menuitem"][data-graph-action="${name}"]`,
      );
  }

  it.each([
    ["hide", "onHide"],
    ["tidy-up", "onTidyUp"],
    ["dissolve", "onDissolve"],
    ["delete", "onDelete"],
  ] as const)("offers %s in the menu", async (name, handler) => {
    const run = vi.fn();
    render({ [handler]: run }, { selected: true });

    const item = await openMore();
    await React.act(async () => item(name)?.click());

    expect(run).toHaveBeenCalledOnce();
  });

  it("neither ungroups nor deletes a Graph that something calls, and says why", async () => {
    const onDissolve = vi.fn();
    const onDelete = vi.fn();
    render({
      onDissolve,
      onDelete,
      deleteRefusal: "“Read a scan” is still called from “Report”.",
    });

    const item = await openMore();
    await React.act(async () => {
      item("dissolve")?.click();
      item("delete")?.click();
    });

    expect(document.body.textContent).toContain("still called from “Report”");
    expect(onDissolve).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("offers no edit on a canvas that only reads", async () => {
    render(
      {
        onRename: vi.fn(),
        onColorChange: vi.fn(),
        onDelete: vi.fn(),
        onHide: vi.fn(),
      },
      { editable: false, selected: true },
    );

    const item = await openMore();

    expect(host.querySelector('[data-graph-action="colour"]')).toBeNull();
    expect(item("rename")).toBeNull();
    expect(item("delete")).toBeNull();
    expect(item("hide")).not.toBeNull();
  });

  it("invites steps into an empty Graph, which drags from anywhere", () => {
    render({}, { surface: { ...surface, memberIds: [] } });

    const root = host.querySelector("[data-graph-empty]");
    expect(root?.textContent).toContain("No steps in this graph yet");
  });

  it("shows what a frame is without anything to do, on a picture of a canvas", () => {
    render({}, { graph: undefined, surface: { ...surface, callerCount: 2 } });

    expect(host.querySelector("[data-graph-name]")?.textContent).toBe(
      frame.title,
    );
    expect(host.querySelector("[data-graph-callers]")).not.toBeNull();
    expect(host.querySelector("[data-graph-action]")).toBeNull();
  });
});
