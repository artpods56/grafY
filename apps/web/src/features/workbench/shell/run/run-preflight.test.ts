import { describe, expect, it } from "vitest";

import type { NodeSpec, Port, SavedGraphNode } from "@/lib/api";

import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { engineKeyStates, runPreflight } from "./run-preflight";

function port(
  name: string,
  direction: Port["direction"],
  kind: Port["kind"] = "artifact",
  required = true,
): Port {
  return {
    name,
    kind,
    title: name,
    description: null,
    direction,
    artifact_type: { id: "test.artifact", schema_version: 1 },
    shape: "one",
    accepted_shapes: ["one"],
    instance_plugs: false,
    variadic: false,
    required,
  };
}

function spec(
  id: string,
  title: string,
  inputs: Port[],
  outputs: Port[],
  extra: Partial<NodeSpec> = {},
): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role: outputs.every((p) => p.kind === "service") ? "provider" : "operator",
    operator_id: id,
    operator_version: 1,
    plugin_slug: "test",
    origin: "builtin",
    title,
    description: title,
    catalog_visible: true,
    runnable: true,
    config_schema: {},
    input_schema: {},
    output_schema: {},
    inputs,
    outputs,
    ...extra,
  };
}

function node(id: string, nodeSpec: NodeSpec): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(nodeSpec, []),
  };
}

function edge(
  source: string,
  target: string,
  targetPort: string,
): WorkflowEdge {
  return {
    id: `${source}-${target}`,
    source,
    sourcePort: "out",
    target,
    targetPort,
  };
}

const file = node("file", spec("file", "File", [], [port("out", "output")]));
const read = node(
  "read",
  spec(
    "read",
    "Read document",
    [port("document", "input"), port("engine", "input", "service")],
    [port("out", "output")],
  ),
);
const summary = node(
  "summary",
  spec("summary", "Summary", [port("text", "input")], [port("out", "output")]),
);
const mistral = node(
  "mistral",
  spec("mistral", "Mistral OCR", [], [port("out", "output", "service")], {
    secret_inputs: [
      {
        name: "api_key",
        title: "API key",
        config_dependencies: [],
        provider_kind: "mistral",
        supports_verification: true,
      },
    ],
  }),
);

const lookup = node(
  "lookup",
  spec(
    "gis.geonames.lookup",
    "Place-name lookup",
    [port("query", "input")],
    [port("out", "output")],
    {
      secret_inputs: [
        {
          name: "username",
          title: "GeoNames username",
          config_dependencies: [],
          provider_kind: "geonames",
          supports_verification: true,
        },
      ],
    },
  ),
);

/** The node as the server holds it once the Graph is saved. */
function saved(current: WorkflowNode): SavedGraphNode {
  return {
    id: current.id,
    operator_id: current.data.spec.operator_id,
    operator_version: current.data.spec.operator_version,
    config: current.data.config,
  } as SavedGraphNode;
}

