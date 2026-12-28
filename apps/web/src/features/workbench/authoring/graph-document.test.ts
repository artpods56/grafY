import { describe, expect, it } from "vitest";

import type {
  CanvasBinding,
  CanvasCard,
  CanvasDocument,
  CanvasGraph,
  CanvasNote,
  CanvasOrigin,
  ProjectView,
} from "@/lib/api";
import {
  applyGraphCommand,
  authoredGraphDocument,
  createCanvasDraft,
  emptyCanvasDocument,
  executionInvalidatedNodeIds,
  type AuthoredGraphDocument,
  type CanvasDraft,
} from "./graph-document";
import { FRAME_HEADER, FRAME_PADDING } from "./graph-frames";

const node = (id: string, graphId: string | null = null) => ({
  id,
  graph_id: graphId,
  kind: "builtin" as const,
  operator_id: `test.${id}`,
  operator_version: 1,
  config: { label: id },
  input_plugs: [],
  refresh_generation: 0,
  artifact_type_bindings: [],
  position: { x: 0, y: 0 },
  layout: null,
});

const edge = {
  id: "edge-1",
  from_node: "source",
  from_port: "output",
  to_node: "target",
  to_port: "input",
  to_plug: null,
  enabled: true,
  collection_mode: "direct" as const,
  projection: null,
  conversion_path: [],
  route_offset: null,
};

function document(): AuthoredGraphDocument {
  return {
    ...emptyCanvasDocument(),
    name: "Draft",
    nodes: [node("source"), node("target")],
    edges: [edge],
  };
}

describe("reorder_input_plug", () => {
  const a = { id: "a", port: "layers" };
  const b = { id: "b", port: "layers" };
  const c = { id: "c", port: "layers" };
  const x = { id: "x", port: "labels" };
  const y = { id: "y", port: "labels" };
  const command = {
    kind: "reorder_input_plug",
    node_id: "source",
    port: "layers",
    plug_id: "b",
    to_index: 0,
  } as const;

  it.each([
    { name: "one port", plugs: [a, b, c], to: 2, expected: [a, c, b] },
    {
      name: "a second port",
      plugs: [x, y, a, b],
      to: 0,
      expected: [x, y, b, a],
    },
    {
      name: "interleaved ports",
      plugs: [a, x, b, y, c],
      to: 2,
      expected: [a, x, c, y, b],
    },
    {
      name: "before the first slot",
      plugs: [x, a, b, c],
      to: -1,
      expected: [x, b, a, c],
    },
    {
      name: "past the last slot",
      plugs: [a, x, b, c, y],
      to: 99,
      expected: [a, x, c, b, y],
    },
  ])("moves within the port for $name", ({ plugs, to, expected }) => {
    const graph = {
      ...document(),
      nodes: [{ ...node("source"), input_plugs: plugs }, node("target")],
    };
    const move = { ...command, to_index: to };

    const next = applyGraphCommand(graph, move);
    const invalidated = executionInvalidatedNodeIds(graph, move);

    expect(next.nodes[0]?.input_plugs).toEqual(expected);
    expect(invalidated).toEqual(new Set(["source", "target"]));
  });

  it.each([1, 99])(
    "retains the document and execution when index %i leaves the plug in place",
    (to_index) => {
      const graph = {
        ...document(),
        nodes: [
          { ...node("source"), input_plugs: [x, a, y, b] },
          node("target"),
        ],
      };
      const move = { ...command, to_index };

      const next = applyGraphCommand(graph, move);
      const invalidated = executionInvalidatedNodeIds(graph, move);

      expect(next).toBe(graph);
      expect(invalidated.size).toBe(0);
    },
  );

  it.each(["x", "missing"])(
    "rejects a plug outside the requested port (%s)",
    (plug_id) => {
      const graph = {
        ...document(),
        nodes: [{ ...node("source"), input_plugs: [a, x, b] }, node("target")],
      };

      const move = () => applyGraphCommand(graph, { ...command, plug_id });

      expect(move).toThrow(
        `Graph command targets missing input plug ${plug_id}`,
      );
    },
  );
});

