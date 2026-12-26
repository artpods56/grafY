import { describe, expect, it } from "vitest";

import type {
  ArtifactConversionSpec,
  ArtifactRef,
  ArtifactTypeKey,
  NodeSpec,
  Port,
} from "@/lib/api";

import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../../test-fixtures";
import {
  canvasOf,
  graphSteps,
  lookupGraph,
  lookupSpec,
  withStep,
  type GraphFixture,
} from "./live-tool-fixtures";
import {
  isGeoQueryNode,
  matchingGraphNodesForSelection,
  liveToolTitle,
  matchingProjectToolsForSelection,
  toolKey,
  type PaneSelection,
} from "./selection-tools";

const CONTRACT = { id: "ocr.text_box_detector", version: 1 };

const TIFF_REF: ArtifactRef = {
  artifact_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  artifact_type: "file.tiff",
  schema_version: 1,
};

const WINDOW = { page: 2, col: 10, row: 20, width: 100, height: 50 };

const REGIONS_PAYLOAD: Record<string, unknown> = {
  source: {
    artifact_id: TIFF_REF.artifact_id,
    artifact_type: "file.tiff",
    schema_version: 1,
  },
  window: WINDOW,
  regions: [],
};

function typeKey(id: string, schemaVersion = 1): ArtifactTypeKey {
  return { id, schema_version: schemaVersion };
}

function artifactInput(
  name: string,
  id: string,
  schemaVersion = 1,
  extra: Partial<Port> = {},
): Port {
  return artifactPortFixture({
    name,
    direction: "input",
    required: true,
    artifact_type: typeKey(id, schemaVersion),
    ...extra,
  });
}

function artifactOutput(name: string, id: string, schemaVersion = 1): Port {
  return artifactPortFixture({
    name,
    direction: "output",
    required: true,
    artifact_type: typeKey(id, schemaVersion),
  });
}

function serviceInput(name: string, required = true): Port {
  return servicePortFixture({
    name,
    direction: "input",
    required,
    service_contracts: [CONTRACT],
  });
}

function serviceOutput(name: string): Port {
  return servicePortFixture({
    name,
    direction: "output",
    required: true,
    service_contracts: [CONTRACT],
  });
}

function operator(id: string, spec: NodeSpec): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(spec, []),
  };
}

function enabledEdge(
  source: string,
  target: string,
  targetPort: string,
): WorkflowEdge {
  return {
    id: `${source}-${target}-${targetPort}`,
    source,
    sourcePort: "out",
    target,
    targetPort,
  };
}

function disabledEdge(
  source: string,
  target: string,
  targetPort: string,
): WorkflowEdge {
  return {
    ...enabledEdge(source, target, targetPort),
    id: `${source}-${target}-${targetPort}-off`,
    data: { enabled: false, collectionMode: "direct" },
  };
}

function conversion(
  id: string,
  source: ArtifactTypeKey,
  target: ArtifactTypeKey,
): ArtifactConversionSpec {
  return {
    key: { id, version: 1 },
    source_artifact_type: source,
    target_artifact_type: target,
    title: id,
  };
}

function registry(conversions: readonly ArtifactConversionSpec[] = []) {
  return { artifact_conversions: conversions };
}

/** The area input of the v2 window steps. */
const WINDOW_INPUT = artifactInput("window", "file.tiff", 1, {
  also_accepts: [typeKey("image.virtual_raster")],
});

function detectSpec(extra: Partial<NodeSpec> = {}): NodeSpec {
  return nodeSpecFixture({
    operator_id: "ocr.detect_tiff_text",
    operator_version: 2,
    title: "Detect text in TIFF window",
    inputs: [WINDOW_INPUT, serviceInput("detector")],
    outputs: [artifactOutput("regions", "ocr.tiff_text_regions")],
    ...extra,
  });
}

const yolo = operator(
  "yolo",
  nodeSpecFixture({
    operator_id: "ocr.yolo26",
    title: "YOLO26",
    inputs: [],
    outputs: [serviceOutput("detector")],
  }),
);

const detect = operator("detect", detectSpec());

function windowSelection(): PaneSelection {
  return { kind: "tiff-window", tiffRef: TIFF_REF, window: WINDOW };
}

