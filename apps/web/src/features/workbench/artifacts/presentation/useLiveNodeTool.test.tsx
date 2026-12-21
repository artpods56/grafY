// @vitest-environment jsdom

import { act } from "react";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ArtifactOutputValue,
  ArtifactRef,
  ArtifactRefSequence,
  ArtifactTypeKey,
  CallNodeToolResponse,
  NodeRegistry,
  NodeSpec,
  Port,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";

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
import { isRateLimitError } from "./place-candidates-model";
import type { MatchedGraphTool, PaneSelection } from "./selection-tools";
import {
  useTiffLiveToolOutput,
  type TiffLiveToolOutput,
} from "./tiff-live-tools";
import {
  callMatchedTool,
  failureCode,
  failureMessage,
  extractPrimaryArtifactRef,
  parseDetectedRegionsPayload,
  parsePlaceCandidatesPayload,
  parseRecognizedReadingsPayload,
  useLiveNodeTool,
  type UseLiveNodeToolInput,
} from "./useLiveNodeTool";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  callGraphTool: vi.fn(),
  callNodeTool: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  createArtifact: api.createArtifact,
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
}));
vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  callGraphTool: api.callGraphTool,
  callNodeTool: api.callNodeTool,
}));

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

// --- fixtures ---------------------------------------------------------------

const TIFF_REF: ArtifactRef = {
  artifact_id: "tiff-1",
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
  regions: [
    {
      polygon: [
        [0, 0],
        [10, 0],
        [10, 8],
      ],
    },
  ],
};

const WINDOW_FIELDS = {
  page: { type: "integer" },
  col: { type: "integer" },
  row: { type: "integer" },
  width: { type: "integer" },
  height: { type: "integer" },
};

const WINDOW_SCHEMA = {
  type: "object",
  properties: {
    ...WINDOW_FIELDS,
    scope: { type: "string", enum: ["Selected area", "Whole TIFF page"] },
  },
};

const GEO_SCHEMA = {
  type: "object",
  properties: { radius_km: { type: "number" } },
};

function typeKey(id: string): ArtifactTypeKey {
  return { id, schema_version: 1 };
}

function artifactInput(name: string, id: string): Port {
  return artifactPortFixture({
    name,
    direction: "input",
    required: true,
    artifact_type: typeKey(id),
  });
}

function artifactOutput(name: string, id: string): Port {
  return artifactPortFixture({
    name,
    direction: "output",
    required: true,
    artifact_type: typeKey(id),
  });
}

function operator(id: string, spec: NodeSpec): WorkflowNode {
  return { id, position: { x: 0, y: 0 }, data: createWorkflowNodeData(spec) };
}

const detect = operator(
  "detect",
  nodeSpecFixture({
    operator_id: "ocr.detect_tiff_text",
    title: "Detect text",
    inputs: [artifactInput("tiff", "file.tiff")],
    outputs: [artifactOutput("regions", "ocr.tiff_text_regions")],
    config_schema: WINDOW_SCHEMA,
  }),
);

const recognize = operator(
  "recognize",
  nodeSpecFixture({
    operator_id: "ocr.recognize_tiff_text",
    title: "Recognize text",
    inputs: [
      artifactInput("regions", "ocr.tiff_text_regions"),
      artifactInput("tiff", "file.tiff"),
    ],
    outputs: [artifactOutput("recognized", "ocr.tiff_recognized_text")],
  }),
);

function lookupNode(id: string, title: string): WorkflowNode {
  return operator(
    id,
    nodeSpecFixture({
      operator_id: `geo.${id}`,
      title,
      inputs: [
        artifactInput("query", "scalar.text"),
        artifactPortFixture({
          name: "near",
          direction: "input",
          required: false,
          artifact_type: typeKey("geo.point"),
        }),
      ],
      outputs: [artifactOutput("places", "geo.place_candidates")],
      config_schema: GEO_SCHEMA,
    }),
  );
}

const lookup = lookupNode("lookup", "Find places");
const alternate = lookupNode("alternate", "Find nearby places");

/** `ocr.detect_tiff_text@1` as the backend declares it now: `file.tiff@1` primary, `image.virtual_raster@1` also accepted. */
const detectEither = operator(
  "detect-either",
  nodeSpecFixture({
    operator_id: "ocr.detect_tiff_text",
    title: "Detect text",
    inputs: [
      artifactPortFixture({
        name: "tiff",
        direction: "input",
        required: true,
        artifact_type: typeKey("file.tiff"),
        also_accepts: [typeKey("image.virtual_raster")],
      }),
    ],
    outputs: [artifactOutput("regions", "ocr.tiff_text_regions")],
    config_schema: WINDOW_SCHEMA,
  }),
);

const VIRTUAL_RASTER_REF: ArtifactRef = {
  artifact_id: "raster-1",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};

