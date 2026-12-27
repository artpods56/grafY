import { describe, expect, it } from "vitest";

import type { NodeRegistry, CanvasNode } from "@/lib/api";

import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../test-fixtures";
import {
  collectionModesForConnection,
  isConnectionAccepted,
} from "./graph-authoring";
import { collectionModeRepairCommands } from "./edge-collection-modes";
import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "./graph-document";
import {
  effectiveOutputPortShape,
  resolveGraphSemantics,
} from "./graph-semantics";
import { registryWithProjectGraphs } from "./project-graphs";
import { hydrateAuthoredGraphDocument } from "./saved-graph";

function registryWith(nodes: NodeRegistry["nodes"]): NodeRegistry {
  return {
    areas: [],
    tasks: [],
    packs: [],
    nodes,
    artifact_types: [
      {
        key: { id: "image.jpeg", schema_version: 1 },
        title: "JPEG image",
        preview_kind: "image",
        bundle: { format: "binary-file", version: 1 },
        field_projections: [],
        payload_schema: {},
      },
      {
        key: { id: "document.regions", schema_version: 1 },
        title: "Regions",
        preview_kind: "file",
        bundle: { format: "inline-json", version: 1 },
        field_projections: [],
        payload_schema: {},
      },
      {
        key: { id: "scalar.text", schema_version: 1 },
        title: "Text",
        preview_kind: "text",
        bundle: { format: "inline-json", version: 1 },
        field_projections: [],
        payload_schema: {},
      },
    ],
    artifact_conversions: [],
    plugins: [],
  };
}

function emptyDocument(
  overrides: Partial<
    Pick<AuthoredGraphDocument, "nodes" | "edges" | "origins">
  > = {},
): Pick<AuthoredGraphDocument, "nodes" | "edges" | "origins"> {
  return {
    nodes: [],
    edges: [],
    origins: [],
    ...overrides,
  };
}

