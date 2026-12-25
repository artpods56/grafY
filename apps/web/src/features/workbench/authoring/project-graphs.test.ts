import {
  artifactPortFixture,
  nodeSpecFixture,
  packFixture,
  taskFixture,
} from "../test-fixtures";
import { hydrateAuthoredGraphDocument } from "./saved-graph";
import {
  buildSourceFilters,
  catalogNodeSpecs,
  groupCatalogNodes,
} from "./node-catalog";
import { describe, expect, it } from "vitest";

import {
  CALL_NODE_OPERATOR_VERSION,
  PROJECT_GRAPHS_PLUGIN_SLUG,
  callNodeSpecs,
  callableGraphs,
  graphCallers,
  graphDeleteRefusal,
  nextDuplicateGraphName,
  projectCatalogKey,
  registryWithProjectGraphs,
  wouldCreateCycle,
} from "./project-graphs";
import type {
  GraphDefinition,
  NodeRegistry,
  NodeSpec,
  SavedGraphDocument,
  SavedGraphEdge,
  SavedGraphNode,
} from "@/lib/api";

function documentOf(nodes: readonly SavedGraphNode[]): SavedGraphDocument {
  return {
    schema_version: 7,
    nodes,
    edges: [],
    origins: [],
    agents: [],
    presentation: {
      views: [],
      cards: [],
      links: [],
      bindings: [],
      annotations: [],
    },
  };
}

/** A node that places a sibling Graph on the canvas. */
function callNode(id: string, calleeId: string): SavedGraphNode {
  return {
    id,
    kind: "call",
    operator_id: calleeId,
    operator_version: CALL_NODE_OPERATOR_VERSION,
    position: { x: 0, y: 0 },
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
  };
}

/** An ordinary node, whose open ports are its Graph's. */
function plain(id: string, operatorId = "demo.op"): SavedGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: operatorId,
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
  };
}

function graph(
  id: string,
  name: string,
  nodes: readonly SavedGraphNode[] = [],
  edges: readonly SavedGraphEdge[] = [],
): GraphDefinition {
  return { id, name, document: { ...documentOf(nodes), edges } };
}

const TEXT = { id: "scalar.text", schema_version: 1 };

function edge(from: string, to: string): SavedGraphEdge {
  return {
    id: `${from}-${to}`,
    enabled: true,
    from_node: from,
    from_port: "value",
    to_node: to,
    to_port: "text",
    to_plug: null,
    collection_mode: "direct",
    projection: null,
    route_offset: null,
    conversion_path: [],
  };
}

const textSource = nodeSpecFixture({
  operator_id: "text.source",
  outputs: [
    artifactPortFixture({
      name: "value",
      direction: "output",
      artifact_type: TEXT,
    }),
  ],
});

const textUpper = nodeSpecFixture({
  operator_id: "text.upper",
  inputs: [
    artifactPortFixture({
      name: "text",
      direction: "input",
      required: true,
      artifact_type: TEXT,
    }),
  ],
  outputs: [
    artifactPortFixture({
      name: "upper",
      direction: "output",
      artifact_type: TEXT,
    }),
  ],
});

function catalogSpec(operatorId: string): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: operatorId,
    operator_version: 1,
    plugin_slug: "builtin",
    origin: "builtin",
    title: operatorId,
    description: "",
    inputs: [],
    outputs: [],
    config_schema: {},
    input_schema: {},
    output_schema: {},
    runnable: true,
    catalog_visible: true,
  };
}

function registryWith(operatorIds: readonly string[]): NodeRegistry {
  return {
    areas: [],
    tasks: [],
    packs: [],
    plugins: [
      {
        entry_kind: "plugin",
        origin: "builtin",
        slug: "builtin",
        title: "Built-in",
      },
    ],
    artifact_types: [],
    artifact_conversions: [],
    nodes: operatorIds.map(catalogSpec),
  };
}