const NODES = [detect, recognize, lookup, alternate];

const REGISTRY = { artifact_conversions: [] } as unknown as NodeRegistry;

function geoQuery(
  near: { lon: number; lat: number } | null = null,
): PaneSelection {
  return { kind: "geo-query", name: "Минск", near };
}

function windowSelection(): PaneSelection {
  return { kind: "tiff-window", tiffRef: TIFF_REF, window: WINDOW };
}

function regionsSelection(): PaneSelection {
  return {
    kind: "tiff-regions-subset",
    tiffRef: TIFF_REF,
    regionsPayload: REGIONS_PAYLOAD,
    regionCount: 1,
  };
}

function response(
  outputs: Readonly<Record<string, ArtifactOutputValue>>,
  fingerprint = "fp-1",
): CallNodeToolResponse {
  return { fingerprint, outputs };
}

function ref(
  artifactId: string,
  artifactType = "geo.place_candidates",
): ArtifactRef {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: 1,
    content_hash: null,
  };
}

function sequence(refs: readonly ArtifactRef[]): ArtifactRefSequence {
  return {
    artifact_type: refs[0]?.artifact_type ?? "scalar.text",
    schema_version: 1,
    index_key: "order_index",
    item_refs: refs,
    ordered: true,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// --- mounting ---------------------------------------------------------------

type View = ReturnType<typeof mount>;

const roots: Root[] = [];

function mount(input: UseLiveNodeToolInput) {
  let latest: ReturnType<typeof useLiveNodeTool> | null = null;

  function Harness(props: UseLiveNodeToolInput) {
    latest = useLiveNodeTool(props);
    return null;
  }

  const root = createRoot(document.createElement("div"));
  roots.push(root);
  act(() => {
    root.render(<Harness {...input} />);
  });

  return {
    get current(): ReturnType<typeof useLiveNodeTool> {
      if (!latest) throw new Error("the harness never rendered");
      return latest;
    },
    rerender(next: UseLiveNodeToolInput) {
      act(() => {
        root.render(<Harness {...next} />);
      });
    },
    unmount() {
      roots.splice(roots.indexOf(root), 1);
      act(() => {
        root.unmount();
      });
    },
  };
}

function input(
  overrides: Partial<UseLiveNodeToolInput> = {},
): UseLiveNodeToolInput {
  return {
    workspaceId: "ws-1",
    projectId: "pr-1",
    graphId: "graph-1",
    selection: geoQuery(),
    nodes: [lookup],
    edges: [] as readonly WorkflowEdge[],
    registry: REGISTRY,
    canStartRun: true,
    scopeKey: "scope-a",
    onResult: vi.fn(),
    ...overrides,
  };
}

function toolAt(view: View, index: number): MatchedGraphTool {
  const tool = view.current.tools[index];
  if (!tool) throw new Error(`the selection matched no tool ${index}`);
  return tool;
}

/** Starts a run the way a menu click does: fire it, then let it work. */
function start(view: View, tool: MatchedGraphTool) {
  act(() => {
    void view.current.run(tool);
  });
}

/** Mounts the hook the way a TIFF pane does, and also captures `useTiffLiveToolOutput`. */
function mountTiffPane(toolInput: UseLiveNodeToolInput) {
  let latest: ReturnType<typeof useLiveNodeTool> | null = null;
  let tiffOutput: TiffLiveToolOutput | null | undefined;

  function Harness(props: UseLiveNodeToolInput) {
    latest = useLiveNodeTool(props);
    tiffOutput = useTiffLiveToolOutput("ws-1", latest.result, null);
    return null;
  }

  const root = createRoot(document.createElement("div"));
  roots.push(root);
  act(() => {
    root.render(<Harness {...toolInput} />);
  });

  return {
    get current(): ReturnType<typeof useLiveNodeTool> {
      if (!latest) throw new Error("the harness never rendered");
      return latest;
    },
    get tiffOutput(): TiffLiveToolOutput | null | undefined {
      return tiffOutput;
    },
    rerender(next: UseLiveNodeToolInput) {
      act(() => {
        root.render(<Harness {...next} />);
      });
    },
    unmount() {
      roots.splice(roots.indexOf(root), 1);
      act(() => {
        root.unmount();
      });
    },
  };
}

/** Lets every continuation the settled promises queued run its course. */
async function flush() {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
  });
}

function signalOf(call: unknown[] | undefined): AbortSignal {
  const signal = call?.[5];
  if (!(signal instanceof AbortSignal)) {
    throw new Error("the call went out without an abort signal");
  }
  return signal;
}

function bodyOf(call: unknown[] | undefined): Record<string, unknown> {
  const body = call?.[4];
  if (typeof body !== "object" || body === null) {
    throw new Error("the call went out without a body");
  }
  return body as Record<string, unknown>;
}