describe("tiff-window", () => {
  const wired = [yolo, detect];
  const edges = [enabledEdge("yolo", "detect", "detector")];

  it("matches detect text, sends the window inline, and names the engine", () => {
    const [match] = matchingGraphNodesForSelection(
      windowSelection(),
      wired,
      edges,
      registry(),
    );
    expect(match).toEqual({
      nodeId: "detect",
      title: "Detect text in TIFF window",
      operatorId: "ocr.detect_tiff_text",
      engineLabel: "YOLO26",
      binding: {
        artifactArgs: [],
        ephemeralArtifacts: [
          {
            toPort: "window",
            artifactType: "image.virtual_raster",
            schemaVersion: 1,
            payload: { source: TIFF_REF, steps: [], masks: [], window: WINDOW },
          },
        ],
        primaryOutputPort: "regions",
        primaryOutputTypeKey: "ocr.tiff_text_regions@1",
      },
    });
  });

  it("skips a node whose required service engine is missing or disabled", () => {
    expect(
      matchingGraphNodesForSelection(windowSelection(), wired, [], registry()),
    ).toEqual([]);
    expect(
      matchingGraphNodesForSelection(
        windowSelection(),
        wired,
        [disabledEdge("yolo", "detect", "detector")],
        registry(),
      ),
    ).toEqual([]);
  });

  it("still matches when the service input is optional and unconnected", () => {
    const optional = operator(
      "optional",
      detectSpec({
        inputs: [WINDOW_INPUT, serviceInput("detector", false)],
      }),
    );
    const [match] = matchingGraphNodesForSelection(
      windowSelection(),
      [optional, yolo],
      [],
      registry(),
    );
    expect(match?.nodeId).toBe("optional");
    expect(match?.engineLabel).toBeNull();
  });

  it("does not match on the title, a missing window input, or a provider", () => {
    const titled = operator(
      "titled",
      nodeSpecFixture({
        operator_id: "notes.jot",
        title: "Detect text in TIFF window",
        inputs: [artifactInput("prompt", "scalar.text")],
        outputs: [artifactOutput("note", "scalar.text")],
      }),
    );
    const noWindow = operator(
      "no-window",
      detectSpec({
        inputs: [
          artifactInput("prompt", "scalar.text"),
          serviceInput("detector"),
        ],
      }),
    );
    expect(
      matchingGraphNodesForSelection(
        windowSelection(),
        [titled, noWindow, yolo],
        [enabledEdge("yolo", "no-window", "detector")],
        registry(),
      ),
    ).toEqual([]);
  });

  it("keeps graph order when two nodes match", () => {
    const second = operator("second", detectSpec({ title: "Second detect" }));
    const matches = matchingGraphNodesForSelection(
      windowSelection(),
      [yolo, detect, second],
      [
        enabledEdge("yolo", "detect", "detector"),
        enabledEdge("yolo", "second", "detector"),
      ],
      registry(),
    );
    expect(matches.map((match) => match.nodeId)).toEqual(["detect", "second"]);
    expect(matches.map((match) => match.engineLabel)).toEqual([
      "YOLO26",
      "YOLO26",
    ]);
  });
});

describe("image.virtual_raster selections", () => {
  const VIRTUAL_RASTER_REF: ArtifactRef = {
    artifact_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    artifact_type: "image.virtual_raster",
    schema_version: 1,
  };

  it("offers no window tool until the raster's own layers are read", () => {
    const matches = matchingGraphNodesForSelection(
      { kind: "tiff-window", tiffRef: VIRTUAL_RASTER_REF, window: WINDOW },
      [yolo, detect],
      [enabledEdge("yolo", "detect", "detector")],
      registry(),
    );

    expect(matches).toEqual([]);
  });

  it("sends the virtual raster ref for the required tiff port of a regions-subset call", () => {
    const paddle = operator(
      "paddle",
      nodeSpecFixture({
        operator_id: "ocr.paddle",
        title: "Paddle",
        inputs: [],
        outputs: [serviceOutput("recognizer")],
      }),
    );
    const read = operator(
      "read",
      nodeSpecFixture({
        operator_id: "ocr.recognize_tiff_text",
        title: "Read detected TIFF text",
        inputs: [
          artifactInput("tiff", "file.tiff", 1, {
            also_accepts: [typeKey("image.virtual_raster")],
          }),
          artifactInput("regions", "ocr.tiff_text_regions"),
          serviceInput("recognizer"),
        ],
        outputs: [artifactOutput("text", "ocr.tiff_recognized_text")],
        config_schema: {},
      }),
    );
    const [match] = matchingGraphNodesForSelection(
      {
        kind: "tiff-regions-subset",
        tiffRef: VIRTUAL_RASTER_REF,
        regionsPayload: REGIONS_PAYLOAD,
        regionCount: 2,
      },
      [paddle, read],
      [enabledEdge("paddle", "read", "recognizer")],
      registry(),
    );
    expect(match?.binding.artifactArgs).toEqual([
      { toPort: "tiff", ref: VIRTUAL_RASTER_REF },
    ]);
    expect(match?.binding.ephemeralArtifacts[0]?.artifactType).toBe(
      "ocr.tiff_text_regions",
    );
  });
});

