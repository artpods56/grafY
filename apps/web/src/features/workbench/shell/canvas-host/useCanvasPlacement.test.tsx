// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach } from "vitest";

import type {
  ArtifactViewerCanvasState,
  ArtifactViewerEdge,
} from "../../artifacts/artifact-viewer";
import type { GraphCommand } from "../../authoring/graph-document";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import type { TaskAssembly } from "../../authoring/task-assembly";
import { renderHook } from "../../test/renderHook";
import { richRegistry } from "../../cell-canvas/cell-config-fixtures.test-support";
import { planStepPlacement } from "./placement";
import {
  useCanvasPlacement,
  type UseCanvasPlacementInput,
} from "./useCanvasPlacement";

const emptyViewers = (): ArtifactViewerCanvasState => ({
  views: [],
  nodes: [],
  bindings: [],
  edges: [],
  annotations: [],
});

const consumeSpec = nodeSpecFixture({
  operator_id: "consume",
  inputs: [
    artifactPortFixture({
      name: "in",
      direction: "input",
      artifact_type: { id: "scalar.text", schema_version: 1 },
    }),
  ],
  outputs: [
    artifactPortFixture({
      name: "out",
      direction: "output",
      artifact_type: { id: "scalar.text", schema_version: 1 },
    }),
  ],
});

type AddNode = Extract<GraphCommand, { readonly kind: "add_node" }>;

function commandsApplied(apply: ReturnType<typeof vi.fn>): AddNode[] {
  const [commands] = apply.mock.calls[0] as [GraphCommand[]];
  return commands.filter(
    (command): command is AddNode => command.kind === "add_node",
  );
}

function harness(overrides: Partial<UseCanvasPlacementInput> = {}): {
  input: UseCanvasPlacementInput;
  state: { viewers: ArtifactViewerCanvasState; commitEnabled: boolean };
  applyAuthoringCommands: ReturnType<typeof vi.fn>;
} {
  const state = {
    viewers: emptyViewers(),
    commitEnabled: true,
  };
  const applyAuthoringCommands = vi.fn();
  const input: UseCanvasPlacementInput = {
    openGraphId: "g1",
    registry: richRegistry,
    commitAuthoringCommands: vi
      .fn()
      .mockResolvedValue({ kind: "local", graphId: null }),
    localAuthoringEnabled: true,
    localAuthoringEnabledRef: { current: true },
    selectedNodeIds: [],
    cellScene: null,
    canvasSectionRef: { current: null },
    screenToCanvasPoint: (point) => point,
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    artifactViewersRef: { current: state.viewers },
    authoredDocumentRef: {
      current: { name: "Graph", nodes: [], edges: [], origins: [], agents: [] },
    },
    newCatalogNodeData: (spec) => createWorkflowNodeData(spec),
    commitArtifactViewers: (update) => {
      if (!state.commitEnabled) return false;
      state.viewers = update(state.viewers);
      return true;
    },
    canvasSelection: {
      selectOnly: vi.fn(),
      clearWorkflowSelection: vi.fn(),
    },
    cellCanvasHandle: null,
    libraryInsertAt: null,
    setLibraryOpen: vi.fn(),
    setShapesMenuOpen: vi.fn(),
    setInlineEditingCardId: vi.fn(),
    closeContextualDiscovery: vi.fn(),
    setRunError: vi.fn(),
    placeArtifactGroups: vi.fn(),
    visibleCanvasPoint: () => ({ x: 100, y: 100 }),
    applyAuthoringCommands,
    ...overrides,
  };
  return { input, state, applyAuthoringCommands };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useCanvasPlacement.newStepBeside", () => {
  it("binds the given artifact types and places the step around the anchor", async () => {
    const anchor = {
      id: "anchor",
      position: { x: 640, y: 340 },
      data: createWorkflowNodeData(consumeSpec),
    };
    const { input } = harness({ nodesRef: { current: [anchor] } });
    const rendered = await renderHook(useCanvasPlacement, input);

    const node = rendered.result.current.newStepBeside(consumeSpec, "anchor", {
      in: { id: "scalar.text", schema_version: 1 },
    });

    expect(node.id).toMatch(/^node-/);
    expect(node.operator_id).toBe("consume");
    expect(node.artifact_type_bindings).toContainEqual({
      variable: "in",
      artifact_type: { id: "scalar.text", schema_version: 1 },
    });
    // One cell right of the anchor's spot, not the canvas centre.
    expect(node.position).toEqual(
      planStepPlacement({
        centre: { x: 640, y: 340 },
        cards: [],
        selectedCardId: "anchor",
      }),
    );
    expect(node.position).not.toEqual(
      planStepPlacement({
        centre: { x: 600, y: 280 },
        cards: [],
        selectedCardId: "anchor",
      }),
    );
  });
});