beforeEach(() => {
  api.createArtifact.mockReset();
  api.callNodeTool.mockReset();
  api.callGraphTool.mockReset();
  api.fetchArtifactJsonPayload.mockReset();
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
});

// --- pure parsers -----------------------------------------------------------

describe("extractPrimaryArtifactRef", () => {
  it("reads the named port when it holds a single artifact", () => {
    const outputs = { places: ref("a"), notes: ref("b", "scalar.text") };
    expect(extractPrimaryArtifactRef(outputs, "places")).toEqual(ref("a"));
    expect(extractPrimaryArtifactRef(outputs, "notes")).toEqual(
      ref("b", "scalar.text"),
    );
    // Another port's artifact is never a stand-in for the primary one.
    expect(extractPrimaryArtifactRef(outputs, "missing")).toBeNull();
    expect(extractPrimaryArtifactRef({}, "places")).toBeNull();
  });

  it("takes the first item of a sequence output", () => {
    const outputs = { places: sequence([ref("first"), ref("second")]) };
    expect(extractPrimaryArtifactRef(outputs, "places")).toEqual(ref("first"));
    expect(
      extractPrimaryArtifactRef({ places: sequence([]) }, "places"),
    ).toBeNull();
  });

  it("falls back to the first output when the node declared no primary port", () => {
    const outputs = { regions: ref("r", "ocr.tiff_text_regions") };
    expect(extractPrimaryArtifactRef(outputs, "")).toEqual(
      ref("r", "ocr.tiff_text_regions"),
    );
    expect(extractPrimaryArtifactRef({}, "")).toBeNull();
  });
});

describe("parseDetectedRegionsPayload", () => {
  it("reads a detection and keeps the keys the editor does not own", () => {
    const regions = parseDetectedRegionsPayload({
      regions: [
        {
          polygon: [
            [0, 0],
            [10, 0],
            [10, 8],
            [0, 8],
          ],
          label: "text",
          reading: { text: "Hello", confidence: 0.9, model: "yolo26" },
        },
        {
          polygon: [
            [0, 0],
            [9, 0],
            [9, 9],
          ],
          text: "Old",
          score: 0.4,
        },
        {
          polygon: [
            [0, 0],
            [9, 0],
            [9, 9],
          ],
        },
        {
          polygon: [
            [0, 0],
            [9, 0],
            [9, 9],
          ],
          reading: null,
        },
      ],
    });

    expect(regions).toHaveLength(4);
    expect(regions[0]).toEqual({
      polygon: [
        [0, 0],
        [10, 0],
        [10, 8],
        [0, 8],
      ],
      reading: { text: "Hello", confidence: 0.9 },
      readingField: "reading",
      extra: { label: "text" },
      readingExtra: { model: "yolo26" },
    });
    expect(regions[1]).toEqual({
      polygon: [
        [0, 0],
        [9, 0],
        [9, 9],
      ],
      reading: { text: "Old", confidence: 0.4 },
      readingField: "text",
      extra: {},
      readingExtra: {},
    });
    expect(regions[2]).toMatchObject({ reading: null, readingField: "text" });
    expect(regions[3]).toMatchObject({
      reading: null,
      readingField: "reading",
    });
  });

  it("drops a region it could not draw", () => {
    const regions = parseDetectedRegionsPayload({
      regions: [
        {
          polygon: [
            [0, 0],
            [1, 1],
          ],
          text: "a line",
        },
        {
          polygon: [
            [0, 0],
            [1, 1],
            [2, "eight"],
          ],
          text: "not a pixel",
        },
        {
          polygon: [
            [0, 0],
            [1, 1],
            [-2, 2],
          ],
          text: "off the page",
        },
        { text: "no polygon at all" },
        "not even an object",
        {
          polygon: [
            [0, 0],
            [4, 0],
            [4, 4],
          ],
          text: "kept",
        },
      ],
    });
    expect(regions.map((region) => region.reading?.text)).toEqual(["kept"]);
  });

  it("answers nothing for a payload that is not a set of regions", () => {
    expect(parseDetectedRegionsPayload(null)).toEqual([]);
    expect(parseDetectedRegionsPayload({ regions: "nope" })).toEqual([]);
  });
});