describe("authored graph document", () => {
  it("preserves a call node kind through document projection", () => {
    const request = createCanvasDraft({
      ...emptyCanvasDocument(),
      name: "Draft",
      nodes: [{ ...node("call"), kind: "call" }],
    });
    expect(authoredGraphDocument(request).nodes[0]?.kind).toBe("call");
    expect(request.document.nodes[0]?.kind).toBe("call");
  });

  it("round-trips only saved graph fields", () => {
    const value = document();
    const request = createCanvasDraft(value);

    expect(request).toEqual({
      name: value.name,
      document: {
        schema_version: 8,
        graphs: [],
        nodes: value.nodes,
        edges: value.edges,
        origins: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
    });
    expect(JSON.stringify(value)).not.toContain("callback");
    expect(JSON.stringify(value)).not.toContain("selection");
    expect(JSON.stringify(value)).not.toContain("viewport");
    expect(JSON.stringify(value)).not.toContain("privateFieldDraft");
    expect(JSON.stringify(value)).not.toContain("presence");
    expect(JSON.stringify(value)).not.toContain("execution");
  });

  it("round-trips the complete normalized durable graph payload", () => {
    const input: CanvasDraft = {
      name: "Operator-agnostic graph",
      document: {
        schema_version: 8,
        graphs: [
          {
            id: "flow",
            name: "Flow",
            color: "#475569",
            empty_position: null,
          },
        ],
        nodes: [
          {
            id: "legacy-node",
            graph_id: "flow",
            kind: "builtin",
            operator_id: "unavailable.operator",
            operator_version: 7,
            config: {
              nested: {
                ordered: ["first", { value: 2 }],
                arbitrary: true,
              },
            },
            input_plugs: [
              { id: "plug-first", port: "items" },
              { id: "plug-second", port: "items" },
            ],
            refresh_generation: 0,
            artifact_type_bindings: [
              {
                variable: "Z",
                artifact_type: { id: "artifact.z", schema_version: 3 },
              },
              {
                variable: "A",
                artifact_type: { id: "artifact.a", schema_version: 1 },
              },
            ],
            position: { x: 120, y: 240 },
            layout: { width: 420, body_height: 180, appendix_height: 320 },
          },
        ],
        edges: [
          {
            id: "legacy-edge",
            from_node: "legacy-node",
            from_port: "output",
            to_node: "target-node",
            to_port: "items",
            to_plug: "plug-second",
            enabled: false,
            collection_mode: "map",
            projection: { path: ["properties", "value"] },
            conversion_path: [
              { id: "convert-a", version: 1 },
              { id: "convert-b", version: 2 },
            ],
            route_offset: { x: 18, y: -6 },
          },
        ],
        origins: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
    };

    const canonical = authoredGraphDocument(input);

    expect(createCanvasDraft(canonical)).toEqual({
      name: "Operator-agnostic graph",
      document: {
        schema_version: 8,
        graphs: [
          {
            id: "flow",
            name: "Flow",
            color: "#475569",
            empty_position: null,
          },
        ],
        nodes: [
          {
            id: "legacy-node",
            graph_id: "flow",
            kind: "builtin",
            operator_id: "unavailable.operator",
            operator_version: 7,
            config: {
              nested: {
                ordered: ["first", { value: 2 }],
                arbitrary: true,
              },
            },
            input_plugs: [
              { id: "plug-first", port: "items" },
              { id: "plug-second", port: "items" },
            ],
            refresh_generation: 0,
            artifact_type_bindings: [
              {
                variable: "Z",
                artifact_type: { id: "artifact.z", schema_version: 3 },
              },
              {
                variable: "A",
                artifact_type: { id: "artifact.a", schema_version: 1 },
              },
            ],
            position: { x: 120, y: 240 },
            layout: { width: 420, body_height: 180, appendix_height: 320 },
          },
        ],
        edges: [
          {
            id: "legacy-edge",
            from_node: "legacy-node",
            from_port: "output",
            to_node: "target-node",
            to_port: "items",
            to_plug: "plug-second",
            enabled: false,
            collection_mode: "map",
            projection: { path: ["properties", "value"] },
            conversion_path: [
              { id: "convert-a", version: 1 },
              { id: "convert-b", version: 2 },
            ],
            route_offset: { x: 18, y: -6 },
          },
        ],
        origins: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
    });
  });

  it("projects adversarial React Flow runtime fields at both durable boundaries", () => {
    const runtimeNode = {
      ...node("source"),
      config: { nested: { result: "legitimate config content" } },
      selected: true,
      width: 480,
      height: 220,
      internals: { handleBounds: { source: [] } },
      onConfigChange: () => undefined,
      execution: { status: "failed" },
      progress: { entries: [] },
      run: { status: "succeeded" },
      result: { payload: "runtime result" },
      presence: { userId: "other-user" },
      privateFieldDraft: "draft-only value",
    };
    const runtimeEdge = {
      ...edge,
      selected: true,
      sourceX: 480,
      sourceY: 220,
      internals: { z: 1 },
      onUpdate: () => undefined,
      execution: { status: "failed" },
      progress: { entries: [] },
      run: { status: "succeeded" },
      result: { payload: "runtime result" },
      presence: { userId: "other-user" },
      privateFieldDraft: "draft-only value",
    };
    const input: CanvasDraft = {
      name: "Adversarial graph",
      document: {
        ...emptyCanvasDocument(),
        nodes: [runtimeNode as unknown as CanvasDocument["nodes"][number]],
        edges: [runtimeEdge as unknown as CanvasDocument["edges"][number]],
      },
    };

    const canonical = authoredGraphDocument(input);
    const request = createCanvasDraft(canonical);
    const serialized = JSON.stringify({ canonical, request });

    expect(canonical.nodes[0]?.config).toEqual({
      nested: { result: "legitimate config content" },
    });
    expect(canonical.nodes[0]).not.toHaveProperty("selected");
    expect(canonical.nodes[0]).not.toHaveProperty("internals");
    expect(canonical.nodes[0]).not.toHaveProperty("onConfigChange");
    expect(canonical.nodes[0]).not.toHaveProperty("execution");
    expect(canonical.edges[0]).not.toHaveProperty("sourceX");
    expect(canonical.edges[0]).not.toHaveProperty("onUpdate");
    expect(canonical.edges[0]).not.toHaveProperty("presence");
    expect(serialized).not.toContain("runtime result");
    expect(serialized).not.toContain("draft-only value");
    expect(serialized).not.toContain("other-user");
  });

  it("projects cloneable runtime fields at every structural command boundary", () => {
    const runtimeFields = [
      "selected",
      "execution",
      "dimensions",
      "internals",
      "callbackLike",
      "progress",
      "run",
      "result",
      "presence",
      "privateFieldDraft",
    ];
    const expectNoRuntimeFields = (value: object) => {
      for (const field of runtimeFields) {
        expect(value).not.toHaveProperty(field);
      }
    };
    const runtimeNode = {
      ...node("added-node"),
      selected: true,
      execution: { status: "failed" },
      dimensions: { width: 480, height: 220 },
      internals: { handleBounds: { source: [] } },
      callbackLike: { name: "onConfigChange" },
      progress: { entries: [] },
      run: { status: "succeeded" },
      result: { payload: "runtime result" },
      presence: { userId: "other-user" },
      privateFieldDraft: "draft-only value",
      layout: {
        width: 480,
        body_height: 220,
        appendix_height: 80,
        selected: true,
        internals: { measured: true },
      },
      input_plugs: [
        {
          id: "added-plug",
          port: "items",
          selected: true,
          callbackLike: { name: "onPlugChange" },
        },
      ],
      refresh_generation: 0,
      artifact_type_bindings: [
        {
          variable: "T",
          artifact_type: {
            id: "artifact.t",
            schema_version: 2,
            selected: true,
            execution: { status: "failed" },
          },
        },
      ],
    };
    const runtimeEdge = {
      ...edge,
      id: "added-edge",
      selected: true,
      dimensions: { width: 480, height: 220 },
      internals: { sourceX: 1 },
      callbackLike: { name: "onEdgeChange" },
      execution: { status: "failed" },
      progress: { entries: [] },
      run: { status: "succeeded" },
      result: { payload: "runtime result" },
      presence: { userId: "other-user" },
      privateFieldDraft: "draft-only value",
      projection: { path: ["value"], selected: true },
      conversion_path: [{ id: "convert", version: 1, selected: true }],
      route_offset: { x: 4, y: 8, selected: true },
    };

    let result = applyGraphCommand(document(), {
      kind: "add_node",
      node: runtimeNode as never,
    });
    const addedNode = result.nodes.find(
      (candidate) => candidate.id === "added-node",
    );
    expect(addedNode).toBeDefined();
    expectNoRuntimeFields(addedNode as object);
    expect(addedNode?.layout).toEqual({
      width: 480,
      body_height: 220,
      appendix_height: 80,
    });
    expect(addedNode?.input_plugs).toEqual([
      { id: "added-plug", port: "items" },
    ]);
    expect(addedNode?.artifact_type_bindings).toEqual([
      {
        variable: "T",
        artifact_type: { id: "artifact.t", schema_version: 2 },
      },
    ]);
    expectNoRuntimeFields(addedNode?.layout as object);
    expectNoRuntimeFields(addedNode?.input_plugs?.[0] as object);
    expectNoRuntimeFields(addedNode?.artifact_type_bindings?.[0] as object);
    expectNoRuntimeFields(
      addedNode?.artifact_type_bindings?.[0]?.artifact_type as object,
    );

    result = applyGraphCommand(result, {
      kind: "add_edge",
      edge: runtimeEdge as never,
    });
    const addedEdge = result.edges.find(
      (candidate) => candidate.id === "added-edge",
    );
    expect(addedEdge).toBeDefined();
    expectNoRuntimeFields(addedEdge as object);
    expect(addedEdge?.projection).toEqual({ path: ["value"] });
    expect(addedEdge?.conversion_path).toEqual([{ id: "convert", version: 1 }]);
    expect(addedEdge?.route_offset).toEqual({ x: 4, y: 8 });
    expectNoRuntimeFields(addedEdge?.projection as object);
    expectNoRuntimeFields(addedEdge?.conversion_path?.[0] as object);
    expectNoRuntimeFields(addedEdge?.route_offset as object);

    result = applyGraphCommand(result, {
      kind: "update_edge",
      edge_id: "edge-1",
      update: {
        projection: { path: ["updated"], selected: true } as never,
        conversion_path: [
          { id: "updated", version: 2, execution: { status: "failed" } },
        ] as never,
        route_offset: { x: 12, y: 14, dimensions: { width: 2 } } as never,
        enabled: false,
      },
    });
    const updatedEdge = result.edges.find(
      (candidate) => candidate.id === "edge-1",
    );
    expect(updatedEdge?.projection).toEqual({ path: ["updated"] });
    expect(updatedEdge?.conversion_path).toEqual([
      { id: "updated", version: 2 },
    ]);
    expect(updatedEdge?.route_offset).toEqual({ x: 12, y: 14 });
    expectNoRuntimeFields(updatedEdge as object);
    expectNoRuntimeFields(updatedEdge?.projection as object);
    expectNoRuntimeFields(updatedEdge?.conversion_path?.[0] as object);
    expectNoRuntimeFields(updatedEdge?.route_offset as object);

    result = applyGraphCommand(result, {
      kind: "update_node_layout",
      node_id: "source",
      layout: {
        width: 500,
        body_height: 240,
        appendix_height: 90,
        selected: true,
        callbackLike: { name: "onLayoutChange" },
      } as never,
    });
    result = applyGraphCommand(result, {
      kind: "add_input_plug",
      node_id: "source",
      plug: {
        id: "source-plug",
        port: "items",
        dimensions: { width: 1 },
        callbackLike: { name: "onPlugChange" },
      } as never,
    });
    result = applyGraphCommand(result, {
      kind: "bind_artifact_type",
      node_id: "source",
      variable: "Bound",
      artifact_type: {
        id: "artifact.bound",
        schema_version: 4,
        selected: true,
        presence: { userId: "other-user" },
      } as never,
    });
    result = applyGraphCommand(result, {
      kind: "update_node_configuration_and_input_plugs",
      node_id: "source",
      config: { nested: { arbitrary: "content" } },
      input_plugs: [
        {
          id: "compound-plug",
          port: "items",
          selected: true,
          execution: { status: "failed" },
        },
      ] as never,
    });
    const source = result.nodes.find((candidate) => candidate.id === "source");
    expect(source?.layout).toEqual({
      width: 500,
      body_height: 240,
      appendix_height: 90,
    });
    expect(source?.input_plugs).toEqual([
      { id: "compound-plug", port: "items" },
    ]);
    expect(source?.artifact_type_bindings).toContainEqual({
      variable: "Bound",
      artifact_type: { id: "artifact.bound", schema_version: 4 },
    });
    expectNoRuntimeFields(source?.layout as object);
    expectNoRuntimeFields(source?.input_plugs?.[0] as object);
    expectNoRuntimeFields(
      source?.artifact_type_bindings?.find(
        (binding) => binding.variable === "Bound",
      ) as object,
    );

    const replacement = {
      ...emptyCanvasDocument(),
      name: "Replacement",
      nodes: [runtimeNode],
      edges: [runtimeEdge],
    };
    result = applyGraphCommand(result, {
      kind: "replace_document",
      document: replacement as never,
    });
    expectNoRuntimeFields(result.nodes[0] as object);
    expectNoRuntimeFields(result.nodes[0]?.layout as object);
    expectNoRuntimeFields(result.nodes[0]?.input_plugs?.[0] as object);
    expectNoRuntimeFields(
      result.nodes[0]?.artifact_type_bindings?.[0] as object,
    );
    expectNoRuntimeFields(
      result.nodes[0]?.artifact_type_bindings?.[0]?.artifact_type as object,
    );
    expectNoRuntimeFields(result.edges[0] as object);
    expectNoRuntimeFields(result.edges[0]?.projection as object);
    expectNoRuntimeFields(result.edges[0]?.conversion_path?.[0] as object);
    expectNoRuntimeFields(result.edges[0]?.route_offset as object);
  });

  it("applies a compound node removal and its incident edges atomically", () => {
    const result = applyGraphCommand(document(), {
      kind: "remove_nodes",
      node_ids: ["source"],
    });

    expect(result.nodes.map((candidate) => candidate.id)).toEqual(["target"]);
    expect(result.edges).toEqual([]);
  });

  it("updates configuration and layout without mutating the input document", () => {
    const original = document();
    const updated = applyGraphCommand(original, {
      kind: "update_node_configuration",
      node_id: "source",
      field: "label",
      value: "new label",
    });
    const laidOut = applyGraphCommand(updated, {
      kind: "update_node_layout",
      node_id: "source",
      layout: { width: 420, body_height: null, appendix_height: null },
    });

    expect(original.nodes[0]?.config).toEqual({ label: "source" });
    expect(laidOut.nodes[0]?.config).toEqual({ label: "new label" });
    expect(laidOut.nodes[0]?.layout).toEqual({
      width: 420,
      body_height: null,
      appendix_height: null,
    });
  });

  it("changes edge transport through a typed semantic command", () => {
    const result = applyGraphCommand(document(), {
      kind: "update_edge",
      edge_id: "edge-1",
      update: { enabled: false, collection_mode: "map" },
    });

    expect(result.edges[0]).toMatchObject({
      id: "edge-1",
      enabled: false,
      collection_mode: "map",
    });
  });

  it("adds, updates, and removes an origin through typed semantic commands", () => {
    const added = applyGraphCommand(document(), {
      kind: "add_origin",
      origin: {
        id: "origin-1",
        to_node: "target",
        to_port: "input",
        to_plug: null,
        role: "constant" as const,
        value: {
          artifact_id: "00000000-0000-4000-8000-000000000001",
          artifact_type: "scalar.text",
          schema_version: 1,
        },
        collection_mode: "direct" as const,
        conversion_path: [],
      },
    });

    expect(added.origins).toEqual([
      {
        id: "origin-1",
        to_node: "target",
        to_port: "input",
        to_plug: null,
        role: "constant" as const,
        value: {
          artifact_id: "00000000-0000-4000-8000-000000000001",
          artifact_type: "scalar.text",
          schema_version: 1,
        },
        collection_mode: "direct" as const,
        conversion_path: [],
        source_card_ids: null,
      },
    ]);

    const updated = applyGraphCommand(added, {
      kind: "update_origin",
      origin_id: "origin-1",
      update: { conversion_path: [{ id: "text.normalize", version: 2 }] },
    });

    expect(updated.origins[0]?.conversion_path).toEqual([
      { id: "text.normalize", version: 2 },
    ]);

    const removed = applyGraphCommand(updated, {
      kind: "remove_origins",
      origin_ids: ["origin-1"],
    });

    expect(removed.origins).toEqual([]);
  });

  it("prunes origins that target a removed node", () => {
    const withOrigin = applyGraphCommand(document(), {
      kind: "add_origin",
      origin: {
        id: "origin-1",
        to_node: "target",
        to_port: "input",
        to_plug: null,
        role: "constant" as const,
        value: {
          artifact_id: "00000000-0000-4000-8000-000000000001",
          artifact_type: "scalar.text",
          schema_version: 1,
        },
        collection_mode: "direct" as const,
        conversion_path: [],
      },
    });

    const result = applyGraphCommand(withOrigin, {
      kind: "remove_nodes",
      node_ids: ["target"],
    });

    expect(result.origins).toEqual([]);
  });

  it("rejects origin commands that target a missing or duplicate origin", () => {
    expect(() =>
      applyGraphCommand(document(), {
        kind: "update_origin",
        origin_id: "missing-origin",
        update: { to_port: "other" },
      }),
    ).toThrow("missing origin missing-origin");

    const origin = {
      id: "origin-1",
      to_node: "target",
      to_port: "input",
      to_plug: null,
      role: "constant" as const,
      value: {
        artifact_id: "00000000-0000-4000-8000-000000000001",
        artifact_type: "scalar.text",
        schema_version: 1,
      },
      collection_mode: "direct" as const,
      conversion_path: [],
    };
    const withOrigin = applyGraphCommand(document(), {
      kind: "add_origin",
      origin,
    });

    expect(() =>
      applyGraphCommand(withOrigin, { kind: "add_origin", origin }),
    ).toThrow("duplicate origin origin-1");
  });

  it("rejects an edge update for a missing edge", () => {
    expect(() =>
      applyGraphCommand(document(), {
        kind: "update_edge",
        edge_id: "missing-edge",
        update: { enabled: false },
      }),
    ).toThrow("missing edge missing-edge");
  });

  it("does not invalidate execution for a move, but scopes configuration invalidation", () => {
    const graph = document();
    const move = executionInvalidatedNodeIds(graph, {
      kind: "move_nodes",
      positions: [{ node_id: "source", x: 20, y: 30 }],
    });
    const targetEdit = executionInvalidatedNodeIds(graph, {
      kind: "update_node_configuration",
      node_id: "target",
      field: "label",
      value: "changed",
    });
    const bind = executionInvalidatedNodeIds(graph, {
      kind: "bind_artifact_type",
      node_id: "source",
      variable: "T",
      artifact_type: { id: "artifact.scalar", schema_version: 1 },
    });
    const reset = executionInvalidatedNodeIds(graph, {
      kind: "reset_artifact_type_binding",
      node_id: "source",
      variable: "T",
    });

    expect(move).toEqual(new Set());
    expect(targetEdit).toEqual(new Set(["target"]));
    expect(bind).toEqual(new Set(["source", "target"]));
    expect(reset).toEqual(new Set(["source", "target"]));
  });

  it("preserves edits when stale dispatchers apply sequentially", () => {
    let latest = document();
    const dispatchMove = () => {
      latest = applyGraphCommand(latest, {
        kind: "move_nodes",
        positions: [{ node_id: "source", x: 40, y: 50 }],
      });
    };
    const dispatchConfig = () => {
      latest = applyGraphCommand(latest, {
        kind: "update_node_configuration",
        node_id: "target",
        field: "label",
        value: "edited after move",
      });
    };

    dispatchMove();
    dispatchConfig();

    expect(latest.nodes).toEqual([
      { ...node("source"), position: { x: 40, y: 50 } },
      { ...node("target"), config: { label: "edited after move" } },
    ]);
  });
});

function graph(id: string, name = id): CanvasGraph {
  return { id, name, color: "#475569", empty_position: null };
}

function outputCard(id: string, nodeId: string): CanvasCard {
  return {
    id,
    graph_id: null,
    position: { x: 0, y: 0 },
    layout: null,
    mode: null,
    title: null,
    source: {
      kind: "output",
      node_id: nodeId,
      port: "output",
      projection: null,
      route_offset: null,
    },
  };
}

function note(id: string, graphId: string | null = null): CanvasNote {
  return {
    id,
    graph_id: graphId,
    position: { x: 0, y: 0 },
    layout: { width: 200, height: 100 },
    text: "Check this",
    color: "#475569",
  };
}

function binding(id: string, source: string, target: string): CanvasBinding {
  return {
    id,
    source_card_id: source,
    target_card_id: target,
    mappings: [{ source_field: "name", target_field: "title" }],
    effects: ["highlight"],
    empty_selection: "show_all",
  };
}

function cardView(id: string, cardId: string): ProjectView {
  return {
    id,
    title: id,
    root: { kind: "leaf", pane_id: "p" },
    panes: [{ id: "p", source: { kind: "card", card_id: cardId } }],
    coordinator_kind: "none",
  };
}

function handedOver(id: string, owners: (string | null)[]): CanvasOrigin {
  return {
    id,
    to_node: "target",
    to_port: "input",
    to_plug: null,
    role: "constant",
    value: {
      artifact_id: "00000000-0000-4000-8000-000000000001",
      artifact_type: "scalar.text",
      schema_version: 1,
    },
    collection_mode: "direct",
    conversion_path: [],
    source_card_ids: owners,
  };
}

describe("Graph commands", () => {
  it("frames items that are already on the canvas", () => {
    const canvas = { ...document(), notes: [note("note-1")] };

    const framed = applyGraphCommand(canvas, {
      kind: "create_graph",
      graph: graph("flow"),
      members: [
        { kind: "node", id: "source" },
        { kind: "note", id: "note-1" },
      ],
    });

    expect(framed.graphs).toEqual([graph("flow")]);
    expect(framed.nodes.map((item) => item.graph_id)).toEqual(["flow", null]);
    expect(framed.notes[0]?.graph_id).toBe("flow");
    expect(framed.edges).toEqual(canvas.edges);
  });

  it("refuses a second Graph with the same name, whatever its case", () => {
    const canvas = { ...document(), graphs: [graph("flow", "Lookup")] };

    expect(() =>
      applyGraphCommand(canvas, {
        kind: "create_graph",
        graph: graph("other", "lookup"),
        members: [],
      }),
    ).toThrow("already called “Lookup”");
  });

  it("renames, recolours and places a Graph", () => {
    const canvas = { ...document(), graphs: [graph("flow")] };

    const renamed = applyGraphCommand(canvas, {
      kind: "rename_graph",
      graph_id: "flow",
      name: " Lookup ",
    });
    const recoloured = applyGraphCommand(renamed, {
      kind: "update_graph_style",
      graph_id: "flow",
      color: "#dc2626",
    });
    const moved = applyGraphCommand(recoloured, {
      kind: "move_empty_graph",
      graph_id: "flow",
      position: { x: 10, y: 20 },
    });

    expect(moved.graphs).toEqual([
      {
        id: "flow",
        name: "Lookup",
        color: "#DC2626",
        empty_position: { x: 10, y: 20 },
      },
    ]);
    expect(moved.name).toBe("Draft");
  });

  it.each([
    {
      how: "removed",
      command: { kind: "remove_nodes", node_ids: ["inside"] } as const,
    },
    {
      how: "moved out",
      command: {
        kind: "assign_to_graph",
        graph_id: null,
        members: [{ kind: "node", id: "inside" }],
      } as const,
    },
  ])(
    "keeps the frame where it stood when its last member is $how",
    ({ command }) => {
      const canvas = {
        ...document(),
        graphs: [graph("flow")],
        nodes: [
          { ...node("inside", "flow"), position: { x: 300, y: 400 } },
          node("outside"),
        ],
        edges: [],
      };

      const emptied = applyGraphCommand(canvas, command);

      expect(emptied.graphs[0]?.empty_position).toEqual({
        x: 300 - FRAME_PADDING,
        y: 400 - FRAME_PADDING - FRAME_HEADER,
      });
    },
  );

  it("leaves the frame of a Graph that still has a member alone", () => {
    const canvas = {
      ...document(),
      graphs: [graph("flow")],
      nodes: [node("source", "flow"), node("target", "flow")],
    };

    const smaller = applyGraphCommand(canvas, {
      kind: "remove_nodes",
      node_ids: ["source"],
    });

    expect(smaller.graphs).toEqual([graph("flow")]);
  });

  it("dissolves a Graph and leaves its members and their wires", () => {
    const canvas = {
      ...document(),
      graphs: [graph("flow")],
      nodes: [node("source", "flow"), node("target", "flow")],
    };

    const loose = applyGraphCommand(canvas, {
      kind: "dissolve_graph",
      graph_id: "flow",
    });

    expect(loose.graphs).toEqual([]);
    expect(loose.nodes).toEqual([node("source"), node("target")]);
    expect(loose.edges).toEqual(canvas.edges);
  });

  it("removes a Graph with everything in it", () => {
    const canvas = {
      ...document(),
      graphs: [graph("flow")],
      nodes: [node("source", "flow"), node("target")],
      notes: [note("note-in", "flow"), note("note-out")],
    };

    const removed = applyGraphCommand(canvas, {
      kind: "remove_graph",
      graph_id: "flow",
    });

    expect(removed.graphs).toEqual([]);
    expect(removed.nodes.map((item) => item.id)).toEqual(["target"]);
    expect(removed.edges).toEqual([]);
    expect(removed.notes.map((item) => item.id)).toEqual(["note-out"]);
  });

  it.each(["dissolve_graph", "remove_graph"] as const)(
    "refuses %s while a step calls the Graph",
    (kind) => {
      const canvas = {
        ...document(),
        graphs: [graph("flow", "Lookup")],
        nodes: [
          { ...node("call"), kind: "call" as const, operator_id: "flow" },
        ],
        edges: [],
      };

      expect(() =>
        applyGraphCommand(canvas, { kind, graph_id: "flow" }),
      ).toThrow("“Lookup” is still called");
    },
  );
});

describe("card, note, link and View commands", () => {
  it("leaves the card of a removed step empty", () => {
    const canvas = {
      ...document(),
      cards: [outputCard("card-1", "source"), outputCard("card-2", "target")],
    };

    const result = applyGraphCommand(canvas, {
      kind: "remove_nodes",
      node_ids: ["source"],
    });

    expect(result.cards).toEqual([
      { ...outputCard("card-1", "source"), source: null },
      outputCard("card-2", "target"),
    ]);
  });

  it("removes a card with its selection links and Views, not the value it handed over", () => {
    const canvas = {
      ...document(),
      cards: [outputCard("card-1", "source"), outputCard("card-2", "target")],
      bindings: [binding("card-binding-1", "card-1", "card-2")],
      origins: [handedOver("origin-1", ["card-1", "card-2"])],
      views: [cardView("first", "card-1"), cardView("second", "card-2")],
    };

    const result = applyGraphCommand(canvas, {
      kind: "remove_cards",
      card_ids: ["card-1"],
    });

    expect(result.cards.map((card) => card.id)).toEqual(["card-2"]);
    expect(result.bindings).toEqual([]);
    expect(result.origins).toEqual([handedOver("origin-1", [null, "card-2"])]);
    expect(result.views.map((view) => view.id)).toEqual(["second"]);
  });

  it("changes only the card fields an update names", () => {
    const card = { ...outputCard("card-1", "source"), title: "Places" };
    const canvas = { ...document(), cards: [card] };

    const updated = applyGraphCommand(canvas, {
      kind: "update_card",
      card_id: "card-1",
      update: { source: null },
    });
    const moved = applyGraphCommand(updated, {
      kind: "move_cards",
      positions: [{ card_id: "card-1", x: 5, y: 6 }],
    });

    expect(moved.cards).toEqual([
      { ...card, source: null, position: { x: 5, y: 6 } },
    ]);
  });

  it("adds, edits, moves and removes a note", () => {
    const added = applyGraphCommand(document(), {
      kind: "add_note",
      note: note("note-1"),
    });
    const edited = applyGraphCommand(added, {
      kind: "update_note",
      note_id: "note-1",
      update: { text: "Done" },
    });
    const moved = applyGraphCommand(edited, {
      kind: "move_notes",
      positions: [{ note_id: "note-1", x: 7, y: 8 }],
    });
    const removed = applyGraphCommand(moved, {
      kind: "remove_notes",
      note_ids: ["note-1"],
    });

    expect(moved.notes).toEqual([
      { ...note("note-1"), text: "Done", position: { x: 7, y: 8 } },
    ]);
    expect(removed.notes).toEqual([]);
  });

  it("puts a selection link and a View in place of the one with their id", () => {
    const canvas = {
      ...document(),
      cards: [outputCard("card-1", "source"), outputCard("card-2", "target")],
      bindings: [binding("card-binding-1", "card-1", "card-2")],
      views: [cardView("first", "card-1"), cardView("second", "card-2")],
    };
    const nextBinding: CanvasBinding = {
      ...binding("card-binding-1", "card-1", "card-2"),
      effects: ["filter"],
    };
    const nextView = { ...cardView("first", "card-2"), title: "Renamed" };

    const relinked = applyGraphCommand(canvas, {
      kind: "upsert_binding",
      binding: nextBinding,
    });
    const result = applyGraphCommand(relinked, {
      kind: "upsert_view",
      view: nextView,
    });

    expect(result.bindings).toEqual([nextBinding]);
    expect(result.views).toEqual([nextView, cardView("second", "card-2")]);
  });
});

describe("refreshing a step", () => {
  it("counts up on the step and starts over on its copy", () => {
    const refreshed = applyGraphCommand(document(), {
      kind: "refresh_node",
      node_id: "source",
    });
    const copied = applyGraphCommand(refreshed, {
      kind: "duplicate_nodes",
      duplicates: [
        {
          source_node_id: "source",
          node: { ...node("copy"), refresh_generation: 1 },
        },
      ],
    });

    expect(
      copied.nodes.map(({ id, refresh_generation }) => [
        id,
        refresh_generation,
      ]),
    ).toEqual([
      ["source", 1],
      ["target", 0],
      ["copy", 0],
    ]);
  });
});
