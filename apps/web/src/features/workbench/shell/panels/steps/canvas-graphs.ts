import { t } from "@/lib/i18n";

export interface CanvasGraphGroup {
  readonly id: string;
  readonly kind: "named" | "anonymous" | "loose";
  readonly title: string;
  /** Runnable members, including engines. */
  readonly nodeIds: readonly string[];
  /** A named frame can also hold notes and data cards. */
  readonly memberIds?: readonly string[];
}

export interface CanvasGraphsControls {
  readonly groups: readonly CanvasGraphGroup[];
  readonly activeId: string | null;
  readonly hiddenIds: ReadonlySet<string>;
  readonly collapsedIds: ReadonlySet<string>;
  readonly isolatedId: string | null;
  readonly selectedIds: readonly string[];
  readonly canRun: (group: CanvasGraphGroup) => boolean;
  readonly onFocus: (group: CanvasGraphGroup) => void;
  readonly onRename: (group: CanvasGraphGroup, name: string) => void;
  readonly onRun: (group: CanvasGraphGroup) => void;
  readonly onToggleHidden: (group: CanvasGraphGroup) => void;
  readonly onToggleCollapsed: (group: CanvasGraphGroup) => void;
  readonly onToggleIsolate: (group: CanvasGraphGroup) => void;
  readonly onDissolve: (group: CanvasGraphGroup) => void;
  /** Copies a named graph into a Graph others can call. Absent: no room. */
  readonly onReuseAsStep?: (group: CanvasGraphGroup) => void;
  readonly onChangeMembers: (
    group: CanvasGraphGroup,
    action: "add" | "remove",
  ) => void;
  readonly onNameSelection: (name: string) => void;
}

interface CanvasEdge {
  readonly source: string;
  readonly target: string;
  readonly data?: { readonly enabled?: boolean } | null;
  readonly enabled?: boolean;
}

/** Named boundaries win. Only enabled wires between the remaining steps
 * contribute to weakly connected components. No canvas position is involved. */
export function canvasGraphs(
  nodes: readonly { readonly id: string }[],
  edges: readonly CanvasEdge[],
  named: readonly Omit<CanvasGraphGroup, "kind">[],
): readonly CanvasGraphGroup[] {
  const groups: CanvasGraphGroup[] = [];
  const unassigned = new Set(nodes.map((node) => node.id));
  const owned = new Set<string>();
  for (const graph of named) {
    const nodeIds = graph.nodeIds.filter((id) => unassigned.delete(id));
    const { memberIds } = graph;
    // The caller already resolved card and note ids against live presentation.
    const members = new Set(nodeIds);
    if (memberIds) {
      const steps = new Set(graph.nodeIds);
      for (const id of memberIds) {
        if (!steps.has(id) && !owned.has(id) && !unassigned.has(id))
          members.add(id);
      }
    }
    for (const id of members) owned.add(id);
    groups.push({
      id: graph.id,
      kind: "named",
      title: graph.title.trim() || t("graph.untitled"),
      nodeIds,
      ...(memberIds ? { memberIds: [...members] } : {}),
    });
  }

  const links = new Map<string, Set<string>>();
  for (const edge of edges) {
    const { source, target } = edge;
    if (edge.enabled === false || edge.data?.enabled === false) continue;
    if (source === target || !unassigned.has(source) || !unassigned.has(target))
      continue;
    if (!links.has(source)) links.set(source, new Set());
    if (!links.has(target)) links.set(target, new Set());
    links.get(source)?.add(target);
    links.get(target)?.add(source);
  }

  const frameIds = new Set(named.map((graph) => graph.id));
  const localId = (key: string) => {
    while (frameIds.has(key)) key = "_" + key;
    return key;
  };
  const loose: string[] = [];
  let index = 0;
  for (const id of unassigned) {
    if (!links.has(id)) {
      loose.push(id);
      continue;
    }
    const nodeIds = [id];
    unassigned.delete(id);
    for (const at of nodeIds) {
      for (const neighbor of links.get(at) ?? []) {
        if (unassigned.delete(neighbor)) nodeIds.push(neighbor);
      }
    }
    // Keep local hide/isolate handles stable across wire direction and reordering.
    groups.push({
      id: localId("anonymous:" + JSON.stringify([...nodeIds].sort())),
      kind: "anonymous",
      title: t("steps.graph.anonymous", { index: ++index }),
      nodeIds,
    });
  }
  if (loose.length) {
    groups.push({
      id: localId("loose"),
      kind: "loose",
      title: t("steps.graph.loose"),
      nodeIds: loose,
    });
  }
  return groups;
}

/** A mixed selection or loose steps have no graph breadcrumb. */
export function activeCanvasGraph(
  groups: readonly CanvasGraphGroup[],
  selectedNodeIds: readonly string[],
): CanvasGraphGroup | null {
  if (selectedNodeIds.length === 0) return null;
  for (const group of groups) {
    if (group.kind === "loose") continue;
    const members = new Set(group.memberIds ?? group.nodeIds);
    if (group.kind === "named") members.add(group.id);
    if (selectedNodeIds.every((id) => members.has(id))) return group;
  }
  return null;
}
