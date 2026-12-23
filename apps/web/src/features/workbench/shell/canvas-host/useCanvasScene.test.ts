// @vitest-environment jsdom

import { act, createElement } from "react";
import { CellCanvas } from "../../cell-canvas/CellCanvas";
import * as routing from "../../cell-canvas/cell-routing-cache";
import {
  NodeProgressContext,
  useItemsOf,
} from "../../cell-canvas/use-node-progress";
import { NodeProgressStore } from "../../collaboration/node-progress-store";
import type {
  NodeProgressMessage,
  RoomInstanceState,
} from "../../collaboration/protocol";
import { cleanup, render } from "../dialogs/test-render";
import { nodeProgressSource } from "../run/item-progress";
import * as sceneBuilder from "../workbench-cell-canvas";
import { assert, describe, expect, it, vi } from "vitest";

import type { NodeRegistry } from "@/lib/api";
import { artifactThumbnailUrl } from "@/lib/api/artifacts";
import { getPdfInfo } from "@/lib/api/pdf";

import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  artifactViewersFromPresentation,
  emptyGraphPresentation,
  type GraphPresentation,
  type ArtifactViewerEdge,
} from "../../artifacts/artifact-viewer";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
} from "../../authoring/types";
import type { WorkflowNode } from "../../execution/execution-plan";
import { renderHook } from "../../test/renderHook";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import {
  type CanvasSceneInput,
  useCanvasScene,
  artifactViewerCanvasEdges,
  workflowCanvasEdges,
} from "./useCanvasScene";

type ArtifactTypes = NodeRegistry["artifact_types"];
type ArtifactConversions = NodeRegistry["artifact_conversions"];

function workflowEdge(data: Partial<NonNullable<WorkflowEdge["data"]>>) {
  return {
    id: "edge-1",
    source: "a",
    target: "b",
    sourcePort: "out",
    targetPort: "in",
    data,
  } as unknown as WorkflowEdge;
}

describe("workflowCanvasEdges", () => {
  it("fills the defaults an edge without resolved ports draws with", () => {
    const [edge] = workflowCanvasEdges([workflowEdge({})], null, [], []);

    expect(edge?.data).toMatchObject({
      enabled: true,
      collectionMode: "direct",
      conversionTitles: [],
      routeOptions: [],
      allowedCollectionModes: [],
    });
  });

  it("names each conversion by its catalog title, else by its identity", () => {
    const conversions = [
      { key: { id: "pdf.to_text", version: 1 }, title: "PDF to text" },
    ] as unknown as ArtifactConversions;
    const [edge] = workflowCanvasEdges(
      [
        workflowEdge({
          enabled: false,
          collectionMode: "map",
          conversionPath: [
            { id: "pdf.to_text", version: 1 },
            { id: "text.trim", version: 2 },
          ],
        }),
      ],
      null,
      [],
      conversions,
    );

    expect(edge?.data).toMatchObject({
      enabled: false,
      collectionMode: "map",
      conversionTitles: ["PDF to text", "text.trim@2"],
    });
  });

  it("does not duplicate choices when a persisted wire uses markdown_to_text", () => {
    const markdownType = { id: "text.markdown", schema_version: 1 };
    const textType = { id: "scalar.text", schema_version: 1 };
    const types = [
      {
        key: markdownType,
        field_projections: [
          {
            path: ["markdown"],
            target_artifact_type: textType,
            title: "Markdown",
          },
        ],
      },
      { key: textType, field_projections: [] },
    ] as unknown as ArtifactTypes;
    const conversions = [
      {
        key: { id: "builtin.text.markdown_to_text", version: 1 },
        title: "As text",
        source_artifact_type: markdownType,
        target_artifact_type: textType,
      },
    ] as unknown as ArtifactConversions;
    const semantics = {
      nodes: new Map([
        ["a", { artifactTypeBindings: {} }],
        ["b", { artifactTypeBindings: {} }],
      ]),
      edges: new Map([
        [
          "edge-1",
          {
            sourcePort: {
              name: "markdown",
              direction: "output",
              shape: "one",
              artifact_type: markdownType,
            },
            targetPort: {
              name: "config.instructions",
              direction: "input",
              shape: "one",
              artifact_type: textType,
            },
            allowedCollectionModes: ["direct"],
          },
        ],
      ]),
    } as unknown as Parameters<typeof workflowCanvasEdges>[1];

    const [edge] = workflowCanvasEdges(
      [
        workflowEdge({
          conversionPath: [{ id: "builtin.text.markdown_to_text", version: 1 }],
        }),
      ],
      semantics,
      types,
      conversions,
    );

    expect(edge?.data?.routeOptions).toHaveLength(1);
    expect(edge?.data?.routeOptions?.[0]).toMatchObject({
      conversionPath: [{ id: "builtin.text.markdown_to_text", version: 1 }],
    });
    expect(edge?.data?.routeOptions?.[0]?.projection).toBeUndefined();
  });
});

