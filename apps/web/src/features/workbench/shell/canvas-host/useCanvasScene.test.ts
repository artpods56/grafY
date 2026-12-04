import { describe, expect, it } from "vitest";

import type { NodeRegistry } from "@/lib/api";

import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  type ArtifactViewerEdge,
} from "../../artifacts/artifact-viewer";
import type { WorkflowEdge } from "../../authoring/types";
import type { WorkflowNode } from "../../execution/execution-plan";
import {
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