describe("resolveGraphSemantics", () => {
  it("resolves exact specs with shape_field overrides and falls back to operator_id for displaySpec", () => {
    const dynamicInputSpec = nodeSpecFixture({
      operator_id: "value.constant",
      operator_version: 1,
      config_schema: {
        type: "object",
        properties: { shape: { type: "string", default: "one" } },
      },
      outputs: [
        artifactPortFixture({
          name: "value",
          direction: "output",
          shape: "one",
          shape_field: "shape",
        }),
      ],
    });
    const registry = registryWith([dynamicInputSpec]);

    const semantics = resolveGraphSemantics(
      emptyDocument({
        nodes: [
          {
            id: "exact",
            kind: "builtin",
            operator_id: "value.constant",
            operator_version: 1,
            config: { shape: "many" },
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 0, y: 0 },
          },
          {
            id: "stale-version",
            kind: "builtin",
            operator_id: "value.constant",
            operator_version: 9,
            config: { shape: "many" },
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 200, y: 0 },
          },
        ],
      }),
      registry,
    );

    const exact = semantics.nodes.get("exact");
    expect(exact?.compatibility.status).toBe("supported");
    expect(exact?.spec?.outputs[0]?.shape).toBe("many");
    expect(exact?.effectiveOutputShapes.get("value")).toBe("many");

    const stale = semantics.nodes.get("stale-version");
    expect(stale?.compatibility.status).toBe("unsupported");
    expect(stale?.spec).toBeNull();
    expect(stale?.displaySpec?.outputs[0]?.shape).toBe("many");
  });

  it("cascades map repairs from a sequence origin through downstream operators and widens output shapes", () => {
    const readSpec = nodeSpecFixture({
      operator_id: "ocr.read_document",
      inputs: [
        artifactPortFixture({
          name: "scan",
          direction: "input",
          artifact_type: { id: "image.jpeg", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "regions",
          direction: "output",
          artifact_type: { id: "document.regions", schema_version: 1 },
        }),
        servicePortFixture({
          name: "reader_service",
          direction: "output",
          service_contracts: [{ id: "ocr.document", version: 1 }],
        }),
      ],
    });
    const drawSpec = nodeSpecFixture({
      operator_id: "image.draw_boxes",
      inputs: [
        artifactPortFixture({
          name: "image",
          direction: "input",
          artifact_type: { id: "image.jpeg", schema_version: 1 },
        }),
        artifactPortFixture({
          name: "boxes",
          direction: "input",
          artifact_type: { id: "document.regions", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "image",
          direction: "output",
          artifact_type: { id: "image.jpeg", schema_version: 1 },
        }),
      ],
    });
    const registry = registryWith([readSpec, drawSpec]);

    const semantics = resolveGraphSemantics(
      emptyDocument({
        nodes: [
          {
            id: "read",
            kind: "builtin",
            operator_id: "ocr.read_document",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 0, y: 0 },
          },
          {
            id: "draw",
            kind: "builtin",
            operator_id: "image.draw_boxes",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 300, y: 0 },
          },
        ],
        origins: [
          {
            id: "origin-1",
            to_node: "read",
            to_port: "scan",
            to_plug: null,
            collection_mode: "direct",
            conversion_path: [],
            role: "constant",
            value: {
              artifact_type: "image.jpeg",
              schema_version: 1,
              index_key: "index",
              ordered: true,
              item_refs: [
                {
                  artifact_id: "a1",
                  artifact_type: "image.jpeg",
                  schema_version: 1,
                },
                {
                  artifact_id: "a2",
                  artifact_type: "image.jpeg",
                  schema_version: 1,
                },
              ],
            },
          },
        ],
        edges: [
          {
            id: "edge-1",
            from_node: "read",
            from_port: "regions",
            to_node: "draw",
            to_port: "boxes",
            to_plug: null,
            enabled: true,
            collection_mode: "direct",
            conversion_path: [],
          },
        ],
      }),
      registry,
    );

    expect(semantics.originModeRepairs.get("origin-1")).toBe("map");
    expect(semantics.edgeModeRepairs.get("edge-1")).toBe("map");
    expect(semantics.origins.get("origin-1")?.collectionMode).toBe("map");
    expect(semantics.origins.get("origin-1")?.allowedCollectionModes).toEqual([
      "map",
    ]);
    expect(semantics.edges.get("edge-1")?.collectionMode).toBe("map");
    expect(semantics.edges.get("edge-1")?.allowedCollectionModes).toEqual([
      "map",
    ]);

    const readNode = semantics.nodes.get("read");
    expect(readNode?.runsPerItem).toBe(true);
    expect(readNode?.mappedInputPorts).toEqual(["scan"]);
    expect(readNode?.effectiveOutputShapes.get("regions")).toBe("many");
    expect(readNode?.effectiveOutputShapes.get("reader_service")).toBe("one");
    expect(
      effectiveOutputPortShape(semantics, "read", readSpec.outputs[0]!),
    ).toBe("many");
    expect(
      effectiveOutputPortShape(semantics, "read", readSpec.outputs[1]!),
    ).toBe("one");

    const drawNode = semantics.nodes.get("draw");
    expect(drawNode?.runsPerItem).toBe(true);
    expect(drawNode?.mappedInputPorts).toEqual(["boxes"]);
    expect(drawNode?.effectiveOutputShapes.get("image")).toBe("many");
  });

  it("separates active runsPerItem from disabled map drivers used during authoring", () => {
    const sourceSpec = nodeSpecFixture({
      operator_id: "source",
      outputs: [
        artifactPortFixture({
          name: "items",
          direction: "output",
          shape: "many",
        }),
      ],
    });
    const stepSpec = nodeSpecFixture({
      operator_id: "step",
      inputs: [
        artifactPortFixture({ name: "item", direction: "input", shape: "one" }),
      ],
      outputs: [
        artifactPortFixture({ name: "out", direction: "output", shape: "one" }),
      ],
    });
    const registry = registryWith([sourceSpec, stepSpec]);

    const semantics = resolveGraphSemantics(
      emptyDocument({
        nodes: [
          {
            id: "source",
            kind: "builtin",
            operator_id: "source",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 0, y: 0 },
          },
          {
            id: "step",
            kind: "builtin",
            operator_id: "step",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 200, y: 0 },
          },
        ],
        edges: [
          {
            id: "disabled-map",
            from_node: "source",
            from_port: "items",
            to_node: "step",
            to_port: "item",
            to_plug: null,
            enabled: false,
            collection_mode: "map",
            conversion_path: [],
          },
        ],
      }),
      registry,
    );

    const step = semantics.nodes.get("step");
    expect(step?.runsPerItem).toBe(false);
    expect(step?.mappedInputPorts).toEqual([]);
    expect(step?.effectiveOutputShapes.get("out")).toBe("one");
    expect(step?.outputsWidenedForAuthoring).toBe(true);
    expect(step?.allMappedInputPorts).toEqual(["item"]);
    expect(step?.authoringOutputShapes.get("out")).toBe("many");
    expect(semantics.mappedNodeIds.has("step")).toBe(false);
    expect(semantics.authoringMappedNodeIds.has("step")).toBe(true);
  });

  it("flags unsupported modules, stale call ports, bad plugs/bindings, and missing edge ports", () => {
    const calleeSpec = nodeSpecFixture({
      operator_id: "project.graph.child",
      inputs: [artifactPortFixture({ name: "input", direction: "input" })],
      outputs: [artifactPortFixture({ name: "output", direction: "output" })],
    });
    const opSpec = nodeSpecFixture({
      operator_id: "text.echo",
      inputs: [artifactPortFixture({ name: "text", direction: "input" })],
      outputs: [artifactPortFixture({ name: "text", direction: "output" })],
    });
    const registry = registryWith([calleeSpec, opSpec]);

    const semantics = resolveGraphSemantics(
      emptyDocument({
        nodes: [
          {
            id: "mod",
            kind: "module",
            operator_id: "text.echo",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 0, y: 0 },
          },
          {
            id: "stale-call",
            kind: "call",
            operator_id: "project.graph.child",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 100, y: 0 },
          },
          {
            id: "bad-plug",
            kind: "builtin",
            operator_id: "text.echo",
            operator_version: 1,
            config: {},
            input_plugs: [{ id: "p1", port: "text" }],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 200, y: 0 },
          },
          {
            id: "bad-binding",
            kind: "builtin",
            operator_id: "text.echo",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [
              {
                variable: "T",
                artifact_type: { id: "scalar.text", schema_version: 1 },
              },
            ],
            position: { x: 300, y: 0 },
          },
          {
            id: "stale-edge-owner",
            kind: "builtin",
            operator_id: "text.echo",
            operator_version: 1,
            config: {},
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: { x: 400, y: 0 },
          },
        ],
        edges: [
          {
            id: "call-edge",
            from_node: "stale-call",
            from_port: "removed_output",
            to_node: "stale-edge-owner",
            to_port: "removed_input",
            to_plug: null,
            enabled: true,
            collection_mode: "direct",
            conversion_path: [],
          },
        ],
      }),
      registry,
    );

    expect(semantics.nodes.get("mod")?.compatibility.status).toBe(
      "unsupported",
    );
    expect(semantics.nodes.get("stale-call")?.compatibility.status).toBe(
      "invalid",
    );
    expect(semantics.nodes.get("bad-plug")?.compatibility.status).toBe(
      "invalid",
    );
    expect(semantics.nodes.get("bad-binding")?.compatibility.status).toBe(
      "invalid",
    );
    expect(semantics.nodes.get("stale-edge-owner")?.compatibility.status).toBe(
      "invalid",
    );
  });
});

