// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { ShortcutsDialog, gestureRows, shortcutRows } from "./ShortcutsDialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

describe("shortcutRows", () => {
  it("lists every registry shortcut by group", () => {
    const sections = shortcutRows(true);
    const canvas = sections.find((section) => section.group === "canvas");
    expect(canvas?.rows).toEqual(
      expect.arrayContaining([
        { id: "canvas.addStep", label: "Add step", keys: "A" },
        { id: "canvas.tidyUp", label: "Tidy up", keys: "⇧T" },
        { id: "canvas.zoomReset", label: "Zoom to 100%", keys: "⇧0" },
        { id: "canvas.selectTool", label: "Select tool", keys: "V" },
        { id: "canvas.handTool", label: "Hand tool", keys: "H" },
      ]),
    );
    const selection = sections.find((section) => section.group === "selection");
    expect(selection?.rows).toEqual(
      expect.arrayContaining([
        { id: "canvas.duplicate", label: "Duplicate", keys: "⌘D" },
        { id: "step.copySettings", label: "Copy settings", keys: "⌘⌥C" },
        { id: "canvas.openLarge", label: "Open large", keys: "F" },
        { id: "canvas.delete", label: "Delete", keys: "Delete" },
      ]),
    );
    expect(
      shortcutRows(false).flatMap((section) => section.rows),
    ).toContainEqual({
      id: "canvas.duplicate",
      label: "Duplicate",
      keys: "Ctrl+D",
    });
    // project.save appears in the graph group with its ⌘S chord.
    const graph = shortcutRows(true).find(
      (section) => section.group === "graph",
    );
    expect(graph?.rows).toContainEqual({
      id: "project.save",
      label: "Save now",
      keys: "⌘S",
    });
  });
});

describe("gestureRows", () => {
  it("names the pointer gestures with this platform's keys", () => {
    expect(gestureRows(true).map((row) => row.keys)).toEqual([
      "Drag on the canvas",
      "⇧+drag",
      "Scroll, right drag or Space+drag",
      "⌘+scroll or pinch",
    ]);
    expect(gestureRows(false).at(-1)?.keys).toBe("Ctrl+scroll or pinch");
  });
});

describe("ShortcutsDialog", () => {
  it("says there is no undo beyond the 10-second notices", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() => {
      root.render(<ShortcutsDialog open onOpenChange={() => undefined} />);
    });
    const text = document.body.textContent ?? "";
    expect(text).toContain("Keyboard shortcuts");
    expect(text).toContain(
      "There is no undo for canvas edits yet. Deleting and tidying offer Undo for 10 seconds.",
    );
    expect(text).toContain("Group into a list");
    expect(text).toContain("Mouse and trackpad");
  });
});

it("includes review aliases and View search in shortcut help", () => {
  const sections = shortcutRows(false);

  const rows = sections.find((section) => section.group === "review")!.rows;

  expect(rows.find((row) => row.id === "review.next")?.keys).toBe(
    "J / ArrowRight",
  );
  expect(rows.find((row) => row.id === "review.prev")?.keys).toBe(
    "K / ArrowLeft",
  );
  expect(rows.find((row) => row.id === "findViews")?.keys).toBe("Ctrl+K");
});

it("lists Save now only for a draft", () => {
  const ids = (projectSaved: boolean) =>
    shortcutRows(true, projectSaved)
      .flatMap((section) => section.rows)
      .map((row) => row.id);

  const draft = ids(false);
  const saved = ids(true);

  expect(draft).toContain("project.save");
  expect(saved).not.toContain("project.save");
});
