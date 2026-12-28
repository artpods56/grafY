export type LayerDropSide = "above" | "below";

export type LayerDrag =
  | { kind: "idle" }
  | {
      kind: "dragging";
      from: number;
      target: { index: number; side: LayerDropSide } | null;
    };

export type LayerDragAction =
  | { type: "start"; index: number }
  | { type: "over"; index: number; side: LayerDropSide }
  | { type: "leave"; index: number }
  | { type: "end" };

// MapLibre indices grow upwards. Removing the source shifts every gap above it down one.
export function layerDropIndex(
  from: number,
  index: number,
  side: LayerDropSide,
) {
  const gap = side === "above" ? index + 1 : index;
  return from < gap ? gap - 1 : gap;
}

export function reduceLayerDrag(
  state: LayerDrag,
  action: LayerDragAction,
): LayerDrag {
  switch (action.type) {
    case "start":
      return { kind: "dragging", from: action.index, target: null };
    case "over": {
      if (state.kind === "idle") return state;
      const { index, side } = action;
      if (state.target?.index === index && state.target.side === side)
        return state;
      if (layerDropIndex(state.from, index, side) === state.from) {
        return state.target ? { ...state, target: null } : state;
      }
      return { ...state, target: { index, side } };
    }
    case "leave":
      return state.kind === "dragging" && state.target?.index === action.index
        ? { ...state, target: null }
        : state;
    case "end":
      return { kind: "idle" };
  }
}
