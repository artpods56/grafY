// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lookupGraph } from "./live-tool-fixtures";
import { ApiError } from "@/lib/api/client";

import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import {
  initialPinnedLiveToolState,
  type PinnedToolRecord,
} from "./pinned-live-tool-reducer";
import type { TablePlaceColumnOverrides } from "./place-candidates-model";
import type { PaneLiveToolGraph } from "./types";
import {
  reducePinnedLiveToolBatch,
  usePinnedLiveTool,
  type UsePinnedLiveToolResult,
} from "./usePinnedLiveTool";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  callNodeTool: vi.fn(),
  callGraphTool: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
  getArtifactTablePage: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  createArtifact: api.createArtifact,
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
  getArtifactTablePage: api.getArtifactTablePage,
}));
vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  callNodeTool: api.callNodeTool,
  callGraphTool: api.callGraphTool,
}));

const lookupStep = {
  id: "lookup",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "gis.geonames.lookup",
      has_http_egress: false,
      title: "GeoNames",
      inputs: [
        artifactPortFixture({
          name: "query",
          direction: "input",
          required: true,
          artifact_type: { id: "scalar.text", schema_version: 1 },
        }),
        artifactPortFixture({
          name: "near",
          direction: "input",
          required: false,
          artifact_type: { id: "geo.point", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "matches",
          direction: "output",
          required: false,
          artifact_type: { id: "geo.place_candidates", schema_version: 1 },
        }),
      ],
    }),
  ),
};

const textOnlyStep = {
  id: "ocr",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.read",
      title: "Read text",
      inputs: [
        artifactPortFixture({
          name: "image",
          direction: "input",
          required: true,
          artifact_type: { id: "file.tiff", schema_version: 1 },
        }),
      ],
    }),
  ),
};

const graph: PaneLiveToolGraph = {
  projectId: "project",
  graphId: "graph",
  nodes: [lookupStep, textOnlyStep],
  edges: [],
  registry: {
    areas: [],
    artifact_conversions: [],
    artifact_types: [],
    nodes: [],
    packs: [],
    plugins: [],
    tasks: [],
  },
  canStartRun: true,
};

function record(key: string, name: string): PinnedToolRecord {
  return {
    key,
    label: name,
    selection: { kind: "geo-query", name, near: { lon: 1, lat: 2 } },
    signature: `${name}|1,2`,
  };
}

const payload = (name: string) => ({
  source: "GeoNames",
  query: name,
  near: null,
  candidates: [
    { id: `${name}-1`, label: `${name} One`, lon: 30, lat: 53 },
    { id: `${name}-2`, label: `${name} Two`, lon: 31, lat: 54 },
  ],
});

function answer(id: string) {
  return {
    fingerprint: `fp-${id}`,
    outputs: {
      matches: {
        artifact_id: id,
        artifact_type: "geo.place_candidates",
        schema_version: 1,
        content_hash: null,
      },
    },
  };
}