describe("project-graphs calls", () => {
  it("lists every call site of a Graph in graph order then node order", () => {
    const graphs = [
      graph("caller-a", "Caller A", [
        plain("ignored", "callee"),
        callNode("a-2", "callee"),
        callNode("a-1", "callee"),
      ]),
      graph("other", "Other", [plain("x")]),
      graph("caller-b", "Caller B", [callNode("b-1", "callee")]),
      graph("callee", "Callee", [callNode("self", "unrelated")]),
    ];

    expect(graphCallers(graphs, "callee")).toEqual([
      { graphId: "caller-a", nodeId: "a-2" },
      { graphId: "caller-a", nodeId: "a-1" },
      { graphId: "caller-b", nodeId: "b-1" },
    ]);
  });

  it("refuses a call that would make the call relation cyclic", () => {
    const chain = [
      graph("a", "A", [callNode("a-to-b", "b")]),
      graph("b", "B", [callNode("b-to-c", "c")]),
      graph("c", "C"),
    ];
    // A Graph never calls itself.
    expect(wouldCreateCycle(chain, "a", "a")).toBe(true);
    // B calling A would close A -> B -> A.
    expect(wouldCreateCycle(chain, "b", "a")).toBe(true);
    // C calling A would close A -> B -> C -> A.
    expect(wouldCreateCycle(chain, "c", "a")).toBe(true);

    const diamond = [
      graph("a", "A", [callNode("a-to-b", "b"), callNode("a-to-c", "c")]),
      graph("b", "B"),
      graph("c", "C"),
    ];
    // B calling C is the other half of a diamond, not a cycle.
    expect(wouldCreateCycle(diamond, "b", "c")).toBe(false);
  });

  it("offers the siblings a Graph may call, in graph order", () => {
    const graphs = [
      graph("a", "A"),
      graph("b", "B"),
      graph("c", "C", [callNode("c-to-a", "a")]),
      graph("d", "D", [callNode("d-to-b", "b")]),
    ];
    // D calls B, so B cannot call it back; C only reaches A, so it may.
    expect(
      callableGraphs(graphs, "b").map((candidate) => candidate.id),
    ).toEqual(["a", "c"]);
    // The same rule from A's side: C calls A, so A cannot call C.
    expect(
      callableGraphs(graphs, "a").map((candidate) => candidate.id),
    ).toEqual(["b", "d"]);
  });

  it("refuses to delete a Graph that is still called, naming its callers", () => {
    const graphs = [
      graph("one", "One", [callNode("one-to-target", "target")]),
      graph("two", "Two", [
        callNode("two-to-target-1", "target"),
        callNode("two-to-target-2", "target"),
      ]),
      graph("target", "Target"),
      graph("free", "Free"),
    ];

    expect(graphDeleteRefusal(graphs, "free")).toBeNull();
    expect(graphDeleteRefusal(graphs, "no-such-graph")).toBeNull();
    expect(graphDeleteRefusal(graphs, "one")).toBeNull();

    expect(graphDeleteRefusal(graphs, "two")).toBeNull();

    expect(graphDeleteRefusal(graphs, "target")).toBe(
      "“Target” is still called from “One”, “Two”. Remove those call nodes first.",
    );

    const once = [
      graph("solo", "Solo", [
        callNode("solo-to-target-1", "target"),
        callNode("solo-to-target-2", "target"),
      ]),
      graph("target", "Target"),
    ];
    expect(graphDeleteRefusal(once, "target")).toBe(
      "“Target” is still called from “Solo”. Remove those call nodes first.",
    );

    // A call node inside the Graph itself is not a caller of it.
    const selfish = [graph("target", "Target", [callNode("own", "target")])];
    expect(graphDeleteRefusal(selfish, "target")).toBeNull();
  });
});

