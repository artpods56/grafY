import { assert, describe, expect, it } from "vitest";

import {
  artifactInlineContentUrl,
  artifactThumbnailUrl,
} from "@/lib/api/artifacts";
import {
  type ArtifactTypeSpec,
  type NodeRegistry,
  type NodeSpec,
  type PlacedLibraryItem,
  type Port,
} from "@/lib/api";
import { imagePath, imageThumbnailUrl } from "@/lib/api/images";
import { ARTIFACT_CARD_OUTPUT_HANDLE } from "../artifacts/artifact-connections";
import { cardArtifactRefs } from "../artifacts/artifact-card";
import {
  ARTIFACT_ORIGIN_EDGE_TYPE,
  type ArtifactOriginEdge,
} from "../artifacts/artifact-origin-edge";
import type { ArtifactCardValue } from "../artifacts/artifact-card";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  ARTIFACT_VIEWER_NODE_TYPE,
  artifactViewersFromPresentation,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
  type GraphPresentation,
} from "../artifacts/artifact-viewer";
import { hydrateAuthoredGraphDocument } from "../authoring/saved-graph";
import type {
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeConfig,
} from "../authoring/types";
import type {
  AuthoredGraphDocument,
  AuthoredGraphNode,
} from "../authoring/graph-document";
import {
  instanceKeyText,
  type PresenceParticipant,
  type RoomInstanceState,
} from "../collaboration/protocol";
import {
  buildAppendixSpec,
  buildWorkbenchCellScene,
  cellConnectionToWorkbenchConnection,
  cellRemotePeersFromParticipants,
  classifyViewerEdgeRemoval,
  resolveCellPortEndpoint,
  partitionCellMoves,
  partitionCellRemovals,
  partitionCellSelection,
  viewerRemoveActionFor,
} from "./workbench-cell-canvas";
import {
  buildCleanupUndoPlan,
  planWorkbenchCanvasCleanup,
} from "./workbench-cell-canvas-cleanup";

const type = { id: "scalar.text", schema_version: 2 };
const output: Port = {
  name: "result",
  kind: "artifact",
  direction: "output",
  artifact_type: type,
  accepted_shapes: ["one"],
  shape: "one",
  required: true,
  variadic: false,
  instance_plugs: false,
};
const input: Port = {
  ...output,
  name: "items",
  direction: "input",
  artifact_type: null,
  artifact_type_variable: "T",
  instance_plugs: true,
};
const spec: NodeSpec = {
  pack_slugs: [],
  task_slugs: [],
  role: "operator",
  operator_id: "test.text",
  operator_version: 1,
  title: "Text",
  description: "",
  plugin_slug: "test",
  origin: "builtin",
  runnable: true,
  catalog_visible: true,
  input_schema: {},
  output_schema: {},
  config_schema: {},
  inputs: [input],
  outputs: [output],
};
const pictureType = (
  id: string,
  previewKind: ArtifactTypeSpec["preview_kind"],
): ArtifactTypeSpec => ({
  key: { id, schema_version: 1 },
  title: `${id}@1`,
  authorable: false,
  preview_kind: previewKind,
  bundle: { format: "inline-json", version: 1 },
  export_formats: [],
  field_projections: [],
  payload_schema: {},
});

const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  nodes: [spec],
  artifact_types: [
    pictureType("file.png", "image"),
    pictureType("file.jpeg", "image"),
    pictureType("file.tiff", "tiff"),
    pictureType("image.virtual_raster", "tiff"),
    pictureType("ocr.tiff_recognized_text", "tiff-text"),
    pictureType("ocr.tiff_text_regions", "tiff-text"),
  ],
  artifact_conversions: [],
  plugins: [],
};
const source: AuthoredGraphNode = {
  id: "source",
  kind: "builtin",
  operator_id: spec.operator_id,
  operator_version: spec.operator_version,
  position: { x: 0, y: 0 },
  layout: null,
  config: {},
  input_plugs: [],
  artifact_type_bindings: [],
};
const artifact = {
  artifact_id: "a",
  artifact_type: type.id,
  schema_version: 2,
};
const graph: AuthoredGraphDocument = {
  name: "Test",
  nodes: [
    source,
    {
      ...source,
      id: "target",
      position: { x: 500, y: 0 },
      input_plugs: [{ port: "items", id: "plug-a" }],
      artifact_type_bindings: [{ variable: "T", artifact_type: type }],
    },
  ],
  edges: [
    {
      id: "edge",
      from_node: "source",
      from_port: "result",
      to_node: "target",
      to_port: "items",
      to_plug: "plug-a",
      collection_mode: "direct",
      enabled: true,
      conversion_path: [],
    },
  ],
  agents: [
    {
      id: "agent",
      name: "Agent",
      instructions: "",
      model: {
        kind: "custom",
        model: "test",
        endpoint: "https://example.test",
      },
      width: 400,
      height: 100,
      position: { x: 0, y: 100 },
      context: [],
      tools: [],
    },
  ],
  origins: [],
};
const presentation: GraphPresentation = {
  views: [],
  viewers: [
    {
      id: "card",
      position: { x: 0, y: 300 },
      artifact_ref: artifact,
      mode: "artifact",
    },
  ],
  links: [
    {
      id: "link",
      source_node_id: "source",
      source_port_name: "result",
      target_viewer_id: "card",
    },
  ],
  annotations: [
    {
      id: "note",
      kind: "text",
      position: { x: 0, y: 500 },
      layout: { width: 150, height: 100 },
      text: "Note",
      title: "",
      color: "#475569",
    },
  ],
  bindings: [],
};
const viewers = artifactViewersFromPresentation(presentation);
const { nodes } = hydrateAuthoredGraphDocument(graph, registry);
const [sourceNode, targetNode] = nodes;
assert(sourceNode && targetNode);
const candidate = {
  sourceCardId: "source",
  sourcePortId: "result",
  targetCardId: "target",
  targetPortId: "items::plug-a",
};