describe("a call node whose callee changed", () => {
  const callee = nodeSpecFixture({
    operator_id: "callee",
    title: "Callee",
    inputs: [
      artifactPortFixture({
        name: "text",
        direction: "input",
        artifact_type: { id: "scalar.text", schema_version: 1 },
      }),
    ],
  });
  const call = {
    id: "call",
    kind: "call" as const,
    operator_id: "callee",
    operator_version: 1,
    config: {},
    input_plugs: [],
    refresh_generation: 0,
    artifact_type_bindings: [],
    position: { x: 0, y: 0 },
  };

  it("ignores the slots and types of ports the callee closed", () => {
    const node = {
      ...call,
      input_plugs: [{ id: "slot", port: "rows@collect" }],
      refresh_generation: 0,
      artifact_type_bindings: [
        {
          variable: "T@collect",
          artifact_type: { id: "scalar.text", schema_version: 1 },
        },
      ],
    };

    const semantics = resolveGraphSemantics(
      emptyDocument({ nodes: [node] }),
      registryWith([callee]),
    );

    expect(semantics.nodes.get("call")?.compatibility.status).toBe("supported");
  });

  it("asks to connect again when a name passed to a port without slots", () => {
    const node = { ...call, input_plugs: [{ id: "slot", port: "text" }] };
    const value = {
      artifact_id: "00000000-0000-4000-8000-000000000001",
      artifact_type: "scalar.text",
      schema_version: 1,
    };

    const semantics = resolveGraphSemantics(
      emptyDocument({
        nodes: [node],
        origins: [
          {
            id: "origin",
            to_node: "call",
            to_port: "text",
            to_plug: "slot",
            role: "constant",
            value,
            collection_mode: "direct",
            conversion_path: [],
          },
        ],
      }),
      registryWith([callee]),
    );

    expect(semantics.nodes.get("call")?.compatibility).toMatchObject({
      status: "invalid",
      issues: ["Input “text” changed on “Callee”. Connect it again."],
    });
  });
});