describe("project-graphs specs", () => {
  it("shows a call node as the callee's interface", () => {
    const describe = nodeSpecFixture({
      operator_id: "rows.describe",
      inputs: [
        artifactPortFixture({
          name: "rows",
          direction: "input",
          required: true,
          artifact_type: { id: "table.data", schema_version: 2 },
        }),
        artifactPortFixture({
          name: "note",
          direction: "input",
          description: "Optional note",
          artifact_type: null,
          artifact_type_variable: null,
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "report",
          direction: "output",
          artifact_type: TEXT,
        }),
      ],
    });
    const callee = graph("callee", "Callee", [plain("a", "rows.describe")]);

    const [spec] = callNodeSpecs(
      [callee],
      [callee],
      { nodes: [describe] },
      () => true,
    );

    expect(spec).toMatchObject({
      operator_id: "callee",
      operator_version: CALL_NODE_OPERATOR_VERSION,
      plugin_slug: PROJECT_GRAPHS_PLUGIN_SLUG,
      title: "Callee",
      description: "Runs the Graph “Callee” as one step.",
      config_schema: {},
      catalog_visible: true,
    });
    expect(spec?.inputs).toMatchObject([
      {
        name: "rows",
        artifact_type: { id: "table.data", schema_version: 2 },
        required: true,
      },
      // A handle with neither a type nor a variable has no colour to take.
      { name: "note", artifact_type_variable: "note" },
    ]);
    expect(spec?.outputs).toMatchObject([
      { name: "report", artifact_type: TEXT },
    ]);
  });

  it("hydrates a saved call node and its connection without compatibility errors", () => {
    const callee = graph("callee", "Callee", [plain("up", "text.upper")]);
    const main = graph(
      "main",
      "Main",
      [plain("source", "text.source"), callNode("call", "callee")],
      [edge("source", "call")],
    );
    const registry = registryWithProjectGraphs(
      {
        ...registryWith([]),
        nodes: [textSource, textUpper],
        artifact_types: [
          {
            key: TEXT,
            title: "Text",
            preview_kind: "text",
            payload_schema: {},
            field_projections: [],
            bundle: { format: "inline-json", version: 1 },
          },
        ],
      },
      [main, callee],
      main.id,
    );

    const hydrated = hydrateAuthoredGraphDocument(
      {
        name: main.name,
        nodes: main.document.nodes,
        edges: main.document.edges,
        origins: [],
        agents: [],
      },
      registry,
    );

    expect(hydrated.edges).toHaveLength(1);
    expect(hydrated.edges[0]?.data?.compatibilityIssues ?? []).toEqual([]);
    expect(hydrated.nodes.map(({ data }) => data.compatibility.status)).toEqual(
      ["supported", "supported"],
    );
  });

  it("adds the Project's Graphs to the registry without touching the input", () => {
    const graphs = [
      graph("open", "Open"),
      graph("visible", "Visible"),
      graph("blocked", "Blocked", [callNode("blocked-to-open", "open")]),
    ];
    const registry = registryWith(["demo.op"]);
    const before = registry.nodes.length;

    const withGraphs = registryWithProjectGraphs(registry, graphs, "open");
    const added = withGraphs.nodes.slice(before);

    expect(withGraphs).not.toBe(registry);
    expect(registry.nodes.length).toBe(before);
    expect(withGraphs.plugins).toHaveLength(2);
    expect(withGraphs.plugins[1]?.slug).toBe(PROJECT_GRAPHS_PLUGIN_SLUG);

    expect(added.map((spec) => spec.operator_id)).toEqual([
      "visible",
      "blocked",
    ]);
    const visibility = new Map(
      added.map((spec) => [spec.operator_id, spec.catalog_visible]),
    );
    expect(visibility.get("visible")).toBe(true);
    expect(
      buildSourceFilters(withGraphs).map((filter) => filter.title),
    ).toEqual(["All"]);
    expect(
      groupCatalogNodes(catalogNodeSpecs(withGraphs), [])
        .at(-1)
        ?.nodes.map((node) => node.operator_id),
    ).toEqual(["visible"]);

    const subscribed = registryWithProjectGraphs(
      {
        ...registry,
        areas: [{ slug: "graph", title: "Graph building" }],
        tasks: [
          taskFixture({
            slug: "reuse_graphs",
            title: "Reuse graphs and values",
            area: "graph",
            pack_slugs: ["subgraphs"],
            includes_project_graphs: true,
          }),
        ],
        packs: [
          packFixture({
            slug: "subgraphs",
            title: "Sub-graphs & Constants",
            includes_project_graphs: true,
          }),
        ],
      },
      graphs,
      "open",
    );
    expect(
      buildSourceFilters(subscribed).map((filter) => filter.title),
    ).toEqual(["All", "Graph building"]);
    expect(
      catalogNodeSpecs(subscribed).map((spec) => spec.operator_id),
    ).toEqual(["demo.op", "visible"]);
    expect(
      subscribed.nodes.find((spec) => spec.operator_id === "visible"),
    ).toMatchObject({
      catalog_visible: true,
      pack_slugs: ["subgraphs"],
      task_slugs: ["reuse_graphs"],
    });
    // Blocked reaches the open Graph, so calling it back would be a cycle.
    expect(visibility.get("blocked")).toBe(false);

    // Re-projecting the result adds the plugin entry once.
    const again = registryWithProjectGraphs(withGraphs, graphs, "open");
    expect(again.nodes).toHaveLength(withGraphs.nodes.length);
    expect(
      again.plugins.filter(
        (plugin) => plugin.slug === PROJECT_GRAPHS_PLUGIN_SLUG,
      ),
    ).toHaveLength(1);

    // With no Graph open nothing is offered, but every Graph is still described.
    const nothingOpen = registryWithProjectGraphs(registry, graphs, null);
    expect(
      nothingOpen.nodes
        .slice(before)
        .map((spec) => [spec.operator_id, spec.catalog_visible]),
    ).toEqual([
      ["open", false],
      ["visible", false],
      ["blocked", false],
    ]);
  });
});

