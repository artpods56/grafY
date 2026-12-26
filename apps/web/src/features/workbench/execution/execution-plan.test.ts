import { describe, expect, it } from "vitest";

import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowInputPlug,
  type WorkflowNodeData,
} from "../authoring/types";
import type { NodeSpec, Port, RunNodeResult } from "@/lib/api";
import {
  runTargetsFor,
  wholeRunSteps,
  executionSubgraphFor,
  executionValidationIssue,
  missingRequiredInputsFor,
  selectedNodeAndAncestorIds,
  type WorkflowNode,
} from "./execution-plan";

interface PortOptions {
  required?: boolean;
  instancePlugs?: boolean;
  shape?: Port["shape"];
  title?: string | null;
}

function port(
  name: string,
  direction: Port["direction"],
  options: PortOptions = {},
): Port {
  const shape = options.shape ?? "one";
  return {
    name,
    kind: "artifact",
    title: "title" in options ? options.title : name,
    description: null,
    direction,
    artifact_type: { id: "test.artifact", schema_version: 1 },
    shape,
    accepted_shapes: [shape],
    instance_plugs: options.instancePlugs ?? false,
    variadic: false,
    required: options.required ?? true,
  };
}

function nodeSpec(
  operatorId: string,
  inputs: readonly Port[] = [],
  outputs: readonly Port[] = [port("result", "output")],
  title = operatorId,
): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role:
      outputs.length && outputs.every((port) => port.kind === "service")
        ? "provider"
        : "operator",
    operator_id: operatorId,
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
  };
}

function unsupportedCompatibility(
  nodeId: string,
  operatorId: string,
): Exclude<WorkflowNodeData["compatibility"], { status: "supported" }> {
  return {
    status: "unsupported",
    issues: [`Operator ${operatorId}@1 is unavailable.`],
    inputs: [],
    outputs: [{ portName: "result" }],
    persistedNode: {
      id: nodeId,
      kind: "builtin",
      operator_id: operatorId,
      operator_version: 1,
      config: {},
      position: { x: 0, y: 0 },
      input_plugs: [],
      refresh_generation: 0,
      artifact_type_bindings: [],
    },
  };
}

interface WorkflowNodeOptions {
  selected?: boolean;
  inputPlugs?: readonly WorkflowInputPlug[];
  run?: RunNodeResult | null;
  config?: Record<string, unknown>;
  compatibility?: WorkflowNodeData["compatibility"];
}

function workflowNode(
  id: string,
  spec: NodeSpec = nodeSpec(id),
  options: WorkflowNodeOptions = {},
): WorkflowNode {
  const inputPlugs = options.inputPlugs ?? [];
  const data = createWorkflowNodeData(
    spec,
    inputPlugs.map((plug) => ({ id: plug.id, port: plug.portName })),
  );
  data.run = options.run ?? null;
  data.config = options.config ?? data.config;
  data.compatibility = options.compatibility ?? data.compatibility;
  return {
    id,
    position: { x: 0, y: 0 },
    selected: options.selected ?? false,
    data,
  };
}

interface WorkflowEdgeOptions {
  id?: string;
  sourcePort?: string;
  targetPort?: string;
  targetPlug?: string | null;
  enabled?: boolean;
  collectionMode?: "direct" | "map";
  projection?: { path: readonly string[] };
  conversionPath?: readonly { id: string; version: number }[];
}

function workflowEdge(
  source: string,
  target: string,
  options: WorkflowEdgeOptions = {},
): WorkflowEdge {
  const sourcePort = options.sourcePort ?? "result";
  const targetPort = options.targetPort ?? "input";
  return {
    id: options.id ?? `${source}-${sourcePort}-${target}-${targetPort}`,
    source,
    sourcePort,
    target,
    targetPort,
    targetPlug: options.targetPlug ?? null,
    data: {
      enabled: options.enabled ?? true,
      collectionMode: options.collectionMode ?? "direct",
      conversionPath: options.conversionPath ?? [],
      ...(options.projection ? { projection: options.projection } : {}),
    },
  };
}

const artifactValue = {
  artifact_id: "00000000-0000-4000-8000-000000000001",
  artifact_type: "test.artifact",
  content_hash: null,
  schema_version: 1,
} as const;