function mockApi() {
  api.fetchArtifactJsonPayload.mockImplementation(
    async (_workspace: string, id: string) => payload(id),
  );
}

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) React.act(() => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

interface HarnessProps {
  paused?: boolean;
  autoFollowApproved?: boolean;
  targetGraphId?: string;
  sourceArtifactId?: string;
  queryColumns?: string[];
  outputPort?: string;
  outputColumnOverrides?: TablePlaceColumnOverrides;
  readonly toolNodeId: string | null;
  readonly record: PinnedToolRecord | null;
  readonly openGraph?: PaneLiveToolGraph | null;
}

function mountHook(initial: HarnessProps) {
  const seen: { current: UsePinnedLiveToolResult | null } = { current: null };
  function Harness({
    toolNodeId,
    record: held,
    openGraph,
    ...options
  }: HarnessProps) {
    seen.current = usePinnedLiveTool({
      ...options,
      workspaceId: "ws",
      graph: openGraph === undefined ? graph : openGraph,
      toolNodeId,
      record: held,
    });
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (props: HarnessProps) =>
    React.act(() => root.render(<Harness {...props} />));
  render(initial);
  return {
    result: () => {
      if (!seen.current) throw new Error("the hook never rendered");
      return seen.current;
    },
    render,
  };
}

function flush(): Promise<void> {
  return React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

async function settle(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (ready()) return;
    await flush();
  }
  throw new Error("the pinned tool never settled");
}

describe("reducePinnedLiveToolBatch", () => {
  it("sends no call that the same batch started and cancelled", () => {
    const pinned = initialPinnedLiveToolState({
      toolNodeId: "old",
      toolTitle: "Old",
    });
    const first = record("a", "Alpha");
    const { state, effects } = reducePinnedLiveToolBatch(pinned, [
      { type: "pin_tool", toolNodeId: "lookup", toolTitle: "GeoNames" },
      {
        type: "record_changed",
        recordKey: first.key,
        recordLabel: first.label,
        selection: first.selection,
        selectionSignature: first.signature,
      },
    ]);
    expect(effects).toEqual([
      expect.objectContaining({ kind: "invoke", recordKey: "a" }),
    ]);
    expect(state.phase.kind).toBe("loading");
  });

  it("still cancels a call started by an earlier batch", () => {
    const first = record("a", "Alpha");
    const second = record("b", "Beta");
    const started = reducePinnedLiveToolBatch(
      initialPinnedLiveToolState({ toolNodeId: "lookup", toolTitle: "G" }),
      [
        {
          type: "record_changed",
          recordKey: first.key,
          recordLabel: first.label,
          selection: first.selection,
          selectionSignature: first.signature,
        },
      ],
    );
    const moved = reducePinnedLiveToolBatch(started.state, [
      {
        type: "record_changed",
        recordKey: second.key,
        recordLabel: second.label,
        selection: second.selection,
        selectionSignature: second.signature,
      },
    ]);
    expect(moved.effects.map((effect) => effect.kind)).toEqual([
      "cancel",
      "invoke",
    ]);
  });
});

describe("usePinnedLiveTool", () => {
  it("stays idle with nothing pinned", () => {
    mockApi();
    const hook = mountHook({ toolNodeId: null, record: record("a", "Alpha") });
    expect(hook.result().state.phase.kind).toBe("idle");
    expect(hook.result().statusLine).toBe("");
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });

  it("searches the record in hand and reads the answer as numbered rows", async () => {
    mockApi();
    api.callNodeTool.mockResolvedValue(answer("Alpha"));
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    expect(hook.result().statusLine).toBe("Searching GeoNames for Alpha…");
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(hook.result().rows.map((row) => [row.index, row.label])).toEqual([
      [1, "Alpha One"],
      [2, "Alpha Two"],
    ]);
    expect(hook.result().sourceLabel).toBe("GeoNames");
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(
      api.callNodeTool.mock.calls[0]?.[4].arguments.map(
        (arg: { inline: unknown }) => arg.inline,
      ),
    ).toEqual([
      expect.objectContaining({ payload: { value: "Alpha" } }),
      expect.objectContaining({ payload: { lon: 1, lat: 2 } }),
    ]);
  });

  it("cancels on pause and lets Search run only the current record", async () => {
    mockApi();
    api.callNodeTool
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue(answer("Beta"));
    const first = { toolNodeId: "lookup", record: record("a", "Alpha") };
    const hook = mountHook(first);
    const signal = api.callNodeTool.mock.calls[0]?.[5];
    hook.render({ ...first, paused: true });
    expect(signal.aborted).toBe(true);
    hook.render({ ...first, record: record("b", "Beta"), paused: true });
    expect(api.callNodeTool).toHaveBeenCalledOnce();
    React.act(() => hook.result().searchNow());
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(hook.result().rows[0]?.label).toBe("Beta One");
    expect(api.callNodeTool).toHaveBeenCalledTimes(2);
  });

  it("never follows an HTTP lookup automatically, even inside a sibling Graph", async () => {
    mockApi();
    const registry = {
      ...graph.registry!,
      nodes: [{ ...lookupStep.data.spec, has_http_egress: true }],
    };
    const openGraph = {
      ...graph,
      registry,
      projectGraphs: [lookupGraph("atlas", ["name"])],
    };
    const hook = mountHook({
      toolNodeId: null,
      targetGraphId: "atlas",
      record: record("a", "Alpha"),
      openGraph,
      outputPort: "alternative",
    });
    expect(api.callGraphTool).not.toHaveBeenCalled();
    expect(hook.result().usesPoint).toBe(false);
    api.callGraphTool.mockResolvedValue({
      fingerprint: "fp",
      outputs: {
        ...answer("Wrong").outputs,
        alternative: answer("Alpha").outputs.matches,
      },
    });
    React.act(() => hook.result().retry());
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(api.callGraphTool).toHaveBeenCalledWith(
      "ws",
      "project",
      "atlas",
      expect.anything(),
      expect.any(AbortSignal),
    );
    expect(hook.result().rows[0]?.label).toBe("Alpha One");
  });

  describe("a networked lookup in a saved View", () => {
    const networked = {
      ...lookupStep,
      data: {
        ...lookupStep.data,
        spec: { ...lookupStep.data.spec, has_http_egress: true },
      },
    };
    const openGraph = { ...graph, nodes: [networked, textOnlyStep] };

    it("does not call on open until the person searches or follows", async () => {
      mockApi();
      api.callNodeTool.mockResolvedValue(answer("Alpha"));
      const opened = {
        toolNodeId: "lookup",
        record: record("a", "Alpha"),
        openGraph,
        paused: false,
        autoFollowApproved: false,
      };
      const hook = mountHook(opened);
      hook.render({ ...opened, record: record("b", "Beta") });
      await flush();
      expect(api.callNodeTool).not.toHaveBeenCalled();
      expect(hook.result().manual).toBe(true);
      expect(hook.result().state.phase.kind).toBe("idle");
    });

    it("follows records once approved and stops on Pause", async () => {
      mockApi();
      api.callNodeTool.mockImplementation(
        async (
          _w: string,
          _p: string,
          _g: string,
          _n: string,
          body: {
            arguments: { inline: { payload: { value?: string } } }[];
          },
        ) => answer(body.arguments[0]?.inline.payload.value ?? ""),
      );
      const following = {
        toolNodeId: "lookup",
        record: record("a", "Alpha"),
        openGraph,
        paused: false,
        autoFollowApproved: true,
      };
      const hook = mountHook(following);
      expect(hook.result().manual).toBe(false);
      await settle(() => hook.result().state.phase.kind === "ready");
      hook.render({ ...following, record: record("b", "Beta") });
      await settle(() => hook.result().rows[0]?.label === "Beta One");
      expect(api.callNodeTool).toHaveBeenCalledTimes(2);

      api.callNodeTool.mockImplementation(() => new Promise(() => {}));
      hook.render({ ...following, record: record("c", "Gamma") });
      const signal = api.callNodeTool.mock.calls[2]?.[5] as AbortSignal;
      hook.render({ ...following, record: record("c", "Gamma"), paused: true });
      expect(signal.aborted).toBe(true);
      hook.render({ ...following, record: record("d", "Delta"), paused: true });
      await flush();
      expect(api.callNodeTool).toHaveBeenCalledTimes(3);
      expect(hook.result().manual).toBe(true);
    });

    it("keeps waiting while the lookup has no credential", async () => {
      mockApi();
      const missing = {
        ...openGraph,
        secretStatusesByGraph: {
          graph: { lookup: { username: { state: "unconfigured" as const } } },
        },
        registry: graph.registry,
        nodes: [
          {
            ...networked,
            data: {
              ...networked.data,
              spec: {
                ...networked.data.spec,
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
            },
          },
        ],
      };
      const hook = mountHook({
        toolNodeId: "lookup",
        record: record("a", "Alpha"),
        openGraph: missing,
        autoFollowApproved: true,
      });
      await flush();
      expect(hook.result().credentialStatus).toBe("missing");
      expect(hook.result().manual).toBe(true);
      expect(api.callNodeTool).not.toHaveBeenCalled();
    });
  });

  it("clears the answer when config, credential revision, source or mapping changes", async () => {
    mockApi();
    api.callNodeTool.mockResolvedValue(answer("Alpha"));
    const first = { toolNodeId: "lookup", record: record("a", "Alpha") };
    const hook = mountHook(first);
    await settle(() => hook.result().state.phase.kind === "ready");
    const configured = {
      ...graph,
      nodes: [
        { ...lookupStep, data: { ...lookupStep.data, config: { radius: 55 } } },
      ],
    };
    const rotated = { ...configured, secretStatusesRevision: "changed" };
    for (const props of [
      { openGraph: configured },
      { openGraph: rotated },
      { openGraph: rotated, sourceArtifactId: "new" },
      { openGraph: rotated, sourceArtifactId: "new", queryColumns: ["alt"] },
    ]) {
      hook.render({ ...first, ...props });
      expect(hook.result().rows).toEqual([]);
      expect(hook.result().state.phase.kind).toBe("loading");
      await settle(() => hook.result().state.phase.kind === "ready");
    }
    expect(api.callNodeTool).toHaveBeenCalledTimes(5);
  });

  it("does not search again for a re-rendered record", async () => {
    mockApi();
    api.callNodeTool.mockResolvedValue(answer("Alpha"));
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => hook.result().state.phase.kind === "ready");
    hook.render({ toolNodeId: "lookup", record: record("a", "Alpha") });
    await flush();
    expect(api.callNodeTool).toHaveBeenCalledOnce();
  });

  it("aborts the call for a record the review left and drops its answer", async () => {
    mockApi();
    const signals: AbortSignal[] = [];
    const answers: ((value: unknown) => void)[] = [];
    api.callNodeTool.mockImplementation(
      (...args: unknown[]) =>
        new Promise((resolve) => {
          signals.push(args[5] as AbortSignal);
          answers.push(resolve);
        }),
    );
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => signals.length === 1);
    hook.render({ toolNodeId: "lookup", record: record("b", "Beta") });
    await settle(() => signals.length === 2);
    expect(signals[0]?.aborted).toBe(true);
    expect(hook.result().statusLine).toBe("Searching GeoNames for Beta…");

    await React.act(async () => {
      answers[0]?.(answer("Alpha"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(hook.result().state.phase.kind).toBe("loading");

    await React.act(async () => {
      answers[1]?.(answer("Beta"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(hook.result().rows[0]?.label).toBe("Beta One");
  });

  it("reads an HTTP 429 as the source's limit", async () => {
    mockApi();
    api.callNodeTool.mockRejectedValue(new ApiError(429, "Too many"));
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => hook.result().state.phase.kind === "error");
    const phase = hook.result().state.phase;
    expect(phase.kind === "error" && phase.reason).toBe("rate_limit");
    expect(hook.result().statusLine).toBe(
      "GeoNames limit reached while searching for Alpha",
    );
  });

  it("retries a failure on request", async () => {
    mockApi();
    api.callNodeTool.mockRejectedValueOnce(new ApiError(500, "Broken"));
    api.callNodeTool.mockResolvedValueOnce(answer("Alpha"));
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => hook.result().state.phase.kind === "error");
    const phase = hook.result().state.phase;
    expect(phase.kind === "error" && phase.reason).toBe("failed");
    React.act(() => hook.result().retry());
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(api.callNodeTool).toHaveBeenCalledTimes(2);
  });

  it("fails cleanly when the pinned node cannot run on the record", async () => {
    mockApi();
    const hook = mountHook({ toolNodeId: "ocr", record: record("a", "Alpha") });
    await settle(() => hook.result().state.phase.kind === "error");
    const phase = hook.result().state.phase;
    expect(phase.kind === "error" && phase.message).toBe(
      "This tool cannot run on this record.",
    );
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });

  it("answers an empty result as no matches", async () => {
    mockApi();
    api.fetchArtifactJsonPayload.mockResolvedValue({
      source: "GeoNames",
      query: "Alpha",
      candidates: [],
    });
    api.callNodeTool.mockResolvedValue(answer("Alpha"));
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => hook.result().state.phase.kind === "empty");
    expect(hook.result().statusLine).toBe("No matches in GeoNames for Alpha");
  });

  it("tracks the hovered candidate", () => {
    mockApi();
    api.callNodeTool.mockReturnValue(new Promise(() => undefined));
    const hook = mountHook({ toolNodeId: "lookup", record: null });
    React.act(() => hook.result().hoverCandidate("x"));
    expect(hook.result().state.hoveredCandidateId).toBe("x");
    React.act(() => hook.result().hoverCandidate(null));
    expect(hook.result().state.hoveredCandidateId).toBeNull();
  });
});

describe("usePinnedLiveTool on a table answer", () => {
  const cell = (display: unknown) => ({ display, truncated: false });
  const tablePage = {
    columns: ["id", "label", "lon", "lat", "lon_wig", "lat_wig"].map((id) => ({
      id,
      title: id,
      value_type: "text",
    })),
    rows: [
      ["1", "Bircza", null, null, 22.4, 49.6],
      ["2", "Bóbrka", 24.2, 49.7, null, null],
    ].map(([id, label, lon, lat, lonWig, latWig]) => ({
      id: cell(id),
      label: cell(label),
      lon: cell(lon),
      lat: cell(lat),
      lon_wig: cell(lonWig),
      lat_wig: cell(latWig),
    })),
  };

  function answerWithTable() {
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-table",
      outputs: {
        matches: {
          artifact_id: "table-1",
          artifact_type: "table.data",
          schema_version: 1,
          content_hash: null,
        },
      },
    });
    api.getArtifactTablePage.mockResolvedValue(tablePage);
  }

  it("reads one table page and exposes its columns", async () => {
    answerWithTable();
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(api.getArtifactTablePage).toHaveBeenCalledExactlyOnceWith(
      "ws",
      "table-1",
      0,
      100,
      [],
      512,
      expect.any(AbortSignal),
    );
    expect(api.fetchArtifactJsonPayload).not.toHaveBeenCalled();
    expect(hook.result().rows).toMatchObject([
      { label: "Bircza", pinIndex: null, lon: null, source: "GeoNames" },
      { label: "Bóbrka", pinIndex: 1, lon: 24.2, lat: 49.7 },
    ]);
    expect(hook.result().sourceLabel).toBe("GeoNames");
    expect(hook.result().columns?.map((column) => column.id)).toEqual(
      tablePage.columns.map((column) => column.id),
    );
    expect(hook.result().detectedColumns).toMatchObject({
      lonColumn: "lon",
      latColumn: "lat",
    });
  });

  it("reads the columns the overrides name as soon as they change", async () => {
    answerWithTable();
    const held = record("a", "Alpha");
    const hook = mountHook({ toolNodeId: "lookup", record: held });
    await settle(() => hook.result().state.phase.kind === "ready");
    hook.render({
      toolNodeId: "lookup",
      record: held,
      outputColumnOverrides: {
        lonColumn: "lon_wig",
        latColumn: "lat_wig",
      },
    });
    await settle(() => hook.result().detectedColumns?.lonColumn === "lon_wig");
    expect(hook.result().rows.map((row) => row.pinIndex)).toEqual([1, null]);
  });

  it("re-reads the page in memory, with no call, when the roles change", async () => {
    answerWithTable();
    const held = record("a", "Alpha");
    const hook = mountHook({ toolNodeId: "lookup", record: held });
    await settle(() => hook.result().state.phase.kind === "ready");
    hook.render({
      toolNodeId: "lookup",
      record: held,
      outputColumnOverrides: { lonColumn: "lon_wig", latColumn: "lat_wig" },
    });
    // Same render: no wait, no second call, no second page.
    expect(hook.result().detectedColumns?.lonColumn).toBe("lon_wig");
    expect(hook.result().state.phase.kind).toBe("ready");
    expect(api.callNodeTool).toHaveBeenCalledOnce();
    expect(api.getArtifactTablePage).toHaveBeenCalledOnce();
  });

  it("re-reads a paused pane's answer without clearing it", async () => {
    answerWithTable();
    const held = record("a", "Alpha");
    const hook = mountHook({ toolNodeId: "lookup", record: held });
    await settle(() => hook.result().state.phase.kind === "ready");
    hook.render({ toolNodeId: "lookup", record: held, paused: true });
    expect(hook.result().state.phase.kind).toBe("ready");
    expect(hook.result().rows.map((row) => row.label)).toEqual([
      "Bircza",
      "Bóbrka",
    ]);
    hook.render({
      toolNodeId: "lookup",
      record: held,
      paused: true,
      outputColumnOverrides: { labelColumn: "id" },
    });
    expect(hook.result().state.phase.kind).toBe("ready");
    expect(hook.result().rows.map((row) => row.label)).toEqual(["1", "2"]);
    expect(hook.result().detectedColumns?.labelColumn).toBe("id");
    hook.render({ toolNodeId: "lookup", record: held, paused: true });
    expect(hook.result().rows.map((row) => row.label)).toEqual([
      "Bircza",
      "Bóbrka",
    ]);
    await flush();
    expect(api.callNodeTool).toHaveBeenCalledOnce();
    expect(api.getArtifactTablePage).toHaveBeenCalledOnce();
  });

  it("keeps reading a stored candidates answer as JSON", async () => {
    mockApi();
    api.callNodeTool.mockResolvedValue(answer("Alpha"));
    const hook = mountHook({
      toolNodeId: "lookup",
      record: record("a", "Alpha"),
    });
    await settle(() => hook.result().state.phase.kind === "ready");
    expect(api.getArtifactTablePage).not.toHaveBeenCalled();
    expect(hook.result().rows).toHaveLength(2);
    expect(hook.result().columns).toBeUndefined();
    expect(hook.result().detectedColumns).toBeUndefined();
  });
});
