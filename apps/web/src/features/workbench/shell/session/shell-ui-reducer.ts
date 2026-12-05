import type { ExecEffect } from "@/lib/state/effect-reducer";

import type { ArtifactDropTarget } from "../../artifacts/artifact-drop";
import type { PendingFolderDrop } from "../../artifacts/ArtifactFolderDropDialog";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type { XYPosition } from "../../authoring/types";

/**
 * What the shell shows around the canvas, kept apart from the authored
 * document: the one popover slot (opening one closes the others), card view
 * folds, the upload line, the two pending dialogs and the Runs drawer.
 *
 * Discovery sessions and context-menu requests stay generic so this module
 * needs neither the canvas nor the menu that own those shapes.
 */
export interface PendingFolderDropState {
  readonly drop: PendingFolderDrop;
  readonly destination:
    | { readonly kind: "canvas"; readonly point: XYPosition }
    | { readonly kind: "input"; readonly target: ArtifactDropTarget };
}

export interface InspectedPipeState {
  readonly graphId: string | null;
  readonly pipeId: string;
  readonly anchor: XYPosition;
}

/** Which Runs the drawer lists: one node's, or the whole Graph's. */
export interface RunsDrawerTarget {
  readonly nodeId: string | null;
  readonly executionId: string | null;
}

export type CanvasPopoverState<TDiscovery = unknown, TContextMenu = unknown> =
  | { readonly kind: "none" }
  | { readonly kind: "library"; readonly insertAt: XYPosition | null }
  | { readonly kind: "shapesMenu" }
  | { readonly kind: "contextualDiscovery"; readonly session: TDiscovery }
  | {
      readonly kind: "inspectedPipe";
      readonly graphId: string | null;
      readonly pipeId: string;
      readonly anchor: XYPosition;
    }
  | { readonly kind: "contextMenu"; readonly request: TContextMenu };

export interface ShellUiState<TDiscovery = unknown, TContextMenu = unknown> {
  readonly collapsedAppendices: ReadonlySet<string>;
  /**
   * Config sections a person opened or closed on a card — a group, the
   * advanced fold, a nested object — by node id, then by section key. Only a
   * view of the card: it never reaches the document.
   */
  readonly configSections: Readonly<
    Record<string, Readonly<Record<string, boolean>>>
  >;
  readonly canvasUpload: string | null;
  readonly popover: CanvasPopoverState<TDiscovery, TContextMenu>;
  readonly pendingConnectionRoute: PendingConnectionRoute | null;
  readonly pendingFolderDrop: PendingFolderDropState | null;
  readonly runsTarget: RunsDrawerTarget | null;
}

export type ShellUiAction<TDiscovery = unknown, TContextMenu = unknown> =
  | { readonly kind: "toggleAppendix"; readonly cardId: string }
  | {
      readonly kind: "setConfigSection";
      readonly cardId: string;
      readonly sectionKey: string;
      readonly open: boolean;
    }
  | { readonly kind: "setCanvasUpload"; readonly status: string | null }
  | {
      readonly kind: "toggleLibrary";
      readonly insertAt?: XYPosition | null;
    }
  | {
      readonly kind: "setLibraryOpen";
      readonly open: boolean;
      readonly insertAt?: XYPosition | null;
    }
  | { readonly kind: "toggleShapesMenu" }
  | { readonly kind: "setShapesMenuOpen"; readonly open: boolean }
  | { readonly kind: "openContextualDiscovery"; readonly session: TDiscovery }
  | { readonly kind: "closeContextualDiscovery" }
  | {
      readonly kind: "toggleInspectedPipe";
      readonly graphId: string | null;
      readonly pipeId: string;
      readonly anchor: XYPosition;
    }
  | { readonly kind: "closeInspectedPipe" }
  | {
      readonly kind: "pruneInspectedPipes";
      readonly pipeIds: readonly string[];
    }
  | { readonly kind: "openContextMenu"; readonly request: TContextMenu }
  | { readonly kind: "closeContextMenu" }
  | { readonly kind: "closeAllPopovers"; readonly closeExternal?: boolean }
  | {
      readonly kind: "setPendingConnectionRoute";
      readonly route: PendingConnectionRoute | null;
    }
  | {
      readonly kind: "setPendingFolderDrop";
      readonly drop: PendingFolderDropState | null;
    }
  /** An authoring batch landed: a route chosen against the old graph is stale. */
  | { readonly kind: "authoringBatchApplied" }
  | { readonly kind: "openRuns"; readonly target: RunsDrawerTarget }
  | { readonly kind: "closeRuns" }
  | { readonly kind: "resetForProject" };

export type ShellUiEffect = { readonly kind: "closeGridPanel" };

const EMPTY_IDS: ReadonlySet<string> = new Set();
const EMPTY_CONFIG_SECTIONS: ShellUiState["configSections"] = {};
const CLOSED_POPOVER: { readonly kind: "none" } = { kind: "none" };
const SHAPES_POPOVER: { readonly kind: "shapesMenu" } = { kind: "shapesMenu" };

export function initialShellUiState<
  TDiscovery = unknown,
  TContextMenu = unknown,
>(): ShellUiState<TDiscovery, TContextMenu> {
  return {
    collapsedAppendices: EMPTY_IDS,
    configSections: EMPTY_CONFIG_SECTIONS,
    canvasUpload: null,
    popover: CLOSED_POPOVER,
    pendingConnectionRoute: null,
    pendingFolderDrop: null,
    runsTarget: null,
  };
}

type ShellUiExec = ExecEffect<ShellUiEffect>;

