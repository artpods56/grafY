import { t } from "@/lib/i18n";
import type { NodeRegistry } from "@/lib/api";
import type { ExecEffect } from "@/lib/state/effect-reducer";

import {
  shouldBlockAuthoringCommand,
  type AuthoringCommandOptions,
} from "./authoring-command-guard";
import {
  collectionModeRepairCommands,
  foldCollectionModeRepairs,
} from "./edge-collection-modes";
import type { AuthoredGraphDocument, GraphCommand } from "./graph-document";
import {
  reduceWorkbenchAuthoringState,
  type NodeOverlays,
} from "./graph-document-adapter";
import type { XYPosition } from "./types";

/**
 * Pure authoring state for the Project's canvas: the document, its node
 * overlays, what is selected of each kind and drag overrides. What the shell shows around
 * the canvas (popovers, dialogs, card folds) lives in
 * `shell/session/shell-ui-reducer.ts`.
 */

export interface WorkbenchAuthoringState {
  readonly document: AuthoredGraphDocument;
  readonly nodeOverlays: NodeOverlays;
  readonly error: string | null;
  readonly selectedNodeIds: ReadonlySet<string>;
  readonly selectedEdgeIds: ReadonlySet<string>;
  readonly selectedCardIds: ReadonlySet<string>;
  readonly selectedNoteIds: ReadonlySet<string>;
  readonly selectedGraphIds: ReadonlySet<string>;
  readonly positionOverrides: Readonly<Record<string, XYPosition>>;
  readonly fitRevision: number;
}

export type WorkbenchAuthoringAction =
  | {
      readonly kind: "applyCommands";
      readonly commands: readonly GraphCommand[];
      readonly options?: AuthoringCommandOptions;
      readonly localAuthoringEnabled: boolean;
      readonly blockedMessage: string;
      readonly nodeRegistry: NodeRegistry | null;
    }
  | {
      readonly kind: "replaceDocument";
      readonly document: AuthoredGraphDocument;
      readonly nodeOverlays?: NodeOverlays;
    }
  | { readonly kind: "updateOverlays"; readonly update: NodeOverlays }
  | {
      readonly kind: "applyNodesSnapshot";
      readonly selectedNodeIds: ReadonlySet<string>;
      readonly positionOverrides: Readonly<Record<string, XYPosition>>;
      readonly nodeOverlays: NodeOverlays;
    }
  | { readonly kind: "setSelectedNodeIds"; readonly ids: ReadonlySet<string> }
  | { readonly kind: "setSelectedEdgeIds"; readonly ids: ReadonlySet<string> }
  | { readonly kind: "setSelectedCardIds"; readonly ids: ReadonlySet<string> }
  | { readonly kind: "setSelectedNoteIds"; readonly ids: ReadonlySet<string> }
  | { readonly kind: "setSelectedGraphIds"; readonly ids: ReadonlySet<string> }
  | {
      readonly kind: "setPositionOverrides";
      readonly overrides: Readonly<Record<string, XYPosition>>;
    }
  | { readonly kind: "requestCanvasRefit" }
  | { readonly kind: "clearError" }
  | { readonly kind: "dismissError"; readonly message: string };

export type WorkbenchAuthoringEffect =
  | { readonly kind: "reportBlockedError"; readonly message: string }
  | { readonly kind: "clearRunError" }
  | {
      readonly kind: "syncRoomCommands";
      readonly commands: readonly GraphCommand[];
      readonly before: AuthoredGraphDocument;
    }
  /** A batch was accepted into the document (not blocked, not refused). */
  | { readonly kind: "batchApplied" };

export const DEFAULT_AUTHORED_DOCUMENT: AuthoredGraphDocument = {
  // A new Project's name until someone names it; must equal NEW_GRAPH_NAME, or
  // an untouched draft would count as edited and save itself.
  name: t("project.untitled"),
  graphs: [],
  nodes: [],
  edges: [],
  origins: [],
  cards: [],
  bindings: [],
  notes: [],
  views: [],
};

