// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_CELL_CLEANUP_PARAMS } from "../workbench-cell-canvas";
import {
  ToolDock,
  deleteSelectionTitle,
  duplicateSelectionTitle,
  type ToolDockProps,
} from "./ToolDock";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

function props(overrides: Partial<ToolDockProps> = {}): ToolDockProps {
  return {
    registryReady: true,
    authoringEnabled: true,
    canvasReady: true,
    projectId: "project-1",
    libraryOpen: false,
    onAddNode: vi.fn(),
    onCreateArtifact: vi.fn(),
    shapesMenuOpen: false,
    onToggleShapesMenu: vi.fn(),
    onAddAnnotation: vi.fn(),
    onOpenRuns: vi.fn(),
    cleanupWrapRef: { current: null },
    cleanupPanelOpen: false,
    canCleanUpCanvas: true,
    foregroundCardCount: 2,
    onToggleCleanupPanel: vi.fn(),
    cleanup: {
      params: DEFAULT_CELL_CLEANUP_PARAMS,
      onChange: vi.fn(),
      onReset: vi.fn(),
      onApply: vi.fn(),
      onUndo: vi.fn(),
      onRevertInitial: vi.fn(),
      onClose: vi.fn(),
      selectedCount: 0,
      undoCount: 0,
    },
    duplicateCount: 0,
    onDuplicate: vi.fn(),
    selectedNodeCount: 0,
    selectedPipeCount: 0,
    onDelete: vi.fn(),
    ...overrides,
  };
}

async function render(dockProps: ToolDockProps) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<ToolDock {...dockProps} />));
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    )!;
  return { container, button };
}

describe("ToolDock", () => {
  it("is the Canvas actions landmark a phone fit keeps clear of", async () => {
    const { container } = await render(props());
    const dock = container.querySelector("aside")!;
    expect(dock.getAttribute("aria-label")).toBe("Canvas actions");
    expect(dock.getAttribute("data-canvas-fit-clearance")).toBe("true");
  });

  it("keeps every tool's accessible name", async () => {
    const { container } = await render(props());
    const labels = [...container.querySelectorAll("button")].map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "Add node",
      "Create artifact",
      "Add shape or text",
      "Runs",
      "Clean up canvas",
      "Duplicate",
      "Delete",
    ]);
  });

  it("runs each tool's handler", async () => {
    const dockProps = props({ libraryOpen: true });
    const { button } = await render(dockProps);
    await act(async () => button("Add node").click());
    await act(async () => button("Create artifact").click());
    await act(async () => button("Add shape or text").click());
    await act(async () => button("Runs").click());
    await act(async () => button("Clean up canvas").click());
    expect(dockProps.onAddNode).toHaveBeenCalledTimes(1);
    expect(dockProps.onCreateArtifact).toHaveBeenCalledTimes(1);
    expect(dockProps.onToggleShapesMenu).toHaveBeenCalledTimes(1);
    expect(dockProps.onOpenRuns).toHaveBeenCalledWith(button("Runs"));
    expect(dockProps.onToggleCleanupPanel).toHaveBeenCalledTimes(1);
  });

  it("waits for the catalog and for edit rights before adding", async () => {
    const { button } = await render(
      props({ registryReady: false, authoringEnabled: true }),
    );
    expect(button("Add node").disabled).toBe(true);
    expect(button("Create artifact").disabled).toBe(false);
    const readOnly = await render(props({ authoringEnabled: false }));
    expect(readOnly.button("Add node").disabled).toBe(true);
    expect(readOnly.button("Create artifact").disabled).toBe(true);
    expect(readOnly.button("Add shape or text").disabled).toBe(true);
  });

  it("offers Runs only for a saved Project", async () => {
    const { button } = await render(props({ projectId: null }));
    expect(button("Runs").disabled).toBe(true);
    expect(button("Runs").title).toBe("Save the Project to browse its Runs");
  });

  it("adds the shape a menu item names", async () => {
    const dockProps = props({ shapesMenuOpen: true });
    const { container } = await render(dockProps);
    const items = [...container.querySelectorAll('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      "Text",
      "Square",
      "Circle",
    ]);
    for (const item of items) {
      await act(async () => (item as HTMLButtonElement).click());
    }
    expect(
      vi.mocked(dockProps.onAddAnnotation).mock.calls.map(([kind]) => kind),
    ).toEqual(["text", "rectangle", "ellipse"]);
  });

  it("opens the cleanup popover only while cleanup can run", async () => {
    const open = await render(props({ cleanupPanelOpen: true }));
    expect(open.container.querySelector('[role="dialog"]')).not.toBeNull();
    const blocked = await render(
      props({ cleanupPanelOpen: true, canCleanUpCanvas: false }),
    );
    expect(blocked.container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("enables Duplicate and Delete for a selection", async () => {
    const idle = await render(props());
    expect(idle.button("Duplicate").disabled).toBe(true);
    expect(idle.button("Delete").disabled).toBe(true);
    const dockProps = props({
      duplicateCount: 2,
      selectedNodeCount: 2,
      selectedPipeCount: 1,
    });
    const { button } = await render(dockProps);
    expect(button("Duplicate").disabled).toBe(false);
    expect(button("Duplicate").title).toBe("Duplicate 2 selected nodes");
    expect(button("Delete").title).toBe(
      "Delete the selected 2 nodes and 1 pipe",
    );
    await act(async () => button("Duplicate").click());
    await act(async () => button("Delete").click());
    expect(dockProps.onDuplicate).toHaveBeenCalledTimes(1);
    expect(dockProps.onDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps Delete off until the canvas is ready", async () => {
    const { button } = await render(
      props({ canvasReady: false, selectedNodeCount: 1 }),
    );
    expect(button("Delete").disabled).toBe(true);
  });
});

describe("selection titles", () => {
  it("names what Delete removes", () => {
    expect(deleteSelectionTitle(0, 0)).toBe("Select nodes or pipes to delete");
    expect(deleteSelectionTitle(1, 0)).toBe("Delete the selected 1 node");
    expect(deleteSelectionTitle(0, 2)).toBe("Delete the selected 2 pipes");
  });

  it("names what Duplicate copies", () => {
    expect(duplicateSelectionTitle(0)).toBe(
      "Select one or more nodes to duplicate",
    );
    expect(duplicateSelectionTitle(1)).toBe("Duplicate 1 selected node");
  });
});
