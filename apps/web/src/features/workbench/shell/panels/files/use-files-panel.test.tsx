// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { libraryFoldersApi, type CanvasGraph } from "@/lib/api";
import { createWorkflowNodeData } from "../../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../../test-fixtures";
import type { ProjectFilesModel } from "./project-files-model";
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

function graph(id: string, name: string): CanvasGraph {
  return { id, name, color: "#475569" };
}

it("reads the live canvas and keeps named outputs of every Graph", () => {
  const graphs = [graph("main", "Main"), graph("lookup", "Lookup")];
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
        {
          id: "matcher",
          graphId: "main",
          position,
          data: createWorkflowNodeData(spec),
        },
        {
          id: "lookup-matcher",
          graphId: "lookup",
          position,
          data: createWorkflowNodeData(spec),
        },
      ],
      openOrigins: [],
      openCards: [
        {
          id: "output",
          graphId: "main",
          position,
          data: { mode: null, layout: null, title: "Approved places" },
        },
        {
          id: "unnamed",
          graphId: "main",
          position,
          data: { mode: null, layout: null },
        },
        {
          id: "unlinked",
          graphId: "main",
          position,
          data: { mode: null, layout: null, title: "Scratch" },
        },
        {
          id: "lookup-output",
          graphId: "lookup",
          position,
          data: { mode: null, layout: null, title: "Mogilev 1850" },
        },
        {
          id: "scan",
          graphId: "lookup",
          position,
          data: {
            mode: null,
            layout: null,
            title: "Map sheet",
            artifactRef: {
              artifact_id: "5687b796-2f4d-40c3-b43c-8e4d60f8e6e5",
              artifact_type: "file.jpeg",
              schema_version: 1,
            },
          },
        },
      ],
      openLinks: [
        {
          id: "output",
          source: "matcher",
          target: "output",
          data: { sourcePortName: "rows" },
        },
        {
          id: "unnamed",
          source: "matcher",
          target: "unnamed",
          data: { sourcePortName: "rows" },
        },
        {
          id: "lookup-output",
          source: "lookup-matcher",
          target: "lookup-output",
          data: { sourcePortName: "rows" },
        },
      ],
      instanceStates: {},
      statesLoaded: true,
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

it("reads every Graph of the live canvas without a per-Graph instance list", async () => {
  vi.spyOn(libraryFoldersApi, "listTree").mockResolvedValue({
    items: [],
    folders: [],
  });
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
    graphs: ["main", "lookup", "places"].map((id) => graph(id, id)),
    openNodes: ["main", "lookup", "places"].map((id) => ({
      id: `${id}-matcher`,
      graphId: id,
      position,
      data: createWorkflowNodeData(spec),
    })),
    openCards: ["lookup", "places"].map((id) => ({
      id: `${id}-output`,
      graphId: id,
      position,
      data: { mode: null, layout: null, title: id },
    })),
    openLinks: ["lookup", "places"].map((id) => ({
      id: `${id}-output`,
      source: `${id}-matcher`,
      target: `${id}-output`,
      data: { sourcePortName: "rows" },
    })),
  };

  await hook.rerender(ready);

  expect(
    hook.result.current.model.sections.map((section) => section.graphId),
  ).toEqual(["main", "lookup", "places"]);
  expect(
    hook.result.current.model.sections.flatMap((section) =>
      section.results.map((result) => result.name),
    ),
  ).toEqual(["lookup", "places"]);
});
