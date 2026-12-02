type Browse = { phase: "nodes"; query: string; selectedKey: string | null };
type Routes = {
  phase: "routes";
  query: string;
  selectedKey: string;
  routeIndex: number;
};
type Selection = Browse | Routes;
type Action =
  | { type: "search"; query: string }
  | { type: "select"; key: string }
  | { type: "routes"; key: string }
  | { type: "route"; index: number }
  | { type: "back" };

export const initialDiscoverySelection: Browse = {
  phase: "nodes",
  query: "",
  selectedKey: null,
};

export function discoverySelection(
  state: Selection,
  action: Action,
): Selection {
  switch (action.type) {
    case "search":
      return { phase: "nodes", selectedKey: null, query: action.query };
    case "select":
      return { phase: "nodes", selectedKey: action.key, query: state.query };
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
    case "back":
      return {
        phase: "nodes",
        selectedKey: state.selectedKey,
        query: state.query,
      };
  }
}
