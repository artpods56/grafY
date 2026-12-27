import { describe, expect, it } from "vitest";
import type { NodeRegistry } from "@/lib/api";
import { nodeSpecFixture, servicePortFixture } from "../../test-fixtures";
import {
  fixtureNode,
  fixtureDocument,
  richRegistry,
} from "../../cell-canvas/cell-config-fixtures.test-support";
import { buildOperatorCardsAndSurfaces } from "../../cell-canvas/cell-operator-adapter";
import { collectionModeRepairCommands } from "../edge-collection-modes";
import { graphInterface } from "../graph-interface";
import { resolveGraphSemantics, resolveSpecForNode } from "../graph-semantics";
import { createWorkflowNodeData } from "../types";
import { canonicalManifest } from "./editor-reducer";
import { PYTHON_OPERATOR } from "./python-input";

const key = { id: "scalar.text", schema_version: 1 };
const declaration = {
  artifact_type: key,
  required: true,
  shape: "one",
  title: null,
  description: null,
};
const ports = {
  inputs: [{ ...declaration, name: "text" }],
  outputs: [{ ...declaration, name: "result" }],
};
const spec = nodeSpecFixture({
  operator_id: PYTHON_OPERATOR,
  dynamic_ports_config_field: "ports",
  inputs: [
    servicePortFixture({
      name: "environment",
      direction: "input",
      service_contracts: [{ id: "code.python_execution", version: 1 }],
    }),
  ],
  config_schema: {
    properties: {
      ports: {
        $ref: "#/$defs/DynamicPortManifest",
        default: ports,
        "x-grafy-hidden": true,
      },
    },
  },
});
const registry: NodeRegistry = {
  ...richRegistry,
  nodes: [spec],
  artifact_types: [
    {
      key,
      title: "Text",
      preview_kind: "text",
      bundle: { format: "inline-json", version: 1 },
      field_projections: [],
      payload_schema: {},
    },
  ],
};
const node = { ...fixtureNode("python", spec, {}), graph_id: "graph" };
const document = {
  ...fixtureDocument([node]),
  graphs: [
    { id: "graph", name: "Graph", color: "#475569", empty_position: null },
  ],
};
const expected = {
  inputs: [
    { name: "environment", kind: "service" },
    { name: "text", kind: "artifact" },
  ],
  outputs: [{ name: "result", kind: "artifact" }],
};

describe("Python ports with an omitted manifest", () => {
  it("uses the same catalog defaults for saved and new steps", () => {
    const resolved = resolveSpecForNode(node, spec);
    const created = createWorkflowNodeData(spec);

    expect(resolved).toMatchObject(expected);
    expect(created.spec).toEqual(resolved);
    expect(created.config.ports).toEqual(ports);
    expect(node.config).toEqual({});
  });

  it.each([null, {}, { inputs: [], outputs: [] }])(
    "honors an explicit replacement %#",
    (replacement) => {
      const resolved = resolveSpecForNode(
        { config: { ports: replacement } },
        spec,
      );

      expect(resolved.inputs).toEqual(spec.inputs);
      expect(resolved.outputs).toEqual([]);
    },
  );

  it("resolves the graph's effective ports", () => {
    const semantics = resolveGraphSemantics(document, registry);

    expect(semantics.nodes.get(node.id)).toMatchObject({
      spec: expected,
      compatibility: { status: "supported" },
    });
  });

  it("exposes the default ports to callers", () => {
    const face = graphInterface(document, "graph", registry);

    expect(face.inputs.map(({ port }) => port.name)).toEqual([
      "environment",
      "text",
    ]);
    expect(face.outputs.map(({ port }) => port.name)).toEqual(["result"]);
  });

  it("repairs collection modes using the default result and text ports", () => {
    const connected = fixtureDocument(
      [node, { ...node, id: "second" }],
      [
        {
          id: "wire",
          from_node: node.id,
          from_port: "result",
          to_node: "second",
          to_port: "text",
          enabled: true,
          collection_mode: "map",
          conversion_path: [],
        },
      ],
    );

    const repairs = collectionModeRepairCommands(connected, registry);

    expect(repairs).toEqual([
      {
        kind: "update_edge",
        edge_id: "wire",
        update: { collection_mode: "direct" },
      },
    ]);
  });

  it("renders the service and artifact ports and gives the editor just the manifest", () => {
    const { cards, surfaces } = buildOperatorCardsAndSurfaces(
      document,
      registry,
    );

    expect(cards[0]?.ports.map((port) => port.id)).toEqual(
      expect.arrayContaining(["environment", "text", "result"]),
    );
    expect(surfaces.get(node.id)).toMatchObject({
      python: {
        manifest: canonicalManifest(ports),
        inputs: [{ name: "text" }],
        outputs: [{ name: "result" }],
      },
    });
  });
});