describe("buildWorkbenchCellScene", () => {
  const artifactResult = { ...artifact, content_hash: null };
  const run = {
    node_id: "source",
    status: "succeeded",
    error: null,
    outputs: [
      {
        port: "result",
        kind: "single",
        artifacts: [artifactResult],
        value: artifact,
      },
    ],
    result_fingerprint: "result",
    created_at: null,
  } satisfies NonNullable<typeof sourceNode.data.run>;
  const instance = {
    project_id: "project",
    graph_id: "graph",
    call_path: [],
    node_id: "source",
    map_index: null,
    state: "fresh",
    fingerprint: "instance",
    last_result_fingerprint: "result",
    error: null,
  } satisfies RoomInstanceState;
  it.each([
    ["stale", "source"],
    ["queued", null],
    ["running", null],
  ] as const)(
    "shows Updating area while a save or run is in progress (%s)",
    (state, updatingNodeId) => {
      const node = {
        ...sourceNode,
        data: {
          ...sourceNode.data,
          spec: { ...spec, operator_id: "image.select_tiff_window" },
          run,
        },
      };

      const result = buildWorkbenchCellScene({
        collapsedAppendices: new Set(),
        document: graph,
        registry,
        presentation,
        nodes: [node],
        nodeInstanceStates: { source: { ...instance, state } },
        canRun: true,
        updatingNodeId,
      });

      expect(result.surfaceById.source).toMatchObject({
        statusLabel: "Updating area",
      });
    },
  );

  it.each([
    ["called instance without a result", ["caller"], null],
    ["called instance with a different root result", ["caller"], run],
    ["root instance before results load", [], null],
  ] as const)(
    "keeps a fresh Select area up to date for a %s",
    (_, call_path, displayedRun) => {
      const node = {
        ...sourceNode,
        data: {
          ...sourceNode.data,
          spec: { ...spec, operator_id: "image.select_tiff_window" },
          run: displayedRun,
        },
      };

      const result = buildWorkbenchCellScene({
        collapsedAppendices: new Set(),
        document: graph,
        registry,
        presentation,
        nodes: [node],
        nodeInstanceStates: {
          source: { ...instance, call_path, last_result_fingerprint: "next" },
        },
        canRun: true,
      });

      expect(result.graph.cards.find(({ id }) => id === node.id)?.status).toBe(
        "done",
      );
      expect(result.surfaceById.source).toMatchObject({
        statusLabel: "Up to date",
      });
    },
  );

  it.each([
    ["previous", "working", "Updating area"],
    ["result", "done", "Up to date"],
  ] as const)(
    "checks the retained area fingerprint (%s) before showing a fresh result",
    (fingerprint, status, statusLabel) => {
      const node = {
        ...sourceNode,
        data: {
          ...sourceNode.data,
          spec: { ...spec, operator_id: "image.select_tiff_window" },
          run: null,
        },
      };

      const result = buildWorkbenchCellScene({
        collapsedAppendices: new Set(),
        document: graph,
        registry,
        presentation,
        nodes: [node],
        nodeInstanceStates: { source: instance },
        resultByNodeId: { source: { ...run, result_fingerprint: fingerprint } },
        canRun: true,
      });

      expect(result.graph.cards.find(({ id }) => id === node.id)?.status).toBe(
        status,
      );
      expect(result.surfaceById.source).toMatchObject({ statusLabel });
    },
  );

  it("uses a retained area picture only on its output and downstream step preview", () => {
    const raster = {
      artifact_id: "crop",
      artifact_type: "image.virtual_raster",
      schema_version: 1,
    };
    const selector = {
      ...spec,
      operator_id: "image.select_tiff_window",
      inputs: [{ ...output, name: "tiff", direction: "input" as const }],
      outputs: [
        {
          ...output,
          name: "window",
          title: "Selected area",
          artifact_type: { id: raster.artifact_type, schema_version: 1 },
        },
      ],
    };
    const document = {
      ...graph,
      nodes: graph.nodes.map((n) => ({
        ...n,
        operator_id: selector.operator_id,
        input_plugs: [],
      })),
      edges: graph.edges.map((e) => ({
        ...e,
        from_port: "window",
        to_port: "tiff",
        to_plug: null,
      })),
    };
    const catalog = { ...registry, nodes: [selector] };
    const hydrated = hydrateAuthoredGraphDocument(document, catalog);
    const layout = {
      ...presentation,
      links: presentation.links.map((l) => ({
        ...l,
        source_port_name: "window",
      })),
    };
    const cards = artifactViewersFromPresentation(layout);
    const retained = {
      ...run,
      outputs: [{ ...run.outputs[0]!, port: "window", value: raster }],
    };

    const result = buildWorkbenchCellScene({
      collapsedAppendices: new Set(),
      document,
      workspaceId: "ws",
      registry: catalog,
      presentation: layout,
      nodes: hydrated.nodes,
      artifactViewerNodes: cards.nodes,
      artifactViewerEdges: cards.edges,
      nodeInstanceStates: { source: { ...instance, state: "stale" } },
      canRun: true,
      resultByNodeId: { source: retained },
    });

    expect(result.surfaceById.card).toMatchObject({
      outOfDate: true,
      artifact: raster,
      filename: "Selected area",
    });
    expect(result.surfaceById.target).toMatchObject({
      areaPreview: {
        input: {
          kind: "scan",
          ref: raster,
          outOfDate: { producerId: "source" },
        },
      },
    });
    expect(result.surfaceById.source).toMatchObject({
      statusLabel: "Out of date",
    });
  });
  it.each([
    ["image.select_tiff_window", "Updating area"],
    ["test.text", "Up to date"],
  ])("handles lagging results on %s", (operator_id, label) => {
    const node = {
      ...sourceNode,
      data: { ...sourceNode.data, spec: { ...spec, operator_id }, run },
    };

    const result = buildWorkbenchCellScene({
      collapsedAppendices: new Set(),
      document: graph,
      registry,
      presentation,
      nodes: [node],
      nodeInstanceStates: {
        source: { ...instance, last_result_fingerprint: "next" },
      },
      canRun: true,
    });

    expect(result.surfaceById.source).toMatchObject({ statusLabel: label });
  });
  const scene = (
    state: RoomInstanceState["state"],
    canRun = true,
    runDisabledReason?: string,
  ) =>
    buildWorkbenchCellScene({
      document: graph,
      registry,
      presentation,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, targetNode],
      nodeInstanceStates: {
        source: {
          ...instance,
          state,
          error: state === "failed" ? "Broken" : null,
        },
      },
      collapsedAppendices: new Set(["source"]),
      canRun,
      runDisabledReason,
    });
  it.each([
    ["queued", "working", "Waiting"],
    ["running", "working", "Working"],
    ["fresh", "done", "Up to date"],
    ["stale", "idle", "Out of date"],
    ["failed", "error", "Failed"],
  ] as const)(
    "maps %s room state to the card",
    (state, status, statusLabel) => {
      const { graph, surfaceById } = scene(state);
      expect(graph.cards.find(({ id }) => id === "source")).toMatchObject({
        status,
      });
      expect(surfaceById.source).toMatchObject({
        statusLabel,
        runDisabled: false,
      });
    },
  );
  it("reads a never-run stale step as Not run yet", () => {
    const fresh = buildWorkbenchCellScene({
      document: graph,
      registry,
      presentation,
      nodes: [sourceNode, targetNode],
      nodeInstanceStates: {
        source: { ...instance, state: "stale", last_result_fingerprint: null },
      },
      collapsedAppendices: new Set(),
      canRun: true,
    });
    expect(fresh.surfaceById.source).toMatchObject({
      statusLabel: "Not run yet",
    });
  });
  it("explains a blocked run on the operator surface only while running is unavailable", () => {
    const reason = "Save the graph before running it.";
    expect(scene("fresh", false, reason).surfaceById.source).toMatchObject({
      runDisabled: true,
      runDisabledReason: reason,
    });
    expect(scene("fresh", true, reason).surfaceById.source).not.toHaveProperty(
      "runDisabledReason",
    );
  });

  it("builds output and error appendices with the saved collapse state", () => {
    expect(scene("fresh", false).surfaceById.source).toMatchObject({
      runDisabled: true,
      appendix: {
        kind: "output",
        title: "Outputs",
        collapsed: true,
        itemCount: 1,
        summaryText: "1 item",
        heightCells: 3,
        outputs: [
          {
            port: "result",
            label: "result",
            count: 1,
            kind: "single",
            typeLabel: "scalar.text@2",
            typeKey: "scalar.text@2",
            toneColor: "light-dark(#b46735, #e88a50)",
            artifactIds: ["a"],
          },
        ],
      },
    });
    expect(scene("failed").surfaceById.source).toMatchObject({
      appendix: {
        kind: "error",
        title: "Run failed",
        collapsed: true,
        summaryText: expect.stringMatching(/: Broken$/),
        errorText: expect.stringMatching(/: Broken$/),
        kindBadge: "Error",
        heightCells: 4,
      },
    });
  });

  it("resolves human port labels, catalog artifact type labels, port tones, and bounded cell heights", () => {
    const ocrSpec: NodeSpec = {
      ...spec,
      operator_id: "ocr.document",
      title: "Document OCR",
      inputs: [],
      outputs: [
        {
          ...output,
          name: "markdown",
          title: "Transcription",
          artifact_type: { id: "text.markdown", schema_version: 1 },
          shape: "one",
        },
        {
          ...output,
          name: "blocks",
          title: "Text blocks",
          artifact_type: { id: "ocr.document_result", schema_version: 1 },
          shape: "many",
        },
        {
          ...output,
          name: "regions",
          title: "Boxes on the page",
          artifact_type: { id: "ocr.tiff_text_regions", schema_version: 2 },
          shape: "many",
        },
      ],
    };
    const ocrRegistry: NodeRegistry = {
      ...registry,
      nodes: [ocrSpec],
      artifact_types: [
        {
          key: { id: "text.markdown", schema_version: 1 },
          title: "Markdown",
          preview_kind: "markdown",
          bundle: { format: "inline-json", version: 1 },
          field_projections: [],
          payload_schema: {},
        },
        {
          key: { id: "ocr.document_result", schema_version: 1 },
          title: "Document OCR blocks",
          preview_kind: "text",
          bundle: { format: "inline-json", version: 1 },
          field_projections: [],
          payload_schema: {},
        },
        {
          key: { id: "ocr.tiff_text_regions", schema_version: 2 },
          title: "Page regions",
          preview_kind: "tiff-text",
          bundle: { format: "inline-json", version: 1 },
          field_projections: [],
          payload_schema: {},
        },
      ],
    };
    const ocrNode: WorkflowNode = {
      ...sourceNode,
      id: "ocr",
      data: {
        ...sourceNode.data,
        spec: ocrSpec,
        run: {
          node_id: "ocr",
          status: "succeeded",
          error: null,
          // Intentionally scrambled order relative to spec.outputs
          outputs: [
            {
              port: "regions",
              kind: "sequence",
              artifacts: [
                {
                  artifact_id: "r1",
                  artifact_type: "ocr.tiff_text_regions",
                  schema_version: 2,
                  content_hash: null,
                },
                {
                  artifact_id: "r2",
                  artifact_type: "ocr.tiff_text_regions",
                  schema_version: 2,
                  content_hash: null,
                },
              ],
              value: {
                artifact_type: "ocr.tiff_text_regions",
                schema_version: 2,
                index_key: "index",
                ordered: true,
                item_refs: [],
              },
            },
            {
              port: "blocks",
              kind: "sequence",
              artifacts: [
                {
                  artifact_id: "b1",
                  artifact_type: "ocr.document_result",
                  schema_version: 1,
                  content_hash: null,
                },
                {
                  artifact_id: "b2",
                  artifact_type: "ocr.document_result",
                  schema_version: 1,
                  content_hash: null,
                },
                {
                  artifact_id: "b3",
                  artifact_type: "ocr.document_result",
                  schema_version: 1,
                  content_hash: null,
                },
              ],
              value: {
                artifact_type: "ocr.document_result",
                schema_version: 1,
                index_key: "index",
                ordered: true,
                item_refs: [],
              },
            },
            {
              port: "markdown",
              kind: "single",
              artifacts: [
                {
                  artifact_id: "m1",
                  artifact_type: "text.markdown",
                  schema_version: 1,
                  content_hash: null,
                },
              ],
              value: {
                artifact_id: "m1",
                artifact_type: "text.markdown",
                schema_version: 1,
              },
            },
          ],
          result_fingerprint: "ocr-res",
          created_at: "2026-11-24T01:55:00.000Z",
        },
      },
    };
    const appendix = buildAppendixSpec({
      node: ocrNode,
      status: "done",
      registry: ocrRegistry,
      nowMs: Date.parse("2026-11-24T02:00:00.000Z"),
    });
    expect(appendix).toEqual({
      kind: "output",
      title: "Outputs",
      kindBadge: "Output",
      summaryText: "3 outputs · 6 items",
      previewLines: [
        "Transcription: 1 item",
        "Text blocks: 3 items",
        "Boxes on the page: 2 items",
      ],
      itemCount: 6,
      completedAtLabel: "5m ago",
      heightCells: 5,
      outputs: [
        {
          port: "markdown",
          label: "Transcription",
          count: 1,
          kind: "single",
          typeLabel: "Markdown",
          typeKey: "text.markdown@1",
          toneColor: "light-dark(#b46735, #e88a50)",
          artifactIds: ["m1"],
        },
        {
          port: "blocks",
          label: "Text blocks",
          count: 3,
          kind: "sequence",
          typeLabel: "Document OCR blocks",
          typeKey: "ocr.document_result@1",
          toneColor: "light-dark(#7b63c9, #9a7cf2)",
          artifactIds: ["b1", "b2", "b3"],
        },
        {
          port: "regions",
          label: "Boxes on the page",
          count: 2,
          kind: "sequence",
          typeLabel: "Page regions · v2",
          typeKey: "ocr.tiff_text_regions@2",
          toneColor: "light-dark(#7b63c9, #9a7cf2)",
          artifactIds: ["r1", "r2"],
        },
      ],
    });

    const withContent = buildAppendixSpec({
      node: ocrNode,
      status: "done",
      registry: ocrRegistry,
      workspaceId: "ws",
    });
    expect(withContent?.heightCells).toBe(8);
    expect(withContent?.outputs?.[0]?.preview).toMatchObject({
      workspaceId: "ws",
      kind: "markdown",
      thumbnails: [],
      refs: [{ artifact_id: "m1" }],
    });
    expect(
      withContent?.outputs?.[1]?.preview?.refs.map((ref) => ref.artifact_id),
    ).toEqual(["b1", "b2", "b3"]);
    expect(withContent?.outputs?.[2]?.preview?.kind).toBe("tiff-text");

    // Without a registry catalog, typeLabel falls back to full id@version.
    const noCatalog = buildAppendixSpec({
      node: ocrNode,
      status: "done",
      registry: null,
    });
    expect(noCatalog?.outputs?.[0]?.typeLabel).toBe("text.markdown@1");

    // A port with corrections says where the corrected text is (§8.3).
    const corrected = buildAppendixSpec({
      node: ocrNode,
      status: "done",
      registry: ocrRegistry,
      corrected: new Map([
        ["markdown", { count: 12, stepTitle: "Corrections" }],
      ]),
    });
    expect(corrected?.outputs?.[0]?.label).toBe(
      "Transcription · ✎ 12 corrected · in Corrections",
    );

    // 1 output port sizes expanded height to 3 cells (header + 1 row, no extra padding).
    const singleOutputNode: WorkflowNode = {
      ...ocrNode,
      data: {
        ...ocrNode.data,
        run: {
          ...ocrNode.data.run!,
          outputs: [ocrNode.data.run!.outputs[0]!],
        },
      },
    };
    expect(
      buildAppendixSpec({
        node: singleOutputNode,
        status: "done",
        registry: ocrRegistry,
      })?.heightCells,
    ).toBe(3);

    // 8 output ports cap expanded height at 8 cells (header + 6 visible rows).
    const manyOutputsNode: WorkflowNode = {
      ...ocrNode,
      data: {
        ...ocrNode.data,
        run: {
          ...ocrNode.data.run!,
          outputs: Array.from({ length: 8 }, (_, index) => ({
            port: `out_${index}`,
            kind: "single" as const,
            artifacts: [
              {
                artifact_id: `art-${index}`,
                artifact_type: "text.markdown",
                schema_version: 1,
                content_hash: null,
              },
            ],
            value: {
              artifact_id: `art-${index}`,
              artifact_type: "text.markdown",
              schema_version: 1,
            },
          })),
        },
      },
    };
    expect(
      buildAppendixSpec({
        node: manyOutputsNode,
        status: "done",
        registry: ocrRegistry,
      })?.heightCells,
    ).toBe(8);

    // Multi-line errors grow up to 6 cells without overflowing the card.
    const longErrorNode: WorkflowNode = {
      ...ocrNode,
      data: {
        ...ocrNode.data,
        run: {
          ...ocrNode.data.run!,
          status: "failed",
          error: Array.from(
            { length: 7 },
            (_, idx) =>
              `Line ${idx + 1}: provider returned an unexpected failure`,
          ).join("\n"),
        },
      },
    };
    expect(
      buildAppendixSpec({ node: longErrorNode, status: "error" }),
    ).toMatchObject({
      kind: "error",
      title: "Run failed",
      heightCells: 6,
    });
  });

  it("merges a run's repeated output-port entries into one tray row", () => {
    // A run whose transport repeats a port (one entry per invocation) lists
    // ports, not invocations: every artifact of the port joins its one row.
    const repeatedPortNode: WorkflowNode = {
      ...sourceNode,
      data: {
        ...sourceNode.data,
        run: {
          node_id: "map-step",
          status: "succeeded",
          error: null,
          outputs: Array.from({ length: 16 }, (_, index) => ({
            port: "map",
            kind: "single" as const,
            artifacts: [
              {
                artifact_id: `map-${index}`,
                artifact_type: "geo.map_document",
                schema_version: 1,
                content_hash: null,
              },
            ],
            value: {
              artifact_id: `map-${index}`,
              artifact_type: "geo.map_document",
              schema_version: 1,
            },
          })),
          result_fingerprint: "map-res",
          created_at: "2026-12-09T01:55:00.000Z",
        },
      },
    };

    const appendix = buildAppendixSpec({
      node: repeatedPortNode,
      status: "done",
      registry: null,
    });

    expect(appendix?.outputs).toHaveLength(1);
    expect(appendix?.outputs?.[0]).toMatchObject({
      port: "map",
      label: "map",
      count: 16,
      kind: "sequence",
      typeLabel: "geo.map_document@1",
    });
    expect(appendix?.outputs?.[0]?.artifactIds).toHaveLength(16);
    expect(appendix?.itemCount).toBe(16);
    // One port is one row: the band stays at its three-cell floor instead of
    // growing a row per invocation.
    expect(appendix?.heightCells).toBe(3);
  });

  it("attaches live progress and cancel only while the node is running on this call trail", () => {
    const key = instanceKeyText({
      project_id: "project",
      graph_id: "graph",
      call_path: [],
      node_id: "source",
      map_index: null,
    });
    const otherKey = instanceKeyText({
      project_id: "project",
      graph_id: "graph",
      call_path: ["other"],
      node_id: "source",
      map_index: null,
    });
    const entries = [
      {
        sequence: 2,
        message: "Parsing OCR pages…",
        current: 3,
        total: 12,
        fingerprint: "instance",
      },
      {
        sequence: 1,
        message: "Sending document to Mistral OCR…",
        current: null,
        total: null,
        fingerprint: "instance",
      },
    ];
    const progress = new Map([
      [key, { entries }],
      [
        otherKey,
        {
          entries: [
            {
              sequence: 9,
              message: "Wrong trail",
              current: 1,
              total: 2,
              fingerprint: "instance",
            },
          ],
        },
      ],
    ]);
    const runs = [
      {
        run_id: "run-1",
        graph_id: "graph",
        targets: [{ node_id: "source", call_path: [] as string[] }],
        starter: null,
        started_at: "2026-08-07T10:00:00Z",
        cancellable: true,
      },
    ];
    const cancelled: string[] = [];
    const liveRun = {
      projectId: "project",
      graphId: "graph",
      callPath: [] as readonly string[],
      progress,
      runs,
      cancellingRunIds: new Set<string>(),
      canCancelRun: true,
      onCancelNodeRun: (nodeId: string) => cancelled.push(nodeId),
    };
    const withLive = (state: RoomInstanceState["state"]) =>
      buildWorkbenchCellScene({
        document: graph,
        registry,
        presentation,
        nodes: [
          { ...sourceNode, data: { ...sourceNode.data, run } },
          targetNode,
        ],
        nodeInstanceStates: {
          source: { ...instance, state, error: null },
        },
        collapsedAppendices: new Set(),
        canRun: true,
        liveRun,
      });

    const running = withLive("running").surfaceById.source;
    expect(running).toMatchObject({
      kind: "operator",
      progress: {
        latestMessage: "Parsing OCR pages…",
        current: 3,
        total: 12,
        recentMessages: [
          {
            sequence: 2,
            message: "Parsing OCR pages…",
            current: 3,
            total: 12,
          },
          {
            sequence: 1,
            message: "Sending document to Mistral OCR…",
            current: null,
            total: null,
          },
        ],
      },
      cancelling: false,
      canCancel: true,
    });
    if (running?.kind === "operator") running.onCancelRun?.();
    expect(cancelled).toEqual(["source"]);

    const finished = withLive("fresh").surfaceById.source;
    expect(finished).not.toHaveProperty("progress");
    expect(finished).not.toHaveProperty("canCancel");

    const staleFrame = withLive("running");
    const mismatched = buildWorkbenchCellScene({
      document: graph,
      registry,
      presentation,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, targetNode],
      nodeInstanceStates: {
        source: { ...instance, state: "running", fingerprint: "next" },
      },
      collapsedAppendices: new Set(),
      canRun: true,
      liveRun,
    }).surfaceById.source;
    expect(staleFrame.surfaceById.source).toHaveProperty("progress");
    expect(mismatched).not.toHaveProperty("progress");
    expect(mismatched).toMatchObject({ canCancel: true });

    const otherTrail = buildWorkbenchCellScene({
      document: graph,
      registry,
      presentation,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, targetNode],
      nodeInstanceStates: {
        source: { ...instance, state: "running" },
      },
      collapsedAppendices: new Set(),
      canRun: true,
      liveRun: { ...liveRun, callPath: ["other"], progress: new Map() },
    }).surfaceById.source;
    expect(otherTrail).not.toHaveProperty("progress");
    expect(otherTrail).toMatchObject({ canCancel: false });
  });

  it("counts a mapped step from its items frame and keeps inner frames in the trail", () => {
    const key = instanceKeyText({
      project_id: "project",
      graph_id: "graph",
      call_path: [],
      node_id: "source",
      map_index: null,
    });
    const inner = {
      sequence: 40,
      message: "Calling the model",
      current: 1,
      total: 3,
      fingerprint: "instance",
    };
    const items = {
      sequence: 39,
      message: "items",
      current: 57,
      total: 200,
      fingerprint: "instance",
    };
    const scene = (fingerprint: string) =>
      buildWorkbenchCellScene({
        document: graph,
        registry,
        presentation,
        nodes: [
          { ...sourceNode, data: { ...sourceNode.data, run } },
          targetNode,
        ],
        nodeInstanceStates: {
          source: { ...instance, state: "running", fingerprint, error: null },
        },
        collapsedAppendices: new Set(),
        canRun: true,
        liveRun: {
          projectId: "project",
          graphId: "graph",
          callPath: [] as readonly string[],
          progress: new Map([[key, { entries: [inner], items }]]),
          runs: [],
          cancellingRunIds: new Set<string>(),
          canCancelRun: false,
          onCancelNodeRun: () => {},
        },
      }).surfaceById.source;

    expect(scene("instance")).toMatchObject({
      progress: {
        latestMessage: "Working",
        current: 57,
        total: 200,
        recentMessages: [{ sequence: 40, message: "Calling the model" }],
      },
    });
    // A count left from an earlier fingerprint is not this run's.
    expect(scene("next")).not.toHaveProperty("progress");
  });

  it("cancels the sole run from an upstream node and refuses a second cancel", () => {
    const runs = [
      {
        run_id: "run-1",
        graph_id: "graph",
        targets: [{ node_id: "target", call_path: [] as string[] }],
        starter: null,
        started_at: "2026-08-07T10:00:00Z",
        cancellable: true,
      },
    ];
    const base = {
      document: graph,
      registry,
      presentation,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, targetNode],
      collapsedAppendices: new Set<string>(),
      canRun: true,
    };
    const instances = {
      source: { ...instance, state: "queued" as const },
      target: {
        ...instance,
        node_id: "target",
        state: "running" as const,
      },
    };
    const live = (
      cancellingRunIds: ReadonlySet<string>,
      canCancelRun = true,
      nextRuns = runs,
    ) =>
      buildWorkbenchCellScene({
        ...base,
        nodeInstanceStates: instances,
        liveRun: {
          projectId: "project",
          graphId: "graph",
          callPath: [],
          runs: nextRuns,
          cancellingRunIds,
          canCancelRun,
          onCancelNodeRun: () => {},
        },
      });

    const idle = new Set<string>();
    expect(live(idle).surfaceById.source).toMatchObject({
      canCancel: true,
      cancelling: false,
    });
    expect(live(idle).surfaceById.target).toMatchObject({
      canCancel: true,
      cancelling: false,
    });
    expect(live(new Set(["run-1"])).surfaceById.source).toMatchObject({
      canCancel: false,
      cancelling: true,
    });
    expect(live(new Set(["run-1"])).surfaceById.target).toMatchObject({
      canCancel: false,
      cancelling: true,
    });
    expect(live(idle, false).surfaceById.target).toMatchObject({
      canCancel: false,
    });
    const first = runs[0];
    if (!first) throw new Error("expected a run");
    expect(
      live(idle, true, [
        first,
        {
          ...first,
          run_id: "run-2",
          targets: [{ node_id: "elsewhere", call_path: [] }],
          started_at: "2026-08-07T11:00:00Z",
        },
      ]).surfaceById.source,
    ).toMatchObject({ canCancel: false });
  });

  it("keeps a second node's run cancellable while the first run is cancelling", () => {
    const scene = buildWorkbenchCellScene({
      document: graph,
      registry,
      presentation,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, targetNode],
      collapsedAppendices: new Set<string>(),
      canRun: true,
      nodeInstanceStates: {
        source: { ...instance, state: "running" },
        target: {
          ...instance,
          node_id: "target",
          state: "running",
          fingerprint: "target-instance",
        },
      },
      liveRun: {
        projectId: "project",
        graphId: "graph",
        callPath: [],
        runs: [
          {
            run_id: "run-1",
            graph_id: "graph",
            targets: [{ node_id: "source", call_path: [] }],
            starter: null,
            started_at: "2026-08-07T10:00:00Z",
            cancellable: true,
          },
          {
            run_id: "run-2",
            graph_id: "graph",
            targets: [{ node_id: "target", call_path: [] }],
            starter: null,
            started_at: "2026-08-07T10:01:00Z",
            cancellable: true,
          },
        ],
        cancellingRunIds: new Set(["run-1"]),
        canCancelRun: true,
        onCancelNodeRun: () => {},
      },
    });

    expect(scene.surfaceById.source).toMatchObject({
      cancelling: true,
      canCancel: false,
    });
    expect(scene.surfaceById.target).toMatchObject({
      cancelling: false,
      canCancel: true,
    });
  });
});

