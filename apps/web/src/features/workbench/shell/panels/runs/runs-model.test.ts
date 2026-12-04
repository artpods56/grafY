import { describe, expect, it } from "vitest";

import type { Run } from "@/lib/api";

import { runDuration, runsModel, runWhat } from "./runs-model";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: "2d1f6a8e-0000-4000-8000-000000000001",
    workspace_id: "w",
    project_id: "p",
    graph_id: "g1",
    status: "succeeded",
    targets: [],
    started_by_user_id: "me",
    created_at: "2026-12-04T11:58:00Z",
    finished_at: "2026-12-04T11:58:12Z",
    error: null,
    ...overrides,
  };
}

const base = {
  scope: "graph" as const,
  openGraphId: "g1",
  currentUserId: "me",
  nodeTitles: { read: "Read document" },
  graphNames: { g1: "Main", g2: "Baptisms" },
  now: NOW,
};

describe("runsModel", () => {
  it("reads a row as words, never a UUID", () => {
    const model = runsModel({ ...base, runs: [run()] });
    const [group] = model.earlier;
    const row = group?.rows[0];
    expect(row).toMatchObject({
      statusWord: "Done",
      what: "All out-of-date steps",
      by: "by you",
      duration: "12 s",
      graphName: null,
    });
    expect(
      JSON.stringify([row?.statusWord, row?.what, row?.by, row?.when]),
    ).not.toContain("2d1f6a8e");
  });

  it("puts active Runs under Running now and names other people generically", () => {
    const model = runsModel({
      ...base,
      runs: [
        run({
          id: "r2",
          status: "running",
          finished_at: null,
          started_by_user_id: "anna",
        }),
        run({ id: "r1", status: "cancelled" }),
      ],
    });
    expect(model.now.map((row) => [row.statusWord, row.by])).toEqual([
      ["Working", "by another member"],
    ]);
    expect(model.earlier[0]?.rows[0]?.statusWord).toBe("Stopped");
  });

  it("filters This graph and names the Graph in All graphs", () => {
    const runs = [run({ id: "a" }), run({ id: "b", graph_id: "g2" })];
    expect(runsModel({ ...base, runs }).earlier[0]?.rows).toHaveLength(1);
    const all = runsModel({ ...base, scope: "all", runs });
    expect(all.earlier[0]?.rows.map((row) => row.graphName)).toEqual([
      "Main",
      "Baptisms",
    ]);
  });
});

describe("row parts", () => {
  it("names targets by title", () => {
    expect(
      runWhat(
        run({
          targets: [
            { node_id: "read", call_path: [] },
            { node_id: "x", call_path: [] },
            { node_id: "y", call_path: [] },
          ],
        }),
        base.nodeTitles,
      ),
    ).toBe("Read document and 2 more");
  });

  it("has no duration while running", () => {
    expect(runDuration(run({ finished_at: null }))).toBeNull();
  });
});
