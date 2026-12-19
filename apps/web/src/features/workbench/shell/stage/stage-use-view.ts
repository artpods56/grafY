import type {
  PaneSource,
  SplitNode,
  StagePane,
  StageView,
} from "./stage-types";

/** Only data and review panes belong in a shared View. In particular a saved
 * tool must never mount its query effects just because a link was opened. */
export function canDisplayInUse(source: PaneSource): boolean {
  switch (source.kind) {
    case "card":
    case "output":
    case "artifact":
    case "decision-queue":
    case "review-slot":
      return true;
    default:
      return false;
  }
}

/** Project the author's layout for reading without changing the saved tree.
 * An omitted sibling gives the remaining pane the full available space. */
export function viewForUse(view: StageView): StageView | null {
  const panes: Record<string, StagePane> = {};
  const collect = (node: SplitNode): SplitNode | null => {
    if (node.kind === "leaf") {
      const pane = view.panes[node.paneId];
      if (!pane || !canDisplayInUse(pane.source)) return null;
      panes[node.paneId] = pane;
      return node;
    }
    const first = collect(node.first);
    const second = collect(node.second);
    if (!first) return second;
    if (!second) return first;
    return { ...node, first, second };
  };
  const root = collect(view.root);
  if (!root) return null;
  let first = root;
  while (first.kind === "split") first = first.first;
  return {
    ...view,
    root,
    panes,
    activePaneId: panes[view.activePaneId] ? view.activePaneId : first.paneId,
    maximizedPaneId: null,
  };
}
