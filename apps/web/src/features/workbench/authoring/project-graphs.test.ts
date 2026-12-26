import {
  artifactPortFixture,
  nodeSpecFixture,
  packFixture,
  taskFixture,
} from "../test-fixtures";
import { emptyCanvasDocument } from "./graph-document";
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
  callPathsByGraph,
  callableGraphs,
  graphCallers,
  graphDeleteRefusal,
  liveCallPath,
  nextDuplicateGraphName,
  projectCatalogKey,
  registryWithProjectGraphs,
  wouldCreateCycle,
} from "./project-graphs";
import type { CanvasEdge, CanvasNode, NodeRegistry, NodeSpec } from "@/lib/api";
import type { GraphCanvas } from "./graph-interface";

/** A node that runs a Graph of the same canvas. */
function callNode(id: string, calleeId: string): CanvasNode {
  return {
    ...plain(id, calleeId),
    kind: "call",
    operator_version: CALL_NODE_OPERATOR_VERSION,
  };
}

/** An ordinary node, whose open ports are its Graph's. */
function plain(id: string, operatorId = "demo.op"): CanvasNode {
  return {
    id,
    graph_id: null,
    kind: "builtin",
    operator_id: operatorId,
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    refresh_generation: 0,
  };
}

interface Frame {
  readonly id: string;
  readonly name: string;
  readonly nodes: readonly CanvasNode[];
}

/** A Graph and the nodes that belong to it. */
function graph(
  id: string,
  name: string,
  nodes: readonly CanvasNode[] = [],
): Frame {
  return {
    id,
    name,
    nodes: nodes.map((node) => ({ ...node, graph_id: id })),
  };
}

function canvas(
  frames: readonly Frame[],
  edges: readonly CanvasEdge[] = [],
  loose: readonly CanvasNode[] = [],
): GraphCanvas {
  return {
    graphs: frames.map(({ id, name }) => ({
      id,
      name,
      color: "#475569",
      empty_position: null,
    })),
    nodes: [...frames.flatMap((frame) => frame.nodes), ...loose],
    edges,
    origins: [],
  };
}

const TEXT = { id: "scalar.text", schema_version: 1 };

