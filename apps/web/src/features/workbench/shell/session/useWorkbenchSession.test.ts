// @vitest-environment jsdom

import { act } from "react";
import { expect, it, vi } from "vitest";

import type { NodeRegistry } from "@/lib/api";
import { presentationFromCardLayer } from "@/features/workbench/artifacts/card-presentation";
import { createAnnotationNode } from "@/features/workbench/authoring/annotations";
import { addNodeCommand } from "@/features/workbench/authoring/graph-document-adapter";
import { savedGraphExecutionFingerprint } from "@/features/workbench/authoring/saved-graph";
import { createWorkflowNodeData } from "@/features/workbench/authoring/types";
import type { CanvasSelection } from "@/features/workbench/authoring/workbench-canvas-selection";
import { useCanvasScene } from "@/features/workbench/shell/canvas-host/useCanvasScene";
import { useRunFlow } from "@/features/workbench/shell/run/use-run-flow";
import { useWorkbenchSession } from "@/features/workbench/shell/session/useWorkbenchSession";
import { renderHook } from "@/features/workbench/test/renderHook";
import {
  artifactPortFixture,
  nodeSpecFixture,
} from "@/features/workbench/test-fixtures";

const spec = nodeSpecFixture({
  operator_id: "test.step",
  inputs: [artifactPortFixture({ name: "in", direction: "input" })],
  outputs: [artifactPortFixture({ name: "out", direction: "output" })],
});
const registry: NodeRegistry = {
  nodes: [spec],
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  artifact_types: [],
  artifact_conversions: [],
};
const sync = {
  projectCatalog: { key: "" },
  activeGraph: null,
  openGraphId: null,
  effectiveProjectId: null,
  localAuthoringEnabled: true,
  callTrail: [],
  projectRoom: {
    activeRuns: [],
    instances: new Map(),
  },
};
vi.mock("@/hooks/use-api", () => ({
  useNodeRegistry: () => ({ data: registry }),
}));
vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({
    workspace: { capabilities: ["create_project"] },
  }),
}));
vi.mock("@/features/workbench/cell-canvas/CanvasLabProvider", () => ({
  useCanvasLab: () => ({ setPanelOpen: vi.fn() }),
}));
vi.mock("@/features/workbench/collaboration/useWorkbenchSyncReducer", () => ({
  useWorkbenchSyncReducer: () => sync,
}));
vi.mock("@/features/workbench/authoring/saved-graph", { spy: true });
vi.mock("swr", () => ({
  default: () => ({}),
  useSWRConfig: () => ({}),
}));

const collapsedAppendices = new Set<string>();
const configSections = {};
function useSessionScene() {
  const session = useWorkbenchSession({
    workspaceId: "workspace",
    workspaceSlug: "workspace",
    projectId: null,
    useMode: false,
  });
  const { authoring, run } = session;
  const scene = useCanvasScene({
    workspaceId: "workspace",
    ...session,
    ...sync,
    ...run,
    authoredDocument: authoring.authoredDocument,
    cardLayer: session.sceneCardLayer,
    nodes: session.sceneNodes,
    edges: session.sceneEdges,
    selectedEdgeIdSet: authoring.selectedEdgeIdSet,
    collapsedAppendices,
    configSections,
    ...session.secrets,
    ...session.permissions,
  });
  const { cropErrors } = useRunFlow({
    ...run,
    windowSizes: session.windowSizes,
    nodes: session.sceneNodes,
    edges: session.sceneEdges,
    origins: authoring.authoredDocument.origins,
    savedNodes: null,
    nodeSecretStatuses: session.secrets.nodeSecretStatuses,
    instanceStates: run.nodeInstanceStates,
    surfaceById: scene.cellScene?.surfaceById ?? {},
    canStart: false,
    draft: true,
    canRunNow: false,
  });
  return { ...session, ...scene, cropErrors };
}

const ref = {
  artifact_id: "file",
  artifact_type: "scalar.text",
  schema_version: 1,
};
const card = {
  id: "card",
  selected: false,
  position: { x: -400, y: 0 },
  data: { layout: null, mode: null, artifactRef: ref },
};
const note = {
  ...createAnnotationNode("text", { x: 0, y: 500 }, "note"),
  selected: false,
};

it("keeps the draft session while another Project's address is held back", async () => {
  const hook = await renderHook(
    (projectId: string | null) =>
      useWorkbenchSession({
        workspaceId: "workspace",
        workspaceSlug: "workspace",
        projectId,
        useMode: false,
      }),
    null as string | null,
  );

  await hook.rerender("project-2");
  const whileHeld = hook.result.current.canvasTargetRef.current;
  await hook.rerender(null);
  const afterStay = hook.result.current.canvasTargetRef.current;

  expect(whileHeld).toEqual({ kind: "draft", sessionId: "1" });
  expect(afterStay).toEqual({ kind: "draft", sessionId: "1" });
});