describe("mapping a call node", () => {
  const text = { id: "scalar.text", schema_version: 1 };
  const source = nodeSpecFixture({
    operator_id: "source",
    outputs: [
      artifactPortFixture({
        name: "items",
        direction: "output",
        artifact_type: text,
        shape: "many",
      }),
    ],
  });
  const echo = nodeSpecFixture({
    operator_id: "echo",
    output_schema: { properties: { result: {} } },
    inputs: [
      artifactPortFixture({
        name: "text",
        direction: "input",
        artifact_type: text,
      }),
    ],
    outputs: [
      artifactPortFixture({
        name: "result",
        direction: "output",
        artifact_type: text,
      }),
    ],
  });
  const node = (
    id: string,
    operator_id: string,
    kind: CanvasNode["kind"] = "builtin",
    graph_id: string | null = null,
  ): CanvasNode => ({
    id,
    graph_id,
    kind,
    operator_id,
    operator_version: 1,
    config: {},
    input_plugs: [],
    refresh_generation: 0,
    artifact_type_bindings: [],
    position: { x: 0, y: 0 },
  });
  const edge = (
    id: string,
    [from_node, from_port]: [string, string],
    [to_node, to_port]: [string, string],
    collection_mode: "direct" | "map",
  ) => ({
    id,
    from_node,
    from_port,
    to_node,
    to_port,
    to_plug: null,
    enabled: true,
    collection_mode,
    conversion_path: [],
  });
  const document: AuthoredGraphDocument = {
    ...emptyCanvasDocument(),
    name: "Project",
    graphs: [
      { id: "callee", name: "Callee", color: "#475569", empty_position: null },
    ],
    nodes: [
      node("a", "echo", "builtin", "callee"),
      node("b", "echo", "builtin", "callee"),
      node("feed", "source"),
      node("call", "callee", "call"),
      node("first", "echo"),
      node("second", "echo"),
    ],
    edges: [
      edge("in", ["feed", "items"], ["call", "text@a"], "map"),
      edge("mapped", ["call", "result@a"], ["first", "text"], "map"),
      edge("single", ["call", "result@b"], ["second", "text"], "direct"),
    ],
  };
  const registry = registryWithProjectGraphs(
    registryWith([source, echo]),
    document,
  );

  it("repeats only the step the list is mapped into", () => {
    const semantics = resolveGraphSemantics(document, registry);

    const call = semantics.nodes.get("call");
    expect(Object.fromEntries(call?.effectiveOutputShapes ?? [])).toEqual({
      "result@a": "many",
      "result@b": "one",
    });
    expect(call?.compatibility.status).toBe("supported");
    expect(semantics.edgeModeRepairs.size).toBe(0);
  });

  it.each([
    { shape: "one", accepts: ["one"], allowed: [], status: "invalid" },
    {
      shape: "one",
      accepts: ["one", "many"],
      allowed: ["map"],
      status: "supported",
    },
    { shape: "many", accepts: ["one"], allowed: [], status: "invalid" },
  ] as const)(
    "checks the owning step's $shape output and its internal consumer accepting $accepts",
    ({ shape, accepts, allowed, status }) => {
      const inner = {
        ...echo,
        operator_id: "inner",
        outputs: [
          artifactPortFixture({ name: "result", direction: "output", shape }),
        ],
      };
      const consumer = {
        ...echo,
        inputs: [
          artifactPortFixture({
            name: "text",
            direction: "input",
            accepted_shapes: accepts,
          }),
        ],
      };
      const placed = {
        ...document,
        nodes: [
          node("a", "inner", "builtin", "callee"),
          node("b", "echo", "builtin", "callee"),
          node("feed", "source"),
          node("call", "callee", "call"),
        ],
        edges: [
          edge(
            "inside",
            ["a", "result"],
            ["b", "text"],
            shape === "one" ? "direct" : "map",
          ),
          edge("in", ["feed", "items"], ["call", "text"], "map"),
        ],
      };
      const catalog = registryWithProjectGraphs(
        registryWith([source, inner, consumer]),
        placed,
      );

      const semantics = resolveGraphSemantics(placed, catalog);

      expect(semantics.edges.get("in")?.allowedCollectionModes).toEqual(
        allowed,
      );
      expect(semantics.nodes.get("call")?.compatibility.status).toBe(status);
      expect(semantics.mappedNodeIds.has("call")).toBe(status === "supported");
    },
  );

  it.each([true, false])(
    "checks a nested call's direct consumer when enabled is %s",
    (enabled) => {
      const placed = {
        ...document,
        graphs: [
          ...document.graphs,
          { ...document.graphs[0]!, id: "leaf", name: "Leaf" },
        ],
        nodes: [
          node("inner", "echo", "builtin", "leaf"),
          node("a", "leaf", "call", "callee"),
          node("b", "echo", "builtin", "callee"),
          node("feed", "source"),
          node("call", "callee", "call"),
        ],
        edges: [
          {
            ...edge("inside", ["a", "result"], ["b", "text"], "direct"),
            enabled,
          },
          edge(
            "in",
            ["feed", "items"],
            ["call", enabled ? "text" : "text@a"],
            "map",
          ),
        ],
      };
      const catalog = registryWithProjectGraphs(
        registryWith([source, echo]),
        placed,
      );

      const semantics = resolveGraphSemantics(placed, catalog);

      expect(semantics.edges.get("in")?.allowedCollectionModes).toEqual(
        enabled ? [] : ["map"],
      );
      expect(semantics.nodes.get("call")?.compatibility.status).toBe(
        enabled ? "invalid" : "supported",
      );
    },
  );

  it("follows an internal map edge to a scalar-only direct consumer", () => {
    const placed = {
      ...document,
      nodes: [
        node("a", "echo", "builtin", "callee"),
        node("b", "echo", "builtin", "callee"),
        node("c", "echo", "builtin", "callee"),
        node("feed", "source"),
        node("call", "callee", "call"),
      ],
      edges: [
        edge("repeat", ["a", "result"], ["b", "text"], "map"),
        edge("single", ["b", "result"], ["c", "text"], "direct"),
        edge("in", ["feed", "items"], ["call", "text"], "map"),
      ],
    };
    const catalog = registryWithProjectGraphs(
      registryWith([source, echo]),
      placed,
    );

    const semantics = resolveGraphSemantics(placed, catalog);

    expect(semantics.edges.get("in")?.allowedCollectionModes).toEqual([]);
    expect(semantics.nodes.get("call")?.compatibility.status).toBe("invalid");
  });

  it("refuses a mapped call when the inner step has a non-port output field", () => {
    const inner = {
      ...echo,
      output_schema: { properties: { result: {}, metadata: {} } },
    };
    const catalog = registryWithProjectGraphs(
      registryWith([source, inner]),
      document,
    );

    const semantics = resolveGraphSemantics(document, catalog);

    expect(semantics.nodes.get("call")?.compatibility.status).toBe("invalid");
    expect(semantics.mappedNodeIds.has("call")).toBe(false);
  });

  it("asks for no repair of a connection from the step that runs once", () => {
    const commands = collectionModeRepairCommands(document, registry);

    expect(commands).toEqual([]);
  });

  it("ignores a disabled connection to a port the callee no longer has", () => {
    const stale = {
      ...document,
      edges: [
        {
          ...edge("gone", ["feed", "items"], ["call", "removed"], "direct"),
          enabled: false,
        },
      ],
    };

    const semantics = resolveGraphSemantics(stale, registry);

    expect(semantics.nodes.get("call")?.compatibility.status).toBe("supported");
  });
});

