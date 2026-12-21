/**
 * List helpers shared by the Projects page and the feedback inbox. The rail's
 * quick-project panel that used to live here is gone (slice 16); these stay
 * importable from this module (L6).
 */

export function sortGraphsByRecency<G extends { readonly updated_at: string }>(
  graphs: readonly G[],
): readonly G[] {
  return [...graphs].sort(
    (left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at),
  );
}

export function filterGraphsByQuery<G extends { readonly name: string }>(
  graphs: readonly G[],
  query: string,
): readonly G[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return graphs;
  return graphs.filter((graph) => graph.name.toLowerCase().includes(needle));
}

export { formatRelative as graphAgeLabel } from "@/lib/i18n";

/** Node and edge counts describe the durable live head. */
export function graphCountLabel(graph: {
  node_count: number;
  edge_count: number;
}): string {
  const nodes = `${graph.node_count} ${graph.node_count === 1 ? "node" : "nodes"}`;
  const edges = `${graph.edge_count} ${graph.edge_count === 1 ? "edge" : "edges"}`;
  return `${nodes} · ${edges}`;
}