const tableType = { id: "table.rows", schema_version: 1 };

function producer(): WorkflowNode {
  return {
    id: "producer",
    data: {
      spec: {
        outputs: [{ name: "rows", artifact_type: tableType }],
      },
      artifactTypeBindings: {},
    },
  } as unknown as WorkflowNode;
}

function feed(projectionPath?: string[]): ArtifactViewerEdge {
  return {
    id: "feed-1",
    source: "producer",
    target: "card-1",
    data: {
      sourcePortName: "rows",
      ...(projectionPath ? { projection: { path: projectionPath } } : {}),
    },
  } as unknown as ArtifactViewerEdge;
}

const artifactTypes = [
  {
    key: tableType,
    field_projections: [
      { path: ["title"], title: "Title" },
      { path: ["author"], title: "Author" },
    ],
  },
] as unknown as ArtifactTypes;

describe("artifactViewerCanvasEdges", () => {
  it("offers the whole output, then each projected field by title", () => {
    const [edge] = artifactViewerCanvasEdges(
      [feed(["title"])],
      [producer()],
      artifactTypes,
    );

    expect(edge?.type).toBe(ARTIFACT_VIEWER_EDGE_TYPE);
    expect(
      edge?.data?.routeOptions?.map((route) => route.projectionTitle),
    ).toEqual([undefined, "Author", "Title"]);
    expect(edge?.data?.projectionTitle).toBe("Title");
  });

  it("keeps a field the type no longer projects, without a title", () => {
    const [edge] = artifactViewerCanvasEdges(
      [feed(["isbn"])],
      [producer()],
      artifactTypes,
    );

    expect(edge?.data?.routeOptions?.at(-1)).toEqual({
      projection: { path: ["isbn"] },
      conversionPath: [],
      conversionTitles: [],
    });
    expect(edge?.data?.projectionTitle).toBeUndefined();
  });

  it("offers only the whole output when the producer is gone", () => {
    const [edge] = artifactViewerCanvasEdges([feed()], [], artifactTypes);

    expect(edge?.data?.routeOptions).toEqual([
      { conversionPath: [], conversionTitles: [] },
    ]);
    expect(edge?.data?.sourcePortName).toBe("rows");
  });
});

vi.mock("swr", () => ({ default: () => ({ data: undefined }) }));

vi.mock("@/lib/api/pdf", { spy: true });

function sceneInput({
  canRunSavedGraph = true,
  withPdf = false,
} = {}): CanvasSceneInput {
  const spec = nodeSpecFixture({
    operator_id: "test.step",
    inputs: [artifactPortFixture({ name: "in", direction: "input" })],
    outputs: [artifactPortFixture({ name: "out", direction: "output" })],
  });
  const nodes = ["step", "other"].map((id, index) => ({
    id,
    position: { x: index * 500, y: 0 },
    data: createWorkflowNodeData(spec),
  }));
  const sharedPresentation: GraphPresentation = {
    ...emptyGraphPresentation(),
    viewers: ["scan", "document"].map((id, index) => ({
      id,
      position: { x: index * 500, y: 500 },
      artifact_ref: {
        artifact_id: id,
        artifact_type: withPdf && id === "document" ? "file.pdf" : "file.png",
        schema_version: 1,
      },
      mode: "artifact",
    })),
  };

  return {
    workspaceId: "workspace",
    projectId: "project",
    openGraphId: "graph",
    registry: {
      nodes: [spec],
      areas: [],
      tasks: [],
      packs: [],
      plugins: [],
      artifact_types: (["image", "pdf"] as const).map((preview_kind) => ({
        key: {
          id: preview_kind === "image" ? "file.png" : "file.pdf",
          schema_version: 1,
        },
        title: preview_kind,
        authorable: false,
        preview_kind,
        bundle: { format: "inline-json", version: 1 },
        export_formats: [],
        field_projections: [],
        payload_schema: {},
      })),
      artifact_conversions: [],
    },
    authoredDocument: {
      name: "Graph",
      nodes: nodes.map(
        (node) => addNodeCommand(node.id, node.data, node.position).node,
      ),
      edges: [
        {
          id: "wire",
          from_node: "step",
          from_port: "out",
          to_node: "other",
          to_port: "in",
          collection_mode: "direct",
          conversion_path: [],
          enabled: true,
        },
      ],
      origins: [],
      agents: [],
    },
    graphSemantics: null,
    sharedPresentation,
    artifactViewers: artifactViewersFromPresentation(sharedPresentation),
    nodes,
    edges: [
      {
        id: "wire",
        source: "step",
        sourcePort: "out",
        target: "other",
        targetPort: "in",
      },
    ],
    selectedEdgeIdSet: new Set<string>(),
    collapsedAppendices: new Set<string>(),
    configSections: {},
    nodeSecretStatuses: {},
    credentials: [],
    refreshCredentials: vi.fn(),
    selectCredential: vi.fn(),
    verifyCredential: vi.fn(),
    canManageSecrets: false,
    canEditProject: true,
    canStartRun: true,
    canCancelRun: true,
    credentialsSettingsHref: "",
    packsSettingsHref: undefined,
    activeGraph: null,
    callTrail: [],
    canRunSavedGraph,
    running: true,
    runBlockedReason: null,
    nodeInstanceStates: {},
    openGraphRuns: [],
    cancellingRunIds: new Set<string>(),
    cancelGraphRun: vi.fn(),
    localAuthoringEnabled: true,
    updateConfigPatch: vi.fn(),
  };
}