function edge(from: string, to: string): CanvasEdge {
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
  it("lists every call of a Graph in document order, loose ones included", () => {
    const placed = canvas(
      [
        graph("caller-a", "Caller A", [
          plain("ignored", "callee"),
          callNode("a-2", "callee"),
          callNode("a-1", "callee"),
        ]),
        graph("other", "Other", [plain("x")]),
        graph("caller-b", "Caller B", [callNode("b-1", "callee")]),
        graph("callee", "Callee", [callNode("self", "unrelated")]),
      ],
      [],
      [callNode("loose", "callee")],
    );

    const callers = graphCallers(placed, "callee");

    expect(callers).toEqual([
      { graphId: "caller-a", nodeId: "a-2" },
      { graphId: "caller-a", nodeId: "a-1" },
      { graphId: "caller-b", nodeId: "b-1" },
      { graphId: null, nodeId: "loose" },
    ]);
  });

  const chain = canvas([
    graph("a", "A", [callNode("a-to-b", "b")]),
    graph("b", "B", [callNode("b-to-c", "c")]),
    graph("c", "C"),
  ]);
  const diamond = canvas([
    graph("a", "A", [callNode("a-to-b", "b"), callNode("a-to-c", "c")]),
    graph("b", "B"),
    graph("c", "C"),
  ]);

  it.each([
    ["a Graph calling itself", chain, "a", "a", true],
    ["closing a pair", chain, "b", "a", true],
    ["closing a chain", chain, "c", "a", true],
    ["the other half of a diamond", diamond, "b", "c", false],
    ["a loose call", chain, null, "a", false],
  ])("reads %s", (_, placed, callerId, calleeId, cyclic) => {
    const answer = wouldCreateCycle(placed, callerId, calleeId);

    expect(answer).toBe(cyclic);
  });

  it.each([
    // D calls B, so B cannot call it back; C only reaches A, so it may.
    ["b", ["a", "c"]],
    // The same rule from A's side: C calls A, so A cannot call C.
    ["a", ["b", "d"]],
    [null, ["a", "b", "c", "d"]],
  ])("offers what a call placed in %s may name", (callerId, expected) => {
    const placed = canvas([
      graph("a", "A"),
      graph("b", "B"),
      graph("c", "C", [callNode("c-to-a", "a")]),
      graph("d", "D", [callNode("d-to-b", "b")]),
    ]);

    const offered = callableGraphs(placed, callerId);

    expect(offered.map(({ id }) => id)).toEqual(expected);
  });

  it.each(["free", "no-such-graph", "one"])(
    "lets %s, which nothing calls, go",
    (graphId) => {
      const placed = canvas([
        graph("one", "One", [callNode("one-to-target", "target")]),
        graph("target", "Target"),
        graph("free", "Free"),
      ]);

      const refusal = graphDeleteRefusal(placed, graphId);

      expect(refusal).toBeNull();
    },
  );

  it("refuses to delete a called Graph, naming each caller once", () => {
    const placed = canvas(
      [
        graph("one", "One", [callNode("one-to-target", "target")]),
        graph("two", "Two", [
          callNode("two-to-target-1", "target"),
          callNode("two-to-target-2", "target"),
        ]),
        graph("target", "Target"),
      ],
      [],
      [callNode("loose", "target")],
    );

    const refusal = graphDeleteRefusal(placed, "target");

    expect(refusal).toBe(
      "“Target” is still called from “One”, “Two”, outside any Graph. Remove those call nodes first.",
    );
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
    const placed = canvas([
      graph("callee", "Callee", [plain("a", "rows.describe")]),
    ]);

    const [spec] = callNodeSpecs(placed, { nodes: [describe] });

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
    const placed = canvas(
      [
        graph("callee", "Callee", [plain("up", "text.upper")]),
        graph("main", "Main", [
          plain("source", "text.source"),
          callNode("call", "callee"),
        ]),
      ],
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
      placed,
    );

    const hydrated = hydrateAuthoredGraphDocument(
      { ...emptyCanvasDocument(), ...placed, name: "Project" },
      registry,
    );

    expect(hydrated.edges).toHaveLength(1);
    expect(hydrated.edges[0]?.data?.compatibilityIssues ?? []).toEqual([]);
    expect(hydrated.nodes.map(({ data }) => data.compatibility.status)).toEqual(
      ["supported", "supported", "supported"],
    );
  });

  it("adds the Project's Graphs to the registry without touching the input", () => {
    const placed = canvas([graph("one", "One"), graph("two", "Two")]);
    const registry = registryWith(["demo.op"]);

    const withGraphs = registryWithProjectGraphs(registry, placed);

    expect(registry.nodes).toHaveLength(1);
    expect(withGraphs.plugins.map(({ slug }) => slug)).toEqual([
      "builtin",
      PROJECT_GRAPHS_PLUGIN_SLUG,
    ]);
    expect(
      withGraphs.nodes.map((spec) => [spec.operator_id, spec.catalog_visible]),
    ).toEqual([
      ["demo.op", true],
      ["one", true],
      ["two", true],
    ]);
    expect(
      buildSourceFilters(withGraphs).map((filter) => filter.title),
    ).toEqual(["All"]);
    expect(
      groupCatalogNodes(catalogNodeSpecs(withGraphs), [])
        .at(-1)
        ?.nodes.map((node) => node.operator_id),
    ).toEqual(["one", "two"]);
  });

  it("replaces the entries of an earlier canvas", () => {
    const first = registryWithProjectGraphs(
      registryWith(["demo.op"]),
      canvas([graph("one", "One"), graph("two", "Two")]),
    );

    const again = registryWithProjectGraphs(
      first,
      canvas([graph("two", "Renamed")]),
    );

    expect(again.nodes.map(({ title }) => title)).toEqual([
      "demo.op",
      "Renamed",
    ]);
    expect(again.plugins).toHaveLength(first.plugins.length);
  });

  it("files the Graphs under the tasks that take them", () => {
    const registry: NodeRegistry = {
      ...registryWith(["demo.op"]),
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
    };

    const subscribed = registryWithProjectGraphs(
      registry,
      canvas([graph("one", "One")]),
    );

    expect(
      buildSourceFilters(subscribed).map((filter) => filter.title),
    ).toEqual(["All", "Graph building"]);
    expect(
      subscribed.nodes.find((spec) => spec.operator_id === "one"),
    ).toMatchObject({
      catalog_visible: true,
      pack_slugs: ["subgraphs"],
      task_slugs: ["reuse_graphs"],
    });
  });

  it("does not offer a Graph that cannot be called, and says why", () => {
    const placed = canvas(
      [graph("fed", "Fed", [plain("up", "text.upper")])],
      [{ ...edge("source", "up"), to_port: "config.style" }],
      [plain("source", "text.source")],
    );

    const [spec] = callNodeSpecs(placed, { nodes: [textSource, textUpper] });

    expect(spec?.catalog_visible).toBe(false);
    expect(spec?.uncallable_reason).toBe(
      "This Graph cannot be called: a setting is fed from outside the Graph or by an example value.",
    );
    expect(spec?.inputs.map(({ name }) => name)).toEqual(["text"]);
  });
});

describe("projectCatalogKey", () => {
  const installed = { nodes: [textSource, textUpper] };
  const frame = graph("one", "One", [
    plain("source", "text.source"),
    plain("up", "text.upper"),
  ]);

  it("holds still when no Graph's ports move", () => {
    const before = projectCatalogKey(canvas([frame]), installed);

    const after = projectCatalogKey(
      canvas([frame], [], [plain("loose", "text.upper")]),
      installed,
    );

    expect(after).toBe(before);
  });

  it("changes when a Graph's ports do", () => {
    const before = projectCatalogKey(canvas([frame]), installed);

    const after = projectCatalogKey(
      canvas([frame], [edge("source", "up")]),
      installed,
    );

    expect(after).not.toBe(before);
  });
});

describe("live call path", () => {
  const inner = { ...callNode("call-inner", "maps"), graph_id: "reports" };
  const nodes = [callNode("call-outer", "reports"), inner, plain("step")];

  it("keeps a path whose calls still run into each other", () => {
    const path = ["call-outer", "call-inner"];

    const live = liveCallPath(nodes, path);

    expect(live).toBe(path);
  });

  it.each([
    { path: ["call-outer", "gone"], live: ["call-outer"] },
    { path: ["gone", "call-inner"], live: [] },
    // `call-outer` stands on the canvas, not in the Graph `call-inner` runs.
    { path: ["call-inner", "call-outer"], live: ["call-inner"] },
    { path: ["step"], live: [] },
  ])("cuts $path to $live", ({ path, live }) => {
    const kept = liveCallPath(nodes, path);

    expect(kept).toEqual(live);
  });
});

describe("call paths by Graph", () => {
  it("gives each Graph on the path the calls that lead into it", () => {
    const inner = { ...callNode("call-inner", "maps"), graph_id: "reports" };

    const paths = callPathsByGraph(
      [callNode("call-outer", "reports"), inner],
      ["call-outer", "call-inner"],
    );

    expect([...paths]).toEqual([
      ["reports", ["call-outer"]],
      ["maps", ["call-outer", "call-inner"]],
    ]);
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
