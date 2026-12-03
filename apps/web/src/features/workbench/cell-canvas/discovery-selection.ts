/**
 * While browsing, a row is only highlighted; a click or Enter places it. A
 * node that fits several ways asks which connection to make before it is
 * placed. Placing, the search turns into the node's title tab before the node
 * is inserted.
 */
type Browse = {
  phase: "nodes";
  query: string;
  /** The row the arrow keys rest on; null rests on the top match. */
  activeKey: string | null;
};
type Routes = {
  phase: "routes";
  query: string;
  selectedKey: string;
  routeIndex: number;
};
type Placing = {
  phase: "placing";
  query: string;
  selectedKey: string;
  routeIndex: number;
};
type Selection = Browse | Routes | Placing;
type Action =
  | { type: "search"; query: string }
  | { type: "highlight"; key: string }
  | { type: "routes"; key: string }
  | { type: "route"; index: number }
  | { type: "placing"; key: string; routeIndex: number }
  | { type: "back" };

export const initialDiscoverySelection: Browse = {
  phase: "nodes",
  query: "",
  activeKey: null,
};

export function discoverySelection(
  state: Selection,
  action: Action,
): Selection {
  switch (action.type) {
    case "search":
      return { phase: "nodes", query: action.query, activeKey: null };
    case "highlight":
      return { phase: "nodes", query: state.query, activeKey: action.key };
    case "routes":
      return {
        phase: "routes",
        selectedKey: action.key,
        query: state.query,
        routeIndex: 0,
      };
    case "route":
      return state.phase === "routes"
        ? { ...state, routeIndex: action.index }
        : state;
    case "placing":
      return {
        phase: "placing",
        query: state.query,
        selectedKey: action.key,
        routeIndex: action.routeIndex,
      };
    case "back":
      return {
        phase: "nodes",
        query: state.query,
        activeKey:
          state.phase === "nodes" ? state.activeKey : state.selectedKey,
      };
  }
}
