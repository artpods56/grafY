import { expect, it } from "vitest";
import type { CanvasOrigin } from "@/lib/api/contract";
import { nodeSpecFixture } from "../test-fixtures";
import { createWorkflowNodeData, type WorkflowNode } from "../authoring/types";
import { effectiveSize, tiffWindowIssue } from "./tiff-window-inputs";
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
  ["a:0", small],
  ["b:0", large],
  ["c:0", large],
]);
const type = { artifact_type: "image.virtual_raster", schema_version: 1 };
const value = {
  ...type,
  item_refs: ["a", "b", "c"].map((artifact_id) => ({ ...type, artifact_id })),
  ordered: true,
  index_key: "order_index",
};
const origin: CanvasOrigin = {
  id: "origin",
  to_node: "detect",
  to_port: "window",
  role: "constant" as const,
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
    role: "constant" as const,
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
  const sizes = new Map([["a:0", "loading" as const]]);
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
    role: "constant" as const,
    value: { ...type, artifact_id: "b" },
  };

  const issue = tiffWindowIssue(
    detector,
    nodes,
    edges,
    [parent],
    new Map([["b:wired", large]]),
  );
  expect(issue).toContain("1,001,000");
});

it.each([
  [0, true],
  [1, false],
] as const)(
  "checks picked cell %i through a mask and preprocessing before execution",
  (index, oversized) => {
    const steps = [
      [
        "select",
        "image.select_tiff_window",
        { scope: "Selected area", col: 0, row: 0, width: 1400, height: 1200 },
      ],
      ["mask", "gis.raster.mask", {}],
      [
        "split",
        "ocr.split_tiff_windows",
        { tile_width: 1300, tile_height: 1200, skip_empty: false },
      ],
      ["pick", "sequence.item_at", { index }],
      ["filter", "image.preprocess", {}],
    ] as const;
    const nodes = new Map<string, WorkflowNode>();
    for (const [id, operator_id, config] of steps) {
      const data = createWorkflowNodeData(
        nodeSpecFixture({
          operator_id,
          operator_version: id === "split" ? 2 : 1,
        }),
      );
      data.config = config;
      nodes.set(id, { id, data, position: { x: 0, y: 0 } });
    }
    const edges = [
      ["select", "window", "mask", "raster"],
      ["mask", "raster", "split", "window"],
      ["split", "windows", "pick", "items"],
      ["pick", "item", "filter", "tiff"],
      ["filter", "tiff", "detect", "window"],
    ] as const;

    const issue = tiffWindowIssue(
      detector,
      nodes,
      edges.map(([source, sourcePort, target, targetPort]) => ({
        id: source,
        source,
        sourcePort,
        target,
        targetPort,
      })),
      [],
    );

    if (oversized) expect(issue).toContain("1,440,000");
    else expect(issue).toBeNull();
  },
);

it.each(["Whole area", "Selected area"])(
  "checks only the second item picked after a mapped Select area (%s)",
  (scope) => {
    const select = createWorkflowNodeData(
      nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
    );
    select.config = { scope, width: 1200, height: 1200 };
    const pick = createWorkflowNodeData(
      nodeSpecFixture({ operator_id: "sequence.item_at" }),
    );
    pick.config = { index: 1 };
    const nodes = new Map([
      ["select", { id: "select", position: { x: 0, y: 0 }, data: select }],
      ["pick", { id: "pick", position: { x: 0, y: 0 }, data: pick }],
    ]);
    const edges = [
      {
        id: "items",
        source: "select",
        sourcePort: "window",
        target: "pick",
        targetPort: "items",
      },
      {
        id: "item",
        source: "pick",
        sourcePort: "item",
        target: "detect",
        targetPort: "window",
      },
    ];
    const scans = {
      ...origin,
      to_node: "select",
      to_port: "tiff",
      role: "constant" as const,
      value: { ...value, item_refs: value.item_refs.slice(0, 2) },
    };
    const pages = new Map([
      ["a:0", { width: 4000, height: 4000 }],
      ["b:0", { width: 250, height: 250 }],
    ]);

    const issue = tiffWindowIssue(detector, nodes, edges, [scans], pages);

    if (scope === "Whole area") expect(issue).toBeNull();
    else {
      expect(issue).toContain("1,440,000");
      expect(issue).not.toContain("first at item");
    }
  },
);

it("preserves the full aligned cell across two splits of an offset selection", () => {
  const select = createWorkflowNodeData(
    nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
  );
  select.config = {
    scope: "Selected area",
    col: 600,
    row: 0,
    width: 1800,
    height: 1200,
  };
  const split = createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.split_tiff_windows",
      operator_version: 2,
    }),
  );
  split.config = { tile_width: 1200, tile_height: 1200 };
  const nodes = new Map([
    ["select", { id: "select", position: { x: 0, y: 0 }, data: select }],
    ["first", { id: "first", position: { x: 0, y: 0 }, data: split }],
    ["second", { id: "second", position: { x: 0, y: 0 }, data: split }],
  ]);
  const edges = [
    {
      id: "input",
      source: "select",
      sourcePort: "window",
      target: "first",
      targetPort: "window",
    },
    {
      id: "intermediate",
      source: "first",
      sourcePort: "windows",
      target: "second",
      targetPort: "window",
    },
    {
      id: "output",
      source: "second",
      sourcePort: "windows",
      target: "detect",
      targetPort: "window",
    },
  ];

  const issue = tiffWindowIssue(detector, nodes, edges, []);

  expect(issue).toContain("1,440,000");
});

it("uses the parent cell's column count when picking from nested grids", () => {
  // The left cell has only one column, so its second item is on the next row.
  // The right cell has two columns and keeps the full first row.
  const area = { col: 1200, row: 0, width: 2400, height: 1500 };

  const size = effectiveSize(area, [
    { width: 1800, height: 1800 },
    { width: 1200, height: 1200, index: 1 },
  ]);

  expect(size).toEqual({ width: 1200, height: 1200 });
});

it.each([
  { side: 6_000_000, depth: 1 },
  { side: 312_000, depth: 50 },
])(
  "bounds the final pick after $depth uncertain grids on a $side px square",
  ({ side, depth }) => {
    const uncertain = Array.from({ length: depth }, () => ({
      width: 1200,
      height: 1200,
    }));
    // Count work instead of timing a render. Fail fast if we scan the page.
    let reads = 0;
    const pick = {
      width: 1800,
      height: 1800,
      get index() {
        if (++reads > 100) throw new Error("Repeated equivalent parent cells");
        return 1;
      },
    };

    const size = effectiveSize({ width: side, height: side }, [
      ...uncertain,
      pick,
    ]);

    // Only parents crossing an 1800 boundary have a second item.
    expect(size).toEqual({ width: 600, height: 1200 });
  },
);

it("keeps a trailing partial parent after skipping repeated alignments", () => {
  // Full parents have two columns and pick the short first row. The last
  // parent has one column, so its second item is on the full second row.
  const area = { row: 600, width: 8400, height: 1800 };

  const size = effectiveSize(area, [
    { width: 1800, height: 2400 },
    { width: 1200, height: 1200, index: 1 },
  ]);

  expect(size).toEqual({ width: 1200, height: 1200 });
});

it("defers an unresolved pick when the grid period exceeds the scan budget", () => {
  const area = { width: 12_000_000, height: 1200 };

  const size = effectiveSize(area, [
    { width: 1200, height: 1200 },
    { width: 6_000_600, height: 1200, index: 1 },
  ]);

  expect(size).toBe("deferred");
});