describe("tiff-regions-subset", () => {
  const regionsPayload = REGIONS_PAYLOAD;
  const selection: PaneSelection = {
    kind: "tiff-regions-subset",
    tiffRef: TIFF_REF,
    regionsPayload,
    regionCount: 2,
  };
  const paddle = operator(
    "paddle",
    nodeSpecFixture({
      operator_id: "ocr.paddle",
      title: "Paddle",
      inputs: [],
      outputs: [serviceOutput("recognizer")],
    }),
  );

  function recognize(inputs: Port[]): WorkflowNode {
    return operator(
      "read",
      nodeSpecFixture({
        operator_id: "ocr.recognize_tiff_text",
        title: "Read detected TIFF text",
        inputs,
        outputs: [artifactOutput("text", "ocr.tiff_recognized_text")],
        config_schema: {},
      }),
    );
  }

  it("supplies the TIFF ref and an ephemeral regions payload, and names the engine", () => {
    const read = recognize([
      artifactInput("tiff", "file.tiff"),
      artifactInput("regions", "ocr.tiff_text_regions"),
      serviceInput("recognizer"),
    ]);
    const [match] = matchingGraphNodesForSelection(
      selection,
      [paddle, read],
      [enabledEdge("paddle", "read", "recognizer")],
      registry(),
    );
    expect(match?.operatorId).toBe("ocr.recognize_tiff_text");
    expect(match?.engineLabel).toBe("Paddle");
    expect(match?.binding.artifactArgs).toEqual([
      { toPort: "tiff", ref: TIFF_REF },
    ]);
    expect(match?.binding.ephemeralArtifacts).toEqual([
      {
        toPort: "regions",
        artifactType: "ocr.tiff_text_regions",
        schemaVersion: 1,
        payload: regionsPayload,
      },
    ]);
    expect(match?.binding.ephemeralArtifacts[0]?.payload).toBe(regionsPayload);
    expect(match?.binding.primaryOutputPort).toBe("text");
    expect(match?.binding.primaryOutputTypeKey).toBe(
      "ocr.tiff_recognized_text@1",
    );
  });

  it("omits the TIFF when that port is absent or optional", () => {
    const regionsOnly = recognize([
      artifactInput("labels", "ocr.tiff_text_regions"),
      serviceInput("recognizer", false),
    ]);
    const optionalTiff = recognize([
      artifactInput("tiff", "file.tiff", 1, { required: false }),
      artifactInput("regions", "ocr.tiff_text_regions"),
      serviceInput("recognizer", false),
    ]);
    const [only] = matchingGraphNodesForSelection(
      selection,
      [regionsOnly],
      [],
      registry(),
    );
    expect(only?.binding.artifactArgs).toEqual([]);
    expect(only?.binding.ephemeralArtifacts[0]?.toPort).toBe("labels");

    const [optional] = matchingGraphNodesForSelection(
      selection,
      [optionalTiff],
      [],
      registry(),
    );
    expect(optional?.binding.artifactArgs).toEqual([]);
    expect(optional?.binding.ephemeralArtifacts[0]?.toPort).toBe("regions");
  });

  it("skips recognize when its required engine is not connected, and ignores a lookalike title", () => {
    const read = recognize([
      artifactInput("regions", "ocr.tiff_text_regions"),
      serviceInput("recognizer"),
    ]);
    const lookalike = operator(
      "lookalike",
      nodeSpecFixture({
        operator_id: "text.summarize",
        title: "Read detected TIFF text",
        inputs: [artifactInput("prompt", "scalar.text")],
        outputs: [artifactOutput("summary", "scalar.text")],
      }),
    );
    expect(
      matchingGraphNodesForSelection(
        selection,
        [read, lookalike, paddle],
        [],
        registry(),
      ),
    ).toEqual([]);
  });
});