export function shellUiReducer<TDiscovery = unknown, TContextMenu = unknown>(
  state: ShellUiState<TDiscovery, TContextMenu>,
  action: ShellUiAction<TDiscovery, TContextMenu>,
  exec: ShellUiExec,
): ShellUiState<TDiscovery, TContextMenu> {
  switch (action.kind) {
    case "toggleAppendix":
      return {
        ...state,
        collapsedAppendices: toggledSet(
          state.collapsedAppendices,
          action.cardId,
        ),
      };
    case "setConfigSection": {
      const card = state.configSections[action.cardId];
      if (card?.[action.sectionKey] === action.open) return state;
      return {
        ...state,
        configSections: {
          ...state.configSections,
          [action.cardId]: { ...card, [action.sectionKey]: action.open },
        },
      };
    }
    case "setCanvasUpload":
      if (action.status === state.canvasUpload) return state;
      return { ...state, canvasUpload: action.status };
    case "toggleLibrary":
      if (state.popover.kind === "library") {
        return { ...state, popover: CLOSED_POPOVER };
      }
      return openExclusivePopover(state, libraryPopover(action.insertAt), exec);
    case "setLibraryOpen":
      if (!action.open) return closePopoverKind(state, "library");
      return openLibrary(state, action.insertAt, exec);
    case "toggleShapesMenu":
      if (state.popover.kind === "shapesMenu") {
        return { ...state, popover: CLOSED_POPOVER };
      }
      return openExclusivePopover(state, SHAPES_POPOVER, exec);
    case "setShapesMenuOpen":
      if (!action.open) return closePopoverKind(state, "shapesMenu");
      return openExclusivePopover(state, SHAPES_POPOVER, exec);
    case "openContextualDiscovery":
      if (
        state.popover.kind === "contextualDiscovery" &&
        Object.is(state.popover.session, action.session)
      ) {
        return state;
      }
      return {
        ...state,
        popover: { kind: "contextualDiscovery", session: action.session },
      };
    case "closeContextualDiscovery":
      return closePopoverKind(state, "contextualDiscovery");
    case "toggleInspectedPipe":
      if (
        state.popover.kind === "inspectedPipe" &&
        state.popover.pipeId === action.pipeId
      ) {
        return { ...state, popover: CLOSED_POPOVER };
      }
      return {
        ...state,
        popover: {
          kind: "inspectedPipe",
          graphId: action.graphId,
          pipeId: action.pipeId,
          anchor: action.anchor,
        },
      };
    case "closeInspectedPipe":
      return closePopoverKind(state, "inspectedPipe");
    case "pruneInspectedPipes":
      if (
        state.popover.kind === "inspectedPipe" &&
        action.pipeIds.includes(state.popover.pipeId)
      ) {
        return { ...state, popover: CLOSED_POPOVER };
      }
      return state;
    case "openContextMenu":
      return openExclusivePopover(
        state,
        { kind: "contextMenu", request: action.request },
        exec,
      );
    case "closeContextMenu":
      return closePopoverKind(state, "contextMenu");
    case "closeAllPopovers":
      if (action.closeExternal !== false) exec({ kind: "closeGridPanel" });
      if (state.popover.kind === "none") return state;
      return { ...state, popover: CLOSED_POPOVER };
    case "setPendingConnectionRoute":
      if (action.route === state.pendingConnectionRoute) return state;
      return { ...state, pendingConnectionRoute: action.route };
    case "setPendingFolderDrop":
      if (action.drop === state.pendingFolderDrop) return state;
      return { ...state, pendingFolderDrop: action.drop };
    case "authoringBatchApplied":
      if (state.pendingConnectionRoute === null) return state;
      return { ...state, pendingConnectionRoute: null };
    case "openRuns":
      return { ...state, runsTarget: action.target };
    case "closeRuns":
      if (state.runsTarget === null) return state;
      return { ...state, runsTarget: null };
    case "resetForProject":
      if (state.runsTarget === null) return state;
      return { ...state, runsTarget: null };
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

function openLibrary<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
  insertAt: XYPosition | null | undefined,
  exec: ShellUiExec,
): ShellUiState<TDiscovery, TContextMenu> {
  const nextInsertAt = insertAt ?? null;
  const unchanged =
    state.popover.kind === "library" &&
    samePoint(state.popover.insertAt, nextInsertAt);
  exec({ kind: "closeGridPanel" });
  if (unchanged) return state;
  return { ...state, popover: libraryPopover(nextInsertAt) };
}

function openExclusivePopover<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
  popover: CanvasPopoverState<TDiscovery, TContextMenu>,
  exec: ShellUiExec,
): ShellUiState<TDiscovery, TContextMenu> {
  exec({ kind: "closeGridPanel" });
  if (state.popover.kind === "shapesMenu" && popover.kind === "shapesMenu") {
    return state;
  }
  return { ...state, popover };
}

function closePopoverKind<TDiscovery, TContextMenu>(
  state: ShellUiState<TDiscovery, TContextMenu>,
  kind: CanvasPopoverState<TDiscovery, TContextMenu>["kind"],
): ShellUiState<TDiscovery, TContextMenu> {
  if (state.popover.kind !== kind) return state;
  return { ...state, popover: CLOSED_POPOVER };
}

function libraryPopover(insertAt: XYPosition | null | undefined): {
  readonly kind: "library";
  readonly insertAt: XYPosition | null;
} {
  return { kind: "library", insertAt: insertAt ?? null };
}

function samePoint(left: XYPosition | null, right: XYPosition | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return left.x === right.x && left.y === right.y;
}

function toggledSet(
  current: ReadonlySet<string>,
  id: string,
): ReadonlySet<string> {
  const next = new Set(current);
  if (!next.delete(id)) next.add(id);
  return next;
}
