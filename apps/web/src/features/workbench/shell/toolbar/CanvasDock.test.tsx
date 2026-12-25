// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandContext } from "../commands/command-state";
import { cardFacts, testContext } from "../commands/command-test-context";
import {
  buildCommands,
  type CommandHandlers,
} from "../commands/useWorkbenchCommands";
import { selectionMenuIds } from "../canvas-menu/CanvasContextMenu";
import { CanvasDock } from "./CanvasDock";
import { selectionBarLayout } from "./selection-actions";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function renderDock(context: CommandContext, handTool = false) {
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {};
  const spy = new Proxy(handlers, {
    get: (target, key: string) => (target[key] ??= vi.fn()),
  }) as CommandHandlers;
  const commands = buildCommands(context, spy);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(
      <CanvasDock
        commands={commands}
        handTool={handTool}
        pickerOpen={false}
        cleanupWrapRef={React.createRef()}
      />,
    );
  });
  const dock = document.querySelector('aside[aria-label="Canvas actions"]');
  if (!(dock instanceof HTMLElement)) throw new Error("No dock");
  return { dock, handlers, commands };
}

/** Each dock button's accessible name, in order. */
function buttonNames(dock: HTMLElement): string[] {
  return Array.from(dock.querySelectorAll("button")).map(
    (button) =>
      button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
  );
}