describe("geo-query", () => {
  function lookupNode(inputs: Port[], id = "lookup"): WorkflowNode {
    return operator(
      id,
      nodeSpecFixture({
        operator_id: "gis.geonames.lookup",
        title: "Look up place in GeoNames",
        inputs,
        outputs: [artifactOutput("candidates", "table.data")],
        config_schema: {
          type: "object",
          properties: { radius_km: { type: "number" } },
        },
      }),
    );
  }
  const lookup = lookupNode([
    artifactInput("name", "scalar.text"),
    artifactInput("near", "geo.point", 1, { required: false }),
  ]);
  const near = { lon: 31.0, lat: 53.4 };

  it("sends the name to the text input and the pin to the geo.point input, with no config", () => {
    const [match] = matchingGraphNodesForSelection(
      { kind: "geo-query", name: "Славгород", near },
      [lookup],
      [],
      registry(),
    );
    expect(match?.binding.artifactArgs).toEqual([]);
    expect(match?.binding.ephemeralArtifacts).toEqual([
      {
        toPort: "name",
        artifactType: "scalar.text",
        schemaVersion: 1,
        payload: { value: "Славгород" },
      },
      {
        toPort: "near",
        artifactType: "geo.point",
        schemaVersion: 1,
        payload: { lon: 31.0, lat: 53.4 },
      },
    ]);
    expect(match?.binding.primaryOutputTypeKey).toBe("table.data@1");
  });

  it("looks a record with no pin up by name when the point is optional", () => {
    const [match] = matchingGraphNodesForSelection(
      { kind: "geo-query", name: "Пропойск", near: null },
      [lookup],
      [],
      registry(),
    );
    expect(match?.binding.ephemeralArtifacts.map((a) => a.toPort)).toEqual([
      "name",
    ]);
  });

  it("does not offer a node that requires the point when the record has none", () => {
    const strict = lookupNode([
      artifactInput("name", "scalar.text"),
      artifactInput("near", "geo.point"),
    ]);
    expect(
      matchingGraphNodesForSelection(
        { kind: "geo-query", name: "Пропойск", near: null },
        [strict],
        [],
        registry(),
      ),
    ).toEqual([]);
  });

  it("does not offer a text node with no candidate output", () => {
    const named = operator(
      "named",
      nodeSpecFixture({
        operator_id: "geo.place_lookup",
        title: "GeoNames lookup",
        inputs: [artifactInput("query", "scalar.text")],
        outputs: [artifactOutput("places", "geo.feature_collection")],
        config_schema: {
          type: "object",
          properties: {
            lon: { type: "number" },
            lat: { type: "number" },
            radius_km: { type: "number" },
          },
        },
      }),
    );
    expect(
      matchingGraphNodesForSelection(
        { kind: "geo-query", name: "Славгород", near },
        [named],
        [],
        registry(),
      ),
    ).toEqual([]);
  });

  /** A canvas of these Graphs and loose steps, as a pane is handed it. */
  function hostOf(
    graphs: readonly GraphFixture[],
    specs: readonly NodeSpec[],
    loose: readonly WorkflowNode[] = [],
  ) {
    const nodes = [...loose, ...graphSteps(graphs, specs)];
    return { canvas: canvasOf(nodes, [], graphs), nodes, edges: [] };
  }

  /** `graph` with `from`'s output wired into `to`'s input. */
  function wired(
    graph: GraphFixture,
    [from, fromPort]: [string, string],
    [to, toPort]: [string, string],
  ): GraphFixture {
    return {
      ...graph,
      edges: [
        ...graph.edges,
        {
          id: `${from}-${to}`,
          from_node: from,
          from_port: fromPort,
          to_node: to,
          to_port: toPort,
          enabled: true,
          collection_mode: "direct",
          conversion_path: [],
        },
      ],
    };
  }

  describe("a canvas with several lookups", () => {
    // "filtered" reads a filter that needs a table, so only its step can answer.
    const graphs = [
      wired(
        withStep(
          lookupGraph("filtered", "lookup.both"),
          "filter",
          "rows.filter",
        ),
        ["filter", "kept"],
        ["filtered-lookup", "near"],
      ),
      lookupGraph("both", "lookup.both"),
      lookupGraph("historical", "lookup.historical"),
      lookupGraph("spatial", "lookup.spatial"),
      lookupGraph("required", "lookup.required"),
    ];
    const specs = [
      lookupSpec({ operatorId: "lookup.both" }),
      lookupSpec({ operatorId: "lookup.historical", inputs: ["name"] }),
      lookupSpec({ operatorId: "lookup.spatial", inputs: ["near"] }),
      lookupSpec({ operatorId: "lookup.required", requiredNear: true }),
      nodeSpecFixture({
        operator_id: "rows.filter",
        inputs: [artifactInput("table", "table.data")],
        outputs: [artifactOutput("kept", "table.data")],
      }),
    ];

    it("prefers each Graph that is a lookup to the step inside it", () => {
      const tools = matchingProjectToolsForSelection(
        { kind: "geo-query", name: "Alpha", near },
        hostOf(graphs, specs, [lookup]),
        { ...registry(), nodes: specs },
      );

      expect(
        tools.map((tool) => [
          tool.toolKey,
          tool.title,
          tool.binding.ephemeralArtifacts.map(({ toPort }) => toPort),
        ]),
      ).toEqual([
        ["node:lookup", "Look up place in GeoNames", ["name", "near"]],
        ["node:filtered-lookup", "Lookup (Atlas filtered)", ["name", "near"]],
        ["graph:both", "Atlas both", ["name", "near"]],
        ["graph:historical", "Atlas historical", ["name"]],
        ["graph:spatial", "Atlas spatial", ["near"]],
        ["graph:required", "Atlas required", ["name", "near"]],
      ]);
      expect(tools[2]?.binding.primaryOutputPort).toBe("matches");
    });

    it("offers no way around a point that is missing", () => {
      const tools = matchingProjectToolsForSelection(
        { kind: "geo-query", name: "Alpha", near: null },
        hostOf(graphs, specs, [lookup]),
        { ...registry(), nodes: specs },
      );

      expect(tools.map((tool) => tool.toolKey)).toEqual([
        "node:lookup",
        "node:filtered-lookup",
        "graph:both",
        "graph:historical",
      ]);
    });

    it.each([
      [{ graphId: "both" }, "graph:both", "Atlas both"],
      [{ nodeId: "both-lookup" }, "node:both-lookup", "Lookup (Atlas both)"],
    ])("finds the saved target %o", (target, key, title) => {
      const host = hostOf(graphs, specs);

      const tools = matchingProjectToolsForSelection(
        { kind: "geo-query", name: "Alpha", near },
        host,
        { ...registry(), nodes: specs },
        target,
      );

      expect(tools.map((tool) => [tool.toolKey, tool.title])).toEqual([
        [key, title],
      ]);
      expect(toolKey(target)).toBe(key);
      expect(liveToolTitle(host, target)).toBe(title);
    });
  });

  it("offers the step, not its Graph, when the Graph cannot be called", () => {
    const spec = lookupSpec();
    const [step] = graphSteps([lookupGraph("atlas")], [spec]);
    if (!step) throw new Error("no step");
    const canvas = canvasOf([step], [], [lookupGraph("atlas")]);
    const fed = {
      ...canvas,
      origins: [
        {
          id: "example",
          to_node: step.id,
          to_port: "config.radius_km",
          role: "example" as const,
          value: {
            artifact_id: "r",
            artifact_type: "scalar.float",
            schema_version: 1,
          },
          collection_mode: "direct" as const,
          conversion_path: [],
        },
      ],
    };

    const tools = matchingProjectToolsForSelection(
      { kind: "geo-query", name: "Alpha", near },
      { canvas: fed, nodes: [step], edges: [] },
      { ...registry(), nodes: [spec] },
    );

    expect(tools.map((tool) => tool.toolKey)).toEqual(["node:atlas-lookup"]);
  });

  const paidAccount = {
    name: "account",
    title: "Account",
    config_dependencies: [],
    provider_kind: "paid",
    supports_verification: false,
  };

  it("runs a Graph lookup beside an unrelated step that lacks a key and an input", () => {
    const specs = [
      lookupSpec(),
      nodeSpecFixture({
        operator_id: "places.paid",
        inputs: [artifactInput("prompt", "scalar.text")],
        outputs: [artifactOutput("answer", "scalar.integer")],
        secret_inputs: [paidAccount],
      }),
    ];
    const atlas = withStep(lookupGraph("atlas"), "paid", "places.paid");

    const [tool] = matchingProjectToolsForSelection(
      { kind: "geo-query", name: "Alpha", near },
      {
        ...hostOf([atlas], specs),
        secretStatuses: { paid: { account: { state: "unconfigured" } } },
      },
      { ...registry(), nodes: specs },
    );

    expect(tool).toMatchObject({
      toolKey: "graph:atlas",
      credentialStatus: "ready",
      automatic: true,
    });
    expect(tool?.binding.ephemeralArtifacts.map((a) => a.toPort)).toEqual([
      "name",
      "near",
    ]);
  });

  it("blocks a Graph lookup on the missing key of a step it reads", () => {
    const specs = [
      lookupSpec(),
      nodeSpecFixture({
        operator_id: "places.paid",
        outputs: [artifactOutput("point", "geo.point")],
        secret_inputs: [paidAccount],
      }),
    ];
    const atlas = wired(
      withStep(lookupGraph("atlas"), "paid", "places.paid"),
      ["paid", "point"],
      ["atlas-lookup", "near"],
    );

    const [tool] = matchingProjectToolsForSelection(
      { kind: "geo-query", name: "Alpha", near },
      {
        ...hostOf([atlas], specs),
        secretStatuses: { paid: { account: { state: "unconfigured" } } },
      },
      { ...registry(), nodes: specs },
    );

    expect(tool).toMatchObject({
      toolKey: "graph:atlas",
      credentialStatus: "missing",
      automatic: false,
    });
  });

  it("does not offer a Graph that requires more than the query as a lookup", () => {
    const specs = [
      lookupSpec(),
      nodeSpecFixture({
        operator_id: "places.rank",
        inputs: [
          artifactInput("weights", "table.data"),
          artifactInput("note", "scalar.integer", 1, { required: false }),
        ],
        outputs: [artifactOutput("ranked", "scalar.integer")],
      }),
    ];
    const extended = wired(
      withStep(lookupGraph("atlas"), "rank", "places.rank"),
      ["rank", "ranked"],
      ["atlas-lookup", "near"],
    );

    const tools = matchingProjectToolsForSelection(
      { kind: "geo-query", name: "Alpha", near },
      hostOf([extended], specs),
      { ...registry(), nodes: specs },
    );

    expect(tools.map((tool) => tool.toolKey)).toEqual(["node:atlas-lookup"]);
  });

  it("reads each step's own credential", () => {
    const spec = { ...lookup.data.spec, secret_inputs: [paidAccount] };
    const nodes = [operator("ready", spec), operator("missing", spec)];

    const tools = matchingProjectToolsForSelection(
      { kind: "geo-query", name: "Alpha", near },
      {
        canvas: canvasOf(nodes),
        nodes,
        edges: [],
        secretStatuses: {
          ready: { account: { state: "configured" } },
          missing: { account: { state: "unconfigured" } },
        },
      },
      { ...registry(), nodes: [spec] },
    );

    expect(tools.map((t) => t.credentialStatus)).toEqual(["ready", "missing"]);
  });

  function placeNode(
    operatorId: string,
    outputs: Port[],
    inputs: Port[] = [
      artifactInput("name", "scalar.text"),
      artifactInput("near", "geo.point", 1, { required: false }),
    ],
  ): WorkflowNode {
    return operator(
      operatorId,
      nodeSpecFixture({ operator_id: operatorId, inputs, outputs }),
    );
  }

  it.each(["gis.geonames.lookup", "gis.sgkp.lookup"])(
    "offers %s answering with a table",
    (operatorId) => {
      const node = placeNode(operatorId, [
        artifactOutput("candidates", "table.data"),
      ]);
      const [match] = matchingGraphNodesForSelection(
        { kind: "geo-query", name: "Bircza", near },
        [node],
        [],
        registry(),
      );
      expect(match?.binding.primaryOutputPort).toBe("candidates");
      expect(match?.binding.primaryOutputTypeKey).toBe("table.data@1");
      expect(isGeoQueryNode(node, [])).toBe(true);
    },
  );

  it("offers a Graph of the person's own that answers with a table", () => {
    const specs = [lookupSpec()];

    const [tool] = matchingProjectToolsForSelection(
      { kind: "geo-query", name: "Bircza", near },
      hostOf([lookupGraph("atlas")], specs),
      { ...registry(), nodes: specs },
    );

    expect(tool?.targetKind).toBe("graph");
    expect(tool?.binding.primaryOutputPort).toBe("matches");
    expect(tool?.binding.primaryOutputTypeKey).toBe("table.data@1");
  });

  it("reads the port named candidates, else the first that can answer", () => {
    const planned = (...names: string[]) =>
      matchingGraphNodesForSelection(
        { kind: "geo-query", name: "Bircza", near },
        [
          placeNode(
            "lookup",
            names.map((name) => artifactOutput(name, "table.data")),
          ),
        ],
        [],
        registry(),
      )[0]?.binding.primaryOutputPort;
    expect(planned("summary", "candidates")).toBe("candidates");
    expect(planned("places", "rejected")).toBe("places");
  });

  it.each([
    ["table.filter", [artifactInput("table", "table.data")]],
    [
      "table.join",
      [
        artifactInput("left", "table.data"),
        artifactInput("right", "table.data"),
      ],
    ],
    [
      "table.apply_decisions",
      [
        artifactInput("items", "table.data"),
        artifactInput("decisions", "table.data", 1, { required: false }),
      ],
    ],
  ])("does not take %s for a lookup", (operatorId, inputs) => {
    const node = placeNode(
      operatorId,
      [artifactOutput("table", "table.data")],
      inputs,
    );
    expect(isGeoQueryNode(node, [])).toBe(false);
    expect(
      matchingGraphNodesForSelection(
        { kind: "geo-query", name: "Bircza", near },
        [node],
        [],
        registry(),
      ),
    ).toEqual([]);
  });

  it("does not guess between two text inputs or two point inputs", () => {
    const twoNames = lookupNode(
      [
        artifactInput("name", "scalar.text"),
        artifactInput("alias", "scalar.text"),
        artifactInput("near", "geo.point"),
      ],
      "two-names",
    );
    const twoPoints = lookupNode(
      [
        artifactInput("name", "scalar.text"),
        artifactInput("near", "geo.point"),
        artifactInput("also_near", "geo.point"),
      ],
      "two-points",
    );
    expect(
      matchingGraphNodesForSelection(
        { kind: "geo-query", name: "Славгород", near },
        [twoNames, twoPoints],
        [],
        registry(),
      ),
    ).toEqual([]);
  });
});

