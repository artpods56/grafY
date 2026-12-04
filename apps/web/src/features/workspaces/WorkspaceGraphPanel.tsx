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

/** Relative age, coarse enough to stay stable without a re-render timer. */
export function graphAgeLabel(updatedAt: string, now = Date.now()): string {
  const elapsed = now - Date.parse(updatedAt);
  if (!Number.isFinite(elapsed)) return "";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(updatedAt).toLocaleDateString();
}

/** Node and edge counts describe the durable live head. */
export function graphCountLabel(graph: {
  node_count: number;
  edge_count: number;
}): string {
  const nodes = `${graph.node_count} ${graph.node_count === 1 ? "node" : "nodes"}`;
  const edges = `${graph.edge_count} ${graph.edge_count === 1 ? "edge" : "edges"}`;
  return `${nodes} · ${edges}`;
}
