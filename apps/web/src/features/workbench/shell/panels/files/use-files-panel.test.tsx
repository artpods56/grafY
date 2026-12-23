// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { libraryFoldersApi, type GraphDefinition } from "@/lib/api";
import { createWorkflowNodeData } from "../../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../../test-fixtures";
import type { ProjectFilesModel } from "./project-files-model";
import { listGraphInstances } from "@/lib/api/runs";
import { renderHook } from "../../../test/renderHook";
import { useFilesPanel, type FilesPanelInput } from "./use-files-panel";

const position = { x: 120, y: 80 };
const spec = nodeSpecFixture({
  operator_id: "match-places",
  title: "Match places",
  outputs: [
    artifactPortFixture({ name: "rows", title: "Places", direction: "output" }),
  ],
});

function definition(id: string, title: string): GraphDefinition {
  return {
    id,
    name: id,
    document: {
      schema_version: 7,
      agents: [],
      edges: [],
      origins: [],
      nodes: [
        {
          id: "matcher",
          operator_id: spec.operator_id,
          operator_version: 1,
          kind: "builtin",
          input_plugs: [],
          artifact_type_bindings: [],
          position,
        },
      ],
      presentation: {
        annotations: [],
        bindings: [],
        views: [],
        viewers: [
          { id: "output", position, title },
          { id: "disconnected", position, title: "Unlinked card" },
          {
            id: "scan",
            position,
            title: "Map sheet",
            artifact_ref: {
              artifact_id: "5687b796-2f4d-40c3-b43c-8e4d60f8e6e5",
              artifact_type: "file.jpeg",
              schema_version: 1,
            },
          },
        ],
        links: [
          {
            id: "places-link",
            source_node_id: "matcher",
            source_port_name: "rows",
            target_viewer_id: "output",
          },
        ],
      },
    },
  };
}

it("reads the live canvas and preserves named outputs and fixed sources from older saved definitions", () => {
  const graphs = [
    definition("main", "Old title"),
    definition("lookup", "Mogilev 1850"),
  ];
  const snapshot = JSON.stringify(graphs);
  const read = vi.fn<(model: ProjectFilesModel) => void>();
  const noop = () => undefined;
  function ReadData() {
    const { model } = useFilesPanel({
      workspaceId: "workspace",
      projectId: "project",
      openGraphId: "main",
      graphs,
      openNodes: [
        { id: "matcher", position, data: createWorkflowNodeData(spec) },
      ],
      openOrigins: [],
      openCards: [
        {
          id: "output",
          position,
          data: { mode: null, layout: null, title: "Approved places" },
        },
        { id: "unnamed", position, data: { mode: null, layout: null } },
        {
          id: "unlinked",
          position,
          data: { mode: null, layout: null, title: "Scratch" },
        },
      ],
      openLinks: ["output", "unnamed"].map((target) => ({
        id: target,
        source: "matcher",
        target,
        data: { sourcePortName: "rows" },
      })),
      instanceStates: {},
      statesLoaded: true,
      itemsOf: () => null,
      registry: {
        nodes: [spec],
        areas: [],
        artifact_types: [],
        artifact_conversions: [],
        packs: [],
        plugins: [],
        tasks: [],
      },
      refreshToken: 0,
      canEdit: true,
      offline: false,
      uploading: null,
      placeItems: noop,
      showCard: noop,
      showStep: noop,
      openGraph: noop,
      addFiles: noop,
      addFolder: null,
      useInStep: noop,
    });
    read(model);
    return null;
  }
  renderToStaticMarkup(<ReadData />);
  const model = read.mock.calls[0]?.[0];
  expect(model?.count).toBe(3);
  expect(
    model?.sections.map((section) =>
      section.results.map(({ name, origin }) => [name, origin]),
    ),
  ).toEqual([
    [["Approved places", "Match places · Places"]],
    [["Mogilev 1850", "Match places · Places"]],
  ]);
  expect(model?.sections[0]?.nameable.map((choice) => choice.cardId)).toEqual([
    "unnamed",
  ]);
  expect(model?.sections[1]?.unused.map((source) => source.cardId)).toEqual([
    "scan",
  ]);
  expect(JSON.stringify(graphs)).toBe(snapshot);
});

vi.mock("@/lib/api/runs", () => ({ listGraphInstances: vi.fn() }));

it("reads each other Graph once on room ready and again on a later push", async () => {
  vi.spyOn(libraryFoldersApi, "listTree").mockResolvedValue({
    items: [],
    folders: [],
  });
  const list = vi
    .mocked(listGraphInstances)
    .mockResolvedValue({ instances: [] });
  const noop = () => undefined;
  const initial: FilesPanelInput = {
    workspaceId: "workspace",
    projectId: "project",
    openGraphId: null,
    graphs: [],
    openNodes: [],
    openOrigins: [],
    openCards: [],
    openLinks: [],
    instanceStates: {},
    statesLoaded: false,
    itemsOf: () => null,
    registry: null,
    refreshToken: 1,
    canEdit: true,
    offline: false,
    uploading: null,
    placeItems: noop,
    showCard: noop,
    showStep: noop,
    openGraph: noop,
    addFiles: noop,
    addFolder: null,
    useInStep: noop,
  };
  const hook = await renderHook(useFilesPanel, initial);
  const ready = {
    ...initial,
    openGraphId: "main",
    refreshToken: 2,
    statesLoaded: true,
    graphs: ["main", "lookup", "places"].map((id) => definition(id, id)),
  };

  await hook.rerender(ready);

  expect(list.mock.calls.map((call) => call[2])).toEqual(["lookup", "places"]);

  await hook.rerender({ ...ready, refreshToken: 3 });

  expect(list.mock.calls.map((call) => call[2])).toEqual([
    "lookup",
    "places",
    "lookup",
    "places",
  ]);
});
