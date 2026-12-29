// @vitest-environment jsdom

import { assert, expect, it, vi } from "vitest";
import type { CanvasOrigin, PlacedLibraryItem } from "@/lib/api";
import { cardLayerFromCanvas } from "../../artifacts/card-presentation";
import { artifactOriginConnections } from "../../artifacts/artifact-connections";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import { applyGraphCommandNormalized } from "../../authoring/graph-document";
import { createWorkflowNodeData } from "../../authoring/types";
import { CellCanvas } from "../../cell-canvas/CellCanvas";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { cleanup, click, render } from "../dialogs/test-render";
import {
  buildWorkbenchCellScene,
  partitionCellRemovals,
} from "../workbench-cell-canvas";
import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";

import { snapshotDelete } from "../commands/delete-undo";

const scan = {
  artifact_id: "a",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const spec = nodeSpecFixture({
  operator_id: "image.select_tiff_window",
  inputs: [
    artifactPortFixture({
      name: "tiff",
      title: "Scan",
      direction: "input",
      artifact_type: { id: "file.tiff", schema_version: 1 },
    }),
  ],
});
const step = {
  id: "area",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(spec),
};
const origin: CanvasOrigin = {
  id: "origin-0001",
  role: "constant",
  to_node: "area",
  to_port: "tiff",
  source_card_ids: null,
  value: scan,
  collection_mode: "direct",
  conversion_path: [],
};
const item: PlacedLibraryItem = {
  artifact: {
    ...scan,
    sha256: null,
    content_url: "/scan",
    content_type: "image/tiff",
    byte_size: 100,
    download_formats: [],
    metadata: {},
  },
  name: "file.tiff@1",
  folder_id: null,
  provenance: {
    source: "upload",
    original_filename: "survey sheet 1894.tif",
    call_path: [],
    saved_at: "2026-01-01T00:00:00Z",
  },
};
const project: AuthoredGraphDocument = {
  name: "Survey",
  ...emptyCanvasDocument(),
  nodes: [addNodeCommand(step.id, step.data, step.position).node],
  origins: [origin],
};
function sceneFor(
  doc: AuthoredGraphDocument,
  library: PlacedLibraryItem[] = [],
) {
  const layer = cardLayerFromCanvas(doc);
  const links = artifactOriginConnections(
    layer.nodes,
    layer.edges,
    [step],
    doc.origins,
  );
  const scene = buildWorkbenchCellScene({
    document: doc,
    registry: {
      nodes: [spec],
      artifact_types: [
        {
          key: { id: "file.tiff", schema_version: 1 },
          title: "TIFF image",
          authorable: false,
          preview_kind: "tiff",
          bundle: { format: "inline-json", version: 1 },
          export_formats: [],
          field_projections: [],
          payload_schema: {},
        },
      ],
      artifact_conversions: [],
      areas: [],
      tasks: [],
      packs: [],
      plugins: [],
    },
    nodes: [step],
    nodeInstanceStates: {},
    collapsedAppendices: new Set(),
    canRun: true,
    artifactCardNodes: layer.nodes,
    artifactCardEdges: layer.edges,
    artifactOriginEdges: links,
    libraryItemsByArtifactId: new Map(
      library.map((entry) => [entry.artifact.artifact_id, entry]),
    ),
  });
  return { ...scene, links, layer };
}

it("draws a named source wired to Scan for an existing direct origin and removes it on disconnect", ({
  onTestFinished,
}) => {
  const before = structuredClone(project);
  const { graph, surfaceById, layer, links } = sceneFor(project, [item]);
  const select = vi.fn();
  onTestFinished(cleanup);

  render(
    <CellCanvas
      graph={graph}
      surfaceById={surfaceById}
      onSelectEdgeAttachment={select}
    />,
  );

  expect(
    document
      .querySelector('[data-port-id="tiff"]')
      ?.getAttribute("data-port-connected"),
  ).toBe("true");
  const source = document.querySelector<HTMLElement>("[data-origin-source]");
  expect(source?.textContent).toContain("survey sheet 1894.tif");
  expect(graph.pipes).toMatchObject([
    {
      sourceCardId: source?.dataset.originSource,
      targetCardId: "area",
      targetPortId: "tiff",
    },
  ]);
  expect(project).toEqual(before);

  const button = source?.querySelector("button");
  assert(button);
  click(button);

  expect(select).toHaveBeenCalledWith(graph.pipes[0]!.id, expect.anything());

  const cut = partitionCellRemovals(
    [],
    [graph.pipes[0]!.id],
    project,
    layer,
    links,
  );
  const after = cut.graphCommands.reduce(applyGraphCommandNormalized, project);
  const refreshed = sceneFor(after);

  expect(snapshotDelete(project, after)?.pipeCount).toBe(1);
  expect(after.origins).toEqual([]);
  expect(refreshed.graph.pipes).toEqual([]);
  expect(refreshed.graph.cards.map((card) => card.id)).toEqual(["area"]);
});

const card = {
  id: "card-a",
  position: { x: -500, y: 0 },
  source: { kind: "artifact", artifact_ref: scan },
} as const;

it.each([
  { owners: ["card-b"], expected: "card-b" },
  { owners: null, expected: "card-a" },
])(
  "uses just one saved card when owners are $owners",
  ({ owners, expected }) => {
    const doc = {
      ...project,
      cards: [card, { ...card, id: "card-b" }],
      origins: [{ ...origin, source_card_ids: owners }],
    };

    const { graph } = sceneFor(doc);

    expect(graph.cards.some((card) => card.originSource)).toBe(false);
    expect(graph.pipes).toMatchObject([
      { sourceCardId: expected, targetPortId: "tiff" },
    ]);
  },
);

it("refreshes the file name without changing the link or claiming a card with the same file", () => {
  const doc = {
    ...project,
    cards: [card],
    origins: [{ ...origin, source_card_ids: [null] }],
  };
  const initial = sceneFor(doc);

  const loaded = sceneFor(doc, [item]);
  const renamed = sceneFor(doc, [{ ...item, name: "Revised.tif" }]);

  expect(initial.graph.pipes).toHaveLength(1);
  expect(initial.graph.pipes[0]?.sourceCardId).not.toBe(card.id);
  expect(renamed.graph.pipes).toEqual(initial.graph.pipes);
  expect(
    loaded.graph.cards.find((card) => card.originSource)?.originSource?.names,
  ).toEqual(["survey sheet 1894.tif"]);
  expect(
    renamed.graph.cards.find((card) => card.originSource)?.originSource?.names,
  ).toEqual(["Revised.tif"]);
});

const second = { ...scan, artifact_id: "b" };
const list = {
  artifact_type: "file.tiff",
  schema_version: 1,
  item_refs: [scan, scan, second],
  ordered: true,
  index_key: "order_index",
  metadata: { year: 1894 },
};
const mixed = {
  ...project,
  cards: [card],
  origins: [
    {
      ...origin,
      value: list,
      source_card_ids: [null, card.id, null],
      collection_mode: "map" as const,
    },
  ],
};

it("disconnects only the direct entries of a mapped list with duplicate references", () => {
  const { graph, layer, links } = sceneFor(mixed, [
    item,
    {
      ...item,
      name: "South.tif",
      artifact: { ...item.artifact, artifact_id: "b" },
    },
  ]);
  const source = graph.cards.find((card) => card.originSource)?.originSource;
  assert(source);
  expect(source.names).toEqual(["survey sheet 1894.tif", "South.tif"]);
  expect(graph.pipes).toHaveLength(2);

  const cut = partitionCellRemovals([], [source.pipeId], mixed, layer, links);
  const after = cut.graphCommands.reduce<AuthoredGraphDocument>(
    applyGraphCommandNormalized,
    mixed,
  );

  expect(after.origins).toMatchObject([
    {
      collection_mode: "map",
      value: { ...list, item_refs: [scan] },
      source_card_ids: [card.id],
    },
  ]);
  expect(sceneFor(after).graph.pipes).toMatchObject([
    { sourceCardId: card.id },
  ]);
});

it("keeps the direct list in order when its other contributor is deleted", () => {
  const { layer, links } = sceneFor(mixed);

  const cut = partitionCellRemovals([card.id], [], mixed, layer, links);
  const after = cut.graphCommands.reduce<AuthoredGraphDocument>(
    applyGraphCommandNormalized,
    mixed,
  );
  const refreshed = sceneFor(after);

  expect(after.origins).toMatchObject([
    {
      value: { ...list, item_refs: [scan, second] },
      source_card_ids: [null, null],
    },
  ]);
  expect(refreshed.graph.pipes).toHaveLength(1);
  expect(refreshed.graph.pipes[0]?.sourceCardId).toBe(
    refreshed.graph.cards.find((card) => card.originSource)?.id,
  );
});

it.each([
  ["table.apply_decisions", "decisions"],
  ["sequence.apply_corrections", "corrected"],
  ["value.apply_correction", "corrected"],
  ["value.integer", "config.value"],
])("leaves %s / %s in its existing editor", (operator_id, name) => {
  const local = nodeSpecFixture({
    operator_id,
    inputs: [artifactPortFixture({ name, direction: "input" })],
  });
  const target = { ...step, data: createWorkflowNodeData(local) };

  const edges = artifactOriginConnections(
    [],
    [],
    [target],
    [{ ...origin, to_port: name }],
  );

  expect(edges).toEqual([]);
});
