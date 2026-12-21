import { describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import {
  artifactPortFixture,
  nodeSpecFixture,
  packFixture,
  taskFixture,
} from "../test-fixtures";
import { boundaryNodeSpecs } from "./project-graphs";
import { portMetaForPort } from "./types";
import {
  artifactFilterId,
  buildCatalogFilters,
  catalogSearchRank,
  buildSourceFilters,
  catalogNodeKey,
  catalogNodePortSummary,
  catalogNodeSpecs,
  catalogNodesForFilter,
  downstreamCandidatesFromOutput,
  filterAndSearchCatalogNodes,
  INPUT_NODES_FILTER,
  sortCatalogNodes,
  areaFilterId,
  catalogTaskTree,
  groupCatalogNodes,
  visibleCatalogTasks,
  upstreamCandidatesFromInput,
} from "./node-catalog";

const FIRST_GRAPH_ID = "00000000-0000-4000-8000-000000000001";

function port(
  name: string,
  direction: Port["direction"],
  options: Partial<Port> = {},
): Port {
  return artifactPortFixture({
    name,
    direction,
    accepted_shapes: ["one"],
    ...options,
  });
}

function nodeSpec(
  operatorId: string,
  pluginSlug: string,
  operatorVersion = 1,
  catalogVisible = true,
  options: {
    title?: string;
    description?: string;
    inputs?: Port[];
    outputs?: Port[];
  } = {},
): NodeSpec {
  return nodeSpecFixture({
    operator_id: operatorId,
    operator_version: operatorVersion,
    plugin_slug: pluginSlug,
    pack_slugs: pluginSlug === "builtin" ? ["essentials"] : ["document_ocr"],
    task_slugs:
      pluginSlug === "builtin"
        ? operatorId.startsWith("text.")
          ? ["work_with_text"]
          : ["reshape_data"]
        : ["read_document"],
    title: options.title ?? operatorId,
    description: options.description ?? operatorId,
    inputs: options.inputs ?? [],
    outputs: options.outputs ?? [],
    catalog_visible: catalogVisible,
  });
}

function registry(): NodeRegistry {
  return {
    areas: [
      { slug: "documents", title: "Documents" },
      { slug: "tables", title: "Tables" },
      { slug: "maps", title: "Maps & GIS" },
    ],
    tasks: [
      taskFixture({
        slug: "read_document",
        title: "Read text from a document",
        operator_ids: ["ocr.external"],
        pack_slugs: ["document_ocr"],
      }),
      taskFixture({
        operator_ids: ["text.transform", "text.input"],
      }),
      taskFixture({
        slug: "reshape_data",
        title: "Reshape data",
        area: "tables",
        operator_ids: ["table.batch", "generic.pass"],
      }),
      taskFixture({
        slug: "compose_map",
        title: "Compose a map",
        area: "maps",
        pack_slugs: ["maps"],
        catalog_visible: false,
      }),
    ],
    packs: [
      packFixture(),
      packFixture({
        slug: "document_ocr",
        title: "Document OCR",
        always_on: false,
      }),
      packFixture({
        slug: "maps",
        title: "Maps & GIS",
        subscribed: false,
        always_on: false,
      }),
    ],
    plugins: [
      {
        slug: "builtin",
        title: "Built-in",
        origin: "builtin",
        entry_kind: "plugin",
      },
      {
        slug: "external",
        title: "External",
        origin: "builtin",
        entry_kind: "plugin",
      },
    ],
    artifact_types: [
      {
        key: { id: "scalar.text", schema_version: 1 },
        title: "Text",
        preview_kind: "text",
        payload_schema: {},
        field_projections: [],
        bundle: { format: "inline-json", version: 1 },
      },
      {
        key: { id: "scalar.text", schema_version: 2 },
        title: "Text",
        preview_kind: "text",
        payload_schema: {},
        field_projections: [],
        bundle: { format: "inline-json", version: 1 },
      },
      {
        key: { id: "table.data", schema_version: 1 },
        title: "Table",
        preview_kind: "table",
        payload_schema: {},
        field_projections: [],
        bundle: { format: "table-bundle", version: 1 },
      },
    ],
    artifact_conversions: [],
    nodes: [
      nodeSpec("text.input", "builtin", 1, true, {
        title: "Enter text",
        outputs: [port("text", "output")],
      }),
      nodeSpec("text.transform", "builtin", 1, true, {
        title: "Transform text",
        inputs: [port("text", "input")],
        outputs: [port("text", "output")],
      }),
      nodeSpec("table.batch", "builtin", 1, true, {
        title: "Batch table",
        inputs: [
          port("rows", "input", {
            artifact_type: { id: "table.data", schema_version: 1 },
            shape: "many",
            accepted_shapes: ["many"],
          }),
        ],
        outputs: [
          port("rows", "output", {
            artifact_type: { id: "table.data", schema_version: 1 },
            shape: "many",
            accepted_shapes: ["many"],
          }),
        ],
      }),
      nodeSpec("generic.pass", "builtin", 1, true, {
        title: "Pass any",
        inputs: [
          port("value", "input", {
            artifact_type: null,
            artifact_type_variable: "T",
          }),
        ],
        outputs: [
          port("value", "output", {
            artifact_type: null,
            artifact_type_variable: "T",
          }),
        ],
      }),
      nodeSpec("ocr.external", "external", 1, true, {
        title: "OCR",
      }),
    ],
  };
}

describe("node catalog listings", () => {
  it("offers every visible operator, builtin and plugin alike", () => {
    const available = catalogNodeSpecs(registry());

    expect(
      available.map((spec) => [spec.operator_id, spec.operator_version]),
    ).toEqual([
      ["text.input", 1],
      ["text.transform", 1],
      ["table.batch", 1],
      ["generic.pass", 1],
      ["ocr.external", 1],
    ]);
  });

  it("lists Collect, which gathers live producers as well as Library cards", () => {
    const base = registry();
    const collect = nodeSpec("sequence.collect", "builtin", 1, true, {
      title: "Collect",
      inputs: [
        port("items", "input", {
          artifact_type: null,
          artifact_type_variable: "T",
          instance_plugs: true,
          variadic: true,
        }),
      ],
      outputs: [port("items", "output", { shape: "many" })],
    });

    const available = catalogNodeSpecs({
      ...base,
      nodes: [...base.nodes, collect],
    });

    expect(available.map((spec) => spec.operator_id)).toContain(
      "sequence.collect",
    );
  });

  it("keeps catalog_visible false operators out of the listing", () => {
    const catalog = registry();
    const hidden = nodeSpec("notes.draft", "builtin", 1, false);

    expect(
      catalogNodeSpecs({ ...catalog, nodes: [...catalog.nodes, hidden] }).map(
        (spec) => spec.operator_id,
      ),
    ).not.toContain("notes.draft");
  });

  it("lists the same nodes whichever graph is being edited", () => {
    // Only Modules were ever hidden from the catalog of their own graph, and
    // Modules are gone (ADR 0020), so the argument hides nothing.
    expect(catalogNodeSpecs(registry(), FIRST_GRAPH_ID)).toEqual(
      catalogNodeSpecs(registry(), null),
    );
  });
});

it("keys a deployed family by operator version without release selection", () => {
  expect(catalogNodeKey(nodeSpec("gis.raster.import", "external.gis"))).toBe(
    "gis.raster.import@1",
  );
});

describe("artifact catalog filters", () => {
  it("builds artifact filters with version labels only for duplicate titles", () => {
    const filters = buildCatalogFilters(registry());
    expect(filters.map((filter) => filter.title)).toEqual([
      "All steps",
      "Table",
      "Text · v1",
      "Text · v2",
      "One item",
      "Lists",
      "Any kind",
    ]);
  });

  it("matches exact artifact, shape, and any-artifact filters", () => {
    const nodes = catalogNodeSpecs(registry(), null);
    const filters = buildCatalogFilters(registry());
    const byId = Object.fromEntries(
      filters.map((filter) => [filter.id, filter]),
    );

    expect(
      catalogNodesForFilter(
        nodes,
        byId[artifactFilterId({ id: "scalar.text", schema_version: 1 })]!,
      ).map((spec) => spec.operator_id),
    ).toEqual(["text.input", "text.transform"]);

    expect(
      catalogNodesForFilter(nodes, byId.sequence!).map(
        (spec) => spec.operator_id,
      ),
    ).toEqual(["table.batch"]);

    expect(
      catalogNodesForFilter(nodes, byId["any-artifact"]!).map(
        (spec) => spec.operator_id,
      ),
    ).toEqual(["generic.pass"]);
  });

  it("sorts by title then operator identity and intersects search with filters", () => {
    const nodes = catalogNodeSpecs(registry(), null);
    const filter = buildCatalogFilters(registry()).find(
      (candidate) => candidate.id === "all",
    )!;

    expect(sortCatalogNodes(nodes).map((spec) => spec.title)).toEqual([
      "Batch table",
      "Enter text",
      "OCR",
      "Pass any",
      "Transform text",
    ]);

    expect(
      filterAndSearchCatalogNodes(nodes, [filter], "transform", registry()).map(
        (spec) => spec.operator_id,
      ),
    ).toEqual(["text.transform"]);
  });

  it("builds All and an area tab per area with a visible Task", () => {
    const sources = buildSourceFilters(registry());

    expect(sources.map((filter) => [filter.id, filter.title])).toEqual([
      ["all", "All"],
      [areaFilterId("documents"), "Documents"],
      [areaFilterId("tables"), "Tables"],
    ]);
  });

  it("matches area and input-node filters", () => {
    const nodes = catalogNodeSpecs(registry(), null);
    const sources = buildSourceFilters(registry());
    const byId = Object.fromEntries(
      sources.map((filter) => [filter.id, filter]),
    );

    expect(
      catalogNodesForFilter(nodes, byId[areaFilterId("documents")]!).map(
        (spec) => spec.operator_id,
      ),
    ).toEqual(["text.input", "text.transform", "ocr.external"]);

    // Nodes that take no inputs because they are inputs themselves.
    expect(
      catalogNodesForFilter(nodes, INPUT_NODES_FILTER).map(
        (spec) => spec.operator_id,
      ),
    ).toEqual(["text.input", "ocr.external"]);
  });

  it("groups the picker by Task, in each Task's own order", () => {
    const groups = groupCatalogNodes(
      catalogNodeSpecs(registry()),
      visibleCatalogTasks(registry()),
    );

    expect(
      groups.map((group) => [
        group.key,
        group.title,
        group.nodes.map((spec) => spec.operator_id),
      ]),
    ).toEqual([
      ["task:read_document", "Read text from a document", ["ocr.external"]],
      [
        "task:work_with_text",
        "Work with text",
        ["text.transform", "text.input"],
      ],
      ["task:reshape_data", "Reshape data", ["table.batch", "generic.pass"]],
    ]);
  });

  it("lists a node two Tasks share once in the picker, and under both in the tree", () => {
    const base = registry();
    const shared = base.nodes.map((spec) =>
      spec.operator_id === "text.input"
        ? { ...spec, task_slugs: ["work_with_text", "reshape_data"] }
        : spec,
    );
    const withShared = { ...base, nodes: shared };

    const picker = groupCatalogNodes(shared, visibleCatalogTasks(withShared));
    expect(
      picker.flatMap((group) => group.nodes.map((spec) => spec.operator_id)),
    ).toEqual([
      "ocr.external",
      "text.transform",
      "text.input",
      "table.batch",
      "generic.pass",
    ]);

    const tree = catalogTaskTree(withShared, shared);
    expect(
      tree.map(({ area, tasks }) => [
        area.slug,
        tasks.map(({ task, operators }) => [
          task.slug,
          operators.map((spec) => spec.operator_id),
        ]),
      ]),
    ).toEqual([
      [
        "documents",
        [
          ["read_document", ["ocr.external"]],
          ["work_with_text", ["text.transform", "text.input"]],
        ],
      ],
      [
        "tables",
        [["reshape_data", ["table.batch", "generic.pass", "text.input"]]],
      ],
    ]);
  });

  it("intersects area, artifact, and input-node filters", () => {
    const nodes = catalogNodeSpecs(registry(), null);
    const sources = buildSourceFilters(registry());
    const builtin = sources.find((f) => f.id === areaFilterId("documents"))!;
    const textArtifact = buildCatalogFilters(registry()).find(
      (candidate) =>
        candidate.id ===
        artifactFilterId({ id: "scalar.text", schema_version: 1 }),
    )!;

    expect(
      filterAndSearchCatalogNodes(
        nodes,
        [builtin, textArtifact],
        "",
        registry(),
      ).map((spec) => spec.operator_id),
    ).toEqual(["text.input", "text.transform"]);

    expect(
      filterAndSearchCatalogNodes(
        nodes,
        [builtin, textArtifact, INPUT_NODES_FILTER],
        "",
        registry(),
      ).map((spec) => spec.operator_id),
    ).toEqual(["text.input"]);
  });

  it("summarizes ports with artifact titles", () => {
    const transform = catalogNodeSpecs(registry(), null).find(
      (spec) => spec.operator_id === "text.transform",
    )!;
    expect(catalogNodePortSummary(transform, registry())).toBe("Text → Text");
  });
});

describe("downstream candidates", () => {
  it("lists compatible nodes once and excludes optional instance-plug-only targets", () => {
    const source = port("text", "output");
    const sourceMeta = portMetaForPort(source);
    const nodes = [
      nodeSpec("text.transform", "builtin", 1, true, {
        title: "Transform text",
        inputs: [port("text", "input")],
        outputs: [port("text", "output")],
      }),
      nodeSpec("collect.optional", "builtin", 1, true, {
        title: "Optional collect",
        inputs: [
          port("items", "input", {
            instance_plugs: true,
            required: false,
          }),
        ],
        outputs: [port("text", "output")],
      }),
      nodeSpec("collect.required", "builtin", 1, true, {
        title: "Required collect",
        inputs: [
          port("items", "input", {
            instance_plugs: true,
            required: true,
          }),
        ],
        outputs: [port("text", "output")],
      }),
    ];

    const candidates = downstreamCandidatesFromOutput({
      sourcePort: source as Port & { readonly direction: "output" },
      sourceMeta,
      registry: { ...registry(), nodes },
      nodes,
    });

    expect(candidates.map((candidate) => candidate.spec.operator_id)).toEqual([
      "collect.required",
      "text.transform",
    ]);
    expect(candidates[0]?.choices).toHaveLength(1);
  });
});

describe("upstream candidates", () => {
  it("lists nodes whose outputs can feed the input", () => {
    const target = port("text", "input");
    const targetMeta = portMetaForPort(target);
    const nodes = [
      nodeSpec("text.transform", "builtin", 1, true, {
        title: "Transform text",
        inputs: [port("text", "input")],
        outputs: [port("text", "output")],
      }),
      nodeSpec("collect.optional", "builtin", 1, true, {
        title: "Optional collect",
        inputs: [
          port("items", "input", {
            instance_plugs: true,
            required: false,
          }),
        ],
        outputs: [port("text", "output")],
      }),
      nodeSpec("source.broken", "builtin", 1, true, {
        title: "Broken source",
        inputs: [],
        outputs: [
          port("rows", "output", {
            artifact_type: { id: "table.data", schema_version: 1 },
          }),
        ],
      }),
    ];

    const candidates = upstreamCandidatesFromInput({
      targetPort: target as Port & { readonly direction: "input" },
      targetMeta,
      registry: { ...registry(), nodes },
      nodes,
    });

    expect(candidates.map((candidate) => candidate.spec.operator_id)).toEqual([
      "collect.optional",
      "text.transform",
    ]);
    expect(candidates[0]?.choices[0]?.candidatePort.direction).toBe("output");
  });
});

describe("catalogSearchRank", () => {
  const titled = (title: string, description = "") =>
    nodeSpec(`op.${title}`, "builtin", 1, true, { title, description });

  it("puts nodes named for the query above nodes that mention it", () => {
    const ranks = [
      titled("Add integers"),
      titled("Integer sequence"),
      titled("Pad left", "adds padding"),
    ].map((spec) => [spec.title, catalogSearchRank(spec, "add")]);

    expect(ranks).toEqual([
      ["Add integers", 1],
      ["Integer sequence", 7],
      ["Pad left", 7],
    ]);
    expect(catalogSearchRank(titled("Add integers"), "add integers")).toBe(0);
    expect(catalogSearchRank(titled("Split text"), "text")).toBe(2);
    expect(catalogSearchRank(titled("Split text"), "text split")).toBe(4);
    expect(catalogSearchRank(titled("Split text"), "text join")).toBe(5);
  });

  it("finds a node by every word of the query, in any order", () => {
    const nodes = [titled("Split text"), titled("Join text")];
    expect(
      filterAndSearchCatalogNodes(nodes, [], "text split", {
        ...registry(),
        nodes,
      }).map((spec) => spec.title),
    ).toEqual(["Split text"]);
  });
});

it("keeps unlisted nodes out of the library and both discovery directions", () => {
  const catalog = registry();
  const input = { ...port("text", "input"), direction: "input" as const };
  const output = { ...port("text", "output"), direction: "output" as const };
  const hidden = [
    "notes.draft",
    "table.staging",
    "image.internal",
    "value.internal",
  ].map((id) =>
    nodeSpec(id, "builtin", 1, false, {
      inputs: [input],
      outputs: [output],
    }),
  );
  const visible = nodeSpec("text.visible", "builtin", 1, true, {
    inputs: [input],
    outputs: [output],
  });
  // An old picker may still have the pre-deprecation visibility flag.
  const legacy = boundaryNodeSpecs().map((spec) => ({
    ...spec,
    catalog_visible: true,
  }));
  const nodes = [...hidden, ...legacy, visible];
  const listed = catalogNodeSpecs({ ...catalog, nodes }, null);
  expect(listed.map((node) => node.operator_id)).toEqual(["text.visible"]);
  const downstream = downstreamCandidatesFromOutput({
    sourcePort: output,
    sourceMeta: portMetaForPort(output),
    registry: catalog,
    nodes,
  });
  const upstream = upstreamCandidatesFromInput({
    targetPort: input,
    targetMeta: portMetaForPort(input),
    registry: catalog,
    nodes,
  });
  expect(downstream).toHaveLength(1);
  expect(upstream).toHaveLength(1);
});
