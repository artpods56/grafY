import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import {
  initialShellUiState,
  shellUiReducer,
  type PendingFolderDropState,
  type ShellUiAction,
  type ShellUiEffect,
  type ShellUiState,
} from "./shell-ui-reducer";

type Discovery = { readonly id: string };
type Menu = { readonly kind: "node"; readonly nodeId: string };
type State = ShellUiState<Discovery, Menu>;
type Action = ShellUiAction<Discovery, Menu>;

const reducer = shellUiReducer<Discovery, Menu>;
const externalCloses: ShellUiEffect[] = [{ kind: "closeGridPanel" }];

function freshState(patch: Partial<State> = {}): State {
  return { ...initialShellUiState<Discovery, Menu>(), ...patch };
}

function transition(state: State, action: Action) {
  return runEffectReducer(reducer, state, action);
}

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

function folderDrop(): PendingFolderDropState {
  return {
    drop: { folderName: "Photos", groups: [], canPlaceAll: true },
    destination: { kind: "canvas", point: { x: 12, y: 40 } },
  };
}

describe("shellUiReducer", () => {
  it("starts with nothing open", () => {
    const state = initialShellUiState();
    expect(state.popover).toEqual({ kind: "none" });
    expect(state.collapsedAppendices.size).toBe(0);
    expect(state.configSections).toEqual({});
    expect(state.canvasUpload).toBeNull();
    expect(state.pendingConnectionRoute).toBeNull();
    expect(state.pendingFolderDrop).toBeNull();
    expect(state.runsTarget).toBeNull();
  });

  describe("card view state", () => {
    it("opens and closes one card's config section without touching another's", () => {
      const opened = transition(freshState(), {
        kind: "setConfigSection",
        cardId: "card-1",
        sectionKey: "advanced",
        open: true,
      });
      expect(opened.state.configSections).toEqual({
        "card-1": { advanced: true },
      });
      const nested = transition(opened.state, {
        kind: "setConfigSection",
        cardId: "card-1",
        sectionKey: "object:style",
        open: true,
      });
      const closed = transition(nested.state, {
        kind: "setConfigSection",
        cardId: "card-1",
        sectionKey: "advanced",
        open: false,
      });
      expect(closed.state.configSections).toEqual({
        "card-1": { advanced: false, "object:style": true },
      });
      const same = transition(closed.state, {
        kind: "setConfigSection",
        cardId: "card-1",
        sectionKey: "advanced",
        open: false,
      });
      expect(same.state).toBe(closed.state);
      expect(same.effects).toEqual([]);
    });

    it("toggles appendix membership", () => {
      const once = transition(freshState(), {
        kind: "toggleAppendix",
        cardId: "card-1",
      });
      expect([...once.state.collapsedAppendices]).toEqual(["card-1"]);
      const twice = transition(once.state, {
        kind: "toggleAppendix",
        cardId: "card-1",
      });
      expect(twice.state.collapsedAppendices.size).toBe(0);
      const other = transition(once.state, {
        kind: "toggleAppendix",
        cardId: "card-2",
      });
      expect([...other.state.collapsedAppendices].sort()).toEqual([
        "card-1",
        "card-2",
      ]);
    });
  });

  describe("popovers", () => {
    const anchor = { x: 8, y: 9 };
    const session: Discovery = { id: "discovery" };
    const request: Menu = { kind: "node", nodeId: "alpha" };

    it("opens the library and the shapes menu exclusively", () => {
      const opened = transition(freshState(), {
        kind: "toggleLibrary",
        insertAt: anchor,
      });
      expect(opened.state.popover).toEqual({
        kind: "library",
        insertAt: anchor,
      });
      expect(opened.effects).toEqual(externalCloses);

      const shapes = transition(opened.state, { kind: "toggleShapesMenu" });
      expect(shapes.state.popover).toEqual({ kind: "shapesMenu" });
      expect(shapes.effects).toEqual(externalCloses);

      const closed = transition(shapes.state, { kind: "toggleShapesMenu" });
      expect(closed.state.popover).toEqual({ kind: "none" });
      expect(closed.effects).toEqual([]);

      const reopened = transition(closed.state, {
        kind: "setShapesMenuOpen",
        open: true,
      });
      expect(reopened.state.popover).toEqual({ kind: "shapesMenu" });
      expect(reopened.effects).toEqual(externalCloses);
      const again = transition(reopened.state, {
        kind: "setShapesMenuOpen",
        open: true,
      });
      expect(again.state).toBe(reopened.state);
      expect(again.effects).toEqual(externalCloses);
    });

    it("closes a popover only when that popover is the one open", () => {
      const library = transition(freshState(), {
        kind: "setLibraryOpen",
        open: true,
        insertAt: anchor,
      });
      const falseShapes = transition(library.state, {
        kind: "setShapesMenuOpen",
        open: false,
      });
      expect(falseShapes.state).toBe(library.state);
      expect(falseShapes.effects).toEqual([]);

      const samePoint = transition(library.state, {
        kind: "setLibraryOpen",
        open: true,
        insertAt: { x: anchor.x, y: anchor.y },
      });
      expect(samePoint.state).toBe(library.state);
      expect(samePoint.effects).toEqual(externalCloses);

      const moved = transition(library.state, {
        kind: "setLibraryOpen",
        open: true,
        insertAt: { x: 0, y: 1 },
      });
      expect(moved.state.popover).toEqual({
        kind: "library",
        insertAt: { x: 0, y: 1 },
      });

      const shut = transition(moved.state, {
        kind: "setLibraryOpen",
        open: false,
      });
      expect(shut.state.popover).toEqual({ kind: "none" });
      expect(shut.effects).toEqual([]);

      const fromShapes = transition(shut.state, { kind: "toggleLibrary" });
      expect(fromShapes.state.popover).toEqual({
        kind: "library",
        insertAt: null,
      });
      const toggledShut = transition(fromShapes.state, {
        kind: "toggleLibrary",
        insertAt: anchor,
      });
      expect(toggledShut.state.popover).toEqual({ kind: "none" });
      expect(toggledShut.effects).toEqual([]);
    });

    it("walks discovery, pipe inspection, and the context menu", () => {
      const result = runEffectSequence(reducer, freshState(), [
        { kind: "openContextualDiscovery", session },
        { kind: "openContextualDiscovery", session },
        {
          kind: "toggleInspectedPipe",
          graphId: "graph-1",
          pipeId: "pipe-1",
          anchor,
        },
        { kind: "closeContextualDiscovery" },
        { kind: "pruneInspectedPipes", pipeIds: ["pipe-2"] },
        {
          kind: "toggleInspectedPipe",
          graphId: null,
          pipeId: "pipe-2",
          anchor,
        },
        { kind: "pruneInspectedPipes", pipeIds: ["pipe-2"] },
        { kind: "openContextMenu", request },
        { kind: "closeInspectedPipe" },
        { kind: "closeContextMenu" },
        { kind: "closeContextMenu" },
      ]);
      expect(result.state.popover).toEqual({ kind: "none" });
      expect(result.effects).toEqual(externalCloses);
    });

    it("toggles the same inspected pipe shut and ignores a foreign close", () => {
      const opened = transition(freshState(), {
        kind: "toggleInspectedPipe",
        graphId: "graph-1",
        pipeId: "pipe-1",
        anchor,
      });
      expect(opened.effects).toEqual([]);
      expect(opened.state.popover).toEqual({
        kind: "inspectedPipe",
        graphId: "graph-1",
        pipeId: "pipe-1",
        anchor,
      });
      const shut = transition(opened.state, {
        kind: "toggleInspectedPipe",
        graphId: "graph-1",
        pipeId: "pipe-1",
        anchor: { x: 0, y: 0 },
      });
      expect(shut.state.popover).toEqual({ kind: "none" });
      const menu = transition(freshState(), {
        kind: "openContextMenu",
        request,
      });
      const ignored = transition(menu.state, { kind: "closeInspectedPipe" });
      expect(ignored.state).toBe(menu.state);
      const closed = transition(menu.state, { kind: "closeContextMenu" });
      expect(closed.state.popover).toEqual({ kind: "none" });
    });

    it("closes every popover and, unless asked not to, the external panels", () => {
      const menu = transition(freshState(), {
        kind: "openContextMenu",
        request,
      });
      const kept = transition(menu.state, {
        kind: "closeAllPopovers",
        closeExternal: false,
      });
      expect(kept.state.popover).toEqual({ kind: "none" });
      expect(kept.effects).toEqual([]);
      const none = transition(kept.state, { kind: "closeAllPopovers" });
      expect(none.state).toBe(kept.state);
      expect(none.effects).toEqual(externalCloses);
      const discovery = transition(freshState(), {
        kind: "openContextualDiscovery",
        session,
      });
      const all = transition(discovery.state, { kind: "closeAllPopovers" });
      expect(all.state.popover).toEqual({ kind: "none" });
      expect(all.effects).toEqual(externalCloses);
    });
  });

  describe("dialogs and upload", () => {
    it("stores and clears the connection and folder dialogs", () => {
      const route = routeFixture();
      const drop = folderDrop();
      const inputDrop: PendingFolderDropState = {
        drop: drop.drop,
        destination: {
          kind: "input",
          target: { nodeId: "alpha", portName: "in", plugId: null },
        },
      };
      const result = runEffectSequence(reducer, freshState(), [
        { kind: "setPendingConnectionRoute", route },
        { kind: "setPendingConnectionRoute", route },
        { kind: "setPendingFolderDrop", drop },
        { kind: "setPendingFolderDrop", drop: inputDrop },
        { kind: "setCanvasUpload", status: "Uploading 1 of 1…" },
        { kind: "setCanvasUpload", status: "Uploading 1 of 1…" },
        { kind: "setCanvasUpload", status: null },
        { kind: "setPendingConnectionRoute", route: null },
        { kind: "setPendingFolderDrop", drop: null },
      ]);
      expect(result.state.pendingConnectionRoute).toBeNull();
      expect(result.state.pendingFolderDrop).toBeNull();
      expect(result.state.canvasUpload).toBeNull();
      expect(result.effects).toEqual([]);
    });

    it("drops a pending route once an authoring batch lands, and keeps the rest", () => {
      const state = freshState({
        pendingConnectionRoute: routeFixture(),
        pendingFolderDrop: folderDrop(),
        canvasUpload: "Uploading 1 of 2…",
        collapsedAppendices: new Set(["alpha"]),
        popover: { kind: "library", insertAt: { x: 1, y: 1 } },
      });
      const result = transition(state, { kind: "authoringBatchApplied" });
      expect(result.state.pendingConnectionRoute).toBeNull();
      expect(result.state.pendingFolderDrop).toBe(state.pendingFolderDrop);
      expect(result.state.canvasUpload).toBe("Uploading 1 of 2…");
      expect([...result.state.collapsedAppendices]).toEqual(["alpha"]);
      expect(result.state.popover).toBe(state.popover);
      expect(result.effects).toEqual([]);
      const idle = transition(result.state, { kind: "authoringBatchApplied" });
      expect(idle.state).toBe(result.state);
    });
  });

  describe("the Runs drawer", () => {
    const target = { nodeId: "node-1", executionId: null };

    it("opens on a target, then closes independently", () => {
      const opened = transition(freshState(), { kind: "openRuns", target });
      expect(opened.state.runsTarget).toEqual(target);
      expect(opened.effects).toEqual([]);

      const closed = transition(opened.state, { kind: "closeRuns" });
      expect(closed.state.runsTarget).toBeNull();
      expect(closed.effects).toEqual([]);
      expect(transition(closed.state, { kind: "closeRuns" }).state).toBe(
        closed.state,
      );
    });

    it("forgets the target when the Project changes", () => {
      const opened = transition(freshState(), { kind: "openRuns", target });
      const reset = transition(opened.state, { kind: "resetForProject" });
      expect(reset.state.runsTarget).toBeNull();
      expect(transition(reset.state, { kind: "resetForProject" }).state).toBe(
        reset.state,
      );
    });
  });
});