describe("runPreflight", () => {
  it("lists every blocker, not the first, and blocks what is downstream", () => {
    const nodes = [file, read, summary];
    const edges = [
      edge("file", "read", "document"),
      edge("read", "summary", "text"),
    ];
    const result = runPreflight({
      nodes,
      edges,
      candidates: ["read", "summary"],
      keys: {},
    });
    expect(result.ready).toEqual([]);
    expect(result.blocked.map((block) => [block.nodeId, block.kind])).toEqual([
      ["read", "missing_engine"],
      ["summary", "upstream"],
    ]);
    expect(result.blocked[0]?.sentence).toBe("Read document needs an engine.");
    expect(result.blocked[0]?.fix).toBe("step.pickEngine");
    expect(result.blocked[1]?.sentence).toBe(
      "Summary waits for Read document.",
    );
  });

  it("names an engine's missing key with Add key", () => {
    const nodes = [file, read, mistral];
    const edges = [
      edge("file", "read", "document"),
      edge("mistral", "read", "engine"),
    ];
    const keys = engineKeyStates(nodes, null, {
      mistral: { api_key: { state: "unconfigured" } },
    });
    // No saved node: the binding reads as still being saved.
    expect(keys.mistral?.kind).toBe("syncing");
    const result = runPreflight({
      nodes,
      edges,
      candidates: ["read"],
      keys: { mistral: { kind: "missing", secretName: "api_key" } },
    });
    expect(result.blocked).toMatchObject([
      {
        nodeId: "read",
        kind: "missing_key",
        sentence: "Mistral OCR needs an API key.",
        fix: "step.addKey",
        engineNodeId: "mistral",
        secretName: "api_key",
      },
    ]);
  });

  it("names a step's own missing key, with no engine involved", () => {
    const keys = engineKeyStates([lookup], [saved(lookup)], {
      lookup: { username: { state: "unconfigured" } },
    });
    expect(keys.lookup).toEqual({
      kind: "missing",
      secretName: "username",
      providerKind: "geonames",
    });
    const result = runPreflight({
      nodes: [file, lookup],
      edges: [edge("file", "lookup", "query")],
      candidates: ["lookup"],
      keys,
    });
    expect(result.ready).toEqual([]);
    expect(result.blocked).toEqual([
      {
        nodeId: "lookup",
        kind: "missing_key",
        sentence: "Place-name lookup needs an API key.",
        fix: "step.addKey",
        engineNodeId: "lookup",
        secretName: "username",
        providerKind: "geonames",
      },
    ]);
  });

  it("waits while a step's own key is still being saved", () => {
    const keys = engineKeyStates([lookup], null, {
      lookup: { username: { state: "configured" } },
    });
    expect(keys.lookup?.kind).toBe("syncing");
    const result = runPreflight({
      nodes: [file, lookup],
      edges: [edge("file", "lookup", "query")],
      candidates: ["lookup"],
      keys,
    });
    expect(result.blocked).toMatchObject([
      { kind: "key_syncing", fix: null, engineNodeId: "lookup" },
    ]);
  });

  it("is ready once a step's own key is configured", () => {
    const keys = engineKeyStates([lookup], [saved(lookup)], {
      lookup: { username: { state: "configured" } },
    });
    expect(keys.lookup).toEqual({ kind: "configured" });
    expect(
      runPreflight({
        nodes: [file, lookup],
        edges: [edge("file", "lookup", "query")],
        candidates: ["lookup"],
        keys,
      }),
    ).toEqual({ ready: ["lookup"], blocked: [] });
  });

  it("says a step is ready when nothing blocks it", () => {
    const result = runPreflight({
      nodes: [file, summary],
      edges: [edge("file", "summary", "text")],
      candidates: ["summary"],
      keys: {},
    });
    expect(result).toEqual({ ready: ["summary"], blocked: [] });
  });

  it("names a missing input with Show step", () => {
    const result = runPreflight({
      nodes: [summary],
      edges: [],
      candidates: ["summary"],
      keys: {},
    });
    expect(result.blocked).toMatchObject([
      { kind: "missing_input", sentence: "Summary needs “text” connected." },
    ]);
  });
});

it("blocks Single crop and downstream steps until Automatic is selected", () => {
  const select = node(
    "select",
    spec(
      "image.select_tiff_window",
      "Select area",
      [],
      [port("window", "output")],
    ),
  );
  select.data.config = { scope: "Selected area", width: 2400, height: 1800 };
  const detect = node(
    "detect",
    spec(
      "ocr.detect_tiff_text",
      "Detect",
      [port("window", "input")],
      [port("regions", "output")],
      { operator_version: 2 },
    ),
  );
  detect.data.config = { strategy: "Single crop" };
  const input = {
    nodes: [select, detect, summary],
    edges: [
      { ...edge("select", "detect", "window"), sourcePort: "window" },
      edge("detect", "summary", "text"),
    ],
    candidates: ["detect", "summary"],
    keys: {},
  };

  const blocked = runPreflight(input);

  expect(blocked.blocked).toMatchObject([
    {
      nodeId: "detect",
      kind: "invalid_setting",
      fix: "step.show",
      sentence: expect.stringContaining("4,320,000"),
    },
    { nodeId: "summary", kind: "upstream" },
  ]);

  detect.data.config.strategy = "Automatic";
  const ready = runPreflight(input);

  expect(ready.ready).toEqual(["detect", "summary"]);
});
