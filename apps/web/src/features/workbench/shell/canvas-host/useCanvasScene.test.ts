// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry } from "@/lib/api";

import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  emptyGraphPresentation,
  type ArtifactViewerEdge,
} from "../../artifacts/artifact-viewer";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
} from "../../authoring/types";
import type { WorkflowNode } from "../../execution/execution-plan";
import { renderHook } from "../../test/renderHook";
import { nodeSpecFixture } from "../../test-fixtures";
import {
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

function renderScene(canRunSavedGraph: boolean) {
  const spec = nodeSpecFixture({ operator_id: "test.step" });
  const node = {
    id: "step",
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(spec),
  };

  return renderHook(useCanvasScene, {
    workspaceId: "workspace",
    projectId: "project",
    openGraphId: "graph",
    registry: {
      nodes: [spec],
      areas: [],
      tasks: [],
      packs: [],
      plugins: [],
      artifact_types: [],
      artifact_conversions: [],
    },
    authoredDocument: {
      name: "Graph",
      nodes: [addNodeCommand(node.id, node.data, node.position).node],
      edges: [],
      origins: [],
      agents: [],
    },
    graphSemantics: null,
    sharedPresentation: emptyGraphPresentation(),
    artifactViewers: {
      nodes: [],
      edges: [],
      bindings: [],
      annotations: [],
      views: [],
    },
    nodes: [node],
    edges: [],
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
    nodeProgress: new Map(),
    canRunSavedGraph,
    running: true,
    runBlockedReason: null,
    nodeInstanceStates: {},
    openGraphRuns: [],
    cancellingRunIds: new Set<string>(),
    cancelGraphRun: vi.fn(),
    localAuthoringEnabled: true,
    updateConfigPatch: vi.fn(),
  });
}

it("keeps the scene when a thumbnail sharpens with only pixel rounding", async () => {
  const { result } = await renderScene(true);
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
  const { result } = await renderScene(true);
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
    const { result } = await renderScene(canRunSavedGraph);

    expect(result.current.cellScene?.surfaceById.step).toMatchObject({
      runDisabled: !canRunSavedGraph,
    });
  },
);