describe("artifact-value", () => {
  const textRef: ArtifactRef = {
    artifact_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    artifact_type: "scalar.text",
    schema_version: 1,
  };
  const selection: PaneSelection = { kind: "artifact-value", ref: textRef };

  it("matches the one required artifact input directly", () => {
    const echo = operator(
      "echo",
      nodeSpecFixture({
        operator_id: "text.echo",
        title: "Echo",
        inputs: [
          artifactInput("value", "scalar.text"),
          artifactInput("note", "scalar.text", 1, { required: false }),
        ],
        outputs: [artifactOutput("value", "scalar.text")],
      }),
    );
    const [match] = matchingGraphNodesForSelection(
      selection,
      [echo],
      [],
      registry(),
    );
    expect(match?.binding).toEqual({
      artifactArgs: [{ toPort: "value", ref: textRef }],
      ephemeralArtifacts: [],
      primaryOutputPort: "value",
      primaryOutputTypeKey: "scalar.text@1",
    });
  });

  it("refuses a node with two required artifact inputs, or the wrong type", () => {
    const two = operator(
      "two",
      nodeSpecFixture({
        operator_id: "text.pair",
        title: "Pair",
        inputs: [
          artifactInput("left", "scalar.text"),
          artifactInput("right", "scalar.text"),
        ],
        outputs: [artifactOutput("out", "scalar.text")],
      }),
    );
    const other = operator(
      "other",
      nodeSpecFixture({
        operator_id: "tiff.show",
        title: "Show TIFF",
        inputs: [artifactInput("tiff", "file.tiff")],
        outputs: [artifactOutput("tiff", "file.tiff")],
      }),
    );
    expect(
      matchingGraphNodesForSelection(selection, [two, other], [], registry()),
    ).toEqual([]);
  });

  it("follows the shortest conversion and ignores a longer one", () => {
    const pngRef: ArtifactRef = {
      artifact_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      artifact_type: "file.png",
      schema_version: 1,
    };
    const raster = operator(
      "raster",
      nodeSpecFixture({
        operator_id: "image.describe",
        title: "Describe image",
        inputs: [artifactInput("image", "image.raster")],
        outputs: [artifactOutput("caption", "scalar.text")],
      }),
    );
    const [match] = matchingGraphNodesForSelection(
      { kind: "artifact-value", ref: pngRef },
      [raster],
      [],
      registry([
        conversion("b.long", typeKey("file.png"), typeKey("file.tiff")),
        conversion("b.raster", typeKey("file.tiff"), typeKey("image.raster")),
        conversion("a.raster", typeKey("file.png"), typeKey("image.raster")),
      ]),
    );
    expect(match?.binding.artifactArgs).toEqual([
      {
        toPort: "image",
        ref: pngRef,
        conversionPath: [{ id: "a.raster", version: 1 }],
      },
    ]);
  });

  it("uses a direct also_accepts match ahead of a conversion", () => {
    const pngRef: ArtifactRef = {
      artifact_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      artifact_type: "file.png",
      schema_version: 1,
    };
    const node = operator(
      "either",
      nodeSpecFixture({
        operator_id: "image.either",
        title: "Either image",
        inputs: [
          artifactInput("image", "image.raster", 1, {
            also_accepts: [typeKey("file.png")],
          }),
        ],
        outputs: [],
      }),
    );
    const [match] = matchingGraphNodesForSelection(
      { kind: "artifact-value", ref: pngRef },
      [node],
      [],
      registry([
        conversion("png.raster", typeKey("file.png"), typeKey("image.raster")),
      ]),
    );
    expect(match?.binding.artifactArgs).toEqual([
      { toPort: "image", ref: pngRef },
    ]);
    expect(match?.binding.primaryOutputPort).toBe("");
    expect(match?.binding.primaryOutputTypeKey).toBeNull();
  });
});