it("maps only remote sessions on the open graph", () => {
  const peer: PresenceParticipant = {
    project_room_session_id: "remote",
    actor: { actor_id: "person", display_name: "Ada", color: "teal" },
    graph_id: "graph",
    presence_sequence: 1,
    cursor: { x: 20, y: 40 },
    selected_node_ids: ["target"],
    selected_edge_ids: [],
    activity: "moving_nodes",
    activity_target_ids: ["target"],
    transient_node_positions: [{ node_id: "target", x: 26, y: -49 }],
  };
  expect(
    cellRemotePeersFromParticipants(
      [
        peer,
        { ...peer, project_room_session_id: "local" },
        { ...peer, project_room_session_id: "other", graph_id: "other" },
      ],
      "local",
      "graph",
    ),
  ).toEqual([
    {
      actorId: "person",
      sessionId: "remote",
      displayName: "Ada",
      agent: false,
      focusedCardIds: ["target"],
      color: "#0f766e",
      cursor: { x: 20, y: 40 },
      selectedCardIds: ["target"],
      activity: "moving_nodes",
      draggingCards: { target: { col: 1, row: -2 } },
    },
  ]);
});

it("resolves a cell port endpoint with its type and plug id", () => {
  expect(
    resolveCellPortEndpoint(targetNode, "items::plug-a", "input"),
  ).toMatchObject({
    port: { name: "items" },
    portName: "items",
    plugId: "plug-a",
    meta: {
      portName: "items",
      plugId: "plug-a",
      artifactTypeId: "scalar.text",
      schemaVersion: 2,
      direction: "input",
      shape: "one",
    },
  });
  expect(
    resolveCellPortEndpoint(targetNode, "items::plug-a", "output"),
  ).toBeNull();
});