function succeededRun(
  nodeId: string,
  outputPorts: readonly string[],
): RunNodeResult {
  return {
    node_id: nodeId,
    status: "succeeded",
    outputs: outputPorts.map((outputPort) => ({
      port: outputPort,
      kind: "single" as const,
      value: artifactValue,
      artifacts: [],
    })),
    error: null,
    result_fingerprint: `fp-${nodeId}`,
    created_at: "2026-07-20T08:00:00Z",
  };
}

describe("execution subgraphs", () => {
  it("runs every node with enabled edges only for the all scope", () => {
    const source = workflowNode("source");
    const target = workflowNode("target");
    const enabled = workflowEdge("source", "target", { id: "enabled" });
    const disabled = workflowEdge("source", "target", {
      id: "disabled",
      enabled: false,
    });

    const execution = executionSubgraphFor(
      "all",
      [source, target],
      [enabled, disabled],
    );

    expect([...execution.nodeIds]).toEqual(["source", "target"]);
    expect(execution.nodes.map((node) => node.id)).toEqual([
      "source",
      "target",
    ]);
    expect(execution.edges.map((edge) => edge.id)).toEqual(["enabled"]);
  });

  describe("of the whole canvas", () => {
    const reader = nodeSpec("reader", [port("input", "input")]);
    const inGraph = (id: string, graphId: string | null, spec?: NodeSpec) => ({
      ...workflowNode(id, spec),
      graphId,
    });
    // "waiting" is what a caller feeds; "after" reads it, "beside" does not.
    const nodes = [
      inGraph("waiting", "reports", reader),
      inGraph("after", "reports", reader),
      inGraph("beside", "reports"),
      inGraph("outside", "other", reader),
      inGraph("loose", null, reader),
    ];
    const edges = [
      workflowEdge("waiting", "after"),
      workflowEdge("waiting", "outside"),
    ];

    it("leaves out the steps of a Graph that wait for a call", () => {
      const steps = wholeRunSteps(nodes, edges, []);

      expect(steps.map((step) => step.id)).toEqual([
        "beside",
        "outside",
        "loose",
      ]);
    });

    it("counts a value put on the port as an answer", () => {
      const steps = wholeRunSteps(nodes, edges, [
        {
          id: "origin-1",
          to_node: "waiting",
          to_port: "input",
          to_plug: null,
          role: "example",
          value: artifactValue,
          collection_mode: "direct",
          conversion_path: [],
        },
      ]);

      expect(steps).toHaveLength(nodes.length);
    });

    it("asks for every step of a Graph named on its own", () => {
      const steps = wholeRunSteps(nodes, edges, [], "reports");

      expect(steps.map((step) => step.id)).toEqual([
        "waiting",
        "after",
        "beside",
      ]);
    });

    it("leaves out a nested call inside a Graph when its required input is open", () => {
      const callSpec: NodeSpec = {
        ...reader,
        operator_id: "inner",
        operator_version: 1,
        operator_family: "graph",
        implementation_id: "graph.call",
      };
      const nested = [
        inGraph("call_inner", "outer", callSpec),
        inGraph("after_call", "outer", reader),
        inGraph("caller", null, callSpec),
      ];
      const nestedEdges = [workflowEdge("call_inner", "after_call")];

      const steps = wholeRunSteps(nested, nestedEdges, []);

      expect(steps.map((step) => step.id)).toEqual(["caller"]);
    });
  });

  it("keeps active incoming edges but excludes outgoing edges for a selection", () => {
    const source = workflowNode("source");
    const target = workflowNode("target", nodeSpec("target"), {
      selected: true,
    });
    const downstream = workflowNode("downstream");
    const incoming = workflowEdge("source", "target", { id: "incoming" });
    const outgoing = workflowEdge("target", "downstream", { id: "outgoing" });
    const disabledIncoming = workflowEdge("source", "target", {
      id: "disabled-incoming",
      enabled: false,
    });

    const execution = executionSubgraphFor(
      "selected",
      [source, target, downstream],
      [incoming, outgoing, disabledIncoming],
    );

    expect([...execution.nodeIds]).toEqual(["target"]);
    expect(execution.nodes.map((node) => node.id)).toEqual(["target"]);
    expect(execution.edges.map((edge) => edge.id)).toEqual(["incoming"]);
  });

  it("walks enabled upstream dependencies without following outgoing branches", () => {
    const source = workflowNode("source");
    const middle = workflowNode("middle");
    const target = workflowNode("target", nodeSpec("target"), {
      selected: true,
    });
    const disabledSource = workflowNode("disabled-source");
    const downstream = workflowNode("downstream");
    const edges = [
      workflowEdge("source", "middle", { id: "source-middle" }),
      workflowEdge("middle", "target", { id: "middle-target" }),
      workflowEdge("disabled-source", "target", {
        id: "disabled-source-target",
        enabled: false,
      }),
      workflowEdge("target", "downstream", { id: "target-downstream" }),
      workflowEdge("unknown", "middle", { id: "unknown-middle" }),
    ];

    const execution = executionSubgraphFor(
      "selected-with-dependencies",
      [source, middle, target, disabledSource, downstream],
      edges,
    );

    expect([...execution.nodeIds]).toEqual(["target", "middle", "source"]);
    expect(execution.nodes.map((node) => node.id)).toEqual([
      "source",
      "middle",
      "target",
    ]);
    expect(execution.edges.map((edge) => edge.id)).toEqual([
      "source-middle",
      "middle-target",
    ]);
  });

  it("terminates ancestor traversal across cycles", () => {
    const first = workflowNode("first", nodeSpec("first"), {
      selected: true,
    });
    const second = workflowNode("second");

    expect([
      ...selectedNodeAndAncestorIds(
        [first, second],
        [workflowEdge("first", "second"), workflowEdge("second", "first")],
      ),
    ]).toEqual(["first", "second"]);
  });
});

