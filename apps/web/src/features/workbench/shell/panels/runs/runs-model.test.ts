import { describe, expect, it } from "vitest";

import type { Run } from "@/lib/api";

import { changedSteps, runDuration, runsModel, runWhat } from "./runs-model";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: "2d1f6a8e-0000-4000-8000-000000000001",
    workspace_id: "w",
    project_id: "p",
    scope_graph_id: "g1",
    status: "succeeded",
    targets: [],
    started_by_user_id: "me",
    started_by: { id: "me", display_name: "Me" },
    created_at: "2026-12-04T11:58:00Z",
    finished_at: "2026-12-04T11:58:12Z",
    error: null,
    error_code: null,
    error_detail: null,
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
      duration: "12s",
      durationMs: 12_000,
      graphName: null,
    });
    expect(group?.maxDurationMs).toBe(12_000);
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
          started_by: null,
        }),
        run({ id: "r1", status: "cancelled" }),
      ],
    });
    expect(model.now.map((row) => [row.statusWord, row.by])).toEqual([
      ["Working", "by another member"],
    ]);
    expect(model.earlier[0]?.rows[0]?.statusWord).toBe("Stopped");
  });

  it("names the starter the server resolved, and a former member as one", () => {
    const model = runsModel({
      ...base,
      runs: [
        run({
          id: "a",
          started_by_user_id: "anna",
          started_by: { id: "anna", display_name: "Anna Nowak" },
        }),
        run({
          id: "b",
          started_by_user_id: "gone",
          started_by: { id: "gone", display_name: null },
        }),
      ],
    });
    expect(model.earlier[0]?.rows.map((row) => row.by)).toEqual([
      "by Anna Nowak",
      "by a former member",
    ]);
  });

  it("reads a failed Run's code as its sentence and action, never the raw text", () => {
    const model = runsModel({
      ...base,
      nodeTitles: { read: "Read document", ocr: "Mistral OCR" },
      runs: [
        run({
          status: "failed",
          error: "Node 'read' could not build the service from node 'ocr'",
          error_code: "missing_key",
          error_detail: {
            secret_name: "api_key",
            node_id: "ocr",
            failed_steps: 1,
            step: { scope_graph_id: "g1", node_id: "read", call_path: [] },
          },
        }),
      ],
    });
    const row = model.earlier[0]?.rows[0];
    expect(row?.failure).toMatchObject({
      sentence: "Read document couldn't start: Mistral OCR needs an API key.",
      action: "step.addKey",
      actionLabel: "Add key",
      engineNodeId: "ocr",
    });
    expect(row?.failedNodeId).toBe("read");
  });

  it("reads a failure recorded without a code as internal, and says an interrupted Run", () => {
    const model = runsModel({
      ...base,
      runs: [
        run({
          id: "old",
          status: "failed",
          targets: [{ node_id: "read", call_path: [] }],
          error: "Read document needs “Pages” connected before it can run.",
        }),
        run({ id: "int", status: "interrupted" }),
        run({ id: "ok" }),
      ],
    });
    expect(
      model.earlier[0]?.rows.map((row) => row.failure?.code ?? null),
    ).toEqual(["internal", "interrupted", null]);
  });

  it("shows each working mapped step's item count", () => {
    const model = runsModel({
      ...base,
      runs: [
        run({
          id: "r1",
          status: "running",
          finished_at: null,
          created_at: "2026-12-04T11:57:00Z",
        }),
        run({ id: "r0" }),
      ],
      itemsByRun: new Map([
        [
          "r1",
          [{ nodeId: "read", step: "Read document", done: 57, total: 200 }],
        ],
        ["r0", [{ nodeId: "read", step: "Read document", done: 1, total: 2 }]],
      ]),
    });
    expect(model.now[0]?.items).toEqual([
      {
        nodeId: "read",
        step: "Read document",
        done: 57,
        total: 200,
        label: "57 of 200 items",
      },
    ]);
    // A finished Run shows no live count.
    expect(model.earlier[0]?.rows[0]?.items).toEqual([]);
  });

  it("filters This graph and names the Graph in All graphs", () => {
    const runs = [run({ id: "a" }), run({ id: "b", scope_graph_id: "g2" })];
    expect(runsModel({ ...base, runs }).earlier[0]?.rows).toHaveLength(1);
    const all = runsModel({ ...base, scope: "all", runs });
    expect(all.earlier[0]?.rows.map((row) => row.graphName)).toEqual([
      "Main",
      "Baptisms",
    ]);
  });

  it("names no Graph for a Run of the whole canvas", () => {
    const model = runsModel({
      ...base,
      scope: "all",
      runs: [run({ scope_graph_id: null })],
    });

    const row = model.earlier[0]?.rows[0];

    expect(row).toMatchObject({ graphId: null, graphName: null });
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

  it("has no duration while running and formats sub-second/decimal durations", () => {
    expect(runDuration(run({ finished_at: null }))).toBeNull();
    expect(
      runDuration(
        run({
          created_at: "2026-12-04T11:58:00.000Z",
          finished_at: "2026-12-04T11:58:00.765Z",
        }),
      ),
    ).toBe("< 1s");
    expect(
      runDuration(
        run({
          created_at: "2026-12-04T11:58:00.000Z",
          finished_at: "2026-12-04T11:58:03.500Z",
        }),
      ),
    ).toBe("3.5s");
  });
});

describe("changedSteps", () => {
  const snapshot = {
    recorded_at: "2026-12-04T11:58:02.100Z",
    settings: null,
    started_by: null,
    fingerprint: "old",
    outputs: {
      text: {
        artifact_type: "scalar.text",
        artifact_id: "a",
        schema_version: 1,
      },
    },
  };

  it("only offers comparison for a saved output with a current counterpart", () => {
    const steps = [
      { nodeId: "read", reviewPort: "text" },
      { nodeId: "tables", reviewPort: null },
      { nodeId: "untouched", reviewPort: "text" },
    ];
    const history = {
      read: [
        {
          ...snapshot,
          id: "h2",
          run_id: "later",
          current: true,
          fingerprint: "now",
        },
        { ...snapshot, id: "h1", run_id: "run-1", current: false },
      ],
      tables: [{ ...snapshot, id: "t1", run_id: "run-1", current: true }],
      untouched: [{ ...snapshot, id: "u1", run_id: null, current: true }],
    };

    const outputs = changedSteps("run-1", steps, history, {
      read: "Read document",
      tables: "Extract tables",
    });

    expect(outputs).toMatchObject([
      {
        title: "Read document",
        entryId: "h1",
        current: false,
        port: "text",
        canCompare: true,
      },
      {
        title: "Extract tables",
        entryId: "t1",
        current: true,
        port: null,
        canCompare: false,
      },
    ]);
  });

  it("keeps a removed output identifiable without a broken link", () => {
    const history = {
      read: [
        {
          ...snapshot,
          id: "h",
          run_id: "run-1",
          current: false,
          outputs: null,
        },
      ],
    };

    const result = changedSteps(
      "run-1",
      [{ nodeId: "read", reviewPort: "text" }],
      history,
      base.nodeTitles,
    );

    expect(result).toMatchObject([
      {
        title: "Read document",
        available: false,
        port: null,
        canCompare: false,
      },
    ]);
  });
});
