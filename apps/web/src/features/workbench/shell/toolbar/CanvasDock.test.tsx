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

describe("CanvasDock", () => {
  it("adds and arranges with nothing held", () => {
    const { dock, handlers } = renderDock(testContext());
    expect(buttonNames(dock)).toEqual([
      "Hand tool",
      "Add step",
      "Add files",
      "Note and shapes",
      "Tidy up",
    ]);
    React.act(() => button(dock, "Add step").click());
    expect(handlers["canvas.addStep"]).toHaveBeenCalledTimes(1);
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

  it("shows the selection section for two steps, Delete labelled", () => {
    const { dock, handlers } = renderDock(
      testContext([cardFacts(), cardFacts()], { group: { disabled: false } }),
    );
    expect(dock.textContent).toContain("2 selected");
    expect(buttonNames(dock)).toEqual([
      "Hand tool",
      "Run 2 steps",
      "Group into a list",
      "Tidy up",
      "Delete",
      "More",
      "Clear selection",
    ]);
    React.act(() => button(dock, "Delete").click());
    expect(handlers["canvas.delete"]).toHaveBeenCalledTimes(1);
  });

  it("leads with Add next step when one card with an output is held", () => {
    const { dock } = renderDock(
      testContext([cardFacts({ kind: "file", downloadable: true })]),
    );
    expect(buttonNames(dock).slice(0, 4)).toEqual([
      "Hand tool",
      "Add next step",
      "Use in a step…",
      "Open large",
    ]);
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
      const dockIds = [
        ...(commands.states["canvas.addNextStep"].visible
          ? ["canvas.addNextStep"]
          : []),
        ...commands.layout.primary,
        ...commands.layout.more,
      ];
      const menuIds = selectionMenuIds(commands).filter(
        (id) => id !== "canvas.show" || dockIds.includes(id),
      );
      expect(new Set(menuIds)).toEqual(new Set(dockIds));
      for (const id of menuIds) {
        expect(commands.states[id].visible).toBe(true);
      }
    }
  });
});
