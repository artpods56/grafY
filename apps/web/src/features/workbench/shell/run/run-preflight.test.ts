import { describe, expect, it } from "vitest";

import type { NodeSpec, Port } from "@/lib/api";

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