it("uses the rendered shape for mapped outputs and the declared shape for inputs", () => {
  const mapped = {
    ...targetNode,
    data: { ...targetNode.data, mappedInputPorts: ["items"] },
  };
  expect(resolveCellPortEndpoint(mapped, "result", "output")?.meta.shape).toBe(
    "many",
  );
  expect(
    resolveCellPortEndpoint(mapped, "items::plug-a", "input")?.meta.shape,
  ).toBe("one");
});

it("translates workflow connections and rejects a missing port", () => {
  expect(
    cellConnectionToWorkbenchConnection(nodes, viewers.nodes, candidate),
  ).toEqual({
    kind: "workflow",
    source: "source",
    sourcePort: "result",
    target: "target",
    targetPort: "items",
    targetPlug: "plug-a",
  });
  expect(
    cellConnectionToWorkbenchConnection(nodes, viewers.nodes, {
      ...candidate,
      targetPortId: "missing",
    }),
  ).toBeNull();
});

it("translates artifact card and viewer connections", () => {
  expect(
    cellConnectionToWorkbenchConnection(nodes, viewers.nodes, {
      ...candidate,
      sourceCardId: "card",
      sourcePortId: ARTIFACT_CARD_OUTPUT_HANDLE,
    }),
  ).toEqual({
    kind: "artifact-card",
    sourceCardId: "card",
    targetNodeId: "target",
    targetPort: "items",
    targetPlug: "plug-a",
  });
  expect(
    cellConnectionToWorkbenchConnection(nodes, viewers.nodes, {
      ...candidate,
      targetCardId: "card",
      targetPortId: ARTIFACT_VIEWER_INPUT_HANDLE,
    }),
  ).toEqual({
    kind: "artifact-viewer",
    sourceNodeId: "source",
    sourcePort: "result",
    targetViewerId: "card",
  });
});

it("partitions mixed selection across authoring and presentation", () => {
  expect(
    partitionCellSelection(
      {
        cardIds: new Set(["source", "agent", "card", "note", "unknown"]),
        pipeIds: new Set(["edge", "link"]),
      },
      graph,
      viewers,
    ),
  ).toEqual({
    nodeIds: ["source"],
    agentIds: ["agent"],
    viewerIds: ["card"],
    annotationIds: ["note"],
    edgeIds: ["edge", "link"],
  });
});

it("partitions mixed moves and converts cells to world coordinates", () => {
  expect(
    partitionCellMoves(
      ["source", "agent", "card", "note", "unknown"].map((cardId) => ({
        cardId,
        col: 3,
        row: -2,
      })),
      graph,
      viewers,
    ),
  ).toEqual({
    graphCommands: [
      { kind: "move_nodes", positions: [{ node_id: "source", x: 75, y: -50 }] },
      {
        kind: "configure_agent",
        agent: { ...graph.agents[0], position: { x: 75, y: -50 } },
      },
    ],
    viewerPositions: [{ viewer_id: "card", x: 75, y: -50 }],
    annotationPositions: [{ annotation_id: "note", x: 75, y: -50 }],
  });
});

it("partitions removals and includes links incident to removed cards", () => {
  expect(
    partitionCellRemovals(
      ["source", "agent", "card", "note", "unknown"],
      ["edge"],
      graph,
      viewers,
    ),
  ).toEqual({
    graphCommands: [
      { kind: "remove_edges", edge_ids: ["edge"] },
      { kind: "remove_nodes", node_ids: ["source"] },
      { kind: "remove_agent", agent_id: "agent" },
    ],
    removedWorkflowNodeIds: ["source"],
    removedViewerIds: ["card"],
    removedAnnotationIds: ["note"],
    removedViewerEdgeIds: ["link"],
    frozenViewers: [],
    removedEmptyPreviewViewerIds: [],
  });
  expect(
    partitionCellRemovals([], ["link"], graph, viewers).removedViewerEdgeIds,
  ).toEqual(["link"]);
});

/**
 * An output preview is a card wired to a step's output. Cutting that wire is
 * not a deletion, so the partition has to say what becomes of the card.
 */
describe("unlinking an output preview", () => {
  const picture = {
    artifact_id: "pic",
    artifact_type: "file.png",
    schema_version: 1,
  };
  const picture2 = { ...picture, artifact_id: "pic-2" };
  const single: ArtifactCardValue = { ...picture };
  const sequence: ArtifactCardValue = {
    artifact_type: "file.png",
    schema_version: 1,
    item_refs: [picture, picture2],
    ordered: true,
    index_key: "order_index",
  };

  const runProducing = (value: ArtifactCardValue): WorkflowNode => ({
    ...sourceNode,
    data: {
      ...sourceNode.data,
      run: {
        node_id: "source",
        status: "succeeded",
        error: null,
        outputs: [
          {
            port: "result",
            kind: "item_refs" in value ? "sequence" : "single",
            artifacts: cardArtifactRefs(value).map((ref) => ({
              ...ref,
              content_hash: null,
            })),
            value,
          },
        ],
        result_fingerprint: "result",
        created_at: null,
      },
    },
  });

  const feed: ArtifactViewerEdge = {
    id: "link",
    type: ARTIFACT_VIEWER_EDGE_TYPE,
    source: "source",
    target: "card",
    targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
    data: { sourcePortName: "result" },
  };

  const card = (
    data: Partial<ArtifactViewerNode["data"]> = {},
  ): ArtifactViewerNode => ({
    id: "card",
    type: ARTIFACT_VIEWER_NODE_TYPE,
    position: { x: 0, y: 300 },
    data: { layout: null, mode: "artifact", title: "Scan", ...data },
  });

  const preview = (
    node: ArtifactViewerNode,
    edges: readonly ArtifactViewerEdge[] = [feed],
  ): ArtifactViewerCanvasState => ({
    views: [],
    nodes: [node],
    edges: [...edges],
    bindings: [],
    annotations: [],
  });

  const originEdge = (
    over: Partial<ArtifactOriginEdge> = {},
  ): ArtifactOriginEdge => ({
    id: "origin-edge",
    type: ARTIFACT_ORIGIN_EDGE_TYPE,
    source: "card",
    target: "target",
    targetPort: "items",
    targetPlug: "plug-a",
    data: { originId: "origin-1" },
    ...over,
  });

  const classify = (
    state: ArtifactViewerCanvasState,
    workflowNodes: readonly WorkflowNode[],
    originEdges: readonly ArtifactOriginEdge[] = [],
    document: AuthoredGraphDocument = graph,
    options?: Parameters<typeof classifyViewerEdgeRemoval>[5],
  ) =>
    classifyViewerEdgeRemoval(
      feed,
      document,
      state,
      originEdges,
      workflowNodes,
      options,
    );

  it("freezes the single output the card shows onto the card", () => {
    expect(classify(preview(card()), [runProducing(single)])).toEqual({
      kind: "freeze-snapshot",
      viewerId: "card",
      artifactRef: single,
    });
  });

  it("freezes a whole sequence, not just its first item", () => {
    const effect = classify(preview(card()), [runProducing(sequence)]);
    expect(effect).toEqual({
      kind: "freeze-snapshot",
      viewerId: "card",
      artifactRef: sequence,
    });
  });

  it("keeps the artifacts a card already carried when its feed had nothing", () => {
    // The producer never ran, so the card resolves nothing; what it holds is
    // its own, and an unlink never throws that away.
    expect(
      classify(preview(card({ artifactRef: single })), [sourceNode]),
    ).toEqual({ kind: "unlink-only", viewerId: "card" });
  });

  it("removes a preview that has nothing to show and nothing downstream", () => {
    expect(classify(preview(card()), [sourceNode])).toEqual({
      kind: "remove-empty-preview",
      viewerId: "card",
    });
  });

  it("keeps an empty preview a step still reads from", () => {
    expect(classify(preview(card()), [sourceNode], [originEdge()])).toEqual({
      kind: "unlink-only",
      viewerId: "card",
    });
    // The card goes only when the wire below it goes in the same gesture.
    expect(
      classify(preview(card()), [sourceNode], [originEdge()], graph, {
        removedPipeIds: new Set(["origin-edge"]),
      }),
    ).toEqual({ kind: "remove-empty-preview", viewerId: "card" });
    expect(
      classify(preview(card()), [sourceNode], [originEdge()], graph, {
        removedCardIds: new Set(["target"]),
      }),
    ).toEqual({ kind: "remove-empty-preview", viewerId: "card" });
  });

  it("keeps an empty preview an input still names, by ownership", () => {
    const owned: AuthoredGraphDocument = {
      ...graph,
      origins: [
        {
          id: "origin-1",
          to_node: "target",
          to_port: "items",
          to_plug: "plug-a",
          collection_mode: "direct",
          value: single,
          source_card_ids: ["card"],
          conversion_path: [],
        },
      ],
    };
    expect(classify(preview(card()), [sourceNode], [], owned)).toEqual({
      kind: "unlink-only",
      viewerId: "card",
    });
    // The step it fed is going too, so nothing is left to protect.
    expect(
      classify(preview(card()), [sourceNode], [], owned, {
        removedCardIds: new Set(["target"]),
      }),
    ).toEqual({ kind: "remove-empty-preview", viewerId: "card" });
  });

  it("says nothing about a feed whose card is already gone", () => {
    const empty: ArtifactViewerCanvasState = {
      views: [],
      nodes: [],
      edges: [feed],
      bindings: [],
      annotations: [],
    };
    expect(classify(empty, [sourceNode])).toEqual({
      kind: "unlink-only",
      viewerId: "card",
    });
  });

  const partition = (
    state: ArtifactViewerCanvasState,
    workflowNodes: readonly WorkflowNode[],
    originEdges: readonly ArtifactOriginEdge[] = [],
  ) =>
    partitionCellRemovals(
      [],
      ["link"],
      graph,
      state,
      originEdges,
      workflowNodes,
    );

  it("freezes the card and cuts only its feed, keeping the card and its wires", () => {
    const removal = partition(
      preview(card({ title: "Scan", mode: "artifact" })),
      [runProducing(sequence)],
      [originEdge()],
    );
    expect(removal.removedViewerEdgeIds).toEqual(["link"]);
    expect(removal.removedViewerIds).toEqual([]);
    expect(removal.removedEmptyPreviewViewerIds).toEqual([]);
    expect(removal.frozenViewers).toEqual([
      { id: "card", artifactRef: sequence },
    ]);
    expect(removal.graphCommands).toEqual([]);
  });

  it("removes the empty preview along with its feed", () => {
    const removal = partition(preview(card()), [sourceNode]);
    expect(removal.removedViewerEdgeIds).toEqual(["link"]);
    expect(removal.removedViewerIds).toEqual(["card"]);
    expect(removal.removedEmptyPreviewViewerIds).toEqual(["card"]);
    expect(removal.frozenViewers).toEqual([]);
  });

  it("leaves an empty preview that a step still reads from", () => {
    const removal = partition(preview(card()), [sourceNode], [originEdge()]);
    expect(removal.removedViewerIds).toEqual([]);
    expect(removal.removedEmptyPreviewViewerIds).toEqual([]);
    expect(removal.frozenViewers).toEqual([]);
  });

  it("takes a card the person selected itself without doubling it", () => {
    const removal = partitionCellRemovals(
      ["card"],
      ["link"],
      graph,
      preview(card()),
      [],
      [sourceNode],
    );
    expect(removal.removedViewerIds).toEqual(["card"]);
    expect(removal.removedEmptyPreviewViewerIds).toEqual([]);
    expect(removal.frozenViewers).toEqual([]);
  });

  it("still partitions plain workflow and origin removals as before", () => {
    const removal = partitionCellRemovals(
      ["source"],
      [],
      graph,
      preview(card()),
      [originEdge()],
      [sourceNode],
    );
    expect(removal.frozenViewers).toEqual([]);
    expect(removal.removedEmptyPreviewViewerIds).toEqual([]);
    // The card lost the step it followed, so its feed went with it — and only it.
    expect(removal.removedViewerEdgeIds).toEqual(["link"]);
    expect(removal.removedViewerIds).toEqual([]);
  });

  it("maps each unlink effect to honest non-destructive or empty-preview copy", () => {
    expect(
      viewerRemoveActionFor({
        kind: "freeze-snapshot",
        viewerId: "card",
        artifactRef: picture,
      }),
    ).toEqual({
      label: "Unlink (keep snapshot)",
      hint: "Keeps the current output as a Project snapshot on the canvas (not saved to Library).",
      destructive: false,
    });
    expect(
      viewerRemoveActionFor({
        kind: "remove-empty-preview",
        viewerId: "card",
      }),
    ).toEqual({
      label: "Remove empty preview",
      hint: "No output yet — removes this empty preview card.",
      destructive: true,
    });
    expect(
      viewerRemoveActionFor({
        kind: "unlink-only",
        viewerId: "card",
      }),
    ).toEqual({
      label: "Unlink preview",
      hint: "Disconnects this output link while keeping the card.",
      destructive: false,
    });
  });

  it("assigns Remove empty preview on an unrun preview pipe in buildWorkbenchCellScene", () => {
    const emptyPresentation: GraphPresentation = {
      ...presentation,
      viewers: [
        {
          id: "card",
          position: { x: 0, y: 300 },
          artifact_ref: null,
          mode: "artifact",
        },
      ],
      links: [
        {
          id: "link",
          source_node_id: "source",
          source_port_name: "result",
          target_viewer_id: "card",
        },
      ],
    };
    const viewers = artifactViewersFromPresentation(emptyPresentation);
    const { nodes: hydratedNodes } = hydrateAuthoredGraphDocument(
      graph,
      registry,
    );
    const built = buildWorkbenchCellScene({
      document: graph,
      registry,
      presentation: emptyPresentation,
      nodes: hydratedNodes,
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerNodes: viewers.nodes,
      artifactViewerEdges: viewers.edges,
    });
    expect(built.graph.pipes.find((p) => p.id === "link")).toMatchObject({
      removeLabel: "Remove empty preview",
    });
  });
});

