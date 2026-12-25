// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasOrigin } from "@/lib/api/contract";
import { createWorkflowNodeData } from "../../authoring/types";
import { nodeSpecFixture } from "../../test-fixtures";
import { renderHook } from "../../test/renderHook";
import { runPreflight } from "./run-preflight";
import { useTiffWindowSizes } from "./use-tiff-window-sizes";

const data = createWorkflowNodeData(
  nodeSpecFixture({
    operator_id: "ocr.detect_tiff_text",
    operator_version: 2,
  }),
);
data.config = { strategy: "Single crop" };
const detector = { id: "detect", position: { x: 0, y: 0 }, data };
const type = { artifact_type: "image.virtual_raster", schema_version: 1 };
const windowRef = { ...type, artifact_id: "large" };
const source = {
  artifact_type: "file.tiff",
  schema_version: 1,
  artifact_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

afterEach(() => vi.unstubAllGlobals());

it.each(["single", "mapped"])(
  "blocks a failed %s window read and checks its size on retry",
  async (mode) => {
    const origins: CanvasOrigin[] = [
      {
        role: "constant",
        id: "origin",
        to_node: "detect",
        to_port: "window",
        conversion_path: [],
        collection_mode: mode === "single" ? "direct" : "map",
        value:
          mode === "single"
            ? windowRef
            : {
                ...type,
                ordered: true,
                index_key: "order_index",
                item_refs: [{ ...type, artifact_id: "small" }, windowRef],
              },
      },
    ];
    let failed = false;
    vi.stubGlobal("fetch", async (url: string) => {
      const large = url.includes("/large/");
      if (large && !failed) {
        failed = true;
        return new Response(null, { status: 503 });
      }
      return Response.json({
        source,
        window: {
          page: 0,
          row: 0,
          col: 0,
          width: large ? 1001 : 1000,
          height: 1000,
        },
      });
    });
    const graph = {
      nodes: [detector],
      edges: [],
      origins,
      candidates: ["detect"],
      keys: {},
    };
    const { result } = await renderHook(
      () => useTiffWindowSizes(mode, graph.nodes, graph.edges, origins),
      undefined,
    );

    const first = runPreflight({
      ...graph,
      windowSizes: result.current.windowSizes,
    });

    expect(first.ready).toEqual([]);
    expect(first.blocked[0]?.sentence).toContain(
      "Could not read TIFF dimensions",
    );

    await act(async () => {
      await result.current.retry();
    });
    const retried = runPreflight({
      ...graph,
      windowSizes: result.current.windowSizes,
    });

    expect(retried.ready).toEqual([]);
    expect(retried.blocked[0]?.sentence).toContain("1,001,000");
    if (mode === "mapped")
      expect(retried.blocked[0]?.sentence).toContain("item 2");
  },
);

it("unblocks a materialized whole page after its dimensions can be read", async () => {
  const selector = createWorkflowNodeData(
    nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
  );
  selector.config = { scope: "Whole TIFF page", page: 2 };
  const nodes = [
    detector,
    { id: "area", position: { x: 0, y: 0 }, data: selector },
  ];
  const edges = [
    {
      id: "window",
      source: "area",
      sourcePort: "window",
      target: "detect",
      targetPort: "window",
    },
  ];
  const origins: CanvasOrigin[] = [
    {
      role: "constant",
      id: "scan",
      to_node: "area",
      to_port: "tiff",
      collection_mode: "direct",
      conversion_path: [],
      value: source,
    },
  ];
  const fetchPage = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ width: 800, height: 600 }));
  vi.stubGlobal("fetch", fetchPage);
  const graph = { nodes, edges, origins, candidates: ["detect"], keys: {} };
  const { result } = await renderHook(
    () => useTiffWindowSizes("page", nodes, edges, origins),
    undefined,
  );

  const first = runPreflight({
    ...graph,
    windowSizes: result.current.windowSizes,
  });

  expect(first.ready).toEqual([]);
  expect(first.blocked[0]?.sentence).toContain(
    "Could not read TIFF dimensions",
  );

  await act(async () => {
    await result.current.retry();
  });
  const retried = runPreflight({
    ...graph,
    windowSizes: result.current.windowSizes,
  });

  expect(retried.ready).toEqual(["detect"]);
});