it("keeps scene, draft presentation and execution inputs stable as selection moves across layers", async () => {
  const { result } = await renderHook(useSessionScene, undefined);
  await act(() => {
    result.current.authoring.replaceDocument({
      name: "Graph",
      nodes: ["a", "b"].map(
        (id, i) =>
          addNodeCommand(id, createWorkflowNodeData(spec), { x: i * 500, y: 0 })
            .node,
      ),
      edges: [
        {
          id: "wire",
          from_node: "a",
          from_port: "out",
          to_node: "b",
          to_port: "in",
          collection_mode: "direct",
          conversion_path: [],
          enabled: true,
        },
      ],
      origins: [
        {
          id: "origin",
          value: ref,
          source_card_ids: [card.id],
          to_node: "a",
          to_port: "in",
          collection_mode: "direct",
          conversion_path: [],
        },
      ],
      agents: [],
    });
    result.current.setCardLayer({
      nodes: [card],
      annotations: [note],
      views: [],
      edges: [],
      bindings: [],
    });
  });
  const before = result.current;
  expect(before.cellScene).toBeTruthy();
  const originId = "artifact-origin:origin:card";
  const selections: CanvasSelection[] = [
    { nodeIds: ["a"] },
    { nodeIds: ["b"] },
    { edgeIds: ["wire"] },
    { edgeIds: [originId] },
    { artifactCardIds: ["card"] },
    { annotationIds: ["note"] },
    { nodeIds: ["a"], artifactCardIds: ["card"], annotationIds: ["note"] },
    {},
  ];
  vi.mocked(savedGraphExecutionFingerprint).mockClear();

  for (const selection of selections) {
    await act(() => result.current.canvasSelection.selectOnly(selection));

    const current = result.current;
    expect(current.nodeCommands.addNodeInputPlug).toBe(
      before.nodeCommands.addNodeInputPlug,
    );
    expect(current.sceneNodes).toBe(before.sceneNodes);
    expect(current.sceneEdges).toBe(before.sceneEdges);
    expect(current.sceneCardLayer).toBe(before.sceneCardLayer);
    expect(current.cellScene).toBe(before.cellScene);
    expect(current.cropErrors).toBe(before.cropErrors);
    expect(current.storedPresentation).toBe(before.storedPresentation);
    expect(current.sharedPresentation).toBe(before.sharedPresentation);
    expect(current.currentExecutionFingerprint).toBe(
      before.currentExecutionFingerprint,
    );
    expect(current.storedPresentation).toEqual(
      presentationFromCardLayer(current.cardLayer),
    );
    expect(current.nodes.filter((n) => n.selected).map((n) => n.id)).toEqual(
      selection.nodeIds ?? [],
    );
    expect(current.edges[0]?.selected).toBe(
      selection.edgeIds?.includes("wire") ?? false,
    );
    expect(current.artifactOriginCanvasEdges[0]?.selected).toBe(
      selection.edgeIds?.includes(originId) ?? false,
    );
    expect(current.cardLayer.nodes[0]?.selected).toBe(
      !!selection.artifactCardIds,
    );
    expect(current.cardLayer.annotations[0]?.selected).toBe(
      !!selection.annotationIds,
    );
    expect(current.selectedNodeIds).toEqual([
      ...(selection.nodeIds ?? []),
      ...(selection.artifactCardIds ?? []),
      ...(selection.annotationIds ?? []),
    ]);
  }
  expect(savedGraphExecutionFingerprint).not.toHaveBeenCalled();
});

const section = createAnnotationNode("section", { x: 0, y: 0 }, "section");

it("leaves an explicitly empty section empty around a card and redraws membership edits", async () => {
  const { result } = await renderHook(useSessionScene, undefined);

  await act(() =>
    result.current.setCardLayer({
      nodes: [{ ...card, position: { x: 25, y: 25 } }],
      annotations: [section],
      views: [],
      edges: [],
      bindings: [],
    }),
  );

  const before = result.current;
  expect(before.cardLayer.annotations[0]?.selected).toBe(true);
  expect(before.storedPresentation.annotations[0]?.member_ids).toEqual([]);
  expect(before.sharedPresentation).toBe(before.storedPresentation);

  await act(() =>
    result.current.setCardLayer((state) => ({
      ...state,
      annotations: state.annotations.map((a) => ({
        ...a,
        data: { ...a.data, memberIds: [card.id] },
      })),
    })),
  );

  expect(result.current.cellScene).not.toBe(before.cellScene);
  expect(result.current.storedPresentation.annotations[0]?.member_ids).toEqual([
    card.id,
  ]);
});

it("drops a member the document no longer holds without losing selection", async () => {
  const { result } = await renderHook(useSessionScene, undefined);
  const grouped = {
    ...section,
    data: { ...section.data, memberIds: ["a", card.id] },
  };
  const document = {
    name: "Graph",
    nodes: [
      addNodeCommand("a", createWorkflowNodeData(spec), { x: 0, y: 0 }).node,
    ],
    edges: [],
    origins: [],
    agents: [],
  };
  await act(() => {
    result.current.authoring.replaceDocument(document);
    result.current.setCardLayer({
      nodes: [card],
      annotations: [grouped],
      views: [],
      edges: [],
      bindings: [],
    });
  });
  const before = result.current.sharedPresentation.annotations[0]?.member_ids;

  await act(() =>
    result.current.authoring.replaceDocument({ ...document, nodes: [] }),
  );

  const current = result.current;
  expect(before).toEqual(["a", card.id]);
  expect(current.cardLayer.annotations[0]).toMatchObject({
    selected: true,
    data: { memberIds: [card.id] },
  });
  expect(current.storedPresentation.annotations[0]?.member_ids).toEqual([
    card.id,
  ]);
  expect(current.sharedPresentation).toBe(current.storedPresentation);
});

it("tracks card insertion, order and removal even when only their ids differ", async () => {
  const { result } = await renderHook(useSessionScene, undefined);
  const other = { ...card, id: "other" };
  const sequences = [
    [card],
    [{ ...card, selected: true }, other],
    [other, card],
    [other],
  ];

  for (const nodes of sequences) {
    await act(() =>
      result.current.setCardLayer((state) => ({ ...state, nodes })),
    );

    const current = result.current;
    expect(current.storedPresentation.cards.map((v) => v.id)).toEqual(
      nodes.map((n) => n.id),
    );
    expect(current.sceneCardLayer.nodes[0]).toBe(
      nodes[0]?.id === card.id ? card : other,
    );
  }
});