describe("projectCatalogKey", () => {
  const installed = { nodes: [textSource, textUpper] };
  const unwired = [plain("source", "text.source"), plain("up", "text.upper")];
  const open = graph("open", "Open", unwired);
  const caller = graph("caller", "Caller", [callNode("call", "open")]);
  const sibling = graph("sibling", "Sibling", unwired);

  it("holds still while the open Graph and its callers are wired", () => {
    const wired = graph("open", "Open", unwired, [edge("source", "up")]);
    const grown = graph("caller", "Caller", [
      callNode("call", "open"),
      plain("up", "text.upper"),
    ]);

    const before = projectCatalogKey(
      [open, caller, sibling],
      "open",
      installed,
    );
    const after = projectCatalogKey([wired, grown, sibling], "open", installed);

    expect(after).toBe(before);
  });

  it("changes when a Graph the open one can call changes its ports", () => {
    const wired = graph("sibling", "Sibling", unwired, [edge("source", "up")]);

    const before = projectCatalogKey(
      [open, caller, sibling],
      "open",
      installed,
    );
    const after = projectCatalogKey([open, caller, wired], "open", installed);

    expect(after).not.toBe(before);
  });
});

describe("project-graphs duplicate names", () => {
  const named = (names: readonly string[]) => names.map((name) => ({ name }));

  it("names the first copy plainly and the next ones by number", () => {
    expect(nextDuplicateGraphName(named(["Main"]), "Main")).toBe("Main copy");
    expect(nextDuplicateGraphName(named(["Main", "Main copy"]), "Main")).toBe(
      "Main copy 2",
    );
    expect(
      nextDuplicateGraphName(
        named(["Main", "Main copy", "Main copy 2"]),
        "Main",
      ),
    ).toBe("Main copy 3");
  });

  it("never takes a name another Graph already holds, whatever its case", () => {
    expect(nextDuplicateGraphName(named(["Main", "MAIN COPY"]), "Main")).toBe(
      "Main copy 2",
    );
  });

  it("keeps the 160-character budget a rename allows", () => {
    const long = "x".repeat(160);
    expect(nextDuplicateGraphName([], long)).toBe(`${"x".repeat(155)} copy`);
  });

  it("falls back to the untitled name when the source is blank", () => {
    expect(nextDuplicateGraphName([], "   ")).toBe("Untitled workflow copy");
  });
});