it("wires workflow metadata, live viewer outputs, origin edges, service providers, and origin deletions", () => {
  const serviceOutput: Port = {
    name: "service",
    kind: "service",
    direction: "output",
    artifact_type: null,
    service_contracts: [{ id: "llm.chat", version: 1 }],
    accepted_shapes: ["one"],
    shape: "one",
    required: false,
    variadic: false,
    instance_plugs: false,
  };
  const providerSpec: NodeSpec = {
    ...spec,
    operator_id: "test.provider",
    operator_version: 1,
    title: "Provider",
    inputs: [],
    outputs: [serviceOutput],
  };
  const serviceRegistry: NodeRegistry = {
    ...registry,
    nodes: [spec, providerSpec],
    service_contracts: [
      {
        id: "llm.chat",
        version: 1,
        title: "Chat Service",
      },
    ],
  };
  const providerDocNode: AuthoredGraphNode = {
    ...source,
    id: "provider",
    operator_id: "test.provider",
    operator_version: 1,
  };
  const followingDoc: AuthoredGraphDocument = {
    ...graph,
    nodes: [...graph.nodes, providerDocNode],
    origins: [
      {
        id: "origin-1",
        to_node: "target",
        to_port: "items",
        to_plug: "plug-a",
        source_card_ids: ["card"],
        value: artifact,
        collection_mode: "direct",
        conversion_path: [],
      },
    ],
  };
  const followingPresentation: GraphPresentation = {
    ...presentation,
    viewers: [
      {
        id: "card",
        position: { x: 0, y: 300 },
        artifact_ref: null,
        mode: "artifact",
      },
      {
        id: "card-proj",
        position: { x: 300, y: 300 },
        artifact_ref: artifact,
        mode: "artifact",
      },
    ],
    links: [
      ...presentation.links,
      {
        id: "link-proj",
        source_node_id: "source",
        source_port_name: "result",
        target_viewer_id: "card-proj",
      },
    ],
  };
  const { nodes: hydratedNodes } = hydrateAuthoredGraphDocument(
    followingDoc,
    serviceRegistry,
  );
  const [hydratedSource, hydratedTarget, hydratedProvider] = hydratedNodes;
  assert(hydratedSource && hydratedTarget && hydratedProvider);
  const sourceWithRun = {
    ...hydratedSource,
    data: {
      ...hydratedSource.data,
      run: {
        node_id: "source",
        status: "succeeded" as const,
        error: null,
        outputs: [
          {
            port: "result",
            kind: "single" as const,
            artifacts: [{ ...artifact, content_hash: null }],
            value: artifact,
          },
        ],
        result_fingerprint: "res",
        created_at: null,
      },
    },
  };
  const hydratedViewers = artifactViewersFromPresentation(
    followingPresentation,
  );
  const canvasEdges: WorkflowEdge[] = [
    {
      id: "edge",
      source: "source",
      sourcePort: "result",
      target: "target",
      targetPort: "items",
      targetPlug: "plug-a",
      data: {
        enabled: true,
        collectionMode: "direct",
        projection: { path: ["text"] },
        conversionTitles: ["CSV → Table"],
        compatibilityIssues: ["Incompatible output"],
        routeOptions: [
          {
            projection: { path: ["text"] },
            projectionTitle: "Text body",
            conversionPath: [],
            conversionTitles: ["CSV → Table"],
          },
        ],
      },
    },
  ];
  const viewerEdges: ArtifactViewerEdge[] = [
    {
      id: "link",
      type: ARTIFACT_VIEWER_EDGE_TYPE,
      source: "source",
      target: "card",
      data: {
        sourcePortName: "result",
      },
    },
    {
      id: "link-proj",
      type: ARTIFACT_VIEWER_EDGE_TYPE,
      source: "source",
      target: "card-proj",
      data: {
        sourcePortName: "result",
        projection: { path: ["body"] },
        projectionTitle: "Body",
      },
    },
  ];
  const originEdges: ArtifactOriginEdge[] = [
    {
      id: "artifact-origin:origin-1:card",
      type: ARTIFACT_ORIGIN_EDGE_TYPE,
      source: "card",
      target: "target",
      targetPort: "items",
      targetPlug: "plug-a",
      data: {
        originId: "origin-1",
        collectionMode: "map",
      },
    },
  ];

  const built = buildWorkbenchCellScene({
    document: followingDoc,
    registry: serviceRegistry,
    presentation: followingPresentation,
    nodes: [sourceWithRun, hydratedTarget, hydratedProvider],
    nodeInstanceStates: {},
    collapsedAppendices: new Set(),
    canRun: true,
    canvasEdges,
    artifactViewerEdges: viewerEdges,
    artifactViewerNodes: hydratedViewers.nodes,
    artifactOriginEdges: originEdges,
  });

  expect(built.graph.cards.find((c) => c.id === "provider")?.status).toBe(
    "idle",
  );
  expect(built.surfaceById.provider).toMatchObject({
    runDisabled: true,
  });
  expect(
    built.graph.cards.find((c) => c.id === "card")?.ports.map((p) => p.id),
  ).toEqual([ARTIFACT_VIEWER_INPUT_HANDLE, ARTIFACT_CARD_OUTPUT_HANDLE]);
  expect(built.graph.pipes.find((p) => p.id === "edge")).toMatchObject({
    projectionLabel: "Text body",
    conversionLabel: "CSV → Table",
    incompatible: true,
    removeLabel: "Remove connection",
  });
  expect(built.graph.pipes.find((p) => p.id === "link")).toMatchObject({
    removeLabel: "Unlink (keep snapshot)",
  });
  expect(built.graph.pipes.find((p) => p.id === "link-proj")).toMatchObject({
    projectionLabel: "Body",
    removeLabel: "Unlink preview",
  });
  expect(
    built.graph.pipes.find((p) => p.id === "artifact-origin:origin-1:card"),
  ).toMatchObject({
    collectionMode: "map",
    sourcePortLabel: "artifact",
    removeLabel: "Disconnect",
  });

  const removal = partitionCellRemovals(
    [],
    ["artifact-origin:origin-1:card"],
    followingDoc,
    hydratedViewers,
    originEdges,
  );
  expect(removal.graphCommands).toEqual([
    { kind: "remove_origins", origin_ids: ["origin-1"] },
  ]);
});

describe("artifact card downloads", () => {
  it.each([
    {
      id: "table.data",
      bundle: "table-bundle",
      previewKind: "table",
      authorable: true,
      formats: ["json", "csv", "csv"],
      expected: [
        { format: "csv", label: "CSV" },
        { format: "json", label: "JSON" },
      ],
    },
    {
      id: "scalar.text",
      bundle: "inline-json",
      previewKind: "text",
      authorable: true,
      formats: ["txt"],
      expected: [
        { format: "txt", label: "TXT" },
        { format: "json", label: "JSON" },
      ],
    },
    {
      id: "ocr.tiff_text_regions",
      bundle: "inline-json",
      previewKind: "tiff-text",
      authorable: true,
      formats: [],
      expected: [{ format: "json", label: "JSON" }],
    },
    {
      id: "file.tiff",
      bundle: "binary-file",
      previewKind: "tiff",
      authorable: false,
      formats: [],
      expected: [],
    },
  ] as const)(
    "derives export choices for $id",
    ({ id, bundle, previewKind, authorable, formats, expected }) => {
      const presentation: GraphPresentation = {
        views: [],
        viewers: [
          {
            id: "downloadable",
            position: { x: 0, y: 0 },
            artifact_ref: {
              artifact_id: "artifact-1",
              artifact_type: id,
              schema_version: 1,
            },
            mode: "artifact",
          },
        ],
        links: [],
        annotations: [],
        bindings: [],
      };
      const viewers = artifactViewersFromPresentation(presentation);
      const { surfaceById } = buildWorkbenchCellScene({
        workspaceId: "ws",
        document: graph,
        registry: {
          ...registry,
          artifact_types: [
            {
              key: { id, schema_version: 1 },
              title: id,
              authorable,
              preview_kind: previewKind,
              bundle: { format: bundle, version: 1 },
              export_formats: formats.map((format) => ({
                format,
                content_type: "application/octet-stream",
                filename: `artifact.${format}`,
              })),
              field_projections: [],
              payload_schema: {},
            },
          ],
        },
        presentation,
        nodes: [],
        nodeInstanceStates: {},
        collapsedAppendices: new Set(),
        canRun: false,
        artifactViewerEdges: viewers.edges,
        artifactViewerNodes: viewers.nodes,
      });
      expect(surfaceById.downloadable).toMatchObject({
        downloadFormats: expected,
        inLibrary: false,
      });
    },
  );
});