it("leaves an unrun Split to execution without requesting dimensions", async () => {
  const split = createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.split_tiff_windows",
      operator_version: 2,
    }),
  );
  const nodes = [
    detector,
    { id: "split", position: { x: 0, y: 0 }, data: split },
  ];
  const edges = [
    {
      id: "windows",
      source: "split",
      sourcePort: "windows",
      target: "detect",
      targetPort: "window",
    },
  ];
  const fetchWindow = vi.fn();
  vi.stubGlobal("fetch", fetchWindow);
  const { result } = await renderHook(
    () => useTiffWindowSizes("unrun", nodes, edges, []),
    undefined,
  );

  const preflight = runPreflight({
    nodes,
    edges,
    candidates: ["detect"],
    keys: {},
    windowSizes: result.current.windowSizes,
  });

  expect(preflight.ready).toEqual(["detect"]);
  expect(fetchWindow).not.toHaveBeenCalled();
});

it("reads the requested page for a virtual raster without a window", async () => {
  const origins: CanvasOrigin[] = [
    {
      role: "constant",
      id: "scan",
      to_node: "detect",
      to_port: "window",
      collection_mode: "direct",
      conversion_path: [],
      value: windowRef,
    },
  ];
  const fetchPage = vi.fn(async (url: string) =>
    Response.json(
      url.includes("/content")
        ? { source, steps: [] }
        : { width: 1024, height: 1024 },
    ),
  );
  vi.stubGlobal("fetch", fetchPage);

  const { result } = await renderHook(
    () => useTiffWindowSizes("full", [detector], [], origins),
    undefined,
  );
  const preflight = runPreflight({
    nodes: [detector],
    edges: [],
    origins,
    candidates: ["detect"],
    keys: {},
    windowSizes: result.current.windowSizes,
  });

  expect(fetchPage).toHaveBeenCalledTimes(2);
  expect(preflight.blocked[0]?.sentence).toContain("1,048,576");
});

it.each([false, true])(
  "a wired page uses only the virtual descriptor (has window: %s)",
  async (windowed) => {
    const selector = createWorkflowNodeData(
      nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
    );
    selector.config = { scope: "Whole area", page: 0 };
    const nodes = [
      detector,
      { id: "area", position: { x: 0, y: 0 }, data: selector },
    ];
    const windowEdge = {
      id: "window",
      source: "area",
      sourcePort: "window",
      target: "detect",
      targetPort: "window",
    };
    const edges = [
      windowEdge,
      {
        id: "page",
        source: "number",
        sourcePort: "value",
        target: "area",
        targetPort: "config.page",
      },
    ];
    const origins: CanvasOrigin[] = [
      {
        role: "constant",
        id: "scan",
        to_node: "area",
        to_port: "tiff",
        collection_mode: "direct",
        conversion_path: [],
        value: windowRef,
      },
    ];
    const fetchPage = vi.fn(async (url: string) =>
      Response.json(
        url.includes("/content")
          ? {
              source,
              window: windowed
                ? { page: 2, col: 0, row: 0, width: 1200, height: 1200 }
                : null,
            }
          : { width: 4000, height: 4000 },
      ),
    );
    vi.stubGlobal("fetch", fetchPage);

    const { result, rerender } = await renderHook(
      (connections) =>
        useTiffWindowSizes("wired-" + windowed, nodes, connections, origins),
      edges,
    );
    const preflight = runPreflight({
      nodes,
      edges,
      origins,
      candidates: ["detect"],
      keys: {},
      windowSizes: result.current.windowSizes,
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage.mock.calls[0]?.[0]).toContain("/content");
    if (windowed) expect(preflight.blocked[0]?.sentence).toContain("1,440,000");
    else expect(preflight.ready).toEqual(["detect"]);

    await rerender([windowEdge]);
    const explicit = runPreflight({
      nodes,
      edges: [windowEdge],
      origins,
      candidates: ["detect"],
      keys: {},
      windowSizes: result.current.windowSizes,
    });

    expect(explicit.blocked[0]?.sentence).toContain(
      windowed ? "1,440,000" : "16,000,000",
    );
    expect(fetchPage).toHaveBeenCalledTimes(windowed ? 1 : 2);
  },
);