it("keeps the scene when a thumbnail sharpens with only pixel rounding", async () => {
  const { result } = await renderHook(useCanvasScene, sceneInput());
  await act(() =>
    result.current.onCellArtifactImageLoad("scan", { width: 256, height: 171 }),
  );
  const { cellScene, cellImageNaturalSizes } = result.current;

  await act(() =>
    result.current.onCellArtifactImageLoad("scan", {
      width: 1024,
      height: 683,
    }),
  );

  expect(result.current.cellImageNaturalSizes).toBe(cellImageNaturalSizes);
  expect(result.current.cellScene).toBe(cellScene);
});

it("updates the image size when its aspect ratio changes", async () => {
  const { result } = await renderHook(useCanvasScene, sceneInput());
  await act(() =>
    result.current.onCellArtifactImageLoad("scan", { width: 256, height: 171 }),
  );
  const size = { width: 512, height: 512 };

  await act(() => result.current.onCellArtifactImageLoad("scan", size));

  expect(result.current.cellImageNaturalSizes.get("scan")).toEqual(size);
});

it.each([true, false])(
  "uses saved graph eligibility for an idle operator during a Run (%s)",
  async (canRunSavedGraph) => {
    const { result } = await renderHook(
      useCanvasScene,
      sceneInput({ canRunSavedGraph }),
    );

    expect(result.current.cellScene?.surfaceById.step).toMatchObject({
      runDisabled: !canRunSavedGraph,
    });
  },
);

it("resizes only the decoded image and preserves all unchanged surfaces", async () => {
  const input = sceneInput();
  const { result } = await renderHook(useCanvasScene, input);
  const before = result.current.cellScene;
  assert(before);
  const url = artifactThumbnailUrl(input.workspaceId, "scan", 1024);

  await act(() =>
    result.current.onCellArtifactImageLoad(url, { width: 1200, height: 1600 }),
  );

  const after = result.current.cellScene;
  assert(after);
  expect(after.graph.cards.map((card) => card.id)).toEqual([
    "step",
    "other",
    "scan",
    "document",
  ]);
  expect(after.graph.cards[2]).not.toBe(before.graph.cards[2]);
  expect(after.graph.cards[2]).toMatchObject({
    widthCells: 10,
    heightCells: 14,
  });
  for (const index of [0, 1, 3]) {
    expect(after.graph.cards[index]).toBe(before.graph.cards[index]);
  }
  expect(after.surfaceById).toBe(before.surfaceById);
  expect(after.graph.pipes).toHaveLength(1);
  expect(after.graph.pipes).toBe(before.graph.pipes);
});

it("adds PDF pages only to the matching surface without changing the graph", async () => {
  const info = Promise.withResolvers<{ page_count: number }>();
  vi.mocked(getPdfInfo).mockReturnValueOnce(info.promise);
  const { result } = await renderHook(
    useCanvasScene,
    sceneInput({ withPdf: true }),
  );
  const before = result.current.cellScene;
  assert(before);

  await act(async () => info.resolve({ page_count: 3 }));

  const after = result.current.cellScene;
  assert(after);
  expect(after.graph).toBe(before.graph);
  expect(after.surfaceById.document).not.toBe(before.surfaceById.document);
  expect(after.surfaceById.document).toMatchObject({
    stackItems: [{ label: "Page 1" }, { label: "Page 2" }, { label: "Page 3" }],
  });
  for (const id of ["step", "other", "scan"]) {
    expect(after.surfaceById[id]).toBe(before.surfaceById[id]);
  }
});