describe("artifact card pictures", () => {
  const png = (id: string) => ({
    artifact_id: id,
    artifact_type: "file.png",
    schema_version: 1,
  });
  const pictures: GraphPresentation = {
    views: [],
    viewers: [
      {
        id: "png",
        position: { x: 0, y: 300 },
        artifact_ref: png("p 1"),
        mode: "artifact",
      },
      {
        id: "jpeg",
        position: { x: 300, y: 300 },
        artifact_ref: {
          artifact_id: "j",
          artifact_type: "file.jpeg",
          schema_version: 1,
        },
        mode: "artifact",
      },
      {
        id: "tiff",
        position: { x: 600, y: 300 },
        artifact_ref: {
          artifact_id: "t",
          artifact_type: "file.tiff",
          schema_version: 1,
        },
        mode: "artifact",
      },
      {
        id: "virtual",
        position: { x: 1200, y: 300 },
        artifact_ref: {
          artifact_id: "masked",
          artifact_type: "image.virtual_raster",
          schema_version: 1,
        },
        mode: "artifact",
      },
      {
        id: "pages",
        position: { x: 900, y: 300 },
        artifact_ref: {
          artifact_type: "file.png",
          schema_version: 1,
          index_key: "order_index",
          ordered: true,
          item_refs: [png("s1"), png("s2"), png("s3"), png("s4")],
        },
        mode: "artifact",
      },
      {
        id: "follow",
        position: { x: 0, y: 600 },
        artifact_ref: null,
        mode: "artifact",
      },
    ],
    links: [
      {
        id: "follow-link",
        source_node_id: "source",
        source_port_name: "result",
        target_viewer_id: "follow",
      },
    ],
    annotations: [],
    bindings: [],
  };
  const pictureViewers = artifactViewersFromPresentation(pictures);
  const produced = png("live");
  const run = {
    node_id: "source",
    status: "succeeded",
    error: null,
    outputs: [
      {
        port: "result",
        kind: "single",
        artifacts: [{ ...produced, content_hash: null }],
        value: produced,
      },
    ],
    result_fingerprint: "result",
    created_at: null,
  } satisfies NonNullable<typeof sourceNode.data.run>;
  const build = (
    workspaceId: string | null,
    libraryItemsByArtifactId?: ReadonlyMap<string, PlacedLibraryItem>,
    imageNaturalSizes?: ReadonlyMap<string, { width: number; height: number }>,
  ) =>
    buildWorkbenchCellScene({
      libraryItemsByArtifactId,
      imageNaturalSizes,
      workspaceId,
      document: graph,
      registry,
      presentation: pictures,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, targetNode],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerEdges: pictureViewers.edges,
      artifactViewerNodes: pictureViewers.nodes,
    });
  /** The stored picture, which the focus view and a spread's pages show. */
  const url = (id: string) => artifactInlineContentUrl("ws", id);
  /** What a card plate paints: a thumbnail, not the stored file. */
  const plate = (id: string) => artifactThumbnailUrl("ws", id, 1024);
  /** A card back peeking out from behind the plate. */
  const peek = (id: string) => artifactThumbnailUrl("ws", id, 256);

  it("shows each PNG and JPEG card through a thumbnail from the workspace", () => {
    const { surfaceById } = build("ws");
    expect(surfaceById.png).toMatchObject({
      previewKind: "image",
      imageUrl: plate("p 1"),
      workspaceId: "ws",
      artifact: { artifact_id: "p 1" },
    });
    expect(surfaceById.jpeg).toMatchObject({
      imageUrl: plate("j"),
    });
  });

  it("auto-fits an unsized PNG card to its decoded natural aspect ratio", () => {
    const { graph: fitted } = build(
      "ws",
      undefined,
      new Map([[plate("p 1"), { width: 1200, height: 1600 }]]),
    );
    const pngCard = fitted.cards.find((card) => card.id === "png");
    expect(pngCard?.widthCells).toBe(10);
    expect(pngCard?.heightCells).toBe(14);
  });

  it("requests one server-rendered artifact thumbnail for a virtual raster", () => {
    expect(build("ws").surfaceById.virtual).toMatchObject({
      previewKind: "tiff",
      imageUrl: plate("masked"),
    });
  });

  it("shows a TIFF through its first-page thumbnail", () => {
    const thumb = imageThumbnailUrl(imagePath("ws", "t"), 0);
    expect(build("ws").surfaceById.tiff).toMatchObject({
      previewKind: "tiff",
      imageUrl: thumb,
      workspaceId: "ws",
      artifact: {
        artifact_id: "t",
        artifact_type: "file.tiff",
        schema_version: 1,
      },
    });
    const { graph: fitted } = build(
      "ws",
      undefined,
      new Map([[thumb, { width: 1200, height: 1600 }]]),
    );
    const tiffCard = fitted.cards.find((card) => card.id === "tiff");
    expect(tiffCard?.widthCells).toBe(10);
    expect(tiffCard?.heightCells).toBe(14);
  });

  it("wires a TIFF card's crop window to its one consumer", () => {
    const patches: [string, WorkflowNodeConfig][] = [];
    const consumer: WorkflowNode = {
      ...targetNode,
      data: {
        ...targetNode.data,
        spec: { ...targetNode.data.spec, operator_id: "ocr.detect_tiff_text" },
        compatibility: { status: "supported" },
        config: {
          page: 1,
          col: 2,
          row: 3,
          width: 40,
          height: 50,
          scope: "Whole TIFF page",
          strategy: "Single crop",
        },
      },
    };
    const { surfaceById } = buildWorkbenchCellScene({
      workspaceId: "ws",
      document: graph,
      registry,
      presentation: pictures,
      nodes: [{ ...sourceNode, data: { ...sourceNode.data, run } }, consumer],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerEdges: pictureViewers.edges,
      artifactViewerNodes: pictureViewers.nodes,
      artifactOriginEdges: [
        {
          id: "origin-edge",
          type: ARTIFACT_ORIGIN_EDGE_TYPE,
          source: "tiff",
          target: "target",
          targetPort: "tiff",
          data: { originId: "origin-tiff" },
        },
      ],
      onOperatorConfigChange: (nodeId, patch) => {
        patches.push([nodeId, patch]);
      },
    });
    const surface = surfaceById.tiff;
    assert(surface?.kind === "artifact");
    expect(surface.tiffWindow).toMatchObject({
      artifactId: "t",
      selection: {
        window: { page: 1, col: 2, row: 3, width: 40, height: 50 },
        wholePage: true,
        singleCrop: true,
      },
    });
    surface.tiffWindow?.selection.onChange?.({
      page: 2,
      col: 0,
      row: 0,
      width: 8,
      height: 9,
    });
    expect(patches).toEqual([
      ["target", { page: 2, col: 0, row: 0, width: 8, height: 9 }],
    ]);
  });

  it("links TIFF text to the scan window its producer reads", () => {
    const textArtifact = {
      artifact_id: "regions",
      artifact_type: "ocr.tiff_recognized_text",
      schema_version: 1,
    };
    const textPresentation: GraphPresentation = {
      views: [],
      viewers: [
        {
          id: "regions",
          position: { x: 0, y: 0 },
          artifact_ref: null,
          mode: "artifact",
        },
      ],
      links: [
        {
          id: "feed",
          source_node_id: "source",
          source_port_name: "result",
          target_viewer_id: "regions",
        },
      ],
      annotations: [],
      bindings: [],
    };
    const textViewers = artifactViewersFromPresentation(textPresentation);
    const textRun = {
      node_id: "source",
      status: "succeeded",
      error: null,
      outputs: [
        {
          port: "result",
          kind: "single",
          artifacts: [{ ...textArtifact, content_hash: null }],
          value: textArtifact,
        },
      ],
      result_fingerprint: "result",
      created_at: null,
    } satisfies NonNullable<typeof sourceNode.data.run>;
    const producer = {
      ...sourceNode,
      data: {
        ...sourceNode.data,
        spec: { ...sourceNode.data.spec, operator_id: "ocr.detect_tiff_text" },
        config: { page: 0, col: 4, row: 5, width: 6, height: 7 },
        run: textRun,
      },
    };
    const { surfaceById } = buildWorkbenchCellScene({
      workspaceId: "ws",
      document: {
        ...graph,
        origins: [
          {
            id: "fed-tiff",
            to_node: "source",
            to_port: "tiff",
            collection_mode: "direct",
            conversion_path: [],
            value: {
              artifact_id: "scan",
              artifact_type: "file.tiff",
              schema_version: 1,
            },
          },
        ],
      },
      registry,
      presentation: textPresentation,
      nodes: [producer, targetNode],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerEdges: textViewers.edges,
      artifactViewerNodes: textViewers.nodes,
      onOperatorConfigChange: () => {},
    });
    const surface = surfaceById.regions;
    assert(surface?.kind === "artifact");
    expect(surface.previewKind).toBe("tiff-text");
    expect(surface.tiffText).toMatchObject({
      url: artifactInlineContentUrl("ws", "regions"),
      recognized: true,
      linkedWindow: {
        artifactId: "scan",
        selection: {
          window: { page: 0, col: 4, row: 5, width: 6, height: 7 },
        },
      },
    });
  });

  it("links TIFF text to a preprocessed virtual raster fed through the card origin", () => {
    const textType = { id: "ocr.tiff_text_regions", schema_version: 1 };
    const textSpec: NodeSpec = {
      ...spec,
      operator_id: "ocr.detect_tiff_text",
      outputs: [{ ...output, artifact_type: textType }],
    };
    const textRegistry: NodeRegistry = { ...registry, nodes: [spec, textSpec] };
    const rasterRef = {
      artifact_id: "raster",
      artifact_type: "image.virtual_raster",
      schema_version: 1,
    };
    const textGraph: AuthoredGraphDocument = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.id === "source"
          ? { ...node, operator_id: textSpec.operator_id }
          : node,
      ),
      origins: [
        {
          id: "fed-raster",
          to_node: "source",
          to_port: "tiff",
          collection_mode: "direct",
          conversion_path: [],
          value: rasterRef,
        },
      ],
    };
    const viewers = artifactViewersFromPresentation({
      views: [],
      viewers: [
        {
          id: "regions",
          position: { x: 0, y: 0 },
          artifact_ref: {
            artifact_id: "regions",
            artifact_type: "ocr.tiff_text_regions",
            schema_version: 1,
          },
          mode: "artifact",
        },
      ],
      links: [
        {
          id: "feed",
          source_node_id: "source",
          source_port_name: "result",
          target_viewer_id: "regions",
        },
      ],
      annotations: [],
      bindings: [],
    });
    const { nodes: hydrated } = hydrateAuthoredGraphDocument(
      textGraph,
      textRegistry,
    );
    const producer = {
      ...hydrated.find((node) => node.id === "source")!,
      data: {
        ...hydrated.find((node) => node.id === "source")!.data,
        config: { page: 0, col: 4, row: 5, width: 6, height: 7 },
      },
    };
    const { surfaceById } = buildWorkbenchCellScene({
      workspaceId: "ws",
      document: textGraph,
      registry: textRegistry,
      presentation: {
        views: [],
        viewers: [
          {
            id: "regions",
            position: { x: 0, y: 0 },
            artifact_ref: {
              artifact_id: "regions",
              artifact_type: "ocr.tiff_text_regions",
              schema_version: 1,
            },
            mode: "artifact",
          },
        ],
        links: [
          {
            id: "feed",
            source_node_id: "source",
            source_port_name: "result",
            target_viewer_id: "regions",
          },
        ],
        annotations: [],
        bindings: [],
      },
      nodes: [producer, hydrated.find((node) => node.id === "target")!],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerEdges: viewers.edges,
      artifactViewerNodes: viewers.nodes,
      onOperatorConfigChange: () => {},
    });
    const surface = surfaceById.regions;
    assert(surface?.kind === "artifact");
    expect(surface.previewKind).toBe("tiff-text");
    // The linked window keeps the raster's own type, so the pane and its live
    // calls are pointed at the preprocessed image, not a hardcoded file.tiff.
    expect(surface.tiffText?.linkedWindow).toMatchObject({
      artifactId: "raster",
      artifactType: "image.virtual_raster",
      schemaVersion: 1,
      selection: {
        window: { page: 0, col: 4, row: 5, width: 6, height: 7 },
      },
    });
  });

  it("follows the producer's tiff input upstream to a Preprocess image node's produced raster", () => {
    const textType = { id: "ocr.tiff_text_regions", schema_version: 1 };
    const tiffInput: Port = {
      name: "tiff",
      kind: "artifact",
      direction: "input",
      artifact_type: { id: "file.tiff", schema_version: 1 },
      also_accepts: [{ id: "image.virtual_raster", schema_version: 1 }],
      accepted_shapes: ["one"],
      shape: "one",
      required: true,
      variadic: false,
      instance_plugs: false,
    };
    const textSpec: NodeSpec = {
      ...spec,
      operator_id: "ocr.detect_tiff_text",
      inputs: [input, tiffInput],
      outputs: [{ ...output, artifact_type: textType }],
    };
    const preprocessSpec: NodeSpec = {
      ...spec,
      operator_id: "image.preprocess",
      inputs: [
        {
          ...tiffInput,
          artifact_type: { id: "file.tiff", schema_version: 1 },
          also_accepts: undefined,
        },
      ],
      outputs: [
        {
          ...output,
          name: "tiff",
          artifact_type: { id: "image.virtual_raster", schema_version: 1 },
        },
      ],
    };
    const rasterRef = {
      artifact_id: "raster",
      artifact_type: "image.virtual_raster",
      schema_version: 1,
    };
    const textRegistry: NodeRegistry = {
      ...registry,
      nodes: [spec, textSpec, preprocessSpec],
    };
    // No card origin feeds the producer's tiff port: an upstream Preprocess
    // image node does, and its last run produced the virtual raster.
    const textGraph: AuthoredGraphDocument = {
      ...graph,
      nodes: [
        ...graph.nodes.map((node) =>
          node.id === "source"
            ? { ...node, operator_id: textSpec.operator_id }
            : node,
        ),
        {
          ...source,
          id: "preprocess",
          operator_id: preprocessSpec.operator_id,
        },
      ],
      edges: [
        ...graph.edges,
        {
          id: "preprocess-feed",
          from_node: "preprocess",
          from_port: "tiff",
          to_node: "source",
          to_port: "tiff",
          collection_mode: "direct",
          enabled: true,
          conversion_path: [],
        },
      ],
      origins: [],
    };
    const viewers = artifactViewersFromPresentation({
      views: [],
      viewers: [
        {
          id: "regions",
          position: { x: 0, y: 0 },
          artifact_ref: {
            artifact_id: "regions",
            artifact_type: "ocr.tiff_text_regions",
            schema_version: 1,
          },
          mode: "artifact",
        },
      ],
      links: [
        {
          id: "feed",
          source_node_id: "source",
          source_port_name: "result",
          target_viewer_id: "regions",
        },
      ],
      annotations: [],
      bindings: [],
    });
    const { nodes: hydrated } = hydrateAuthoredGraphDocument(
      textGraph,
      textRegistry,
    );
    const hydratedById = new Map(hydrated.map((node) => [node.id, node]));
    const producer = {
      ...hydratedById.get("source")!,
      data: {
        ...hydratedById.get("source")!.data,
        config: { page: 0, col: 4, row: 5, width: 6, height: 7 },
      },
    };
    const preprocess = {
      ...hydratedById.get("preprocess")!,
      data: {
        ...hydratedById.get("preprocess")!.data,
        execution: { status: "succeeded" as const },
        run: {
          node_id: "preprocess",
          status: "succeeded",
          error: null,
          outputs: [
            {
              port: "tiff",
              kind: "single",
              artifacts: [{ ...rasterRef, content_hash: null }],
              value: rasterRef,
            },
          ],
          result_fingerprint: "fp",
          created_at: null,
        } satisfies NonNullable<WorkflowNode["data"]["run"]>,
      },
    };
    const { surfaceById } = buildWorkbenchCellScene({
      workspaceId: "ws",
      document: textGraph,
      registry: textRegistry,
      presentation: {
        views: [],
        viewers: [
          {
            id: "regions",
            position: { x: 0, y: 0 },
            artifact_ref: {
              artifact_id: "regions",
              artifact_type: "ocr.tiff_text_regions",
              schema_version: 1,
            },
            mode: "artifact",
          },
        ],
        links: [
          {
            id: "feed",
            source_node_id: "source",
            source_port_name: "result",
            target_viewer_id: "regions",
          },
        ],
        annotations: [],
        bindings: [],
      },
      nodes: [producer, hydratedById.get("target")!, preprocess],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerEdges: viewers.edges,
      artifactViewerNodes: viewers.nodes,
      onOperatorConfigChange: () => {},
    });
    const surface = surfaceById.regions;
    assert(surface?.kind === "artifact");
    expect(surface.tiffText?.linkedWindow).toMatchObject({
      artifactId: "raster",
      artifactType: "image.virtual_raster",
      schemaVersion: 1,
      selection: {
        window: { page: 0, col: 4, row: 5, width: 6, height: 7 },
      },
    });
  });

  it.each(["idle", "running"] as const)(
    "keeps the previous input regions for recognition while detection is %s",
    (status) => {
      const regions = {
        artifact_id: "detected",
        artifact_type: "ocr.tiff_text_regions",
        schema_version: 1,
      };
      const detect: WorkflowNode = {
        ...targetNode,
        data: {
          ...targetNode.data,
          execution: { status },
          run: {
            ...run,
            node_id: targetNode.id,
            outputs: [
              {
                port: "regions",
                kind: "single",
                artifacts: [{ ...regions, content_hash: null }],
                value: regions,
              },
            ],
          },
        },
      };
      const recognize: WorkflowNode = {
        ...sourceNode,
        data: {
          ...sourceNode.data,
          spec: {
            ...spec,
            operator_id: "ocr.recognize_tiff_text",
            outputs: [
              {
                ...output,
                artifact_type: {
                  id: "ocr.tiff_recognized_text",
                  schema_version: 1,
                },
              },
            ],
          },
        },
      };
      const document: AuthoredGraphDocument = {
        ...graph,
        edges: [
          {
            id: "regions",
            from_node: detect.id,
            from_port: "regions",
            to_node: recognize.id,
            to_port: "regions",
            collection_mode: "direct",
            enabled: true,
            conversion_path: [],
          },
        ],
      };

      const scene = buildWorkbenchCellScene({
        workspaceId: "ws",
        document,
        registry,
        presentation: pictures,
        nodes: [recognize, detect],
        nodeInstanceStates: {},
        collapsedAppendices: new Set(),
        canRun: true,
        artifactViewerEdges: pictureViewers.edges,
        artifactViewerNodes: pictureViewers.nodes,
      });

      expect(scene.surfaceById.follow).toMatchObject({
        tiffText: { recognized: true, inputRegionsUrl: url("detected") },
      });
    },
  );

  it("shows a linked TIFF on a text card before its producer runs", () => {
    const textType = { id: "ocr.tiff_text_regions", schema_version: 1 };
    const textSpec: NodeSpec = {
      ...spec,
      operator_id: "ocr.detect_tiff_text",
      outputs: [{ ...output, artifact_type: textType }],
    };
    const textRegistry: NodeRegistry = { ...registry, nodes: [spec, textSpec] };
    const textGraph: AuthoredGraphDocument = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.id === "source"
          ? { ...node, operator_id: textSpec.operator_id }
          : node,
      ),
      origins: [
        {
          id: "fed-tiff",
          to_node: "source",
          to_port: "tiff",
          collection_mode: "direct",
          conversion_path: [],
          value: {
            artifact_id: "scan",
            artifact_type: "file.tiff",
            schema_version: 1,
          },
        },
      ],
    };
    const waiting: GraphPresentation = {
      views: [],
      viewers: [
        {
          id: "regions",
          position: { x: 0, y: 0 },
          artifact_ref: null,
          mode: "artifact",
        },
      ],
      links: [
        {
          id: "feed",
          source_node_id: "source",
          source_port_name: "result",
          target_viewer_id: "regions",
        },
      ],
      annotations: [],
      bindings: [],
    };
    const { nodes: hydrated } = hydrateAuthoredGraphDocument(
      textGraph,
      textRegistry,
    );
    const textSource = hydrated.find((node) => node.id === "source");
    const textTarget = hydrated.find((node) => node.id === "target");
    assert(textSource && textTarget);
    const producer = {
      ...textSource,
      data: {
        ...textSource.data,
        config: { page: 0, col: 4, row: 5, width: 6, height: 7 },
      },
    };
    const thumb = imageThumbnailUrl(imagePath("ws", "scan"), 0);
    const viewers = artifactViewersFromPresentation(waiting);
    const input = {
      workspaceId: "ws",
      document: textGraph,
      registry: textRegistry,
      presentation: waiting,
      nodes: [producer, textTarget],
      nodeInstanceStates: {},
      collapsedAppendices: new Set<string>(),
      canRun: true,
      artifactViewerEdges: viewers.edges,
      artifactViewerNodes: viewers.nodes,
      imageNaturalSizes: new Map([[thumb, { width: 1200, height: 1600 }]]),
      onOperatorConfigChange: () => {},
    };
    const { graph: fitted, surfaceById } = buildWorkbenchCellScene(input);
    const surface = surfaceById.regions;
    assert(surface?.kind === "artifact");
    expect(surface.previewKind).toBe("tiff-text");
    expect(surface.artifact).toBeUndefined();
    expect(surface.workspaceId).toBe("ws");
    expect(surface.tiffText).toMatchObject({
      url: null,
      recognized: false,
      linkedWindow: {
        artifactId: "scan",
        selection: {
          window: { page: 0, col: 4, row: 5, width: 6, height: 7 },
        },
      },
    });
    const card = fitted.cards.find((item) => item.id === "regions");
    expect(card?.widthCells).toBe(10);
    expect(card?.heightCells).toBe(14);

    // A producer with no TIFF input links no window. Its card still gets the
    // surface that keeps the last scan open.
    const unlinked = buildWorkbenchCellScene({
      ...input,
      document: { ...textGraph, origins: [] },
    }).surfaceById.regions;
    assert(unlinked?.kind === "artifact");
    expect(unlinked.tiffText).toEqual({ url: null, recognized: false });

    const recognition = buildWorkbenchCellScene({
      ...input,
      nodes: [
        {
          ...producer,
          data: {
            ...producer.data,
            spec: {
              ...textSpec,
              outputs: [
                {
                  ...output,
                  artifact_type: {
                    id: "ocr.tiff_recognized_text",
                    schema_version: 1,
                  },
                },
              ],
            },
          },
        },
        textTarget,
      ],
      document: {
        ...textGraph,
        origins: [
          {
            id: "fed-regions",
            to_node: "source",
            to_port: "regions",
            collection_mode: "direct",
            conversion_path: [],
            value: {
              artifact_id: "detected",
              artifact_type: "ocr.tiff_text_regions",
              schema_version: 1,
            },
          },
        ],
      },
    }).surfaceById.regions;
    assert(recognition?.kind === "artifact");
    expect(recognition.artifact).toBeUndefined();
    expect(recognition.tiffText).toEqual({
      url: null,
      recognized: true,
      inputRegionsUrl: artifactInlineContentUrl("ws", "detected"),
    });
  });

  it("shows what a following card's run produced", () => {
    expect(build("ws").surfaceById.follow).toMatchObject({
      previewKind: "image",
      artifactTypeId: "file.png",
      imageUrl: plate("live"),
    });
  });

  it("gives a sequence its first picture and the next two", () => {
    const pages = build("ws").surfaceById.pages;
    expect(pages).toMatchObject({
      imageUrl: plate("s1"),
      stackImageUrls: [peek("s2"), peek("s3")],
      itemCount: 4,
    });
  });

  it("names a single artifact's card after its Library file", () => {
    const libraryItem = (
      id: string,
      name: string,
      originalFilename: string | null,
      byteSize: number,
    ): PlacedLibraryItem => ({
      artifact: {
        artifact_id: id,
        artifact_type: "file.jpeg",
        schema_version: 1,
        sha256: `hash-${id}`,
        content_url: `/v1/artifacts/${id}/content`,
        content_type: "image/jpeg",
        byte_size: byteSize,
        download_formats: [],
        metadata: {},
      },
      name,
      provenance: {
        source: "upload",
        call_path: [],
        saved_at: "2026-11-20T12:00:00Z",
        original_filename: originalFilename,
      },
      folder_id: null,
    });
    const library = new Map([
      ["j", libraryItem("j", "Amalfi", "amalfi.jpg", 248_000)],
      ["p 1", libraryItem("p 1", "harbour", null, 900)],
      ["s1", libraryItem("s1", "page-1", "page-1.png", 10)],
    ]);
    const { surfaceById } = build("ws", library);
    expect(surfaceById.jpeg).toMatchObject({
      filename: "amalfi.jpg",
      byteSizeLabel: "242 KB",
      inLibrary: true,
    });
    // Without an upload's original filename, the Library's own name.
    expect(surfaceById.png).toMatchObject({
      filename: "harbour",
      byteSizeLabel: "900 B",
    });
    // A sequence has no one file name, so it keeps its count.
    expect(surfaceById.pages).not.toHaveProperty("filename");
    // A file the Library does not hold keeps the feed's port name.
    expect(surfaceById.follow).toMatchObject({ filename: "result" });
    expect(build("ws").surfaceById.jpeg).not.toHaveProperty("filename");
  });

  it("lists every item of a sequence for its spread", () => {
    const library = new Map<string, PlacedLibraryItem>([
      [
        "s2",
        {
          artifact: {
            artifact_id: "s2",
            artifact_type: "file.png",
            schema_version: 1,
            sha256: "hash-s2",
            content_url: "/v1/artifacts/s2/content",
            content_type: "image/png",
            byte_size: 10,
            download_formats: [],
            metadata: {},
          },
          name: "page-2",
          provenance: {
            source: "upload",
            call_path: [],
            saved_at: "2026-11-20T12:00:00Z",
            original_filename: "page-2.png",
          },
          folder_id: null,
        },
      ],
    ]);
    expect(build("ws", library).surfaceById.pages).toMatchObject({
      workspaceId: "ws",
      stackItems: [
        {
          artifactId: "s1",
          artifact: {
            artifact_id: "s1",
            artifact_type: "file.png",
            schema_version: 1,
          },
          imageUrl: url("s1"),
          thumbnailUrl: artifactThumbnailUrl("ws", "s1", 512),
          label: "#1",
        },
        {
          artifactId: "s2",
          artifact: {
            artifact_id: "s2",
            artifact_type: "file.png",
            schema_version: 1,
          },
          imageUrl: url("s2"),
          thumbnailUrl: artifactThumbnailUrl("ws", "s2", 512),
          label: "page-2.png",
          byteSizeLabel: "10 B",
        },
        {
          artifactId: "s3",
          artifact: {
            artifact_id: "s3",
            artifact_type: "file.png",
            schema_version: 1,
          },
          imageUrl: url("s3"),
          thumbnailUrl: artifactThumbnailUrl("ws", "s3", 512),
          label: "#3",
        },
        {
          artifactId: "s4",
          artifact: {
            artifact_id: "s4",
            artifact_type: "file.png",
            schema_version: 1,
          },
          imageUrl: url("s4"),
          thumbnailUrl: artifactThumbnailUrl("ws", "s4", 512),
          label: "#4",
        },
      ],
    });
    // Without a workspace the tiles keep their names and drop the pictures.
    expect(build(null).surfaceById.pages).toMatchObject({
      stackItems: [
        { artifactId: "s1", imageUrl: null, thumbnailUrl: null, label: "#1" },
        { artifactId: "s2", imageUrl: null, label: "#2" },
        { artifactId: "s3", imageUrl: null, label: "#3" },
        { artifactId: "s4", imageUrl: null, label: "#4" },
      ],
    });
    // A single card has no spread.
    expect(build("ws").surfaceById.png).not.toHaveProperty("stackItems");
  });

  it("paints nothing without a workspace to ask", () => {
    const { surfaceById } = build(null);
    expect(surfaceById.png).not.toHaveProperty("imageUrl");
    expect(surfaceById.follow).not.toHaveProperty("imageUrl");
  });

  it("populates page rasters, stack peeks, and read-only page items for a multi-page PDF", () => {
    const pdfRegistry: NodeRegistry = {
      ...registry,
      artifact_types: [
        ...registry.artifact_types,
        pictureType("file.pdf", "pdf"),
      ],
    };
    const pdfCard = {
      id: "pdf-card",
      type: "grafyArtifactViewerNode" as const,
      position: { x: 0, y: 0 },
      data: {
        layout: null,
        mode: null,
        artifactRef: {
          artifact_id: "doc-1",
          artifact_type: "file.pdf",
          schema_version: 1,
        },
      },
    };
    const retried: string[] = [];
    const onRetryPdfInfo = (artifactId: string) => {
      retried.push(artifactId);
    };
    const ready = buildWorkbenchCellScene({
      workspaceId: "ws",
      document: { ...graph, nodes: [], edges: [] },
      registry: pdfRegistry,
      presentation: {
        views: [],
        bindings: [],
        viewers: [
          {
            id: "pdf-card",
            position: { x: 0, y: 0 },
            artifact_ref: {
              artifact_id: "doc-1",
              artifact_type: "file.pdf",
              schema_version: 1,
            },
          },
        ],
        links: [],
        annotations: [],
      },
      nodes: [],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerNodes: [pdfCard],
      artifactViewerEdges: [],
      pdfPageInfos: new Map([["doc-1", { status: "ready", pageCount: 4 }]]),
      onRetryPdfInfo,
    });
    expect(ready.surfaceById["pdf-card"]).toMatchObject({
      previewKind: "pdf",
      imageUrl: artifactThumbnailUrl("ws", "doc-1", 1024, 0),
      stackImageUrls: [
        artifactThumbnailUrl("ws", "doc-1", 256, 1),
        artifactThumbnailUrl("ws", "doc-1", 256, 2),
      ],
      stackItems: [
        {
          artifactId: "doc-1:page-0",
          // The focus view pages through the stored rasters, not thumbnails.
          imageUrl: expect.stringContaining(
            "/v1/workspaces/ws/artifacts/doc-1/pdf/pages/0",
          ),
          label: "Page 1",
        },
        { artifactId: "doc-1:page-1", label: "Page 2" },
        { artifactId: "doc-1:page-2", label: "Page 3" },
        { artifactId: "doc-1:page-3", label: "Page 4" },
      ],
    });
    expect(ready.surfaceById["pdf-card"]).not.toHaveProperty("itemCount");

    const failed = buildWorkbenchCellScene({
      workspaceId: "ws",
      document: { ...graph, nodes: [], edges: [] },
      registry: pdfRegistry,
      presentation: {
        views: [],
        bindings: [],
        viewers: [
          {
            id: "pdf-card",
            position: { x: 0, y: 0 },
            artifact_ref: {
              artifact_id: "doc-1",
              artifact_type: "file.pdf",
              schema_version: 1,
            },
          },
        ],
        links: [],
        annotations: [],
      },
      nodes: [],
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
      canRun: true,
      artifactViewerNodes: [pdfCard],
      artifactViewerEdges: [],
      pdfPageInfos: new Map([
        [
          "doc-1",
          { status: "error", message: "This file cannot be displayed." },
        ],
      ]),
      onRetryPdfInfo,
    });
    const failedSurface = failed.surfaceById["pdf-card"];
    expect(failedSurface).toMatchObject({
      previewKind: "pdf",
      imageUrl: null,
      previewError: { message: "This file cannot be displayed." },
    });
    if (failedSurface?.kind === "artifact") {
      failedSurface.previewError?.onRetry?.();
    }
    expect(retried).toEqual(["doc-1"]);
  });
});

