import { describe, expect, it } from "vitest";

import type { SavedGraphSummary } from "@/lib/api";
import {
  filterGraphsByQuery,
  graphAgeLabel,
  graphCountLabel,
  sortGraphsByRecency,
} from "./WorkspaceGraphPanel";

const graph = (
  name: string,
  updatedAt: string,
  overrides: Partial<SavedGraphSummary> = {},
): SavedGraphSummary => ({
  id: `graph-${name}`,
  name,
  node_count: 2,
  edge_count: 1,
  graph_count: 1,
  revision: 1,
  updated_at: updatedAt,
  draft_pending: false,
  ...overrides,
});

describe("workspace graph panel listing", () => {
  it("orders graphs by most recently updated", () => {
    const ordered = sortGraphsByRecency([
      graph("Older", "2026-08-01T10:00:00Z"),
      graph("Newest", "2026-08-09T10:00:00Z"),
      graph("Middle", "2026-08-05T10:00:00Z"),
    ]);

    expect(ordered.map((entry) => entry.name)).toEqual([
      "Newest",
      "Middle",
      "Older",
    ]);
  });

  it("matches graph names case-insensitively and keeps every graph for a blank query", () => {
    const graphs = [
      graph("Invoice intake", "2026-08-01T10:00:00Z"),
      graph("Payroll", "2026-08-02T10:00:00Z"),
    ];

    expect(filterGraphsByQuery(graphs, "invoice").map((e) => e.name)).toEqual([
      "Invoice intake",
    ]);
    expect(filterGraphsByQuery(graphs, "   ")).toHaveLength(2);
    expect(filterGraphsByQuery(graphs, "nothing")).toHaveLength(0);
  });

  it("uses the shared relative age labels", () => {
    const now = Date.parse("2026-08-10T12:00:00Z");
    expect(graphAgeLabel("2026-08-10T11:59:30Z", now)).toBe("now");
    expect(graphAgeLabel("2026-08-10T11:15:00Z", now)).toBe("1 hour ago");
    expect(graphAgeLabel("2026-08-10T09:00:00Z", now)).toBe("3 hours ago");
    expect(graphAgeLabel("2026-08-06T12:00:00Z", now)).toBe("4 days ago");
  });

  it("labels every graph summary with the same node and edge wording", () => {
    expect(graphCountLabel({ node_count: 1, edge_count: 0 })).toBe(
      "1 node · 0 edges",
    );
    expect(graphCountLabel({ node_count: 2, edge_count: 1 })).toBe(
      "2 nodes · 1 edge",
    );
  });
});
