import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type {
  GraphDefinition,
  NodeSpec,
  Port,
  SavedGraphNode,
} from "@/lib/api";

import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../test-fixtures";
import {
  graphInterface,
  graphInterfaces,
  type InterfacePort,
} from "./graph-interface";

/**
 * The shared account of the rules. Core and the Python client run the same
 * file, so a difference here means the three no longer agree on a port name.
 */
const FIXTURE = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      "../../libs/core/tests/unit/fixtures/graph_interfaces.json",
    ),
    "utf8",
  ),
) as {
  readonly catalog: readonly NodeSpec[];
  readonly project: { readonly graphs: readonly GraphDefinition[] };
  readonly interfaces: Readonly<
    Record<string, { inputs: unknown[]; outputs: unknown[] }>
  >;
};

const GRAPHS = FIXTURE.project.graphs;
const REGISTRY = { nodes: FIXTURE.catalog };

function wire({ port, nodeId, source }: InterfacePort) {
  return {
    name: port.name,
    title: port.title,
    node_id: nodeId,
    source: {
      call_path: source.callPath,
      graph_id: source.graphId,
      node_id: source.nodeId,
      port: source.port,
    },
    description: port.description ?? null,
    kind: port.kind,
    artifact_type: port.artifact_type ?? null,
    artifact_type_variable: port.artifact_type_variable ?? null,
    also_accepts: port.also_accepts ?? [],
    service_contracts: port.service_contracts ?? [],
    shape: port.shape,
    accepted_shapes: port.accepted_shapes,
    required: port.required,
    variadic: port.variadic,
    instance_plugs: port.instance_plugs,
    exclusive_group: port.exclusive_group ?? null,
  };
}

describe("graphInterface against the shared fixture", () => {
  it("states an interface for every Graph", () => {
    expect(Object.keys(FIXTURE.interfaces)).toEqual(
      GRAPHS.map((graph) => graph.id),
    );
  });

  it.each(GRAPHS.map((graph) => graph.id))(
    "derives what %s exposes",
    (graphId) => {
      const face = graphInterface(GRAPHS, graphId, REGISTRY);

      expect({
        inputs: face.inputs.map(wire),
        outputs: face.outputs.map(wire),
      }).toEqual(FIXTURE.interfaces[graphId]);
    },
  );
});

function node(
  id: string,
  operator_id: string,
  kind: SavedGraphNode["kind"] = "builtin",
): SavedGraphNode {
  return {
    id,
    kind,
    operator_id,
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
  };
}

function graph(id: string, nodes: SavedGraphNode[]): GraphDefinition {
  return {
    id,
    name: `Graph ${id}`,
    document: {
      schema_version: 7,
      nodes,
      edges: [],
      origins: [],
      agents: [],
    },
  };
}

function operator(inputs: Port[], outputs: Port[]): NodeSpec {
  return nodeSpecFixture({ operator_id: "step", inputs, outputs });
}

const ENGINE = { id: "test.engine", version: 1 };

describe("facts that name a sibling port", () => {
  const spec = operator(
    [
      artifactPortFixture({ name: "page", direction: "input" }),
      servicePortFixture({
        name: "engine",
        direction: "input",
        service_contracts: [ENGINE],
      }),
    ],
    [
      artifactPortFixture({
        name: "rows",
        direction: "output",
        requires_input: "page",
        requires_service_feature: { feature: "rows", input_port: "engine" },
        review: {
          candidate_port: "matches",
          key_column: "id",
          ignored_item_columns: [],
          ignored_candidate_columns: [],
        },
      }),
      artifactPortFixture({ name: "matches", direction: "output" }),
    ],
  );

  it("follows each port to its public name", () => {
    const graphs = [graph("g", [node("a", "step"), node("b", "step")])];

    const [rows] = graphInterface(graphs, "g", { nodes: [spec] }).outputs;

    expect(rows?.port).toMatchObject({
      name: "rows@a",
      requires_input: "page@a",
      requires_service_feature: { feature: "rows", input_port: "engine@a" },
      review: { candidate_port: "matches@a" },
    });
  });

  it("drops a fact about a port that is wired inside", () => {
    const wired: GraphDefinition = graph("g", [
      node("a", "step"),
      node("feed", "source"),
    ]);
    const graphs: GraphDefinition[] = [
      {
        ...wired,
        document: {
          ...wired.document,
          edges: ["page", "engine"].map((port) => ({
            id: port,
            from_node: "feed",
            from_port: "value",
            to_node: "a",
            to_port: port,
            enabled: true,
            collection_mode: "direct",
            conversion_path: [],
          })),
        },
      },
    ];

    const [rows] = graphInterface(graphs, "g", { nodes: [spec] }).outputs;

    expect(rows?.port.requires_input).toBeNull();
    expect(rows?.port.requires_service_feature).toBeNull();
    expect(rows?.port.review?.candidate_port).toBe("matches");
  });
});

describe("a draft that holds a call cycle", () => {
  const spec = operator(
    [],
    [artifactPortFixture({ name: "value", direction: "output" })],
  );
  const graphs = [
    graph("a", [node("s", "step"), node("to-b", "b", "call")]),
    graph("b", [node("s", "step"), node("to-a", "a", "call")]),
    graph("self", [node("s", "step"), node("to-self", "self", "call")]),
  ];

  it.each(["a", "b", "self"])(
    "gives the call of %s that closes it no ports",
    (graphId) => {
      const face = graphInterface(graphs, graphId, { nodes: [spec] });

      expect(face.outputs.map(({ port }) => port.name)).toEqual(["value"]);
    },
  );

  it("answers the same whichever Graph is derived first", () => {
    const forward = graphInterfaces(graphs, ["a", "b"], { nodes: [spec] });

    const backward = graphInterfaces(graphs, ["b", "a"], { nodes: [spec] });

    expect(forward.get("a")).toEqual(backward.get("a"));
    expect(forward.get("b")).toEqual(backward.get("b"));
  });
});

it("gives a Graph the Project does not hold no ports", () => {
  const face = graphInterface([], "gone", { nodes: [] });

  expect(face).toEqual({ inputs: [], outputs: [] });
});