const EMPTY_IDS: ReadonlySet<string> = new Set();
const EMPTY_OVERRIDES: Readonly<Record<string, XYPosition>> = {};
const EMPTY_OVERLAYS: NodeOverlays = {};

export function initialWorkbenchAuthoringState(): WorkbenchAuthoringState {
  return {
    document: DEFAULT_AUTHORED_DOCUMENT,
    nodeOverlays: EMPTY_OVERLAYS,
    error: null,
    selectedNodeIds: EMPTY_IDS,
    selectedEdgeIds: EMPTY_IDS,
    selectedCardIds: EMPTY_IDS,
    selectedNoteIds: EMPTY_IDS,
    selectedGraphIds: EMPTY_IDS,
    positionOverrides: EMPTY_OVERRIDES,
    fitRevision: 0,
  };
}

type AuthoringExec = ExecEffect<WorkbenchAuthoringEffect>;

export function workbenchAuthoringReducer(
  state: WorkbenchAuthoringState,
  action: WorkbenchAuthoringAction,
  exec: AuthoringExec,
): WorkbenchAuthoringState {
  switch (action.kind) {
    case "applyCommands":
      return applyCommands(state, action, exec);
    case "replaceDocument":
      return replaceDocument(state, action);
    case "updateOverlays":
      if (action.update === state.nodeOverlays) return state;
      return { ...state, nodeOverlays: action.update };
    case "applyNodesSnapshot":
      if (
        sameStringSet(action.selectedNodeIds, state.selectedNodeIds) &&
        action.positionOverrides === state.positionOverrides &&
        action.nodeOverlays === state.nodeOverlays
      ) {
        return state;
      }
      return {
        ...state,
        selectedNodeIds: sameStringSet(
          action.selectedNodeIds,
          state.selectedNodeIds,
        )
          ? state.selectedNodeIds
          : action.selectedNodeIds,
        positionOverrides: action.positionOverrides,
        nodeOverlays: action.nodeOverlays,
      };
    case "setSelectedNodeIds":
      if (sameStringSet(action.ids, state.selectedNodeIds)) return state;
      return { ...state, selectedNodeIds: action.ids };
    case "setSelectedEdgeIds":
      if (sameStringSet(action.ids, state.selectedEdgeIds)) return state;
      return { ...state, selectedEdgeIds: action.ids };
    case "setSelectedCardIds":
      if (sameStringSet(action.ids, state.selectedCardIds)) return state;
      return { ...state, selectedCardIds: action.ids };
    case "setSelectedNoteIds":
      if (sameStringSet(action.ids, state.selectedNoteIds)) return state;
      return { ...state, selectedNoteIds: action.ids };
    case "setSelectedGraphIds":
      if (sameStringSet(action.ids, state.selectedGraphIds)) return state;
      return { ...state, selectedGraphIds: action.ids };
    case "setPositionOverrides":
      if (action.overrides === state.positionOverrides) return state;
      return { ...state, positionOverrides: action.overrides };
    case "requestCanvasRefit":
      return { ...state, fitRevision: state.fitRevision + 1 };
    case "clearError":
      if (state.error === null) return state;
      return { ...state, error: null };
    case "dismissError":
      if (state.error !== action.message) return state;
      return { ...state, error: null };
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

function sameStringSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const id of left) {
    if (!right.has(id)) return false;
  }
  return true;
}