describe("parseRecognizedReadingsPayload", () => {
  const payload = {
    regions: [
      {
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        reading: { text: "Alpha" },
      },
      {
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        text: "",
      },
      {
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        text: "Gamma",
      },
      {
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        reading: { text: null },
      },
      {
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        text: "Epsilon",
      },
    ],
  };

  it("lines each reading up with the region it was drawn for", () => {
    expect(parseRecognizedReadingsPayload(payload, [2, 5, 7, 9, 11])).toEqual([
      { index: 2, text: "Alpha" },
      { index: 7, text: "Gamma" },
      { index: 11, text: "Epsilon" },
    ]);
  });

  it("stops with the shorter of the two lists", () => {
    expect(parseRecognizedReadingsPayload(payload, [4])).toEqual([
      { index: 4, text: "Alpha" },
    ]);
    expect(parseRecognizedReadingsPayload(payload, [])).toEqual([]);
    expect(parseRecognizedReadingsPayload({ regions: [] }, [1])).toEqual([]);
  });

  it("skips a reading with no words and a region with no place to go", () => {
    expect(
      parseRecognizedReadingsPayload({ regions: [{ text: "A" }] }, [-1]),
    ).toEqual([]);
    expect(parseRecognizedReadingsPayload(null, [0])).toEqual([]);
    expect(parseRecognizedReadingsPayload({ value: "text" }, [0])).toEqual([]);
  });
});

describe("parsePlaceCandidatesPayload", () => {
  it("reads each candidate's id, label, point, and distance by name", () => {
    const pins = parsePlaceCandidatesPayload({
      source: "GeoNames",
      query: "Минск",
      near: { lon: 27.5, lat: 53.9 },
      candidates: [
        {
          id: "625144",
          label: "Мінск",
          lon: 27.5667,
          lat: 53.9006,
          distance_km: 4.6,
          matched_by: ["name", "near"],
          detail: "Minsk City, Belarus",
          attributes: {},
        },
        {
          id: "629634",
          label: "Мінск Грушаўка",
          lon: 27.5,
          lat: 53.88,
          distance_km: null,
          matched_by: ["name"],
          detail: null,
          attributes: {},
        },
      ],
    });

    expect(pins).toEqual([
      {
        id: "625144",
        label: "Мінск",
        source: "GeoNames",
        lon: 27.5667,
        lat: 53.9006,
        distanceKm: 4.6,
      },
      {
        id: "629634",
        label: "Мінск Грушаўка",
        source: "GeoNames",
        lon: 27.5,
        lat: 53.88,
        distanceKm: null,
      },
    ]);
  });

  it("skips a candidate missing its id, label, or a placeable point", () => {
    const pins = parsePlaceCandidatesPayload({
      source: "GeoNames",
      candidates: [
        { label: "No id", lon: 27, lat: 53 },
        { id: "1", lon: 27, lat: 53 },
        { id: "2", label: "Text coordinates", lon: "27", lat: "53" },
        { id: "3", label: "Off the map", lon: 400, lat: 53 },
        { id: "4", label: "Kept", lon: 27, lat: 53 },
      ],
    });
    expect(pins.map((pin) => pin.id)).toEqual(["4"]);
  });

  it("does not read a table or a feature collection as candidates", () => {
    expect(
      parsePlaceCandidatesPayload({
        columns: [{ id: "lon" }, { id: "lat" }, { id: "name" }],
        rows: [{ lon: 27, lat: 53, name: "Мінск" }],
      }),
    ).toEqual([]);
    expect(
      parsePlaceCandidatesPayload({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { name: "Мінск" },
            geometry: { type: "Point", coordinates: [27, 53] },
          },
        ],
      }),
    ).toEqual([]);
    expect(parsePlaceCandidatesPayload(null)).toEqual([]);
    expect(parsePlaceCandidatesPayload("a string")).toEqual([]);
  });
});

// --- the hook ---------------------------------------------------------------

describe("failureMessage on a 422", () => {
  const MISMATCH = "This selection does not fit what the saved node asks for.";

  it("keeps a source's credit limit as the server said it", () => {
    const failure = new ApiError(
      422,
      "GeoNames hourly credit limit reached for this account. Try again later.",
      "tool_call_failed",
    );
    expect(failureMessage(failure)).toBe(
      "GeoNames hourly credit limit reached for this account. Try again later.",
    );
    expect(
      isRateLimitError(failureCode(failure), failureMessage(failure)),
    ).toBe(true);
  });

  it("keeps a missing username as the server said it", () => {
    const failure = new ApiError(
      422,
      "Required node secret is not configured",
      "tool_call_failed",
    );
    expect(failureMessage(failure)).toBe(
      "Required node secret is not configured",
    );
    expect(
      isRateLimitError(failureCode(failure), failureMessage(failure)),
    ).toBe(false);
  });

  it.each(["invalid_config_override", "nothing_to_compute"])(
    "keeps the reason behind %s",
    (code) => {
      expect(failureMessage(new ApiError(422, " a reason ", code))).toBe(
        "a reason",
      );
    },
  );

  it.each([
    ["a failed call with no reason", "  ", "tool_call_failed"],
    ["a refused document", "graph g has a cycle", "invalid_document"],
    ["an operator this build lacks", "unknown operator", "unknown_operator"],
    ["a rejection with no code", "port query wants scalar.text", undefined],
  ])("reads %s as a selection that does not fit", (_case, detail, code) => {
    expect(failureMessage(new ApiError(422, detail, code))).toBe(MISMATCH);
  });
});

