import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { CanvasDocument, CanvasNode, NodeSpec, Port } from "@/lib/api";

import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../test-fixtures";
import {
  callabilityIssues,
  CanvasInterfaces,
  graphInterface,
  type CallabilityIssue,
  type GraphCanvas,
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
  readonly project: CanvasDocument;
  readonly interfaces: Readonly<
    Record<string, { inputs: unknown[]; outputs: unknown[] }>
  >;
  /** Why each Graph that is named here cannot be called; the rest can be. */
  readonly callability: Readonly<Record<string, unknown[]>>;
};

const CANVAS = FIXTURE.project;
const GRAPH_IDS = CANVAS.graphs.map((graph) => graph.id);
const REGISTRY = { nodes: FIXTURE.catalog };

function wire({ port, nodeId, source }: InterfacePort) {
  return {
    name: port.name,
    title: port.title,
    node_id: nodeId,
    source: {
      call_path: source.callPath,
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

function wireIssue(issue: CallabilityIssue) {
  return {
    kind: issue.kind,
    node_id: issue.nodeId,
    port: issue.port,
    edge_id: issue.edgeId,
    origin_id: issue.originId,
  };
}

describe("the shared fixture", () => {
  it("states an interface for every Graph", () => {
    expect(Object.keys(FIXTURE.interfaces).sort()).toEqual(
      [...GRAPH_IDS].sort(),
    );
    expect(GRAPH_IDS).toEqual(
      expect.arrayContaining(Object.keys(FIXTURE.callability)),
    );
  });

  it.each(GRAPH_IDS)("agrees on what %s exposes", (graphId) => {
    const face = graphInterface(CANVAS, graphId, REGISTRY);

    expect({
      inputs: face.inputs.map(wire),
      outputs: face.outputs.map(wire),
    }).toEqual(FIXTURE.interfaces[graphId]);
  });

  it.each(GRAPH_IDS)("agrees on whether %s can be called", (graphId) => {
    const issues = callabilityIssues(CANVAS, graphId, REGISTRY);

    expect(issues.map(wireIssue)).toEqual(FIXTURE.callability[graphId] ?? []);
  });
});

function node(
  id: string,
  graph_id: string,
  operator_id: string,
  kind: CanvasNode["kind"] = "builtin",
): CanvasNode {
  return {
    id,
    graph_id,
    kind,
    operator_id,
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    refresh_generation: 0,
  };
}

function canvas(
  graphIds: readonly string[],
  nodes: readonly CanvasNode[],
  parts: Partial<GraphCanvas> = {},
): GraphCanvas {
  return {
    graphs: graphIds.map((id) => ({
      id,
      name: `Graph ${id}`,
      color: "#475569",
      empty_position: null,
    })),
    nodes,
    edges: [],
    origins: [],
    ...parts,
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
    const placed = canvas(
      ["g"],
      [node("a", "g", "step"), node("b", "g", "step")],
    );

    const [rows] = graphInterface(placed, "g", { nodes: [spec] }).outputs;

    expect(rows?.port).toMatchObject({
      name: "rows@a",
      requires_input: "page@a",
      requires_service_feature: { feature: "rows", input_port: "engine@a" },
      review: { candidate_port: "matches@a" },
    });
  });

  it("drops a fact about a port that is wired inside", () => {
    const placed = canvas(
      ["g"],
      [node("a", "g", "step"), node("feed", "g", "source")],
      {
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
    );

    const [rows] = graphInterface(placed, "g", { nodes: [spec] }).outputs;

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
  const placed = canvas(
    ["a", "b", "self"],
    [
      node("a-step", "a", "step"),
      node("to-b", "a", "b", "call"),
      node("b-step", "b", "step"),
      node("to-a", "b", "a", "call"),
      node("self-step", "self", "step"),
      node("to-self", "self", "self", "call"),
    ],
  );

  it.each(["a", "b", "self"])(
    "gives the call of %s that closes it no ports",
    (graphId) => {
      const face = graphInterface(placed, graphId, { nodes: [spec] });

      expect(face.outputs.map(({ port }) => port.name)).toEqual(["value"]);
    },
  );

  it("answers the same whichever Graph is derived first", () => {
    const forward = new CanvasInterfaces(placed, { nodes: [spec] });
    const backward = new CanvasInterfaces(placed, { nodes: [spec] });

    const forwardA = forward.interface("a");
    const forwardB = forward.interface("b");
    const backwardB = backward.interface("b");
    const backwardA = backward.interface("a");

    expect(forwardA).toEqual(backwardA);
    expect(forwardB).toEqual(backwardB);
  });
});

it("gives a Graph the Project does not hold no ports", () => {
  const face = graphInterface(canvas([], []), "gone", { nodes: [] });

  expect(face).toEqual({ inputs: [], outputs: [] });
});

it("exposes dynamic ports through a nested call with their original source", () => {
  const placed = canvas(
    ["inner", "outer"],
    [
      {
        ...node("lookup", "inner", "demo.dynamic"),
        config: {
          ports: {
            inputs: [
              {
                name: "query",
                artifact_type: { id: "scalar.text", schema_version: 1 },
              },
            ],
            outputs: [
              {
                name: "matches",
                artifact_type: { id: "table.data", schema_version: 2 },
                shape: "many",
                required: false,
              },
            ],
          },
        },
      },
      node("call", "outer", "inner", "call"),
    ],
  );

  const face = graphInterface(placed, "outer", REGISTRY);

  expect(face.inputs.map(({ port }) => port.name)).toEqual(["engine", "query"]);
  expect(face.outputs).toMatchObject([
    {
      nodeId: "call",
      source: { callPath: ["call"], nodeId: "lookup", port: "matches" },
      port: {
        name: "matches",
        artifact_type: { id: "table.data", schema_version: 2 },
        shape: "many",
        accepted_shapes: ["many"],
        required: false,
      },
    },
  ]);
});