describe("useCanvasPlacement.addCatalogNode and addTaskAssembly", () => {
  it.each(["graph.input", "graph.output"])(
    "rejects a stale %s drop without changing the selection",
    async (operator_id) => {
      const { input, applyAuthoringCommands } = harness();
      const rendered = await renderHook(useCanvasPlacement, input);
      rendered.result.current.addCatalogNode(nodeSpecFixture({ operator_id }), {
        x: 10,
        y: 20,
      });
      expect(applyAuthoringCommands).not.toHaveBeenCalled();
      expect(input.canvasSelection.selectOnly).not.toHaveBeenCalled();
    },
  );

  it("commits a node where the library dropped it and hands it the selection", async () => {
    const { input, applyAuthoringCommands } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addCatalogNode(consumeSpec, { x: 10, y: 20 });

    const [added] = commandsApplied(applyAuthoringCommands);
    expect(applyAuthoringCommands).toHaveBeenCalledTimes(1);
    expect(added).toMatchObject({
      kind: "add_node",
      node: { position: { x: 10, y: 20 } },
    });
    expect(input.canvasSelection.selectOnly).toHaveBeenCalledWith({
      nodeIds: [added?.node.id],
    });
    expect(input.setLibraryOpen).toHaveBeenCalledWith(false);
    expect(input.closeContextualDiscovery).toHaveBeenCalledTimes(1);
  });

  it("places an assembly's parts in a row, wires them, and closes the panels", async () => {
    const assembly: TaskAssembly = {
      parts: [
        {
          key: "a",
          kind: "node",
          spec: consumeSpec,
          title: "A",
          inputs: [],
          outputs: [],
          alternatives: [],
        },
        {
          key: "slot",
          kind: "file",
          spec: null,
          title: "File",
          inputs: [],
          outputs: [],
          alternatives: [],
        },
        {
          key: "b",
          kind: "node",
          spec: consumeSpec,
          title: "B",
          inputs: [],
          outputs: [],
          alternatives: [],
        },
      ],
      wires: [
        { source: "a", sourcePort: "out", target: "b", targetPort: "in" },
        { source: "a", sourcePort: "out", target: "gone", targetPort: "in" },
      ],
      others: [],
    };
    const { input, applyAuthoringCommands } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addTaskAssembly(assembly, { x: 0, y: 0 });

    const [commands] = applyAuthoringCommands.mock.calls[0] as [GraphCommand[]];
    const nodes = commandsApplied(applyAuthoringCommands);
    // The file slot is left out; the two nodes sit one assembly step apart.
    expect(nodes).toHaveLength(2);
    expect(nodes[0]?.node.position).toEqual({ x: 0, y: 0 });
    expect(nodes[1]?.node.position).toEqual({ x: 360, y: 0 });
    const edge = commands.find((command) => command.kind === "add_edge") as
      Extract<GraphCommand, { kind: "add_edge" }> | undefined;
    // The wire to a part that was never placed is dropped with it.
    expect(commands).toHaveLength(3);
    expect(edge?.edge).toMatchObject({
      from_node: nodes[0]?.node.id,
      from_port: "out",
      to_node: nodes[1]?.node.id,
      to_port: "in",
    });
    expect(input.canvasSelection.selectOnly).toHaveBeenCalledWith({
      nodeIds: [nodes[0]?.node.id, nodes[1]?.node.id],
    });
    expect(input.setLibraryOpen).toHaveBeenCalledWith(false);
    expect(input.closeContextualDiscovery).toHaveBeenCalledTimes(1);
  });
});