describe("useLiveNodeTool", () => {
  it("lists the nodes the current selection can run", () => {
    const view = mount(input({ nodes: NODES, selection: windowSelection() }));
    expect(view.current.tools.map((tool) => tool.nodeId)).toEqual(["detect"]);
    expect(view.current.tools[0]?.title).toBe("Detect text");

    view.rerender(input({ nodes: NODES, selection: geoQuery() }));
    expect(view.current.tools.map((tool) => tool.nodeId)).toEqual([
      "lookup",
      "alternate",
    ]);

    view.rerender(input({ nodes: NODES, selection: null }));
    expect(view.current.tools).toEqual([]);
  });

  it("offers nothing until the graph and the catalog are both there", () => {
    const view = mount(input({ projectId: null }));
    expect(view.current.tools).toEqual([]);
    view.rerender(input({ graphId: null }));
    expect(view.current.tools).toEqual([]);
    view.rerender(input({ registry: null }));
    expect(view.current.tools).toEqual([]);
  });

  it("sends the selection inline, calls the node, and publishes the answer", async () => {
    const places = ref("out-1");
    const notes = ref("note", "scalar.text");
    api.callNodeTool.mockResolvedValue(response({ places, notes }));
    const onResult = vi.fn();
    const view = mount(input({ nodes: [lookup], onResult }));
    const tool = toolAt(view, 0);

    expect(view.current.runningTool).toBeNull();
    start(view, tool);
    expect(view.current.runningTool).toBe(tool);
    await flush();

    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(api.callNodeTool.mock.calls[0]?.slice(0, 5)).toEqual([
      "ws-1",
      "pr-1",
      "graph-1",
      "lookup",
      {
        arguments: [
          {
            to_port: "query",
            inline: {
              artifact_type: "scalar.text",
              schema_version: 1,
              payload: { value: "Минск" },
            },
            conversion_path: [],
          },
        ],
        call_path: [],
        config_overrides: {},
      },
    ]);

    expect(view.current.runningTool).toBeNull();
    expect(view.current.lastTool).toBe(tool);
    expect(view.current.error).toBeNull();
    expect(view.current.result).toEqual({
      tool,
      fingerprint: "fp-1",
      outputs: { places, notes },
      primaryRef: places,
    });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith(view.current.result);
  });

  it("writes the record's pin as a geo.point for the node's point input", async () => {
    api.callNodeTool.mockResolvedValue(response({ places: ref("out-1") }));
    const view = mount(
      input({
        nodes: [lookup],
        selection: geoQuery({ lon: 27.5667, lat: 53.9006 }),
      }),
    );

    start(view, toolAt(view, 0));
    await flush();

    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(bodyOf(api.callNodeTool.mock.calls[0])).toEqual({
      arguments: [
        {
          to_port: "query",
          inline: {
            artifact_type: "scalar.text",
            schema_version: 1,
            payload: { value: "Минск" },
          },
          conversion_path: [],
        },
        {
          to_port: "near",
          inline: {
            artifact_type: "geo.point",
            schema_version: 1,
            payload: { lon: 27.5667, lat: 53.9006 },
          },
          conversion_path: [],
        },
      ],
      call_path: [],
      config_overrides: {},
    });
  });

  it("sends the stored TIFF and the drawn regions together", async () => {
    api.callNodeTool.mockResolvedValue(
      response({ recognized: ref("recognized-1", "ocr.tiff_recognized_text") }),
    );
    const view = mount(
      input({ nodes: [recognize], selection: regionsSelection() }),
    );
    const tool = toolAt(view, 0);

    start(view, tool);
    await flush();

    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(bodyOf(api.callNodeTool.mock.calls[0])).toEqual({
      arguments: [
        { to_port: "tiff", value: TIFF_REF, conversion_path: [] },
        {
          to_port: "regions",
          inline: {
            artifact_type: "ocr.tiff_text_regions",
            schema_version: 1,
            payload: REGIONS_PAYLOAD,
          },
          conversion_path: [],
        },
      ],
      call_path: [],
      config_overrides: {},
    });
    expect(view.current.result?.primaryRef).toEqual(
      ref("recognized-1", "ocr.tiff_recognized_text"),
    );
  });

  it("does nothing while the pane cannot start work", async () => {
    const view = mount(input({ canStartRun: false }));
    const tool = toolAt(view, 0);

    start(view, tool);
    await flush();

    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(api.callNodeTool).not.toHaveBeenCalled();
    expect(view.current.runningTool).toBeNull();
    expect(view.current.result).toBeNull();
  });

  it("drops a cancelled call's late answer without calling it a failure", async () => {
    const pending = deferred<CallNodeToolResponse>();
    api.callNodeTool.mockReturnValue(pending.promise);
    const view = mount(input({ nodes: [lookup] }));
    const tool = toolAt(view, 0);

    start(view, tool);
    await flush();
    const signal = signalOf(api.callNodeTool.mock.calls[0]);
    expect(signal.aborted).toBe(false);
    expect(view.current.runningTool).toBe(tool);

    act(() => {
      view.current.cancel();
    });
    expect(signal.aborted).toBe(true);
    expect(view.current.runningTool).toBeNull();
    // Retry still has something to retry: the tool, not an answer.
    expect(view.current.lastTool).toBe(tool);

    pending.resolve(response({ places: ref("too-late") }));
    await flush();

    expect(view.current.result).toBeNull();
    expect(view.current.error).toBeNull();
  });

  it("addresses sibling nodes and direct Graphs with the same inline arguments", async () => {
    const view = mount(input({ nodes: [lookup] }));
    const tool = toolAt(view, 0);
    const signal = new AbortController().signal;
    const context = {
      workspaceId: "ws",
      projectId: "project",
      graphId: "open",
      signal,
    };
    api.callNodeTool.mockResolvedValue(response({ places: ref("node") }));
    api.callGraphTool.mockResolvedValue(response({ places: ref("graph") }));
    await callMatchedTool({
      ...context,
      tool: { ...tool, graphId: "sibling" },
    });
    expect(api.callNodeTool).toHaveBeenCalledWith(
      "ws",
      "project",
      "sibling",
      "lookup",
      expect.anything(),
      signal,
    );
    const result = await callMatchedTool({
      ...context,
      tool: { ...tool, graphId: "direct", nodeId: null, targetKind: "graph" },
    });
    expect(api.callGraphTool).toHaveBeenCalledWith(
      "ws",
      "project",
      "direct",
      { arguments: bodyOf(api.callNodeTool.mock.calls[0]).arguments },
      signal,
    );
    expect(result.primaryRef?.artifact_id).toBe("graph");
    expect(api.createArtifact).not.toHaveBeenCalled();
  });

  it("does not start an already cancelled call", async () => {
    const view = mount(input({ nodes: [lookup] }));
    await expect(
      callMatchedTool({
        workspaceId: "ws",
        projectId: "project",
        graphId: "open",
        signal: AbortSignal.abort(),
        tool: toolAt(view, 0),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });

  it("ends the call a closed pane was waiting on", async () => {
    const pending = deferred<CallNodeToolResponse>();
    api.callNodeTool.mockReturnValue(pending.promise);
    const view = mount(input({ nodes: [lookup] }));

    start(view, toolAt(view, 0));
    await flush();
    const signal = signalOf(api.callNodeTool.mock.calls[0]);

    view.unmount();
    expect(signal.aborted).toBe(true);

    // Nothing is left to publish to, and nothing throws on the way out.
    pending.resolve(response({ places: ref("after-close") }));
    await flush();
  });

  it("keeps only the newest of two overlapping runs", async () => {
    const first = deferred<CallNodeToolResponse>();
    const second = deferred<CallNodeToolResponse>();
    let calls = 0;
    api.callNodeTool.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });

    const view = mount(input({ nodes: [lookup, alternate] }));
    const lookupTool = toolAt(view, 0);
    const alternateTool = toolAt(view, 1);

    start(view, lookupTool);
    await flush();
    expect(api.callNodeTool).toHaveBeenCalledTimes(1);
    expect(view.current.runningTool).toBe(lookupTool);

    start(view, alternateTool);
    await flush();
    expect(api.callNodeTool).toHaveBeenCalledTimes(2);
    expect(view.current.runningTool).toBe(alternateTool);
    expect(signalOf(api.callNodeTool.mock.calls[0]).aborted).toBe(true);

    first.resolve(response({ places: ref("stale") }));
    await flush();
    expect(view.current.result).toBeNull();
    expect(view.current.runningTool).toBe(alternateTool);

    second.resolve(response({ places: ref("fresh") }));
    await flush();
    expect(view.current.result?.primaryRef).toEqual(ref("fresh"));
    expect(view.current.result?.tool).toBe(alternateTool);
    expect(view.current.runningTool).toBeNull();
  });

  it("aborts and clears the preview when the pane moves to another scope", async () => {
    api.callNodeTool.mockResolvedValue(response({ places: ref("page-2") }));
    const view = mount(input({ nodes: [lookup] }));
    const tool = toolAt(view, 0);

    start(view, tool);
    await flush();
    expect(view.current.result?.primaryRef).toEqual(ref("page-2"));

    const pending = deferred<CallNodeToolResponse>();
    api.callNodeTool.mockReturnValue(pending.promise);
    start(view, tool);
    await flush();
    const signal = signalOf(api.callNodeTool.mock.calls[1]);
    expect(view.current.runningTool).toBe(tool);

    view.rerender(input({ nodes: [lookup], scopeKey: "scope-b" }));
    expect(signal.aborted).toBe(true);
    expect(view.current.runningTool).toBeNull();
    expect(view.current.result).toBeNull();
    expect(view.current.error).toBeNull();
    expect(view.current.lastTool).toBeNull();

    pending.resolve(response({ places: ref("page-3") }));
    await flush();
    expect(view.current.result).toBeNull();

    // Returning to the first scope does not resurrect the answer it was owed.
    view.rerender(input({ nodes: [lookup], scopeKey: "scope-a" }));
    expect(view.current.result).toBeNull();
  });

  it("reports a failed call and retries the node it last ran", async () => {
    api.callNodeTool.mockRejectedValueOnce(
      new ApiError(503, "The plugin host is busy"),
    );
    api.callNodeTool.mockResolvedValue(
      response({ places: ref("after-retry") }),
    );
    const view = mount(input({ nodes: [lookup] }));
    const tool = toolAt(view, 0);

    start(view, tool);
    await flush();

    expect(view.current.error).toBe("The plugin host is busy");
    expect(view.current.runningTool).toBeNull();
    expect(view.current.lastTool).toBe(tool);
    expect(view.current.result).toBeNull();

    await act(async () => {
      await view.current.retry();
    });

    expect(api.callNodeTool).toHaveBeenCalledTimes(2);
    expect(view.current.error).toBeNull();
    expect(view.current.result?.primaryRef).toEqual(ref("after-retry"));
  });

  it("names a refused call in the pane's own words", async () => {
    api.callNodeTool.mockRejectedValue(
      new ApiError(422, "port query wants scalar.text"),
    );
    const view = mount(input({ nodes: [lookup] }));

    start(view, toolAt(view, 0));
    await flush();

    expect(view.current.error).toBe(
      "This selection does not fit what the saved node asks for.",
    );
  });

  it("clears a preview on request and keeps the tool that made it", async () => {
    api.callNodeTool.mockResolvedValue(response({ places: ref("shown") }));
    const view = mount(input({ nodes: [lookup] }));

    start(view, toolAt(view, 0));
    await flush();
    expect(view.current.result).not.toBeNull();

    act(() => {
      view.current.dismiss();
    });
    expect(view.current.result).toBeNull();
    expect(view.current.error).toBeNull();
    expect(view.current.lastTool?.nodeId).toBe("lookup");

    await act(async () => {
      await view.current.retry();
    });
    expect(api.callNodeTool).toHaveBeenCalledTimes(2);
    expect(view.current.result?.primaryRef).toEqual(ref("shown"));
  });
});

describe("live tools on an image.virtual_raster pane", () => {
  it("runs a matching node from a virtual raster selection and passes the raster ref cleanly", async () => {
    api.callNodeTool.mockResolvedValue(
      response({ regions: ref("regions-1", "ocr.tiff_text_regions") }),
    );
    const view = mount(
      input({
        nodes: [detectEither],
        selection: {
          kind: "tiff-window",
          tiffRef: VIRTUAL_RASTER_REF,
          window: WINDOW,
        },
      }),
    );
    const tool = toolAt(view, 0);
    expect(tool.operatorId).toBe("ocr.detect_tiff_text");
    expect(tool.binding.artifactArgs).toEqual([
      { toPort: "tiff", ref: VIRTUAL_RASTER_REF },
    ]);

    start(view, tool);
    await flush();

    expect(bodyOf(api.callNodeTool.mock.calls[0])).toEqual({
      arguments: [
        { to_port: "tiff", value: VIRTUAL_RASTER_REF, conversion_path: [] },
      ],
      call_path: [],
      config_overrides: {
        scope: "Selected area",
        page: 2,
        col: 10,
        row: 20,
        width: 100,
        height: 50,
      },
    });
    expect(view.current.result?.primaryRef).toEqual(
      ref("regions-1", "ocr.tiff_text_regions"),
    );
  });

  it("offers nothing when the only matching node accepts file.tiff@1 alone", () => {
    const view = mount(
      input({
        nodes: [detect],
        selection: {
          kind: "tiff-window",
          tiffRef: VIRTUAL_RASTER_REF,
          window: WINDOW,
        },
      }),
    );
    expect(view.current.tools).toEqual([]);
  });

  it("still parses a primary ocr.tiff_text_regions result as regions", async () => {
    api.fetchArtifactJsonPayload.mockResolvedValue(REGIONS_PAYLOAD);
    api.callNodeTool.mockResolvedValue(
      response({ regions: ref("regions-1", "ocr.tiff_text_regions") }),
    );
    const view = mountTiffPane(
      input({ nodes: [detect], selection: windowSelection() }),
    );

    start(view, toolAt(view, 0));
    await flush();

    expect(view.current.result?.primaryRef).toEqual(
      ref("regions-1", "ocr.tiff_text_regions"),
    );
    expect(view.tiffOutput?.kind).toBe("regions");
    if (view.tiffOutput?.kind === "regions") {
      expect(view.tiffOutput.regions).toHaveLength(1);
    }
  });
});

describe("window tool scope", () => {
  const tool = operator(
    "detect",
    nodeSpecFixture({
      operator_id: "ocr.detect_tiff_text",
      operator_version: 2,
      inputs: [artifactInput("window", "image.virtual_raster")],
      outputs: [artifactOutput("regions", "ocr.tiff_text_regions")],
    }),
  );
  const selection = {
    kind: "tiff-window" as const,
    tiffRef: TIFF_REF,
    window: WINDOW,
  };
  it.each(["rectangle", "config"])(
    "aborts and discards a late answer after changing the %s",
    async (change) => {
      const pending = deferred<CallNodeToolResponse>();
      api.callNodeTool.mockReturnValue(pending.promise);
      const onResult = vi.fn();
      const props = input({ nodes: [tool], selection, onResult });
      const view = mount(props);

      start(view, toolAt(view, 0));
      await flush();

      expect(api.callNodeTool.mock.calls[0]?.[4]).toMatchObject({
        arguments: [
          {
            to_port: "window",
            inline: {
              artifact_type: "image.virtual_raster",
              schema_version: 1,
              payload: {
                source: TIFF_REF,
                steps: [],
                masks: [],
                window: WINDOW,
              },
            },
          },
        ],
        config_overrides: {},
      });
      const signal = signalOf(api.callNodeTool.mock.calls[0]);

      view.rerender(
        change === "rectangle"
          ? {
              ...props,
              selection: { ...selection, window: { ...WINDOW, col: 11 } },
            }
          : {
              ...props,
              nodes: [
                {
                  ...tool,
                  data: { ...tool.data, config: { strategy: "Single crop" } },
                },
              ],
            },
      );
      pending.resolve(response({ regions: ref("late") }));
      await flush();

      expect(signal.aborted).toBe(true);
      expect(onResult).not.toHaveBeenCalled();
      expect(view.current.result).toBeNull();
    },
  );
  it.each(["wiring", "provider settings", "bound setting source"])(
    "discards a pending detection after changing the %s",
    async (change) => {
      const service = {
        name: "detector",
        required: true,
        service_contracts: [{ id: "ocr.text_box_detector", version: 1 }],
      } as const;
      const detector = operator("detect", {
        ...tool.data.spec,
        inputs: [
          ...tool.data.spec.inputs,
          servicePortFixture({ ...service, direction: "input" }),
        ],
      });
      const provider = nodeSpecFixture({
        operator_id: "ocr.yolo26",
        outputs: [servicePortFixture({ ...service, direction: "output" })],
      });
      const nodes = [
        detector,
        operator("a", provider),
        operator("b", provider),
        operator("setting", nodeSpecFixture({ operator_id: "scalar.number" })),
      ];
      const edges = [
        {
          id: "engine",
          source: "a",
          sourcePort: "detector",
          target: "detect",
          targetPort: "detector",
        },
        {
          id: "threshold",
          source: "setting",
          sourcePort: "value",
          target: "a",
          targetPort: "config.threshold",
        },
      ];
      const pending = deferred<CallNodeToolResponse>();
      api.callNodeTool.mockReturnValue(pending.promise);
      const onResult = vi.fn();
      const props = input({ nodes, edges, selection, onResult });
      const view = mount(props);
      start(view, toolAt(view, 0));
      await flush();
      const signal = signalOf(api.callNodeTool.mock.calls[0]);

      const changedId = change === "provider settings" ? "a" : "setting";
      view.rerender(
        change === "wiring"
          ? {
              ...props,
              edges: edges.map((edge) =>
                edge.id === "engine" ? { ...edge, source: "b" } : edge,
              ),
            }
          : {
              ...props,
              nodes: nodes.map((node) =>
                node.id === changedId
                  ? { ...node, data: { ...node.data, config: { value: 0.8 } } }
                  : node,
              ),
            },
      );
      pending.resolve(response({ regions: ref("late") }));
      await flush();

      expect(signal.aborted).toBe(true);
      expect(onResult).not.toHaveBeenCalled();
      expect(view.current.result).toBeNull();
    },
  );
  it("guards dispatch and retry on an oversized Single crop", async () => {
    const node = {
      ...tool,
      data: { ...tool.data, config: { strategy: "Single crop" } },
    };
    const view = mount(
      input({
        nodes: [node],
        selection: {
          ...selection,
          window: { ...WINDOW, width: 1001, height: 1000 },
        },
      }),
    );
    const blocked = toolAt(view, 0);

    start(view, blocked);
    await view.current.retry();

    expect(blocked.disabledReason).toContain("1,001,000");
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });
});