function applyCommands(
  state: WorkbenchAuthoringState,
  action: Extract<WorkbenchAuthoringAction, { kind: "applyCommands" }>,
  exec: AuthoringExec,
): WorkbenchAuthoringState {
  if (action.commands.length === 0) return state;
  if (
    shouldBlockAuthoringCommand(action.localAuthoringEnabled, action.options)
  ) {
    exec({ kind: "reportBlockedError", message: action.blockedMessage });
    return state;
  }

  const reduced = reduceWorkbenchAuthoringState(
    { document: state.document, nodeOverlays: state.nodeOverlays, error: null },
    { kind: "apply_commands", commands: action.commands },
  );
  if (reduced.error !== null) {
    return { ...state, error: reduced.error };
  }

  const repairs = collectionModeRepairCommands(
    reduced.document,
    action.nodeRegistry,
  );
  const after =
    repairs.length > 0
      ? reduceWorkbenchAuthoringState(reduced, {
          kind: "apply_commands",
          commands: repairs,
        })
      : reduced;

  exec({ kind: "clearRunError" });
  if (action.options?.syncRoom !== false) {
    exec({
      kind: "syncRoomCommands",
      commands: foldCollectionModeRepairs(action.commands, repairs),
      before: state.document,
    });
  }
  exec({ kind: "batchApplied" });

  return {
    ...state,
    document: after.document,
    nodeOverlays: after.nodeOverlays,
    error: after.error,
    selectedNodeIds: pruneIdSet(
      state.selectedNodeIds,
      idsOf(after.document.nodes),
    ),
    selectedEdgeIds: pruneIdSet(
      state.selectedEdgeIds,
      idsOf(after.document.edges),
    ),
    selectedCardIds: pruneIdSet(
      state.selectedCardIds,
      idsOf(after.document.cards),
    ),
    selectedNoteIds: pruneIdSet(
      state.selectedNoteIds,
      idsOf(after.document.notes),
    ),
    selectedGraphIds: pruneIdSet(
      state.selectedGraphIds,
      idsOf(after.document.graphs),
    ),
    positionOverrides: EMPTY_OVERRIDES,
  };
}

function replaceDocument(
  state: WorkbenchAuthoringState,
  action: Extract<WorkbenchAuthoringAction, { kind: "replaceDocument" }>,
): WorkbenchAuthoringState {
  const providedOverlays = action.nodeOverlays ?? EMPTY_OVERLAYS;
  const normalized = reduceWorkbenchAuthoringState(
    {
      document: action.document,
      nodeOverlays: providedOverlays,
      error: null,
    },
    {
      kind: "replace_document",
      document: action.document,
      nodeOverlays: providedOverlays,
    },
  );
  const nodeOverlays =
    action.nodeOverlays === undefined
      ? overlaysPresentOnNodes(state.nodeOverlays, normalized.document.nodes)
      : normalized.nodeOverlays;
  return {
    ...state,
    document: normalized.document,
    nodeOverlays,
    error: null,
    selectedNodeIds: EMPTY_IDS,
    selectedEdgeIds: EMPTY_IDS,
    selectedCardIds: EMPTY_IDS,
    selectedNoteIds: EMPTY_IDS,
    selectedGraphIds: EMPTY_IDS,
    positionOverrides: EMPTY_OVERRIDES,
  };
}

function idsOf(items: readonly { readonly id: string }[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) ids.add(item.id);
  return ids;
}

function pruneIdSet(
  selected: ReadonlySet<string>,
  liveIds: ReadonlySet<string>,
): ReadonlySet<string> {
  for (const id of selected) {
    if (!liveIds.has(id)) {
      const next = new Set<string>();
      for (const candidate of selected) {
        if (liveIds.has(candidate)) next.add(candidate);
      }
      return next;
    }
  }
  return selected;
}

function overlaysPresentOnNodes(
  overlays: NodeOverlays,
  nodes: AuthoredGraphDocument["nodes"],
): NodeOverlays {
  const live = idsOf(nodes);
  let dropped = false;
  const next: NodeOverlays = {};
  for (const [nodeId, overlay] of Object.entries(overlays)) {
    if (!live.has(nodeId)) {
      dropped = true;
      continue;
    }
    next[nodeId] = overlay;
  }
  return dropped ? next : overlays;
}
