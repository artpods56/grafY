import type { ExecEffect } from "@/lib/state/effect-reducer";

type Target = { index: number; side: "above" | "below" };

export type CollectionDrag =
  | { kind: "idle" }
  | { kind: "dragging"; id: string; from: number; target: Target | null };

export type CollectionDragAction =
  | { type: "start"; id: string; from: number }
  | { type: "over" | "drop"; target: Target }
  | { type: "leave"; index: number }
  | { type: "end" };

export type CollectionDragEffect = { type: "move"; to: number };

export function reduceCollectionDrag(
  state: CollectionDrag,
  action: CollectionDragAction,
  exec: ExecEffect<CollectionDragEffect>,
): CollectionDrag {
  if (action.type === "start") {
    return { kind: "dragging", id: action.id, from: action.from, target: null };
  }
  if (state.kind === "idle") return state;
  switch (action.type) {
    case "end":
      return { kind: "idle" };
    case "leave":
      return state.target?.index === action.index
        ? { ...state, target: null }
        : state;
    case "over":
    case "drop": {
      const { index, side } = action.target;
      // Removing the source shifts every later insertion gap up one visible row.
      const gap = side === "above" ? index : index + 1;
      const to = state.from < gap ? gap - 1 : gap;
      if (action.type === "drop") {
        if (to !== state.from) exec({ type: "move", to });
        return { kind: "idle" };
      }
      if (to === state.from)
        return state.target ? { ...state, target: null } : state;
      if (state.target?.index === index && state.target.side === side)
        return state;
      return { ...state, target: action.target };
    }
  }
}
