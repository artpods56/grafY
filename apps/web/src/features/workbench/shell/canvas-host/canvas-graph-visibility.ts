import type { CellGraph } from "../../cell-canvas/cell-model";
import type { CanvasGraphGroup } from "../panels/steps/canvas-graphs";
import { groupCards } from "./canvas-graph-members";

/** View state is local to this definition. Never write these ids to a checkpoint. */
export interface GraphVisibility {
  readonly definitionKey: string | null;
  readonly hidden: ReadonlySet<string>;
  readonly collapsed: ReadonlySet<string>;
  readonly isolated: string | null;
}

type VisibilityAction =
  | { type: "reset"; definitionKey: string | null }
  | { type: "showAll" }
  | { type: "focus" | "fold" | "hide" | "isolate"; id: string }
  | { type: "reveal"; groupId?: string; expand: boolean };

const EMPTY: ReadonlySet<string> = new Set();

export function allGraphsVisible(
  definitionKey: string | null,
): GraphVisibility {
  return { definitionKey, hidden: EMPTY, collapsed: EMPTY, isolated: null };
}

function without(ids: ReadonlySet<string>, id?: string) {
  if (!id || !ids.has(id)) return ids;
  const next = new Set(ids);
  next.delete(id);
  return next;
}

function toggled(ids: ReadonlySet<string>, id: string) {
  return ids.has(id) ? without(ids, id) : new Set(ids).add(id);
}

export function changeGraphVisibility(
  state: GraphVisibility,
  action: VisibilityAction,
): GraphVisibility {
  const { hidden, isolated, collapsed } = state;
  switch (action.type) {
    case "reset":
      return allGraphsVisible(action.definitionKey);
    case "showAll":
      return { ...state, hidden: EMPTY, isolated: null };
    case "hide":
      return {
        ...state,
        hidden: toggled(hidden, action.id),
        isolated: isolated === action.id ? null : isolated,
      };
    case "isolate":
      return {
        ...state,
        hidden: without(hidden, action.id),
        isolated: isolated === action.id ? null : action.id,
      };
    case "fold":
    case "focus":
      return {
        ...state,
        hidden: without(hidden, action.id),
        isolated: isolated === action.id ? isolated : null,
        collapsed:
          action.type === "fold" ? toggled(collapsed, action.id) : collapsed,
      };
    case "reveal":
      return {
        ...state,
        hidden: without(hidden, action.groupId),
        isolated: isolated === action.groupId ? isolated : null,
        collapsed: action.expand
          ? without(collapsed, action.groupId)
          : collapsed,
      };
  }
}

/** Isolation keeps the rest of the map in place as context, including wires. */
export function outsideGraph(scene?: CellGraph, isolated?: CanvasGraphGroup) {
  if (!scene || !isolated) return EMPTY;
  const members = new Set(groupCards(isolated));
  return new Set(
    scene.cards
      .filter(
        (card) => !members.has(card.originSource?.targetCardId ?? card.id),
      )
      .map(({ id }) => id),
  );
}
