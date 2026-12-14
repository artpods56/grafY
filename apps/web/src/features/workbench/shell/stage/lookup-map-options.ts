import type { SplitNode } from "./stage-types";

interface MapOption {
  readonly id: string;
  readonly title: string;
}

/** Two panes can show the same map. Name only the splits that distinguish them. */
export function lookupMapOptions(
  root: SplitNode,
  maps: readonly MapOption[],
): readonly MapOption[] {
  const paths = new Map<string, string[]>();
  function visit(node: SplitNode): MapOption[] {
    if (node.kind === "leaf") {
      const match = maps.find((map) => map.id === node.paneId);
      return match ? [match] : [];
    }
    const first = visit(node.first);
    const second = visit(node.second);
    const horizontal = node.axis === "row";
    for (const map of first) {
      if (second.some((other) => other.title === map.title))
        paths.set(map.id, [
          horizontal ? "Left" : "Top",
          ...(paths.get(map.id) ?? []),
        ]);
    }
    for (const map of second) {
      if (first.some((other) => other.title === map.title))
        paths.set(map.id, [
          horizontal ? "Right" : "Bottom",
          ...(paths.get(map.id) ?? []),
        ]);
    }
    return [...first, ...second];
  }
  visit(root);
  return maps.map((map) => {
    const path = paths.get(map.id);
    return path ? { ...map, title: `${path.join(" / ")} · ${map.title}` } : map;
  });
}
