import { describe, expect, it } from "vitest";

import type { CreateSavedGraphRequest, SavedGraphDocument } from "@/lib/api";
import {
  applyGraphCommand,
  authoredGraphDocument,
  createSavedGraphRequest,
  executionInvalidatedNodeIds,
  projectSavedGraphAgent,
  type AuthoredGraphAgent,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "./graph-document";
import { reconcileSchemaFieldInputPlugs } from "./input-plugs";
import {
  editSchemaBuilderFields,
  type SchemaBuilderEdit,
} from "./schema-builder";

const node = (id: string) => ({
  id,
  kind: "builtin" as const,
  operator_id: `test.${id}`,
  operator_version: 1,
  config: { label: id },
  input_plugs: [],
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
  return authoredGraphDocument(
    createSavedGraphRequest({
      name: "Draft",
      nodes: [node("source"), node("target")],
      edges: [edge],
      origins: [],
      agents: [],
    }),
  );
}

describe("authored graph document", () => {
  it("preserves a call node kind through document projection", () => {
    const request = createSavedGraphRequest({
      name: "Draft",
      nodes: [{ ...node("call"), kind: "call" }],
      edges: [],
      origins: [],
      agents: [],
    });
    expect(authoredGraphDocument(request).nodes[0]?.kind).toBe("call");
    expect(request.document.nodes[0]?.kind).toBe("call");
  });

  it("round-trips only saved graph fields", () => {
    const value = document();
    const request = createSavedGraphRequest(value);

    expect(request).toEqual({
      name: value.name,
      document: {
        schema_version: 7,
        nodes: value.nodes,
        edges: value.edges,
        origins: [],
        agents: value.agents,
        presentation: {
          viewers: [],
          links: [],
          bindings: [],
          annotations: [],
          views: [],
        },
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
    const input: CreateSavedGraphRequest = {
      name: "Operator-agnostic graph",
      document: {
        schema_version: 7,
        nodes: [
          {
            id: "legacy-node",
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
        agents: [
          {
            id: "legacy-agent",
            name: "Scribe",
            instructions: "Read the table back to me",
            model: {
              kind: "custom",
              endpoint: "https://models.example/v1",
              model: "some-model",
            },
            context: [],
            tools: [],
            position: { x: 40, y: 60 },
            width: 320,
            height: 240,
          },
          {
            id: "deployment-agent",
            name: "Assistant",
            instructions: "",
            model: { kind: "deployment" },
            context: [],
            tools: [],
            width: 360,
            height: 480,
          },
        ],
        presentation: {
          views: [],
          viewers: [],
          links: [],
          bindings: [],
          annotations: [],
        },
      },
    };

    const canonical = authoredGraphDocument(input);

    expect(createSavedGraphRequest(canonical)).toEqual({
      name: "Operator-agnostic graph",
      document: {
        schema_version: 7,
        nodes: [
          {
            id: "legacy-node",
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
        agents: [
          {
            id: "legacy-agent",
            name: "Scribe",
            instructions: "Read the table back to me",
            model: {
              kind: "custom",
              endpoint: "https://models.example/v1",
              model: "some-model",
            },
            context: [],
            tools: [],
            position: { x: 40, y: 60 },
            width: 320,
            height: 240,
          },
          {
            id: "deployment-agent",
            name: "Assistant",
            instructions: "",
            model: { kind: "deployment" },
            context: [],
            tools: [],
            width: 360,
            height: 480,
          },
        ],
        presentation: {
          viewers: [],
          links: [],
          bindings: [],
          annotations: [],
          views: [],
        },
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
    const input: CreateSavedGraphRequest = {
      name: "Adversarial graph",
      document: {
        schema_version: 7,
        nodes: [runtimeNode as unknown as SavedGraphDocument["nodes"][number]],
        edges: [runtimeEdge as unknown as SavedGraphDocument["edges"][number]],
        origins: [],
        agents: [],
        presentation: {
          views: [],
          viewers: [],
          links: [],
          bindings: [],
          annotations: [],
        },
      },
    };

    const canonical = authoredGraphDocument(input);
    const request = createSavedGraphRequest(canonical);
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
      name: "Replacement",
      origins: [],
      nodes: [runtimeNode],
      edges: [runtimeEdge],
      agents: [
        {
          id: "replacement-agent",
          name: "Scribe",
          instructions: "Read the table back",
          model: {
            kind: "custom",
            endpoint: "https://models.example/v1",
            model: "some-model",
            selected: true,
          },
          context: [],
          tools: [],
          position: { x: 40, y: 60, selected: true, dragging: true },
          width: 320,
          height: 240,
          selected: true,
          presence: { userId: "other-user" },
          internals: { measured: true },
        },
      ],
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
    // An Agent is document content like a node, so it crosses the same boundary: the card's
    // own selection, measured size and peer presence stay on this tab.
    expectNoRuntimeFields(result.agents[0] as object);
    expectNoRuntimeFields(result.agents[0]?.position as object);
    expectNoRuntimeFields(result.agents[0]?.model as object);
    expect(result.agents).toEqual([
      {
        id: "replacement-agent",
        name: "Scribe",
        instructions: "Read the table back",
        model: {
          kind: "custom",
          endpoint: "https://models.example/v1",
          model: "some-model",
        },
        context: [],
        tools: [],
        position: { x: 40, y: 60 },
        width: 320,
        height: 240,
      },
    ]);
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
        value: {
          artifact_id: "00000000-0000-4000-8000-000000000001",
          artifact_type: "scalar.text",
          schema_version: 1,
        },
        collection_mode: "direct" as const,
        conversion_path: [],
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

type Presentation = NonNullable<SavedGraphDocument["presentation"]>;

function viewer(id: string): Presentation["viewers"][number] {
  return {
    id,
    position: { x: 0, y: 0 },
    layout: null,
    mode: null,
    artifact_ref: null,
  };
}

function link(
  id: string,
  sourceNodeId: string,
  targetViewerId: string,
): Presentation["links"][number] {
  return {
    id,
    source_node_id: sourceNodeId,
    source_port_name: "output",
    target_viewer_id: targetViewerId,
    projection: null,
    route_offset: null,
  };
}

function binding(
  id: string,
  sourceViewerId: string,
  targetViewerId: string,
): Presentation["bindings"][number] {
  return {
    id,
    source_viewer_id: sourceViewerId,
    target_viewer_id: targetViewerId,
    mappings: [{ source_field: "name", target_field: "title" }],
    effects: ["highlight"],
    empty_selection: "show_all",
  };
}

describe("saved graph request presentation", () => {
  it("drops card links whose source node the document does not hold", () => {
    const request = createSavedGraphRequest(
      {
        name: "Fresh graph",
        nodes: [node("source")],
        edges: [],
        origins: [],
        agents: [],
      },
      {
        views: [],
        viewers: [viewer("artifact-viewer-1"), viewer("artifact-viewer-2")],
        links: [
          link("artifact-viewer-edge-1", "source", "artifact-viewer-1"),
          // A link from a graph that is no longer on the canvas.
          link(
            "artifact-viewer-edge-2",
            "node-from-another-graph",
            "artifact-viewer-2",
          ),
        ],
        bindings: [],
        annotations: [],
      },
    );

    expect(request.document.presentation?.links).toEqual([
      link("artifact-viewer-edge-1", "source", "artifact-viewer-1"),
    ]);
  });

  it("drops card wiring whose viewer is gone and keeps the cards themselves", () => {
    const request = createSavedGraphRequest(
      {
        name: "Cards",
        nodes: [node("source")],
        edges: [],
        origins: [],
        agents: [],
      },
      {
        views: [],
        viewers: [viewer("artifact-viewer-1")],
        links: [
          link("artifact-viewer-edge-1", "source", "artifact-viewer-1"),
          link("artifact-viewer-edge-2", "source", "artifact-viewer-gone"),
        ],
        bindings: [
          binding(
            "artifact-viewer-binding-1",
            "artifact-viewer-1",
            "artifact-viewer-gone",
          ),
        ],
        annotations: [],
      },
    );

    expect(request.document.presentation?.links.map((item) => item.id)).toEqual(
      ["artifact-viewer-edge-1"],
    );
    expect(request.document.presentation?.bindings).toEqual([]);
    expect(
      request.document.presentation?.viewers.map((item) => item.id),
    ).toEqual(["artifact-viewer-1"]);
  });

  it("keeps a presentation the document agrees with untouched", () => {
    const presentation: Presentation = {
      views: [],
      viewers: [viewer("artifact-viewer-1")],
      links: [link("artifact-viewer-edge-1", "source", "artifact-viewer-1")],
      bindings: [],
      annotations: [],
    };

    const request = createSavedGraphRequest(
      {
        name: "Agreeing",
        nodes: [node("source")],
        edges: [],
        origins: [],
        agents: [],
      },
      presentation,
    );

    expect(request.document.presentation).toBe(presentation);
  });
});

describe("agent commands", () => {
  const scribe = {
    id: "agent-scribe",
    name: "Scribe",
    instructions: "Read the table back to me",
    model: {
      kind: "custom" as const,
      endpoint: "https://models.example/v1",
      model: "some-model",
    },
    context: [],
    tools: [],
    position: { x: 320, y: 40 },
    width: 360,
    height: 480,
  };

  function graphWith(
    agents: AuthoredGraphDocument["agents"],
  ): AuthoredGraphDocument {
    return {
      name: "With agents",
      nodes: [node("source")],
      edges: [],
      origins: [],
      agents,
    };
  }

  it("adds a card and keeps the cards that were already there", () => {
    const result = applyGraphCommand(graphWith([]), {
      kind: "add_agent",
      agent: scribe,
    });

    expect(result.agents).toEqual([scribe]);
  });

  it("refuses a second card with an id the canvas already carries", () => {
    expect(() =>
      applyGraphCommand(graphWith([scribe]), {
        kind: "add_agent",
        agent: { ...scribe, name: "Impostor" },
      }),
    ).toThrow(/duplicate agent/);
  });

  it("switches a card's model choice whole, dropping the endpoint it no longer uses", () => {
    const other = { ...scribe, id: "agent-other", name: "Other" };
    const result = applyGraphCommand(graphWith([scribe, other]), {
      kind: "configure_agent",
      agent: {
        ...scribe,
        name: "Scribe the second",
        model: { kind: "deployment" as const },
      },
    });

    // The deployment choice carries no endpoint and no model name: keeping the custom pair
    // would leave a card that says one thing on its face and dials another.
    expect(result.agents).toEqual([
      {
        ...scribe,
        name: "Scribe the second",
        model: { kind: "deployment" },
      },
      other,
    ]);
  });

  it("keeps what is connected to an Agent when the card is configured", () => {
    const agentWithLinks: AuthoredGraphAgent = {
      ...scribe,
      context: [
        { id: "c1", kind: "node_output", node_id: "n1", port: "text" },
        { id: "c2", kind: "card", card_id: "card-1" },
      ],
      tools: [
        {
          id: "t1",
          node_id: "n1",
          name: "read_text",
          description: "",
          filled_ports: ["query"],
          returned_ports: ["text"],
        },
      ],
    };
    const renamed: AuthoredGraphAgent = { ...agentWithLinks, name: "Renamed" };

    const result = applyGraphCommand(graphWith([agentWithLinks]), {
      kind: "configure_agent",
      agent: renamed,
    });

    expect(result.agents).toEqual([renamed]);

    // The projection copies, so a card edited after the command left must not rewrite what
    // the document already holds.
    const projected = projectSavedGraphAgent(agentWithLinks);
    expect(projected.context).not.toBe(agentWithLinks.context);
    expect(projected.context).toEqual(agentWithLinks.context);
  });

  it("refuses to configure a card that is not on the canvas", () => {
    expect(() =>
      applyGraphCommand(graphWith([]), {
        kind: "configure_agent",
        agent: scribe,
      }),
    ).toThrow(/missing agent/);
  });

  it("removes one card and is silent about a card that is already gone", () => {
    const other = { ...scribe, id: "agent-other" };
    const once = applyGraphCommand(graphWith([scribe, other]), {
      kind: "remove_agent",
      agent_id: scribe.id,
    });
    const twice = applyGraphCommand(once, {
      kind: "remove_agent",
      agent_id: scribe.id,
    });

    expect(once.agents.map((agent) => agent.id)).toEqual(["agent-other"]);
    expect(twice.agents.map((agent) => agent.id)).toEqual(["agent-other"]);
  });

  it("leaves every node's freshness alone when a card changes", () => {
    const graph = graphWith([scribe]);

    for (const command of [
      { kind: "add_agent" as const, agent: { ...scribe, id: "agent-new" } },
      { kind: "configure_agent" as const, agent: scribe },
      { kind: "remove_agent" as const, agent_id: scribe.id },
    ]) {
      expect(executionInvalidatedNodeIds(graph, command)).toEqual(new Set());
    }
  });

  it("saves the cards a person was looking at, and no conversation", () => {
    const request = createSavedGraphRequest(graphWith([scribe]));

    expect(request.document.agents).toEqual([scribe]);
    // A thread is a record the server keeps, not canvas content: nothing here may carry one.
    expect(JSON.stringify(request)).not.toContain("conversation");
    expect(JSON.stringify(request)).not.toContain("turn");
    expect(JSON.stringify(request)).not.toContain("key");
  });

  it("re-reads the cards a saved document carries", () => {
    const saved: CreateSavedGraphRequest = {
      name: "From the server",
      document: {
        schema_version: 7,
        nodes: [node("source")],
        edges: [],
        origins: [],
        agents: [scribe],
      } as SavedGraphDocument,
    };

    expect(authoredGraphDocument(saved).agents).toEqual([scribe]);
  });
});

describe("schema builder field edits through the document reducer", () => {
  const fields = [
    {
      id: "title",
      name: "title",
      kind: "string",
      required: false,
      description: "",
    },
    {
      id: "customer",
      name: "customer",
      kind: "schema",
      required: true,
      description: "",
    },
    {
      id: "lines",
      name: "lines",
      kind: "sequence",
      item_kind: "schema",
      required: false,
      description: "",
    },
  ];

  const builderNode = () => ({
    ...node("builder"),
    operator_id: "schema.builder",
    config: { title: "Answer", fields },
    input_plugs: [
      { id: "customer", port: "schemas" },
      { id: "lines", port: "schemas" },
    ],
  });

  const childEdge = {
    ...edge,
    id: "edge-child",
    from_node: "child",
    from_port: "schema",
    to_node: "builder",
    to_port: "schemas",
    to_plug: "customer",
  };

  const libraryOrigin = {
    id: "origin-lines",
    to_node: "builder",
    to_port: "schemas",
    to_plug: "lines",
    value: {
      artifact_id: "00000000-0000-4000-8000-000000000002",
      artifact_type: "json.schema",
      schema_version: 1,
    },
    collection_mode: "direct" as const,
    conversion_path: [],
  };

  function builderDocument(): AuthoredGraphDocument {
    return authoredGraphDocument(
      createSavedGraphRequest({
        name: "Builder",
        nodes: [
          builderNode(),
          { ...node("child"), operator_id: "json.schema_source" },
        ],
        edges: [childEdge],
        origins: [libraryOrigin],
        agents: [],
      }),
    );
  }

  /** The command the workbench sends for one field edit. */
  function editCommand(
    document: AuthoredGraphDocument,
    edit: SchemaBuilderEdit,
  ): GraphCommand {
    const builder = document.nodes.find(
      (candidate) => candidate.id === "builder",
    );
    if (!builder) throw new Error("builder node missing");
    const fields = editSchemaBuilderFields(builder.config?.fields, edit);
    const inputPlugs = builder.input_plugs.map((plug) => ({
      id: plug.id,
      portName: plug.port,
    }));
    return {
      kind: "update_node_configuration_and_input_plugs",
      node_id: "builder",
      config: { ...builder.config, fields },
      input_plugs: reconcileSchemaFieldInputPlugs(inputPlugs, fields).map(
        (plug) => ({ id: plug.id, port: plug.portName }),
      ),
    };
  }

  const builderOf = (document: AuthoredGraphDocument) =>
    document.nodes.find((candidate) => candidate.id === "builder");
  const plugIds = (document: AuthoredGraphDocument) =>
    builderOf(document)?.input_plugs.map((plug) => plug.id);
  const edgeTo = (document: AuthoredGraphDocument, plugId: string) =>
    document.edges.find(
      (candidate) =>
        candidate.to_node === "builder" && candidate.to_plug === plugId,
    );
  const originTo = (document: AuthoredGraphDocument, plugId: string) =>
    document.origins.find(
      (candidate) =>
        candidate.to_node === "builder" && candidate.to_plug === plugId,
    );

  it("keeps the wires and plug order when a field is added or removed", () => {
    const added = applyGraphCommand(
      builderDocument(),
      editCommand(builderDocument(), { type: "add", id: "extra" }),
    );
    expect(plugIds(added)).toEqual(["customer", "lines"]);
    expect(edgeTo(added, "customer")).toBeDefined();
    expect(originTo(added, "lines")).toBeDefined();

    const removed = applyGraphCommand(
      added,
      editCommand(added, { type: "remove", id: "title" }),
    );
    expect(plugIds(removed)).toEqual(["customer", "lines"]);
    expect(edgeTo(removed, "customer")).toBeDefined();
    expect(originTo(removed, "lines")).toBeDefined();
    const removedFields = builderOf(removed)?.config?.fields as
      { id: string }[] | undefined;
    expect(removedFields?.map((item) => item.id)).toEqual([
      "customer",
      "lines",
      "extra",
    ]);
  });

  it("keeps the wire when a field is renamed", () => {
    const renamed = applyGraphCommand(
      builderDocument(),
      editCommand(builderDocument(), {
        type: "rename",
        id: "customer",
        name: "client",
      }),
    );
    expect(edgeTo(renamed, "customer")).toBeDefined();
    expect(originTo(renamed, "lines")).toBeDefined();
    expect(plugIds(renamed)).toEqual(["customer", "lines"]);
  });

  it("keeps each wire on its own field when a connected field moves above another", () => {
    const moved = applyGraphCommand(
      builderDocument(),
      editCommand(builderDocument(), {
        type: "move",
        id: "lines",
        direction: -1,
      }),
    );
    expect(plugIds(moved)).toEqual(["lines", "customer"]);
    // The backend pairs plugs by position, so the order is the contract: each
    // wire still names its own plug id.
    expect(edgeTo(moved, "customer")?.to_plug).toBe("customer");
    expect(originTo(moved, "lines")?.to_plug).toBe("lines");
    expect(edgeTo(moved, "lines")).toBeUndefined();
    expect(originTo(moved, "customer")).toBeUndefined();
  });

  it("keeps the wire when Connected format becomes List of connected formats", () => {
    const retyped = applyGraphCommand(
      builderDocument(),
      editCommand(builderDocument(), {
        type: "type",
        id: "customer",
        choice: "list:schema",
      }),
    );
    expect(plugIds(retyped)).toEqual(["customer", "lines"]);
    expect(edgeTo(retyped, "customer")).toBeDefined();
    expect(originTo(retyped, "lines")).toBeDefined();
  });

  it("drops the wire when Connected format becomes Text", () => {
    const retyped = applyGraphCommand(
      builderDocument(),
      editCommand(builderDocument(), {
        type: "type",
        id: "customer",
        choice: "string",
      }),
    );
    expect(plugIds(retyped)).toEqual(["lines"]);
    expect(edgeTo(retyped, "customer")).toBeUndefined();
    expect(originTo(retyped, "lines")).toBeDefined();
  });

  it("drops the wire when its field is removed", () => {
    const removed = applyGraphCommand(
      builderDocument(),
      editCommand(builderDocument(), { type: "remove", id: "customer" }),
    );
    expect(plugIds(removed)).toEqual(["lines"]);
    expect(edgeTo(removed, "customer")).toBeUndefined();
    expect(originTo(removed, "lines")).toBeDefined();
  });
});