describe("required execution inputs", () => {
  it("ignores optional ports and disabled connections", () => {
    const targetSpec = nodeSpec("target", [
      port("required", "input"),
      port("optional", "input", { required: false }),
    ]);
    const target = workflowNode("target", targetSpec);
    const disabled = workflowEdge("source", "target", {
      targetPort: "required",
      enabled: false,
    });

    expect(missingRequiredInputsFor([target], [disabled])).toEqual([
      {
        nodeId: "target",
        nodeTitle: "target",
        portLabel: "required",
        slot: null,
      },
    ]);
    expect(
      missingRequiredInputsFor(
        [target],
        [workflowEdge("source", "target", { targetPort: "required" })],
      ),
    ).toEqual([]);
  });

  it("reports empty and individually disconnected required input plugs", () => {
    const collectSpec = nodeSpec("collect", [
      port("items", "input", { instancePlugs: true }),
    ]);
    const withoutPlugs = workflowNode("without-plugs", collectSpec);
    const withPlugs = workflowNode("with-plugs", collectSpec, {
      inputPlugs: [
        { id: "plug-one", portName: "items" },
        { id: "plug-two", portName: "items" },
      ],
    });
    const connectedSecondPlug = workflowEdge("source", "with-plugs", {
      targetPort: "items",
      targetPlug: "plug-two",
    });

    expect(missingRequiredInputsFor([withoutPlugs], [])).toEqual([
      {
        nodeId: "without-plugs",
        nodeTitle: "collect",
        portLabel: "items",
        slot: null,
      },
    ]);
    expect(
      missingRequiredInputsFor([withPlugs], [connectedSecondPlug]),
    ).toEqual([
      {
        nodeId: "with-plugs",
        nodeTitle: "collect",
        portLabel: "items",
        slot: 1,
      },
    ]);
  });
});