describe("typed TIFF windows", () => {
  it.each(["ocr.detect_tiff_text", "ocr.split_tiff_windows"])(
    "binds stored and inline windows to %s@2 with no geometry overrides",
    (operator_id) => {
      const node = operator(
        "tool",
        detectSpec({
          operator_id,
          inputs: [WINDOW_INPUT],
        }),
      );
      const raster = {
        artifact_id: "mask",
        artifact_type: "image.virtual_raster",
        schema_version: 1,
      };
      const windowRef = {
        artifact_id: "stored",
        artifact_type: "image.virtual_raster",
        schema_version: 1,
      };
      const selection = {
        kind: "tiff-window" as const,
        window: WINDOW,
        tiffRef: raster,
        raster: {
          source: TIFF_REF,
          steps: [{ transform_id: "image.grayscale", version: 1, config: {} }],
          masks: [],
          window: null,
        },
      };

      const [inline] = matchingGraphNodesForSelection(
        selection,
        [node],
        [],
        registry(),
      );
      const [stored] = matchingGraphNodesForSelection(
        { ...selection, windowRef },
        [node],
        [],
        registry(),
      );

      expect(inline?.binding).toMatchObject({
        artifactArgs: [],
        ephemeralArtifacts: [
          {
            artifactType: "image.virtual_raster",
            schemaVersion: 1,
            toPort: "window",
            payload: { ...selection.raster, window: WINDOW },
          },
        ],
      });
      expect(stored?.binding).toMatchObject({
        artifactArgs: [{ toPort: "window", ref: windowRef }],
        ephemeralArtifacts: [],
      });
    },
  );
  it("offers no other step that takes a TIFF", () => {
    const node = operator(
      "other",
      detectSpec({
        operator_id: "image.crop_tiff",
        inputs: [artifactInput("tiff", "file.tiff")],
      }),
    );

    const tools = matchingGraphNodesForSelection(
      windowSelection(),
      [node],
      [],
      registry(),
    );

    expect(tools).toEqual([]);
  });
});