describe("planWorkbenchCanvasCleanup", () => {
  it("plans left-to-right cleanup with live node state and restores via buildCleanupUndoPlan", () => {
    const scrambled: AuthoredGraphDocument = {
      ...graph,
      agents: [],
      nodes: [
        { ...source, id: "source", position: { x: 920, y: 640 } },
        {
          ...source,
          id: "target",
          position: { x: 80, y: 40 },
          input_plugs: [{ port: "items", id: "plug-a" }],
          artifact_type_bindings: [{ variable: "T", artifact_type: type }],
        },
      ],
      edges: [
        {
          id: "edge-1",
          from_node: "source",
          from_port: "result",
          to_node: "target",
          to_port: "items",
          to_plug: "plug-a",
          enabled: true,
          collection_mode: "direct",
          projection: null,
          conversion_path: [],
          route_offset: { x: 75, y: -25 },
        },
      ],
    };
    const hydrated = hydrateAuthoredGraphDocument(scrambled, registry);
    const viewers = artifactViewersFromPresentation({
      views: [],
      viewers: [
        {
          id: "card-stray",
          position: { x: 1400, y: 900 },
          layout: { width: 900, body_height: 700 },
          mode: "artifact",
          artifact_ref: artifact,
        },
      ],
      links: [],
      bindings: [],
      annotations: [],
    });

    const plan = planWorkbenchCanvasCleanup({
      workspaceId: "ws-1",
      document: scrambled,
      artifactViewers: viewers,
      registry,
      nodes: hydrated.nodes,
      nodeInstanceStates: {},
      collapsedAppendices: new Set(),
    });

    expect(plan.changed).toBe(true);
    expect(plan.affectedCardCount).toBe(3);
    expect(plan.experimentCount).toBe(1);
    const moveCmd = plan.graphCommands.find((cmd) => cmd.kind === "move_nodes");
    assert(moveCmd && moveCmd.kind === "move_nodes");
    const sourcePos = moveCmd.positions.find((p) => p.node_id === "source");
    const targetPos = moveCmd.positions.find((p) => p.node_id === "target");
    assert(sourcePos && targetPos);
    expect(sourcePos.x).toBeLessThan(targetPos.x);

    const movedDocument: AuthoredGraphDocument = {
      ...scrambled,
      nodes: scrambled.nodes.map((node) => {
        const moved = moveCmd.positions.find((p) => p.node_id === node.id);
        return moved ? { ...node, position: { x: moved.x, y: moved.y } } : node;
      }),
      edges: scrambled.edges.map((edge) => ({ ...edge, route_offset: null })),
    };
    const undo = buildCleanupUndoPlan(
      movedDocument,
      plan.nextArtifactViewers,
      plan.undoSnapshot,
    );
    expect(undo.changed).toBe(true);
    expect(undo.nextArtifactViewers.nodes[0]?.position).toEqual({
      x: 1400,
      y: 900,
    });
    expect(undo.nextArtifactViewers.nodes[0]?.data.layout).toMatchObject({
      width: 900,
      bodyHeight: 700,
    });
  });
});