describe("execution validation", () => {
  it.each([
    ["all" as const, "Add a step before running."],
    ["selected" as const, "Select a step to run."],
    ["selected-with-dependencies" as const, "Select a step to run."],
  ])("reports the empty %s scope", (scope, message) => {
    expect(executionValidationIssue(scope, [], [])).toEqual({
      nodeId: null,
      message,
    });
  });

  it("blocks an unsupported node only when it belongs to the execution scope", () => {
    const unsupported = workflowNode("legacy", nodeSpec("legacy"), {
      compatibility: unsupportedCompatibility("legacy", "legacy"),
    });
    const healthy = workflowNode("healthy", nodeSpec("healthy"), {
      selected: true,
    });
    const selected = executionSubgraphFor(
      "selected",
      [unsupported, healthy],
      [],
    );
    const all = executionSubgraphFor("all", [unsupported, healthy], []);

    expect(
      executionValidationIssue("selected", selected.nodes, selected.edges),
    ).toBeNull();
    expect(executionValidationIssue("all", all.nodes, all.edges)).toEqual({
      nodeId: "legacy",
      message: "Cannot run legacy: Operator legacy@1 is unavailable.",
    });
  });

  it("blocks an unsupported upstream node when dependencies are requested", () => {
    const unsupported = workflowNode("legacy", nodeSpec("legacy"), {
      compatibility: unsupportedCompatibility("legacy", "legacy"),
    });
    const target = workflowNode("target", nodeSpec("target"), {
      selected: true,
    });
    const edge = workflowEdge("legacy", "target");
    const execution = executionSubgraphFor(
      "selected-with-dependencies",
      [unsupported, target],
      [edge],
    );

    expect(
      executionValidationIssue(
        "selected-with-dependencies",
        execution.nodes,
        execution.edges,
      ),
    ).toEqual({
      nodeId: "legacy",
      message: "Cannot run legacy: Operator legacy@1 is unavailable.",
    });
  });

  it("reports the first missing required input with its node context", () => {
    const target = workflowNode(
      "target",
      nodeSpec("target", [port("document", "input")], [], "Summarize"),
    );

    expect(executionValidationIssue("all", [target], [])).toEqual({
      nodeId: "target",
      message: "Summarize needs “document” connected before it can run.",
    });
  });

  it("names a titled port and says which empty slot of a list is short", () => {
    const collect = workflowNode(
      "collect",
      nodeSpec(
        "collect",
        [
          port("items", "input", {
            instancePlugs: true,
            title: "Documents",
          }),
        ],
        [],
        "Group into a list",
      ),
      {
        inputPlugs: [
          { id: "plug-one", portName: "items" },
          { id: "plug-two", portName: "items" },
        ],
      },
    );
    const firstFilled = workflowEdge("source", "collect", {
      targetPort: "items",
      targetPlug: "plug-one",
    });

    expect(executionValidationIssue("all", [collect], [firstFilled])).toEqual({
      nodeId: "collect",
      message:
        "Group into a list needs item 2 of “Documents” connected before it can run.",
    });
  });

  it("says a port name in words when it has no title", () => {
    const target = workflowNode(
      "target",
      nodeSpec(
        "target",
        [port("document_url", "input", { title: null })],
        [],
        "Group",
      ),
    );

    expect(executionValidationIssue("all", [target], [])).toEqual({
      nodeId: "target",
      message: "Group needs “document url” connected before it can run.",
    });
  });
});

describe("run targets", () => {
  it("explains a provider-only selection instead of submitting an empty target list", () => {
    const reader: Port = {
      ...port("engine", "output"),
      kind: "service",
      artifact_type: null,
      service_contracts: [{ id: "ocr.document", version: 1 }],
    };
    const provider = workflowNode(
      "mistral",
      nodeSpec("mistral.ocr.provider", [], [reader]),
    );
    expect(executionValidationIssue("selected", [provider], [])).toEqual({
      nodeId: null,
      message:
        "Select a processing step to run. Providers run through the steps connected to them.",
    });
    expect(
      runTargetsFor({
        nodes: [provider],
        edges: [],
        nodeIds: new Set([provider.id]),
      }),
    ).toEqual([]);
  });

  it.each(["all", "selected-with-dependencies", "selected"] as const)(
    "runs OCR without targeting its service provider for %s",
    (scope) => {
      const reader: Port = {
        ...port("engine", "output"),
        kind: "service",
        artifact_type: null,
        service_contracts: [{ id: "ocr.document", version: 1 }],
      };
      const provider = workflowNode(
        "mistral",
        nodeSpec("mistral.ocr.provider", [], [reader]),
        { selected: true },
      );
      const ocr = workflowNode(
        "ocr",
        nodeSpec("ocr.read_document", [{ ...reader, direction: "input" }]),
        { selected: true },
      );
      const execution = executionSubgraphFor(
        scope,
        [provider, ocr],
        [workflowEdge("mistral", "ocr")],
      );
      expect(runTargetsFor(execution)).toEqual([
        { node_id: "ocr", call_path: [] },
      ]);
    },
  );

  it("names every node of the Graph when the whole Graph is run", () => {
    const source = workflowNode("source");
    const target = workflowNode("target", nodeSpec("target"));
    const execution = executionSubgraphFor(
      "all",
      [source, target],
      [workflowEdge("source", "target")],
    );

    expect(runTargetsFor(execution)).toEqual([
      { node_id: "source", call_path: [] },
      { node_id: "target", call_path: [] },
    ]);
  });

  it("names only the selection, and leaves its upstream to the stored results", () => {
    // The upstream is deliberately unselected and holds a stored result: a Run
    // reads that result by fingerprint, so the browser ships no values at all.
    const source = workflowNode("source", nodeSpec("source"), {
      run: succeededRun("source", ["result"]),
    });
    const target = workflowNode("target", nodeSpec("target"), {
      selected: true,
    });
    const execution = executionSubgraphFor(
      "selected",
      [source, target],
      [workflowEdge("source", "target")],
    );

    expect(runTargetsFor(execution)).toEqual([
      { node_id: "target", call_path: [] },
    ]);
  });

  it("names the selection and its ancestors when dependencies were asked for", () => {
    const source = workflowNode("source");
    const collect = workflowNode(
      "collect",
      nodeSpec("collect", [port("items", "input", { instancePlugs: true })]),
      {
        selected: true,
        inputPlugs: [{ id: "active-plug", portName: "items" }],
      },
    );
    const execution = executionSubgraphFor(
      "selected-with-dependencies",
      [source, collect],
      [
        workflowEdge("source", "collect", {
          targetPort: "items",
          targetPlug: "active-plug",
        }),
      ],
    );

    expect(
      runTargetsFor(execution).map((candidate) => candidate.node_id),
    ).toEqual(["source", "collect"]);
  });

  it("names an empty selection as an empty demand, which validation refuses first", () => {
    const source = workflowNode("source");
    const execution = executionSubgraphFor("selected", [source], []);

    expect(runTargetsFor(execution)).toEqual([]);
    expect(executionValidationIssue("selected", [], [], [])).toEqual({
      nodeId: null,
      message: "Select a step to run.",
    });
  });
});