describe("connections between instances of a dynamic operator", () => {
  const spec = nodeSpecFixture({
    operator_id: "demo.dynamic",
    dynamic_ports_config_field: "ports",
  });
  const registry = registryWith([spec]);
  const text = { id: "scalar.text", schema_version: 1 };
  const first: CanvasNode = {
    id: "first",
    kind: "builtin",
    operator_id: spec.operator_id,
    operator_version: 1,
    position: { x: 0, y: 0 },
    refresh_generation: 0,
    artifact_type_bindings: [],
    input_plugs: [],
    config: {
      ports: {
        inputs: [{ name: "query", artifact_type: text }],
        outputs: [{ name: "result", artifact_type: text }],
      },
    },
  };
  const document: AuthoredGraphDocument = {
    ...emptyCanvasDocument(),
    name: "Lookup",
    nodes: [
      first,
      {
        ...first,
        id: "second",
        config: {
          ports: {
            inputs: [{ name: "value", artifact_type: text }],
            outputs: [{ name: "answer", artifact_type: text }],
          },
        },
      },
    ],
    origins: [
      {
        id: "list",
        to_node: "first",
        to_port: "query",
        role: "constant",
        collection_mode: "direct",
        conversion_path: [],
        value: {
          artifact_type: text.id,
          schema_version: 1,
          sequence_id: "queries",
          index_key: "index",
          ordered: true,
          item_refs: [
            { artifact_id: "a", artifact_type: text.id, schema_version: 1 },
          ],
        },
      },
    ],
    edges: [
      {
        id: "wire",
        from_node: "first",
        from_port: "result",
        to_node: "second",
        to_port: "value",
        enabled: true,
        collection_mode: "direct",
        conversion_path: [],
      },
    ],
  };

  const outputContracts = [
    { label: "no artifact outputs", outputs: [] },
    {
      label: "a many output",
      outputs: [
        { name: "answer", artifact_type: text },
        { name: "batch", shape: "many", artifact_type: text },
      ],
    },
  ];

  it.each(outputContracts)(
    "refuses to map a connection into a step with $label",
    ({ outputs }) => {
      const target = {
        ...first,
        id: "second",
        config: {
          ports: { inputs: [{ name: "value", artifact_type: text }], outputs },
        },
      };
      const edited = { ...document, nodes: [first, target] };
      const connection = {
        source: "first",
        sourcePort: "result",
        target: "second",
        targetPort: "value",
      };
      const { nodes } = hydrateAuthoredGraphDocument(edited, registry);
      const origins = [
        { ...document.origins[0]!, collection_mode: "map" as const },
      ];

      const modes = collectionModesForConnection(
        connection,
        nodes,
        [],
        origins,
      );
      const accepted = isConnectionAccepted(
        connection,
        nodes,
        [],
        registry.artifact_types,
        [],
        null,
        origins,
      );
      const semantics = resolveGraphSemantics(edited, registry);
      const saved = resolveGraphSemantics(
        {
          ...edited,
          edges: [{ ...document.edges[0]!, collection_mode: "map" }],
        },
        registry,
      );

      expect(modes).toEqual([]);
      expect(accepted).toBe(false);
      expect(semantics.edgeModeRepairs.size).toBe(0);
      expect(semantics.edges.get("wire")?.allowedCollectionModes).toEqual([]);
      expect(saved.nodes.get("second")?.compatibility.status).toBe("invalid");
      expect(saved.authoringMappedNodeIds.has("second")).toBe(false);
      expect(
        saved.nodes.get("second")?.effectiveOutputShapes.get("answer"),
      ).not.toBe("many");
    },
  );

  it.each(outputContracts)(
    "refuses to map an origin into a step with $label",
    ({ outputs }) => {
      const target = {
        ...first,
        config: {
          ports: { inputs: [{ name: "query", artifact_type: text }], outputs },
        },
      };
      const edited = { nodes: [target], origins: document.origins, edges: [] };

      const semantics = resolveGraphSemantics(edited, registry);
      const saved = resolveGraphSemantics(
        {
          ...edited,
          origins: [{ ...document.origins[0]!, collection_mode: "map" }],
        },
        registry,
      );

      expect(semantics.originModeRepairs.size).toBe(0);
      expect(semantics.origins.get("list")?.allowedCollectionModes).toEqual([]);
      expect(saved.nodes.get("first")?.compatibility.status).toBe("invalid");
      expect(saved.authoringMappedNodeIds.size).toBe(0);
    },
  );

  it("does not map or repair a list origin when a schema field is not an output port", () => {
    const catalog = registryWith([
      { ...spec, output_schema: { properties: { metadata: {} } } },
    ]);

    const semantics = resolveGraphSemantics(document, catalog);
    const repairs = collectionModeRepairCommands(document, catalog);

    expect(semantics.origins.get("list")?.allowedCollectionModes).toEqual([]);
    expect(semantics.originModeRepairs.size).toBe(0);
    expect(semantics.edgeModeRepairs.size).toBe(0);
    expect(repairs).toEqual([]);
  });

  it("keeps a removed origin input from driving the node or repairing downstream edges", () => {
    const edited = {
      ...document,
      origins: [
        {
          ...document.origins[0]!,
          to_port: "removed",
          collection_mode: "map" as const,
        },
      ],
    };

    const semantics = resolveGraphSemantics(edited, registry);
    const repairs = collectionModeRepairCommands(edited, registry);

    const node = semantics.nodes.get("first");
    expect(node?.compatibility.status).toBe("invalid");
    expect(node?.mappedInputPorts).toEqual([]);
    expect(node?.allMappedInputPorts).toEqual([]);
    expect(node?.effectiveOutputShapes.get("result")).toBe("one");
    expect(node?.authoringOutputShapes.get("result")).toBe("one");
    expect(semantics.mappedNodeIds.size).toBe(0);
    expect(repairs).toEqual([]);
  });

  it.each(["inputs", "outputs"])(
    "flags an unavailable dynamic artifact type on %s",
    (direction) => {
      const node = {
        ...first,
        config: {
          ports: {
            [direction]: [
              {
                name: "missing",
                artifact_type: { ...text, schema_version: 2 },
              },
            ],
          },
        },
      };

      const semantics = resolveGraphSemantics(
        emptyDocument({ nodes: [node] }),
        registry,
      );

      expect(semantics.nodes.get("first")?.compatibility).toMatchObject({
        status: "invalid",
        issues: [expect.stringContaining("scalar.text@2")],
      });
    },
  );

  it("widens the mapped instance's output without changing its declaration", () => {
    const semantics = resolveGraphSemantics(document, registry);

    const source = semantics.nodes.get("first");
    expect(source?.mappedInputPorts).toEqual(["query"]);
    expect(source?.spec?.outputs[0]?.shape).toBe("one");
    expect(source?.effectiveOutputShapes.get("result")).toBe("many");
    expect(semantics.nodes.get("second")?.mappedInputPorts).toEqual(["value"]);
  });

  it("repairs both the sequence origin and the downstream wire", () => {
    const commands = collectionModeRepairCommands(document, registry);

    expect(commands).toEqual([
      {
        kind: "update_origin",
        origin_id: "list",
        update: { collection_mode: "map" },
      },
      {
        kind: "update_edge",
        edge_id: "wire",
        update: { collection_mode: "map" },
      },
    ]);
  });

  it("restores direct mode when the map driver disappears", () => {
    const unmapped = {
      ...document,
      origins: [],
      edges: document.edges.map((edge) => ({
        ...edge,
        collection_mode: "map" as const,
      })),
    };

    const commands = collectionModeRepairCommands(unmapped, registry);

    expect(commands).toEqual([
      {
        kind: "update_edge",
        edge_id: "wire",
        update: { collection_mode: "direct" },
      },
    ]);
  });

  it("hydrates a wire with distinct declarations at the two ends", () => {
    const hydrated = hydrateAuthoredGraphDocument(document, registry);

    expect(hydrated.edges[0]?.data?.collectionMode).toBe("map");
    expect(hydrated.edges[0]?.data?.compatibilityIssues).toBeUndefined();
    expect(hydrated.nodes[1]?.data.spec.outputs).toMatchObject([
      { name: "answer" },
    ]);
  });

  it("flags a saved wire after the output declaration is removed", () => {
    const edited = {
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === "first" ? { ...node, config: {} } : node,
      ),
    };

    const semantics = resolveGraphSemantics(edited, registry);

    expect(semantics.nodes.get("first")?.compatibility.status).toBe("invalid");
    expect(semantics.nodes.get("second")?.compatibility.status).toBe(
      "supported",
    );
  });
});
