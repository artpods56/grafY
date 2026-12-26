// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach } from "vitest";

import type {
  ArtifactCardCanvasState,
  ArtifactCardEdge,
} from "../../artifacts/card-presentation";
import type { GraphCommand } from "../../authoring/graph-document";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import { createWorkflowNodeData } from "../../authoring/types";
import { FRAME_PADDING_CELLS } from "../../cell-canvas/cleanup/model";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import type { TaskAssembly } from "../../authoring/task-assembly";
import { renderHook } from "../../test/renderHook";
import { richRegistry } from "../../cell-canvas/cell-config-fixtures.test-support";
import { NEXT_STEP_GAP_CELLS, planStepPlacement } from "./placement";
import {
  useCanvasPlacement,
  type UseCanvasPlacementInput,
} from "./useCanvasPlacement";

const emptyCards = (): ArtifactCardCanvasState => ({
  views: [],
  nodes: [],
  bindings: [],
  edges: [],
  notes: [],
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
  state: { cards: ArtifactCardCanvasState; commitEnabled: boolean };
  applyAuthoringCommands: ReturnType<typeof vi.fn>;
} {
  const state = {
    cards: emptyCards(),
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
    graphAtPoint: () => null,
    canvasSectionRef: { current: null },
    screenToCanvasPoint: (point) => point,
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    cardLayerRef: { current: state.cards },
    authoredDocumentRef: {
      current: {
        name: "Graph",
        graphs: [],
        nodes: [],
        edges: [],
        origins: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
    },
    newCatalogNodeData: (spec) => createWorkflowNodeData(spec),
    commitCardLayer: (update) => {
      if (!state.commitEnabled) return false;
      state.cards = update(state.cards);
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
  it("rejects a stale drop of a hidden entry without changing the selection", async () => {
    const { input, applyAuthoringCommands } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addCatalogNode(
      nodeSpecFixture({
        operator_id: "notes.draft",
        catalog_visible: false,
      }),
      { x: 10, y: 20 },
    );

    expect(applyAuthoringCommands).not.toHaveBeenCalled();
    expect(input.canvasSelection.selectOnly).not.toHaveBeenCalled();
  });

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
  const cardEdgeFrom = (source: string): ArtifactCardEdge => ({
    id: "card-link",
    source,
    target: "card",
    data: { sourcePortName: "out" },
  });

  it("places a card fed by the port and gives it the selection", async () => {
    const { input, state } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    const cardId = rendered.result.current.placeOutputCard("n1", "out", {
      x: 5,
      y: 6,
    });

    expect(cardId).toBeTruthy();
    expect(state.cards.nodes.map((node) => node.position)).toEqual([
      { x: 5, y: 6 },
    ]);
    expect(state.cards.edges[0]).toMatchObject({
      source: "n1",
      target: cardId,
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
    state.cards = { ...emptyCards(), edges: [cardEdgeFrom("n1")] };
    const before = state.cards;
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.placeOutputCard("n1", "out", { x: 5, y: 6 }, true);

    expect(state.cards).toBe(before);
    expect(state.cards.nodes).toHaveLength(0);
    expect(state.cards.edges).toHaveLength(1);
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
    expect(wired.state.cards.nodes).toHaveLength(0);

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
    expect(quiet.state.cards.nodes).toHaveLength(1);
  });

  it("leaves the workflow selection alone when the commit refuses", async () => {
    const { input, state } = harness();
    state.commitEnabled = false;
    const rendered = await renderHook(useCanvasPlacement, input);

    const cardId = rendered.result.current.placeOutputCard("n1", "out", {
      x: 5,
      y: 6,
    });

    expect(cardId).toBeNull();
    expect(input.canvasSelection.clearWorkflowSelection).not.toHaveBeenCalled();
    expect(input.setLibraryOpen).toHaveBeenCalledWith(false);
  });
});

describe("useCanvasPlacement.addAnnotation", () => {
  it("places a note even while steps are selected", async () => {
    const { input, state, applyAuthoringCommands } = harness({
      selectedNodeIds: ["ocr", "match"],
    });
    const rendered = await renderHook(useCanvasPlacement, input);
    rendered.result.current.addAnnotation("section");
    expect(state.cards.notes).toHaveLength(1);
    expect(state.cards.notes[0]?.selected).toBe(true);
    expect(input.canvasSelection.clearWorkflowSelection).toHaveBeenCalledOnce();
    expect(applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("opens a text note for typing where it lands", async () => {
    const { input, state } = harness();
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addAnnotation("text", { x: 1, y: 2 });
    rendered.result.current.addAnnotation("section", { x: 3, y: 4 });

    const added = state.cards.notes;
    expect(added.map((note) => note.position)).toEqual([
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

    expect(state.cards.notes).toHaveLength(0);
    expect(input.canvasSelection.clearWorkflowSelection).not.toHaveBeenCalled();
    expect(input.setInlineEditingCardId).not.toHaveBeenCalled();
    expect(input.setShapesMenuOpen).toHaveBeenCalledWith(false);
  });
});

describe("useCanvasPlacement inside a Graph", () => {
  const FRAME = "graph:read";

  /** The Graph `read` around one step, `ocr`, with a loose step beside it. */
  function readGraph(overrides: Partial<UseCanvasPlacementInput> = {}) {
    const ocr = addNodeCommand(
      "ocr",
      createWorkflowNodeData(consumeSpec),
      { x: 50, y: 100 },
      "read",
    ).node;
    const loose = { ...ocr, id: "loose", graph_id: null };
    const box = (id: string, col: number, row: number, widthCells: number) => ({
      id,
      title: id,
      subtitle: "",
      col,
      row,
      widthCells,
      heightCells: 9,
      ports: [],
    });
    return harness({
      authoredDocumentRef: {
        current: {
          name: "Project",
          graphs: [{ id: "read", name: "Read", color: "#475569" }],
          nodes: [ocr, loose],
          edges: [],
          origins: [],
          cards: [],
          bindings: [],
          notes: [],
          views: [],
        },
      },
      cellScene: {
        graph: {
          cards: [
            { ...box(FRAME, 0, 0, 14), heightCells: 15 },
            box("ocr", 2, 4, 10),
            box("loose", 60, 4, 10),
          ],
          pipes: [],
        },
        surfaceById: {},
      },
      ...overrides,
    });
  }

  it("gives a dropped step the Graph under the pointer", async () => {
    const graphAtPoint = vi.fn(() => "read");
    const { input, applyAuthoringCommands } = readGraph({ graphAtPoint });
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addCatalogNode(consumeSpec, { x: 75, y: 125 });

    expect(graphAtPoint).toHaveBeenCalledWith({ x: 75, y: 125 });
    expect(commandsApplied(applyAuthoringCommands)[0]?.node).toMatchObject({
      graph_id: "read",
      position: { x: 75, y: 125 },
    });
  });

  it("places a step beside a held member, on what its frame covers", async () => {
    const { input, applyAuthoringCommands } = readGraph({
      selectedNodeIds: ["ocr"],
    });
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addCatalogNode(consumeSpec);

    expect(commandsApplied(applyAuthoringCommands)[0]?.node).toMatchObject({
      graph_id: "read",
      position: { x: 13 * 25, y: 4 * 25 },
    });
  });

  it("adds to the Graph whose frame is held, right of its members", async () => {
    const { input, applyAuthoringCommands } = readGraph({
      selectedNodeIds: [FRAME],
    });
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.addCatalogNode(consumeSpec);

    const added = commandsApplied(applyAuthoringCommands)[0]?.node;
    expect(added?.graph_id).toBe("read");
    expect(added?.position.x).toBe(
      (14 - FRAME_PADDING_CELLS + NEXT_STEP_GAP_CELLS) * 25,
    );
  });

  it("leaves a step beside a loose one outside every Graph", async () => {
    const { input } = readGraph({ graphAtPoint: () => "read" });
    const rendered = await renderHook(useCanvasPlacement, input);

    const beside = rendered.result.current.newStepBeside(
      consumeSpec,
      "loose",
      {},
    );
    const member = rendered.result.current.newStepBeside(
      consumeSpec,
      "ocr",
      {},
    );

    expect(beside.graph_id).toBeNull();
    expect(member.graph_id).toBe("read");
  });

  it("puts a card for an output in the Graph of its step", async () => {
    const { input, state } = readGraph();
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.placeOutputCard("ocr", "out", { x: 0, y: 0 });

    expect(state.cards.nodes[0]?.graphId).toBe("read");
  });

  it("writes a comment in the Graph all the held cards are in", async () => {
    const member = readGraph({ selectedNodeIds: ["ocr"] });
    const mixed = readGraph({ selectedNodeIds: ["ocr", "loose"] });
    const memberHook = await renderHook(useCanvasPlacement, member.input);
    const mixedHook = await renderHook(useCanvasPlacement, mixed.input);

    memberHook.result.current.addComment();
    mixedHook.result.current.addComment();

    expect(member.state.cards.notes[0]?.graphId).toBe("read");
    expect(mixed.state.cards.notes[0]?.graphId).toBeNull();
  });

  it("cuts an area out of a scan in the Graph of the step it reads", async () => {
    const { input } = readGraph();
    const commit = vi.mocked(input.commitAuthoringCommands);
    const rendered = await renderHook(useCanvasPlacement, input);

    rendered.result.current.placeTiffWindow(
      nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
      { kind: "output", nodeId: "ocr", port: "out" },
      { page: 0, col: 0, row: 0, width: 10, height: 10 },
      false,
    );

    expect(commandsApplied(commit)[0]?.node.graph_id).toBe("read");
  });
});

it("places Select area and its edge in one batch and selects only its output card", async () => {
  const spec = nodeSpecFixture({ operator_id: "image.select_tiff_window" });
  const { input, state } = harness();
  const commit = vi.mocked(input.commitAuthoringCommands);
  state.cards.nodes.push({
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
  const [link] = state.cards.edges;
  expect(link).toMatchObject({
    source: step!.node.id,
    data: { sourcePortName: "window" },
  });
  expect(
    state.cards.nodes.filter((node) => node.selected).map((node) => node.id),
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
        role: "constant",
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