describe("settings an edge or an origin fills", () => {
  const promptSpec: NodeSpec = {
    ...nodeSpec("summarize", [port("input", "input", { required: false })]),
    title: "Summarize",
    config_schema: {
      type: "object",
      properties: {
        instructions: { type: "string", title: "Instructions", minLength: 1 },
      },
      required: ["instructions"],
    },
    config_input_ports: [
      {
        ...port("config.instructions", "input", { required: false }),
        title: "Instructions",
        config_field: "instructions",
        artifact_type: { id: "scalar.text", schema_version: 1 },
      },
    ],
  };

  it("asks for a required setting nothing fills", () => {
    const target = workflowNode("summarize", promptSpec, { config: {} });
    expect(executionValidationIssue("all", [target], [])).toEqual({
      nodeId: "summarize",
      message: "Cannot run Summarize: This field is required.",
    });
  });

  it("treats a required setting an edge fills as satisfied", () => {
    const source = workflowNode("source");
    const target = workflowNode("summarize", promptSpec, { config: {} });
    const edge = workflowEdge("source", "summarize", {
      targetPort: "config.instructions",
    });
    expect(
      executionValidationIssue("all", [source, target], [edge]),
    ).toBeNull();
  });

  it("does not count a disabled edge", () => {
    const source = workflowNode("source");
    const target = workflowNode("summarize", promptSpec, { config: {} });
    const edge = workflowEdge("source", "summarize", {
      targetPort: "config.instructions",
      enabled: false,
    });
    expect(
      executionValidationIssue("all", [source, target], [edge])?.nodeId,
    ).toBe("summarize");
  });

  it("treats a required setting a Library origin fills as satisfied", () => {
    const target = workflowNode("summarize", promptSpec, { config: {} });
    expect(
      executionValidationIssue(
        "all",
        [target],
        [],
        [
          {
            id: "origin-1",
            to_node: "summarize",
            to_port: "config.instructions",
            collection_mode: "direct",
            conversion_path: [],
            role: "constant",
            value: { ...artifactValue, artifact_type: "scalar.text" },
          },
        ],
      ),
    ).toBeNull();
  });
});

it("checks an upstream selection outside the requested single step", () => {
  const select = workflowNode("area", nodeSpec("image.select_tiff_window"), {
    config: { scope: "Selected area", width: 1000001, height: 1 },
  });
  const detect = workflowNode(
    "detect",
    { ...nodeSpec("ocr.detect_tiff_text"), operator_version: 2 },
    { config: { strategy: "Single crop" } },
  );
  const edge = workflowEdge("area", "detect", {
    sourcePort: "window",
    targetPort: "window",
  });

  const issue = executionValidationIssue(
    "selected",
    [detect],
    [edge],
    [],
    [select, detect],
  );

  expect(issue).toMatchObject({
    nodeId: "detect",
    message: expect.stringContaining("1,000,001"),
  });
});
