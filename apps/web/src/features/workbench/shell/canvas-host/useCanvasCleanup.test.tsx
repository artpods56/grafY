// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { renderHook } from "../../test/renderHook";
import {
  useCanvasCleanup,
  type UseCanvasCleanupInput,
} from "./useCanvasCleanup";

/**
 * The cleanup planner and its undo builder are pure and tested in
 * `workbench-cell-canvas.test.ts`. Here the planner is a fake: what this file
 * checks is the hook — the panel's dismissal, the history's per-graph scoping,
 * and the toast's rules.
 */
const planner = vi.hoisted(() => ({
  planWorkbenchCanvasCleanup: vi.fn(),
}));
vi.mock("../workbench-cell-canvas", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  planWorkbenchCanvasCleanup: planner.planWorkbenchCanvasCleanup,
}));

const mounted: HTMLElement[] = [];

function emptyViewers(): ArtifactViewerCanvasState {
  return { nodes: [], edges: [], bindings: [], annotations: [], views: [] };
}

function makeInput(
  overrides: Partial<UseCanvasCleanupInput> = {},
): UseCanvasCleanupInput {
  const wrap = document.createElement("div");
  const inside = document.createElement("button");
  wrap.append(inside);
  document.body.append(wrap);
  mounted.push(wrap);
  const viewers = emptyViewers();
  return {
    workspaceId: "workspace-1",
    projectId: "project-1",
    openGraphId: "graph-1",
    registry: {} as UseCanvasCleanupInput["registry"],
    running: false,
    localAuthoringEnabledRef: { current: true },
    authoredDocumentRef: {
      current: { name: "graph", nodes: [], edges: [], origins: [], agents: [] },
    },
    artifactViewersRef: { current: viewers },
    nodesRef: { current: [] },
    applyAuthoringCommands: vi.fn(),
    commitArtifactViewers: vi.fn(() => true),
    selectedNodeIdSet: new Set<string>(),
    selectedAgentIds: new Set<string>(),
    nodeInstanceStates: {},
    collapsedAppendices: new Set<string>(),
    configSections: {},
    cellImageNaturalSizes: new Map(),
    canvasSectionRef: { current: null },
    cellCanvasHandle: null,
    setPendingConnectionRoute: vi.fn(),
    engineConnectNotice: null,
    dismissEngineConnectNotice: vi.fn(),
    cleanupPanelOpen: false,
    setCleanupPanelOpen: vi.fn(),
    cleanupWrapRef: { current: wrap },
    ...overrides,
  };
}

/** A plan that changes one card and leaves the presentation object alone. */
function changedPlan(input: UseCanvasCleanupInput) {
  return {
    changed: true,
    graphCommands: [],
    nextArtifactViewers: input.artifactViewersRef.current,
    affectedCardCount: 2,
    experimentCount: 0,
    bounds: null,
    undoSnapshot: { tag: "cleanup-undo-snapshot" },
  };
}

/** Press a key on the window, as the keyboard would. */
async function pressEscape() {
  await React.act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
}

/** Point at an element, as a mouse would, capture phase included. */
async function pointerDownOn(target: HTMLElement) {
  await React.act(async () => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  });
}

afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
});

beforeEach(() => {
  vi.clearAllMocks();
  planner.planWorkbenchCanvasCleanup.mockReset();
});

describe("useCanvasCleanup panel dismissal", () => {
  it("closes on Escape and on an outside pointerdown, but not inside the wrap", async () => {
    const input = makeInput({ cleanupPanelOpen: true });
    const wrap = input.cleanupWrapRef.current!;
    await renderHook(useCanvasCleanup, input);

    await pressEscape();
    expect(input.setCleanupPanelOpen).toHaveBeenCalledWith(false);
    vi.mocked(input.setCleanupPanelOpen).mockClear();

    // A press on the panel's own body belongs to the panel.
    await pointerDownOn(wrap);
    const inside = wrap.firstElementChild as HTMLElement;
    await pointerDownOn(inside);
    expect(input.setCleanupPanelOpen).not.toHaveBeenCalled();

    // A press anywhere else gives it up.
    await pointerDownOn(document.body);
    expect(input.setCleanupPanelOpen).toHaveBeenCalledWith(false);
  });

  it("listens for neither while the panel is closed", async () => {
    const input = makeInput({ cleanupPanelOpen: false });
    await renderHook(useCanvasCleanup, input);

    await pressEscape();
    await pointerDownOn(document.body);
    expect(input.setCleanupPanelOpen).not.toHaveBeenCalled();
  });
});

describe("useCanvasCleanup history and toast", () => {
  it("resets the history when the open graph changes", async () => {
    const input = makeInput();
    planner.planWorkbenchCanvasCleanup.mockReturnValue(changedPlan(input));
    const { result, rerender } = await renderHook(useCanvasCleanup, input);
    expect(result.current.undoCount).toBe(0);

    await React.act(async () => {
      result.current.run("all");
    });
    expect(result.current.undoCount).toBe(1);
    expect(result.current.toast).not.toBeNull();

    await rerender({ ...input, openGraphId: "graph-2" });
    expect(result.current.undoCount).toBe(0);
    expect(result.current.toast).toBeNull();

    // Back on the first graph nothing was lost: the history stayed under its
    // own target key.
    await rerender({ ...input, openGraphId: "graph-1" });
    expect(result.current.undoCount).toBe(1);
  });

  it("hides the toast while the engine-connect notice stands", async () => {
    const input = makeInput();
    planner.planWorkbenchCanvasCleanup.mockReturnValue(changedPlan(input));
    const { result, rerender } = await renderHook(useCanvasCleanup, input);
    await React.act(async () => {
      result.current.run("all");
    });
    const toast = result.current.toast;
    expect(toast).not.toBeNull();

    await rerender({
      ...input,
      engineConnectNotice: {} as NonNullable<
        UseCanvasCleanupInput["engineConnectNotice"]
      >,
    });
    expect(result.current.toast).toBeNull();
    expect(result.current.undoCount).toBe(1);

    await rerender({ ...input, engineConnectNotice: null });
    expect(result.current.toast).not.toBeNull();
    expect(result.current.toast?.key).toBe(toast?.key);
  });

  it("dismissToast clears the toast and keeps the undo stack", async () => {
    const input = makeInput();
    planner.planWorkbenchCanvasCleanup.mockReturnValue(changedPlan(input));
    const { result } = await renderHook(useCanvasCleanup, input);
    await React.act(async () => {
      result.current.run("all");
    });
    expect(result.current.toast).not.toBeNull();

    await React.act(async () => {
      result.current.dismissToast();
    });
    expect(result.current.toast).toBeNull();
    expect(result.current.undoCount).toBe(1);
  });

  it("runs nothing without a registry, and nothing on a plan that changed nothing", async () => {
    const withoutRegistry = makeInput({ registry: undefined });
    const idle = await renderHook(useCanvasCleanup, withoutRegistry);
    await React.act(async () => {
      idle.result.current.run("all");
    });
    expect(planner.planWorkbenchCanvasCleanup).not.toHaveBeenCalled();
    expect(idle.result.current.undoCount).toBe(0);

    const input = makeInput();
    planner.planWorkbenchCanvasCleanup.mockReturnValue({
      ...changedPlan(input),
      changed: false,
    });
    const { result } = await renderHook(useCanvasCleanup, input);
    await React.act(async () => {
      result.current.run("all");
    });
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(result.current.undoCount).toBe(0);
    expect(result.current.toast).toBeNull();
  });
});
