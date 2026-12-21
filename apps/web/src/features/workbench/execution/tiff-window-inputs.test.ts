import { expect, it } from "vitest";
import type { SavedGraphOrigin } from "@/lib/api/contract";
import { nodeSpecFixture } from "../test-fixtures";
import { createWorkflowNodeData, type WorkflowNode } from "../authoring/types";
import { tiffWindowIssue } from "./tiff-window-inputs";
const detector: WorkflowNode = {
  id: "detect",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.detect_tiff_text",
      operator_version: 2,
    }),
  ),
};
detector.data.config = { strategy: "Single crop" };
const small = { width: 1000, height: 1000 };
const large = { width: 1001, height: 1000 };
const sizes = new Map([
  ["a", small],
  ["b", large],
  ["c", large],
]);
const type = { artifact_type: "image.tiff_window", schema_version: 1 };
const value = {
  ...type,
  item_refs: ["a", "b", "c"].map((artifact_id) => ({ ...type, artifact_id })),
  ordered: true,
  index_key: "order_index",
};
const origin: SavedGraphOrigin = {
  id: "origin",
  to_node: "detect",
  to_port: "window",
  value,
  collection_mode: "map",
  conversion_path: [],
};
it("reports mapped origin count and first one-based index", () => {
  const issue = tiffWindowIssue(detector, new Map(), [], [origin], sizes);
  expect(issue).toContain("2 oversized windows, first at item 2");
  expect(issue).toContain("1,001,000");
});
it.each(["idle", "succeeded"] as const)(
  "reads a mapped splitter result only while fresh (%s)",
  (status) => {
    const data = createWorkflowNodeData(
      nodeSpecFixture({
        operator_id: "ocr.split_tiff_windows",
        operator_version: 2,
      }),
    );
    data.execution = { status };
    data.run = {
      node_id: "split",
      status: "succeeded",
      error: null,
      created_at: null,
      result_fingerprint: "fp",
      outputs: [{ port: "windows", kind: "sequence", value, artifacts: [] }],
    };
    const nodes = new Map([
      ["split", { id: "split", position: { x: 0, y: 0 }, data }],
    ]);
    const edge = {
      id: "edge",
      source: "split",
      sourcePort: "windows",
      target: "detect",
      targetPort: "window",
    };

    const issue = tiffWindowIssue(detector, nodes, [edge], [], sizes);

    expect(!!issue).toBe(status === "succeeded");
  },
);
it("ignores disabled edges and checks the effective whole page rather than hidden width fields", () => {
  const data = createWorkflowNodeData(
    nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
  );
  data.config = { scope: "Whole TIFF page", page: 2, ...small };
  const nodes = new Map([
    ["select", { id: "select", position: { x: 0, y: 0 }, data }],
  ]);
  const edge = {
    id: "edge",
    source: "select",
    sourcePort: "window",
    target: "detect",
    targetPort: "window",
  };
  const scan = {
    ...origin,
    to_node: "select",
    to_port: "tiff",
    value: {
      artifact_id: "scan",
      artifact_type: "file.tiff",
      schema_version: 1,
    },
  };
  const pages = new Map([
    ["scan:0", small],
    ["scan:2", large],
  ]);

  const outcomes = [true, false].map((enabled) =>
    tiffWindowIssue(
      detector,
      nodes,
      [{ ...edge, data: { enabled, collectionMode: "direct" } }],
      [scan],
      pages,
    ),
  );

  expect(outcomes[0]).toContain("Automatic");
  expect(outcomes[1]).toBeNull();
});

it("waits for pending descriptor reads before allowing a mapped run", () => {
  const sizes = new Map([["a", "loading" as const]]);
  const issue = tiffWindowIssue(detector, new Map(), [], [origin], sizes);
  expect(issue).toBe("Checking TIFF dimensions…");
});

it.each(["file.tiff", "image.virtual_raster"])(
  "checks direct %s dimensions on page zero and reports failed reads",
  (artifact_type) => {
    const input = {
      ...origin,
      collection_mode: "direct" as const,
      value: { artifact_id: "scan", artifact_type, schema_version: 1 },
    };
    const issue = tiffWindowIssue(
      detector,
      new Map(),
      [],
      [input],
      new Map([["scan:0", large]]),
    );
    const failed = tiffWindowIssue(
      detector,
      new Map(),
      [],
      [input],
      new Map([["scan:0", "failed" as const]]),
    );
    const unknown = tiffWindowIssue(detector, new Map(), [], []);
    expect(issue).toContain("1,001,000");
    expect(failed).toMatch(/retry/i);
    expect(unknown).toBeNull();
  },
);

it("checks the input window itself for Whole area even with the page field wired", () => {
  const data = createWorkflowNodeData(
    nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
  );
  data.config = { scope: "Whole TIFF page", page: 5 };
  const nodes = new Map([
    ["select", { id: "select", position: { x: 0, y: 0 }, data }],
  ]);
  const edges = [
    {
      id: "window",
      source: "select",
      sourcePort: "window",
      target: "detect",
      targetPort: "window",
    },
    {
      id: "page",
      source: "number",
      sourcePort: "value",
      target: "select",
      targetPort: "config.page",
    },
  ];
  const parent = {
    ...origin,
    to_node: "select",
    to_port: "tiff",
    collection_mode: "direct" as const,
    value: { ...type, artifact_id: "b" },
  };

  const issue = tiffWindowIssue(detector, nodes, edges, [parent], sizes);
  expect(issue).toContain("1,001,000");
});