it("replaces only the working operator and its surface when a Run starts", async () => {
  const input = sceneInput();
  const { result, rerender } = await renderHook(useCanvasScene, input);
  const before = result.current.cellScene;
  assert(before);

  await rerender({
    ...input,
    nodeInstanceStates: {
      step: {
        project_id: "project",
        graph_id: "graph",
        node_id: "step",
        call_path: [],
        map_index: null,
        state: "running",
        fingerprint: "current",
        last_result_fingerprint: null,
        error: null,
      },
    },
  });

  const after = result.current.cellScene;
  assert(after);
  expect(after.graph.cards[0]).not.toBe(before.graph.cards[0]);
  expect(after.graph.cards[0]).toMatchObject({ id: "step", status: "working" });
  expect(after.surfaceById.step).not.toBe(before.surfaceById.step);
  expect(after.surfaceById.step).toMatchObject({ canCancel: false });
  for (const [index, card] of after.graph.cards.entries()) {
    if (card.id === "step") continue;
    expect(card).toBe(before.graph.cards[index]);
    expect(after.surfaceById[card.id]).toBe(before.surfaceById[card.id]);
  }
  expect(after.graph.pipes).toBe(before.graph.pipes);
});

it("reuses the committed scene across equivalent rebuilds and clears it when the registry disappears", async () => {
  const input = sceneInput();
  const { result, rerender } = await renderHook(useCanvasScene, input);
  const before = result.current.cellScene;
  assert(before);

  await rerender({ ...input, configSections: {} });

  expect(result.current.cellScene).toBe(before);

  await rerender({ ...input, registry: undefined });

  expect(result.current.cellScene).toBeNull();

  await rerender(input);

  expect(result.current.cellScene).not.toBe(before);
  expect(result.current.cellScene).toEqual(before);
});

it("updates the running header without rebuilding the scene or computing resting routes", ({
  onTestFinished,
}) => {
  const instance: RoomInstanceState = {
    project_id: "project",
    graph_id: "graph",
    node_id: "step",
    call_path: [],
    map_index: null,
    state: "running",
    fingerprint: "current",
    last_result_fingerprint: null,
    error: null,
  };
  const sharedPresentation = emptyGraphPresentation();
  const input = {
    ...sceneInput(),
    sharedPresentation,
    artifactViewers: artifactViewersFromPresentation(sharedPresentation),
    nodeInstanceStates: { step: instance },
  };
  const frame: NodeProgressMessage = {
    protocol_version: 1,
    type: "node.progress",
    instance,
    fingerprint: instance.fingerprint,
    computation_id: "scan",
    message: "Reading",
    sequence: 1,
    current: 4,
    total: 10,
    invocation_path: [],
  };
  const raf = vi.fn((_flush: () => void) => () => {});
  const store = new NodeProgressStore({ frame: raf, fallback: () => () => {} });
  const source = nodeProgressSource(store, input.nodeInstanceStates);
  const build = vi.spyOn(sceneBuilder, "buildWorkbenchCellScene");
  const routes = vi.spyOn(routing, "computeRestingRoutes");
  const owner =
    vi.fn<
      (
        scene: NonNullable<ReturnType<typeof useCanvasScene>["cellScene"]>,
      ) => void
    >();
  const counts = vi.fn();
  function Items() {
    const itemsOf = useItemsOf();
    counts(itemsOf?.("step"));
    return null;
  }
  function Scene() {
    const { cellScene } = useCanvasScene(input);
    assert(cellScene);
    owner(cellScene);
    return createElement(
      NodeProgressContext.Provider,
      { value: source },
      createElement(CellCanvas, {
        graph: cellScene.graph,
        surfaceById: cellScene.surfaceById,
      }),
      createElement(Items),
    );
  }
  onTestFinished(() => {
    cleanup();
    store.dispose();
    build.mockRestore();
    routes.mockRestore();
  });
  render(createElement(Scene));
  const before = owner.mock.lastCall![0];
  const cards = before.graph.cards;
  const pipes = before.graph.pipes;
  expect(build).toHaveBeenCalled();
  expect(routes).toHaveBeenCalled();
  build.mockClear();
  routes.mockClear();
  counts.mockClear();
  const renders = owner.mock.calls.length;

  store.apply(frame);
  act(() => raf.mock.lastCall![0]());

  expect(
    document.querySelector("[data-card-live-event]")?.textContent,
  ).toContain("4/10");
  expect(counts).not.toHaveBeenCalled();

  store.apply({ ...frame, unit: "items", sequence: 2, current: 5 });
  act(() => raf.mock.lastCall![0]());

  expect(
    document.querySelector("[data-card-live-event]")?.textContent,
  ).toContain("5/10");
  expect(counts).toHaveBeenCalledExactlyOnceWith({ done: 5, total: 10 });
  expect(owner).toHaveBeenCalledTimes(renders);
  expect(build).not.toHaveBeenCalled();
  expect(routes).not.toHaveBeenCalled();
  const after = owner.mock.lastCall![0];
  expect(after).toBe(before);
  expect(after.graph.cards).toBe(cards);
  expect(after.graph.pipes).toBe(pipes);
});