describe("useCanvasPlacement.placeOutputCard", () => {
  const viewerEdgeFrom = (source: string): ArtifactViewerEdge => ({
    id: "card-link",
    source,
    target: "card",
    data: { sourcePortName: "out" },
  });

  it("places a card fed by the port and gives it the selection", async () => {
    const { input, state } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    const viewerId = rendered.result.current.placeOutputCard("n1", "out", {
      x: 5,
      y: 6,
    });

    expect(viewerId).toBeTruthy();
    expect(state.viewers.nodes.map((node) => node.position)).toEqual([
      { x: 5, y: 6 },
    ]);
    expect(state.viewers.edges[0]).toMatchObject({
      source: "n1",
      target: viewerId,
      data: { sourcePortName: "out" },
    });
    expect(input.canvasSelection.clearWorkflowSelection).toHaveBeenCalledTimes(
      1,
    );
    expect(input.setLibraryOpen).toHaveBeenCalledWith(false);
    expect(input.closeContextualDiscovery).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when the node already feeds a card", async () => {
    const { input, state } = harness();
    state.viewers = { ...emptyViewers(), edges: [viewerEdgeFrom("n1")] };
    const before = state.viewers;
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.placeOutputCard("n1", "out", { x: 5, y: 6 }, true);

    expect(state.viewers).toBe(before);
    expect(state.viewers.nodes).toHaveLength(0);
    expect(state.viewers.edges).toHaveLength(1);
  });

  it("counts an enabled workflow edge against the port but not a disabled one", async () => {
    const wired = harness({
      edgesRef: {
        current: [
          {
            id: "w1",
            source: "n1",
            sourcePort: "out",
            target: "n2",
            targetPort: "in",
            data: { enabled: true, collectionMode: "direct" },
          },
        ],
      },
    });
    const wiredRendered = await renderHook(useCanvasPlacement, wired.input);
    wiredRendered.result.current.placeOutputCard(
      "n1",
      "out",
      { x: 5, y: 6 },
      true,
      true,
    );
    expect(wired.state.viewers.nodes).toHaveLength(0);

    const quiet = harness({
      edgesRef: {
        current: [
          {
            id: "w1",
            source: "n1",
            sourcePort: "out",
            target: "n2",
            targetPort: "in",
            data: { enabled: false, collectionMode: "direct" },
          },
        ],
      },
    });
    const quietRendered = await renderHook(useCanvasPlacement, quiet.input);
    quietRendered.result.current.placeOutputCard(
      "n1",
      "out",
      { x: 5, y: 6 },
      true,
      true,
    );
    expect(quiet.state.viewers.nodes).toHaveLength(1);
  });

  it("leaves the workflow selection alone when the commit refuses", async () => {
    const { input, state } = harness();
    state.commitEnabled = false;
    const rendered = await renderHook(useCanvasPlacement, input);

    const viewerId = rendered.result.current.placeOutputCard("n1", "out", {
      x: 5,
      y: 6,
    });

    expect(viewerId).toBeNull();
    expect(input.canvasSelection.clearWorkflowSelection).not.toHaveBeenCalled();
    expect(input.setLibraryOpen).toHaveBeenCalledWith(false);
  });
});

