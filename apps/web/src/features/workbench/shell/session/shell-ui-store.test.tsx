// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type { RunsDrawerTarget } from "./shell-ui-reducer";
import {
  createShellUiStore,
  selectCollapsedAppendices,
  selectContextualDiscovery,
  selectInspectedPipe,
  selectLibraryInsertAt,
  selectLibraryOpen,
  selectRunsTarget,
  selectShapesMenuOpen,
  type ShellUiStore,
} from "./shell-ui-store";
import { useShellUiSelector, useShellUiStore } from "./useShellUiStore";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Discovery = { readonly id: string };
type Menu = { readonly kind: "node"; readonly nodeId: string };

function routeFixture(): PendingConnectionRoute {
  return {
    connection: {
      source: "alpha",
      sourcePort: "out",
      target: "beta",
      targetPort: "in",
    },
    collectionMode: "direct",
    candidates: [],
    source: { nodeTitle: "Alpha", portName: "out", artifactType: "page" },
    target: { nodeTitle: "Beta", portName: "in", artifactType: "page" },
  };
}

describe("createShellUiStore", () => {
  it("notifies only when the reducer returned a new state", () => {
    const store = createShellUiStore<Discovery, Menu>();
    const listener = vi.fn();
    store.subscribe(listener);

    store.dispatch({ kind: "setCanvasUpload", status: null });
    expect(listener).not.toHaveBeenCalled();

    store.dispatch({ kind: "setCanvasUpload", status: "Uploading" });
    expect(listener).toHaveBeenCalledTimes(1);

    store.dispatch({ kind: "setCanvasUpload", status: "Uploading" });
    expect(listener).toHaveBeenCalledTimes(1);

    store.dispatch({ kind: "toggleShapesMenu" });
    expect(listener).toHaveBeenCalledTimes(2);
    store.dispatch({ kind: "setShapesMenuOpen", open: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stops notifying after unsubscribe", () => {
    const store = createShellUiStore<Discovery, Menu>();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.dispatch({ kind: "setCanvasUpload", status: "Uploading" });
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps actions referentially stable and runs the latest grid-panel handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const store = createShellUiStore<Discovery, Menu>({
      onCloseGridPanel: first,
    });
    const actions = store.actions;

    actions.toggleLibrary();
    expect(first).toHaveBeenCalledTimes(1);

    store.setOnCloseGridPanel(second);
    expect(store.actions).toBe(actions);
    actions.toggleShapesMenu();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("resolves a functional setPendingConnectionRoute against the latest state", () => {
    const store = createShellUiStore<Discovery, Menu>();
    const route = routeFixture();
    store.actions.setPendingConnectionRoute(route);
    store.actions.setPendingConnectionRoute((previous) =>
      previous ? { ...previous, refineEdgeId: "edge-1" } : null,
    );
    expect(store.getState().pendingConnectionRoute).toEqual({
      ...route,
      refineEdgeId: "edge-1",
    });

    store.actions.onAuthoringBatchApplied();
    expect(store.getState().pendingConnectionRoute).toBeNull();
  });

  it("derives selectInspectedPipe once per popover object", () => {
    const store = createShellUiStore<Discovery, Menu>();
    expect(selectInspectedPipe(store.getState())).toBeNull();

    store.actions.toggleInspectedPipe("g1", "p1", { x: 1, y: 2 });
    const first = selectInspectedPipe(store.getState());
    expect(first).toEqual({
      graphId: "g1",
      pipeId: "p1",
      anchor: { x: 1, y: 2 },
    });
    expect(selectInspectedPipe(store.getState())).toBe(first);

    store.dispatch({ kind: "setCanvasUpload", status: "Uploading" });
    expect(selectInspectedPipe(store.getState())).toBe(first);

    store.actions.closeInspectedPipe();
    expect(selectInspectedPipe(store.getState())).toBeNull();
  });

  it("orders a dispatch reentered from onCloseGridPanel", () => {
    const store = createShellUiStore<Discovery, Menu>({
      onCloseGridPanel: () => {
        store.actions.closeContextMenu();
      },
    });
    const seen: string[] = [];
    store.subscribe(() => {
      seen.push(store.getState().popover.kind);
    });

    store.actions.openContextMenu({ kind: "node", nodeId: "n1" });

    expect(seen).toEqual(["contextMenu", "none"]);
    expect(store.getState().popover.kind).toBe("none");
  });

  it("orders a dispatch reentered from a subscriber", () => {
    const store = createShellUiStore<Discovery, Menu>();
    let notified = 0;
    store.subscribe(() => {
      notified += 1;
      if (notified === 1) store.dispatch({ kind: "closeRuns" });
    });

    store.actions.openRuns({ nodeId: "n1", executionId: null });

    expect(notified).toBe(2);
    expect(store.getState().runsTarget).toBeNull();
  });
});

describe("useShellUiStore / useShellUiSelector", () => {
  const mounted: { root: Root; container: HTMLElement }[] = [];

  afterEach(async () => {
    while (mounted.length > 0) {
      const entry = mounted.pop();
      if (!entry) break;
      await act(async () => entry.root.unmount());
      entry.container.remove();
    }
  });

  async function mount(
    element: React.ReactElement,
  ): Promise<(next: React.ReactElement) => Promise<void>> {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () => {
      root.render(element);
    });
    return async (next) => {
      await act(async () => {
        root.render(next);
      });
    };
  }

  it("does not re-render the owner when actions fire", async () => {
    let renders = 0;
    let captured: ShellUiStore<Discovery, Menu> | null = null;
    function Owner() {
      renders += 1;
      captured = useShellUiStore<Discovery, Menu>({
        onCloseGridPanel: () => {},
      });
      return null;
    }
    await mount(<Owner />);
    const store = captured as ShellUiStore<Discovery, Menu> | null;
    expect(store).not.toBeNull();
    const baseline = renders;

    await act(async () => {
      store!.actions.toggleLibrary();
      store!.actions.setCanvasUpload("Uploading");
      store!.actions.openContextMenu({ kind: "node", nodeId: "n1" });
      store!.actions.openRuns({ nodeId: null, executionId: null });
    });

    expect(renders).toBe(baseline);
    expect(store!.getState().canvasUpload).toBe("Uploading");
    expect(store!.getState().runsTarget).not.toBeNull();
  });

  it("re-renders a runs consumer only for runs changes", async () => {
    const store = createShellUiStore<Discovery, Menu>();
    let renders = 0;
    let target: RunsDrawerTarget | null = null;
    function RunsConsumer() {
      renders += 1;
      target = useShellUiSelector(store, selectRunsTarget);
      return null;
    }
    await mount(<RunsConsumer />);
    const baseline = renders;

    await act(async () => {
      store.actions.toggleLibrary({ x: 1, y: 2 });
      store.actions.toggleShapesMenu();
      store.actions.setCanvasUpload("Uploading");
      store.actions.openContextualDiscovery({ id: "d1" });
      store.actions.toggleInspectedPipe("g1", "p1", { x: 0, y: 0 });
      store.actions.openContextMenu({ kind: "node", nodeId: "n1" });
      store.actions.toggleAppendix("card-1");
    });
    expect(renders).toBe(baseline);
    expect(selectLibraryOpen(store.getState())).toBe(false);
    expect(selectShapesMenuOpen(store.getState())).toBe(false);
    expect(selectContextualDiscovery(store.getState())).toBeNull();
    expect(selectLibraryInsertAt(store.getState())).toBeNull();
    expect(selectCollapsedAppendices(store.getState()).has("card-1")).toBe(
      true,
    );

    await act(async () => {
      store.actions.openRuns({ nodeId: "n1", executionId: null });
    });
    expect(renders).toBe(baseline + 1);
    expect(target).toEqual({ nodeId: "n1", executionId: null });

    await act(async () => {
      store.actions.closeRuns();
    });
    expect(renders).toBe(baseline + 2);
    expect(target).toBeNull();
  });

  it("re-renders an inspected-pipe consumer only for its slice without looping", async () => {
    const store = createShellUiStore<Discovery, Menu>();
    let renders = 0;
    let pipe = selectInspectedPipe(store.getState());
    function PipeConsumer() {
      renders += 1;
      pipe = useShellUiSelector(store, selectInspectedPipe);
      return null;
    }
    await mount(<PipeConsumer />);
    const baseline = renders;

    await act(async () => {
      store.actions.toggleLibrary();
      store.actions.setCanvasUpload("Uploading");
      store.actions.openRuns({ nodeId: null, executionId: "e1" });
      store.actions.openContextMenu({ kind: "node", nodeId: "n1" });
    });
    expect(renders).toBe(baseline);
    expect(pipe).toBeNull();

    await act(async () => {
      store.actions.toggleInspectedPipe("g1", "p1", { x: 3, y: 4 });
    });
    expect(renders).toBe(baseline + 1);
    expect(pipe).toEqual({
      graphId: "g1",
      pipeId: "p1",
      anchor: { x: 3, y: 4 },
    });

    // An unrelated state change re-snapshots the selector; the cached
    // derivation keeps the snapshot Object.is-stable, so no re-render.
    await act(async () => {
      store.dispatch({ kind: "setCanvasUpload", status: "Done" });
    });
    expect(renders).toBe(baseline + 1);

    await act(async () => {
      store.actions.closeInspectedPipe();
    });
    expect(renders).toBe(baseline + 2);
    expect(pipe).toBeNull();
  });

  it("syncs a changed onCloseGridPanel without recreating the store", async () => {
    const first = vi.fn();
    const second = vi.fn();
    let renders = 0;
    let storeA: ShellUiStore<Discovery, Menu> | null = null;
    let storeB: ShellUiStore<Discovery, Menu> | null = null;
    function Owner({ handler }: { handler: () => void }) {
      renders += 1;
      const store = useShellUiStore<Discovery, Menu>({
        onCloseGridPanel: handler,
      });
      if (renders === 1) storeA = store;
      storeB = store;
      return null;
    }
    const rerender = await mount(<Owner handler={first} />);
    expect(renders).toBe(1);
    await rerender(<Owner handler={second} />);
    expect(renders).toBe(2);
    expect(storeA).toBe(storeB);

    const store = storeA as ShellUiStore<Discovery, Menu> | null;
    expect(store).not.toBeNull();
    await act(async () => {
      store!.actions.toggleLibrary();
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("evaluates reentrant functional setPendingConnectionRoute updaters at dequeue time", () => {
    const store = createShellUiStore<Discovery, Menu>();
    const route = {
      connection: {
        source: "n1",
        target: "n2",
        sourcePort: "out",
        targetPort: "in",
      },
      candidates: [],
    } as unknown as Parameters<
      typeof store.actions.setPendingConnectionRoute
    >[0];
    const observed: Array<string | null> = [];
    let triggered = false;

    store.subscribe(() => {
      const current = store.getState().pendingConnectionRoute;
      observed.push(
        current
          ? ((current as { refineEdgeId?: string }).refineEdgeId ?? "initial")
          : null,
      );
      if (!triggered) {
        triggered = true;
        store.actions.setPendingConnectionRoute(route);
        store.actions.setPendingConnectionRoute((prev) =>
          prev
            ? ({
                ...prev,
                refineEdgeId: "edge-x",
              } as typeof prev)
            : null,
        );
      }
    });

    store.actions.setCanvasUpload("kickoff");
    expect(observed).toEqual([null, "initial", "edge-x"]);
    expect(
      (
        store.getState().pendingConnectionRoute as {
          refineEdgeId?: string;
        } | null
      )?.refineEdgeId,
    ).toBe("edge-x");
  });
});