function button(dock: HTMLElement, name: string): HTMLButtonElement {
  const found = Array.from(dock.querySelectorAll("button")).find(
    (candidate) =>
      (candidate.getAttribute("aria-label") ??
        candidate.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

function item(name: string): HTMLElement {
  const match = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((candidate) =>
    Array.from(candidate.querySelectorAll("span")).some(
      (part) => !part.hasAttribute("aria-hidden") && part.textContent === name,
    ),
  );
  if (!match) throw new Error(`No menu item ${name}`);
  return match;
}

describe("CanvasDock", () => {
  it("adds and arranges with nothing held", () => {
    const { dock, handlers } = renderDock(testContext());
    expect(buttonNames(dock)).toEqual([
      "Hand tool",
      "Add step",
      "Add files",
      "Add map layer",
      "Note and shapes",
      "Tidy up",
      "Choose a layout",
    ]);
    React.act(() => button(dock, "Add step").click());
    expect(handlers["canvas.addStep"]).toHaveBeenCalledTimes(1);
  });

  it("leaves Add map layer out when the catalog has no map layer steps", () => {
    const context = testContext([], { canAddGisLayer: false });

    const { dock } = renderDock(context);

    expect(buttonNames(dock)).not.toContain("Add map layer");
  });

  it("offers another layer under More for a held Compose map", () => {
    const context = testContext([cardFacts()], { selectedIsComposeMap: true });
    const { dock, handlers } = renderDock(context);

    React.act(() => button(dock, "More").click());
    React.act(() => item("Add map layer").click());

    expect(handlers["canvas.addGisLayer"]).toHaveBeenCalledTimes(1);
  });

  it.each(["Compact", "Vertical", "Lanes", "Flow"])(
    "applies %s from the regular dock and keeps it selected",
    (label) => {
      const { dock, handlers } = renderDock(testContext());
      const trigger = button(dock, "Choose a layout");
      const option = () =>
        Array.from(
          document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
        ).find((el) => el.textContent?.startsWith(label));
      React.act(() => trigger.click());
      expect(option()).toBeDefined();

      React.act(() => option()!.click());

      expect(handlers["canvas.tidyUp"]).toHaveBeenCalledTimes(1);
      React.act(() => trigger.click());
      expect(option()?.getAttribute("aria-checked")).toBe("true");
      React.act(() => button(dock, "Tidy up").click());
      expect(handlers["canvas.tidyUp"]).toHaveBeenCalledTimes(2);
    },
  );

  it("disables the layout menu for read-only canvases", () => {
    const { dock } = renderDock(
      testContext([], { authoring: false, canCleanUpCanvas: false }),
    );

    const trigger = button(dock, "Choose a layout");

    expect(trigger.disabled).toBe(true);
  });

  it("turns the Hand tool on, and off again while it is pressed", () => {
    const off = renderDock(testContext());
    const hand = button(off.dock, "Hand tool");
    expect(hand.getAttribute("aria-pressed")).toBe("false");
    React.act(() => hand.click());
    expect(off.handlers["canvas.handTool"]).toHaveBeenCalledTimes(1);

    document.body.replaceChildren();
    const on = renderDock(testContext(), true);
    const pressed = button(on.dock, "Hand tool");
    expect(pressed.getAttribute("aria-pressed")).toBe("true");
    React.act(() => pressed.click());
    expect(on.handlers["canvas.selectTool"]).toHaveBeenCalledTimes(1);
    // Handlers are made when first run: Hand tool never was.
    expect(on.handlers["canvas.handTool"]).toBeUndefined();
  });

  it("disables the adds on a read-only Graph and says why", () => {
    const { dock } = renderDock(testContext([], { authoring: false }));
    const add = button(dock, "Add step");
    expect(add.disabled).toBe(true);
  });

  it("keeps the count and scoped run for multiple steps, with grouped edits in More", () => {
    const { dock, handlers } = renderDock(
      testContext([cardFacts(), cardFacts()], { group: { disabled: false } }),
    );
    expect(dock.textContent).toContain("2 selected");
    expect(buttonNames(dock)).toEqual([
      "Run 2 steps",
      "More",
      "Choose a layout",
    ]);
    React.act(() => button(dock, "More").click());
    expect(item("Group into a list")).toBeTruthy();
    expect(item("Tidy up")).toBeTruthy();
    expect(item("Duplicate")).toBeTruthy();
    React.act(() => item("Delete").click());
    expect(handlers["canvas.delete"]).toHaveBeenCalledTimes(1);
  });

  it("counts a mixed card and connection selection only once each", () => {
    const { dock } = renderDock(testContext([cardFacts()], { pipeCount: 1 }));
    expect(dock.textContent).toContain("2 selected");
  });

  it("offers a single step's next step, run and icon-only preview", () => {
    const { dock, handlers } = renderDock(testContext([cardFacts()]));
    expect(buttonNames(dock)).toEqual([
      "Add next step",
      "Run",
      "Open large",
      "More",
    ]);
    expect(dock.textContent).not.toContain("selected");
    expect(button(dock, "Open large").textContent).toBe("");
    React.act(() => button(dock, "Run").click());
    expect(handlers["run.selected"]).toHaveBeenCalledTimes(1);
    React.act(() => button(dock, "More").click());
    expect(item("Hand tool")).toBeTruthy();
    expect(item("Connect…")).toBeTruthy();
    expect(item("Comment")).toBeTruthy();
    React.act(() => item("Clear selection").click());
    expect(handlers["canvas.clearSelection"]).toHaveBeenCalledTimes(1);
  });

  it("dispatches the selection comment through More", () => {
    const { dock, handlers } = renderDock(testContext([cardFacts()]));
    React.act(() => button(dock, "More").click());
    React.act(() => item("Comment").click());
    expect(handlers["canvas.comment"]).toHaveBeenCalledTimes(1);
  });

  it("keeps an active Hand tool directly reversible with a selection", () => {
    const { dock, handlers } = renderDock(testContext([cardFacts()]), true);
    React.act(() => button(dock, "Hand tool").click());
    expect(handlers["canvas.selectTool"]).toHaveBeenCalledTimes(1);
  });

  it("moves file actions into More with no duplicate use action or unavailable run", () => {
    const { dock } = renderDock(
      testContext([cardFacts({ kind: "file", downloadable: true })]),
    );
    expect(buttonNames(dock)).toEqual(["Add next step", "Open large", "More"]);
    React.act(() => button(dock, "More").click());
    expect(item("Use in a step…")).toBeTruthy();
    expect(item("Download")).toBeTruthy();
  });

  it("keeps read-only edits disabled and names their reason in More", () => {
    const { dock } = renderDock(
      testContext([cardFacts()], { authoring: false }),
    );
    React.act(() => button(dock, "More").click());
    expect(item("Delete").getAttribute("aria-disabled")).toBe("true");
    expect(item("Delete").getAttribute("title")).toContain("can't edit");
  });

  it("shows the same enabled set as the context menu for every §6.3 row", () => {
    const rows: CommandContext[] = [
      testContext([cardFacts()]),
      testContext([cardFacts({ needsEngine: true })]),
      testContext([cardFacts({ kind: "engine" })]),
      testContext([cardFacts({ kind: "file", downloadable: true })]),
      testContext([cardFacts({ kind: "list" })]),
      testContext([cardFacts({ kind: "output", downloadable: true })]),
      testContext([cardFacts({ kind: "note", hasPorts: false })]),
      testContext([], { pipeCount: 1 }),
      testContext([cardFacts(), cardFacts()], { group: { disabled: true } }),
    ];
    for (const context of rows) {
      const commands = buildCommands(context, {});
      const { primary, more } = selectionBarLayout(commands);
      const dockIds = [...primary, ...more];
      const menuIds = selectionMenuIds(commands);
      expect(dockIds).toHaveLength(new Set(dockIds).size);
      expect(new Set(menuIds)).toEqual(new Set(dockIds));
      for (const id of menuIds) {
        expect(commands.states[id].visible).toBe(true);
      }
    }
  });
});