describe("useCanvasPlacement.addAnnotation", () => {
  it("creates a named graph around the selection without creating a document", async () => {
    const { input, state, applyAuthoringCommands } = harness({
      selectedNodeIds: ["ocr", "match"],
    });
    const rendered = await renderHook(useCanvasPlacement, input);
    rendered.result.current.addAnnotation("section");
    const [frame] = state.viewers.annotations;
    expect(frame?.data.memberIds).toEqual(["ocr", "match"]);
    expect(frame?.selected).toBe(true);
    expect(input.canvasSelection.clearWorkflowSelection).toHaveBeenCalledOnce();
    expect(applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("opens a text note and a section for typing where they land", async () => {
    const { input, state } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addAnnotation("text", { x: 1, y: 2 });
    rendered.result.current.addAnnotation("section", { x: 3, y: 4 });

    const added = state.viewers.annotations;
    expect(added.map((annotation) => annotation.position)).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
    expect(input.setInlineEditingCardId).toHaveBeenCalledTimes(2);
    expect(input.setInlineEditingCardId).toHaveBeenNthCalledWith(
      1,
      added[0]?.id,
    );
    expect(input.setInlineEditingCardId).toHaveBeenNthCalledWith(
      2,
      added[1]?.id,
    );
    expect(input.canvasSelection.clearWorkflowSelection).toHaveBeenCalledTimes(
      2,
    );
    expect(input.setShapesMenuOpen).toHaveBeenCalledWith(false);
    expect(input.setLibraryOpen).toHaveBeenCalledWith(false);
  });

  it("keeps the selection and the editor alone when the commit refuses", async () => {
    const { input, state } = harness();
    state.commitEnabled = false;
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addAnnotation("text", { x: 1, y: 2 });

    expect(state.viewers.annotations).toHaveLength(0);
    expect(input.canvasSelection.clearWorkflowSelection).not.toHaveBeenCalled();
    expect(input.setInlineEditingCardId).not.toHaveBeenCalled();
    expect(input.setShapesMenuOpen).toHaveBeenCalledWith(false);
  });
});

it("places Select area and its edge in one batch and selects only its output card", async () => {
  const spec = nodeSpecFixture({ operator_id: "image.select_tiff_window" });
  const { input, state } = harness();
  const commit = vi.mocked(input.commitAuthoringCommands);
  state.viewers.nodes.push({
    id: "old",
    position: { x: 0, y: 0 },
    data: { mode: "artifact", layout: null },
    selected: true,
  });
  const rendered = await renderHook(useCanvasPlacement, input);
  const window = { page: 2, col: 3, row: 4, width: 512, height: 512 };

  const placed = rendered.result.current.placeTiffWindow(
    spec,
    { kind: "output", nodeId: "mask", port: "raster" },
    window,
    false,
  );

  expect(placed?.commit).toBe(commit.mock.results[0]?.value);
  expect(commit).toHaveBeenCalledTimes(1);
  const [step] = commandsApplied(commit);
  expect(commit.mock.calls[0]?.[0]).toMatchObject([
    {
      kind: "add_node",
      node: {
        operator_id: "image.select_tiff_window",
        config: { ...window, scope: "Selected area" },
      },
    },
    {
      kind: "add_edge",
      edge: {
        from_node: "mask",
        from_port: "raster",
        to_node: step!.node.id,
        to_port: "tiff",
      },
    },
  ]);
  const [link] = state.viewers.edges;
  expect(link).toMatchObject({
    source: step!.node.id,
    data: { sourcePortName: "window" },
  });
  expect(
    state.viewers.nodes.filter((node) => node.selected).map((node) => node.id),
  ).toEqual([link!.target]);
  expect(input.canvasSelection.clearWorkflowSelection).toHaveBeenCalledOnce();
});

it("rechecks the latest document for area bindings at Apply", async () => {
  const spec = nodeSpecFixture({ operator_id: "image.select_tiff_window" });
  const step = {
    id: "area",
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(spec),
  };
  const { input, applyAuthoringCommands } = harness({
    nodesRef: { current: [step] },
  });
  const rendered = await renderHook(useCanvasPlacement, input);
  const apply = rendered.result.current.placeTiffWindow;
  input.authoredDocumentRef.current = {
    ...input.authoredDocumentRef.current,
    origins: [
      {
        id: "binding",
        to_node: "area",
        to_port: "config.width",
        collection_mode: "direct",
        conversion_path: [],
        value: {
          artifact_id: "number",
          artifact_type: "scalar.integer",
          schema_version: 1,
        },
      },
    ],
  };

  const accepted = apply(
    spec,
    { kind: "output", nodeId: "mask", port: "raster" },
    { page: 0, col: 1, row: 2, width: 500, height: 600 },
    false,
    "area",
  );

  expect(accepted).toBeNull();
  expect(applyAuthoringCommands).not.toHaveBeenCalled();
});
