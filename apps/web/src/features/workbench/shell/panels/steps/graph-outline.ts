import type { CanvasGraphGroup } from "./canvas-graphs";
import {
  filterRows,
  spineLanes,
  type StepRowModel,
  type StepsFilter,
  type StepsModel,
  type StepsModelEdge,
  type StepsModelNode,
} from "./steps-model";

export interface GraphOutlineGroup {
  readonly graph: CanvasGraphGroup;
  readonly rows: readonly StepRowModel[];
  readonly engines: readonly StepsModelNode[];
  readonly edges: readonly StepsModelEdge[];
}

/** Keep topological order, but never draw the previous graph's wires through
 * another frame. Engines still appear under consumers, including shared ones. */
export function graphOutline(
  groups: readonly CanvasGraphGroup[],
  model: StepsModel,
  filter: StepsFilter,
  query: string,
): readonly GraphOutlineGroup[] {
  const search = query.trim().toLowerCase();
  const includes = (name: string) => name.toLowerCase().includes(search);
  const sections = groups.map((graph) => ({
    graph,
    matches: includes(graph.title),
    rows: [] as StepRowModel[],
    edges: [] as StepsModelEdge[],
    engines: [] as StepsModelNode[],
    folded: new Set<string>(),
  }));
  const byNode = new Map<string, (typeof sections)[number]>();
  for (const section of sections) {
    for (const id of section.graph.nodeIds) byNode.set(id, section);
  }
  for (const row of filterRows(model.rows, filter)) {
    const section = byNode.get(row.id);
    if (!section) continue;
    if (
      !section.matches &&
      !includes(row.title) &&
      !includes(row.calleeName ?? "") &&
      !row.engines.some((engine) => includes(engine.text))
    )
      continue;
    section.rows.push(row);
    for (const engine of row.engines) section.folded.add(engine.id);
  }
  if (filter === "all") {
    for (const engine of model.engines ?? []) {
      const section = byNode.get(engine.id);
      if (!section || section.folded.has(engine.id)) continue;
      if (
        section.matches ||
        includes(engine.title) ||
        includes(engine.host ?? "")
      )
        section.engines.push(engine);
    }
  }
  for (const edge of model.edges ?? []) {
    const section = byNode.get(edge.source);
    if (edge.enabled && section && section === byNode.get(edge.target))
      section.edges.push(edge);
  }
  const visible: GraphOutlineGroup[] = [];
  for (const { graph, matches, rows, edges, engines } of sections) {
    const showFrame = graph.kind === "named" && matches && filter === "all";
    if (!rows.length && !engines.length && !showFrame) continue;
    const lanes = spineLanes(rows, edges);
    visible.push({
      graph,
      rows: rows.map((row, i) => ({ ...row, spine: lanes[i] ?? row.spine })),
      engines,
      edges,
    });
  }
  return visible;
}

/** Selecting a frame itself must never add the frame as another graph's member. */
export function graphSelection(
  groups: readonly CanvasGraphGroup[],
  selectedIds: readonly string[],
) {
  const selected = new Set(selectedIds);
  const owners = new Map<string, number>();
  for (const graph of groups) {
    if (graph.kind !== "named") continue;
    selected.delete(graph.id);
    for (const id of graph.memberIds ?? graph.nodeIds) {
      if (selected.has(id))
        owners.set(graph.id, (owners.get(graph.id) ?? 0) + 1);
    }
  }
  return {
    canName: selected.size > 0 && owners.size === 0,
    forGraph: (id: string) => {
      const own = owners.get(id) ?? 0;
      return {
        canAdd: own < selected.size,
        canRemove: own > 0,
        moving: owners.size > (own > 0 ? 1 : 0),
      };
    },
  };
}

export type GraphDialog =
  | { readonly kind: "selection" }
  | { readonly kind: "name" | "dissolve"; readonly graphId: string };

export type GraphLayout = "minimal" | "navigator" | "visual";

export interface GraphPanelState {
  readonly layout: GraphLayout | null;
  readonly filter: StepsFilter;
  /** Panel disclosure is independent of the canvas's collapsed capsules. */
  readonly toggled: ReadonlySet<string>;
  readonly query: string;
  readonly dialog: GraphDialog | null;
}

export const initialGraphPanel: GraphPanelState = {
  query: "",
  dialog: null,
  layout: null,
  filter: "all",
  toggled: new Set(),
};

type GraphPanelAction =
  | { readonly kind: "layout"; readonly layout: GraphLayout }
  | { readonly kind: "filter"; readonly filter: StepsFilter }
  | { readonly kind: "toggle"; readonly graphId: string }
  | { readonly kind: "search"; readonly query: string }
  | { readonly kind: "close" }
  | GraphDialog;

export function graphPanelReducer(
  state: GraphPanelState,
  action: GraphPanelAction,
): GraphPanelState {
  if (action.kind === "layout")
    return { ...state, layout: action.layout, toggled: new Set() };
  if (action.kind === "filter")
    return { ...state, filter: action.filter, toggled: new Set() };
  if (action.kind === "search")
    return { ...state, query: action.query, toggled: new Set() };
  if (action.kind === "toggle") {
    const toggled = new Set(state.toggled);
    if (!toggled.delete(action.graphId)) toggled.add(action.graphId);
    return { ...state, toggled };
  }
  if (action.kind === "close") return { ...state, dialog: null };
  return { ...state, dialog: action };
}
