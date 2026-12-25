// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AuthoredGraphDocument,
  AuthoredGraphNode,
  GraphCommand,
} from "../../authoring/graph-document";
import { CellCanvas } from "../../cell-canvas/CellCanvas";
import { CELL_SIZE, type CellGraph } from "../../cell-canvas/cell-model";
import { frameCardId } from "../../cell-canvas/graph-frame-cards";
import type { GraphFrameSurfaceData } from "../../cell-canvas/cell-contracts";
import { renderHook } from "../../test/renderHook";
import {
  documentAfterDelete,
  snapshotDelete,
  undoBatch,
} from "../commands/delete-undo";
import { useCanvasGraphs } from "./useCanvasGraphs";

const GRAPH_ID = "names";
const FRAME_ID = frameCardId(GRAPH_ID);

const step = (
  id: string,
  x: number,
  graphId: string | null,
): AuthoredGraphNode => ({
  id,
  kind: "builtin",
  operator_id: "text.split",
  operator_version: 1,
  position: { x, y: 0 },
  config: {},
  input_plugs: [],
  artifact_type_bindings: [],
  refresh_generation: 0,
  graph_id: graphId,
});

function setup() {
  const title = "Names from the map";
  const nodes = [
    step("ocr", 0, GRAPH_ID),
    step("clean", 320, GRAPH_ID),
    step("match", 640, null),
    step("verify", 960, null),
  ];
  const document: AuthoredGraphDocument = {
    name: "Main",
    graphs: [{ id: GRAPH_ID, name: title, color: "#475569" }],
    nodes,
    edges: [],
    origins: [],
    cards: [],
    bindings: [],
    notes: [
      {
        id: "annotation-note",
        graph_id: GRAPH_ID,
        position: { x: 0, y: 300 },
        layout: { width: 150, height: 100 },
        text: "Note",
        color: "#475569",
      },
    ],
    views: [],
  };
  const edges = [
    ["ocr", "clean"],
    ["clean", "match"],
    ["match", "verify"],
  ].map(([source, target], i) => ({
    id: String(i),
    source: source!,
    target: target!,
    sourcePort: "out",
    targetPort: "in",
  }));
  const ports = [
    {
      id: "in",
      name: "Original",
      direction: "input" as const,
      rowOffset: 1,
      artifactTypeId: "text",
      shape: "one" as const,
    },
    {
      id: "out",
      name: "Recognised text",
      direction: "output" as const,
      rowOffset: 1,
      artifactTypeId: "text",
      artifactSchemaVersion: 2,
      shape: "many" as const,
    },
  ];
  const scene: CellGraph = {
    cards: [
      {
        id: FRAME_ID,
        title,
        subtitle: "",
        kind: "graph",
        col: 0,
        row: 0,
        widthCells: 40,
        heightCells: 16,
        ports: [],
      },
      ...nodes.map(({ id }, col) => ({
        id,
        title: id,
        subtitle: "",
        col: col * 16,
        row: 2,
        widthCells: 14,
        heightCells: 8,
        ports,
      })),
      {
        id: "annotation-note",
        title: "Note",
        subtitle: "",
        col: 0,
        row: 12,
        widthCells: 8,
        heightCells: 4,
        ports: [],
      },
    ],
    pipes: edges.map(({ id, source, target }) => ({
      id,
      sourceCardId: source,
      targetCardId: target,
      sourcePortId: "out",
      targetPortId: "in",
    })),
  };
  const frameSurface: GraphFrameSurfaceData = {
    kind: "graph",
    graphId: GRAPH_ID,
    name: title,
    color: "#475569",
    memberIds: ["ocr", "clean", "annotation-note"],
    callerCount: 0,
    callability: [],
    ports: [],
  };
  const commands: unknown[] = [];
  const input = {
    definitionKey: "main",
    document,
    edges,
    scene,
    surfaces: { [FRAME_ID]: frameSurface },
    canEdit: true,
    canRun: true,
    ownRuns: [],
    selectedIds: ["ocr"],
    selectedPipeIds: new Set<string>(),
    applyAuthoringCommands: vi.fn((next: readonly unknown[]) => {
      commands.push(...next);
    }),
    selection: { selectOnly: vi.fn(), clearWorkflowSelection: vi.fn() },
    fit: vi.fn(),
    runGraph: vi.fn(),
    tidyGraph: vi.fn(),
    deleteGraph: vi.fn(),
    showStep: vi.fn(),
  };
  return { input, title, commands };
}

afterEach(() => vi.unstubAllGlobals());

describe("the live canvas and the Graphs outline", () => {
  it.each([
    {
      change: "onToggleHidden",
      nodes: ["match", "verify"],
      notes: [] as string[],
      frames: [] as string[],
      pipes: ["2"],
      selectAllPipes: ["2"],
    },
    {
      change: "onToggleIsolate",
      nodes: ["ocr", "clean"],
      notes: ["annotation-note"],
      frames: [FRAME_ID],
      pipes: ["0"],
      selectAllPipes: ["0"],
    },
    {
      change: "onToggleCollapsed",
      nodes: ["match", "verify"],
      notes: [] as string[],
      frames: [FRAME_ID],
      pipes: ["1", "2"],
      selectAllPipes: ["2"],
    },
  ] as const)(
    "limits Select All, Delete and Undo after $change",
    async ({ change, nodes, notes, frames, pipes, selectAllPipes }) => {
      vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
        fn(0),
      );
      const { input } = setup();
      const held = {
        ...input,
        selectedIds: input.scene.cards.map((card) => card.id),
        selectedPipeIds: new Set(["0", "1", "2"]),
      };
      const { result } = await renderHook(useCanvasGraphs, held);
      const group = result.current.controls.groups[0]!;

      act(() => result.current.controls[change](group));

      expect(new Set(result.current.selectedIds)).toEqual(
        new Set([...nodes, ...notes, ...frames]),
      );
      expect(input.selection.selectOnly).toHaveBeenLastCalledWith(
        expect.objectContaining({
          nodeIds: nodes,
          noteIds: notes,
          edgeIds: pipes,
        }),
      );

      input.selection.selectOnly.mockClear();
      result.current.selectAll();

      expect(input.selection.selectOnly).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          nodeIds: nodes,
          noteIds: notes,
          edgeIds: selectAllPipes,
        }),
      );
      const selected = input.selection.selectOnly.mock.calls[0]![0];
      const after = documentAfterDelete(
        input.document,
        [...(selected.nodeIds ?? []), ...(selected.noteIds ?? [])],
        selected.edgeIds ?? [],
      );

      expect(after.nodes.map((node) => node.id)).toEqual(
        input.document.nodes
          .map((node) => node.id)
          .filter((id) => !(nodes as readonly string[]).includes(id)),
      );
      expect(after.notes.map((note) => note.id)).toEqual(
        input.document.notes
          .map((note) => note.id)
          .filter((id) => !(notes as readonly string[]).includes(id)),
      );

      const snapshot = snapshotDelete(input.document, after);
      expect(snapshot).not.toBeNull();

      const undo = undoBatch(snapshot!, after);

      expect(undo?.restored).toMatchObject({
        nodeIds: nodes,
        noteIds: notes,
      });
    },
  );

  async function setupPreviewFeed() {
    const { input } = setup();
    const document: AuthoredGraphDocument = {
      ...input.document,
      cards: [
        {
          id: "preview",
          graph_id: GRAPH_ID,
          position: { x: 700, y: 0 },
          source: { kind: "output", node_id: "match", port: "out" },
          mode: "artifact",
          title: "Preview",
        },
      ],
    };
    const source = input.scene.cards[3]!;
    const scene: CellGraph = {
      cards: [
        source,
        { ...source, id: "preview", col: 28 },
        { ...source, id: FRAME_ID, kind: "graph", col: 28, ports: [] },
      ],
      pipes: [
        {
          id: "card-link-preview",
          sourceCardId: "match",
          sourcePortId: "out",
          targetCardId: "preview",
          targetPortId: "in",
        },
      ],
    };
    const surfaces = {
      [FRAME_ID]: {
        ...input.surfaces[FRAME_ID]!,
        memberIds: ["ocr", "preview"],
      },
    };
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      document,
      scene,
      surfaces,
    });
    return { input: { ...input, document, scene, surfaces }, result };
  }

  it.each([
    { held: "nothing", end: "pointerup" },
    { held: "feed", end: "pointerup" },
    { held: "feed", end: "pointercancel" },
    { held: "preview", end: "pointerup" },
    { held: "preview", end: "pointercancel" },
  ])(
    "keeps a folded empty preview after a marquee with $held held ($end)",
    async ({ held, end }) => {
      const { input, result } = await setupPreviewFeed();
      const { controls } = result.current;
      const foldDuringMarquee = held !== "nothing";
      if (!foldDuringMarquee)
        act(() => controls.onToggleCollapsed(controls.groups[0]!));
      const container = document.createElement("div");
      const root = createRoot(container);
      const removedPipes: string[] = [];
      const removedCards: string[] = [];
      const renderCanvas = () => {
        const { visibleGraph, scope, namedGraphs } = result.current;
        act(() =>
          root.render(
            <CellCanvas
              graph={visibleGraph!}
              namedGraphs={namedGraphs}
              surfaceById={{ match: { kind: "operator", configFields: [] } }}
              autoFitOnMount={false}
              selectedCardIds={new Set(held === "preview" ? ["preview"] : [])}
              selectedPipeIds={
                new Set(held === "feed" ? ["card-link-preview"] : [])
              }
              wholePipeIds={scope.wholePipeIds}
              onRemoveCards={(ids) => removedCards.push(...ids)}
              onRemovePipes={(ids) => removedPipes.push(...ids)}
            />,
          ),
        );
      };
      renderCanvas();
      const canvas = container.querySelector("[data-cell-canvas]")!;
      act(() => {
        canvas.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            shiftKey: foldDuringMarquee,
            clientX: 19 * CELL_SIZE,
            clientY: 0,
          }),
        );
      });

      if (foldDuringMarquee) {
        act(() => controls.onToggleCollapsed(controls.groups[0]!));
        renderCanvas();
      }
      act(() => {
        window.dispatchEvent(
          new PointerEvent(end, {
            clientX: 22 * CELL_SIZE,
            clientY: 9 * CELL_SIZE,
          }),
        );
      });
      act(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" })),
      );
      act(() => root.unmount());
      const after = documentAfterDelete(
        input.document,
        removedCards,
        removedPipes,
      );

      expect(after.cards).toEqual(input.document.cards);
    },
  );

  it("isolates, reveals and hides locally including notes and cross-boundary pipes", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input, title } = setup();
    const { result, rerender } = await renderHook(useCanvasGraphs, input);
    const [named, other] = result.current.controls.groups;
    expect(result.current.title).toBe(title);
    act(() => result.current.controls.onToggleIsolate(named!));
    expect(result.current.visibleGraph).toBe(input.scene);
    expect(result.current.mutedCardIds).toEqual(new Set(["match", "verify"]));
    expect(result.current.controls.isolatedId).toBe(GRAPH_ID);
    expect(input.selection.selectOnly).toHaveBeenCalledWith({
      graphIds: [GRAPH_ID],
    });
    expect(input.fit).toHaveBeenCalledWith(
      expect.objectContaining({ nodes: [{ id: FRAME_ID }] }),
    );
    act(() => result.current.reveal("verify"));
    expect(result.current.mutedCardIds.size).toBe(0);
    expect(result.current.controls.isolatedId).toBeNull();
    expect(result.current.visibleGraph).toBe(input.scene);
    act(() => result.current.controls.onToggleHidden(named!));
    expect(result.current.visibleGraph?.cards.map((c) => c.id)).toEqual(
      other?.nodeIds,
    );
    expect(result.current.visibleGraph?.pipes.map((p) => p.id)).toEqual(["2"]);
    await rerender({ ...input, definitionKey: "legacy-copy", selectedIds: [] });
    expect(result.current.visibleGraph).toBe(input.scene);
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("folds a read-only graph without losing its execution scope, type or original layout", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input } = setup();
    const copyLink = vi.fn();
    const readOnly = {
      ...input,
      canEdit: false,
      selectedIds: [FRAME_ID],
      copyLink,
      artifactTypes: [
        { key: { id: "text", schema_version: 2 }, title: "Text" },
      ],
    };
    const { result, rerender } = await renderHook(useCanvasGraphs, readOnly);
    const capsule = () => result.current.namedGraphs.get(GRAPH_ID)!;
    act(() => capsule().onToggleCollapsed());
    expect(capsule().collapsed).toBe(true);
    expect(result.current.activeGraph?.nodeIds).toEqual(["ocr", "clean"]);
    expect(result.current.visibleGraph?.cards.map((card) => card.id)).toEqual([
      FRAME_ID,
      "match",
      "verify",
    ]);
    const [port] = result.current.visibleGraph!.cards[0]!.ports;
    expect(port?.name).toBe("Recognised text");
    expect(capsule().portTypeLabel(port!)).toBe("List of Text · v2");
    expect(result.current.visibleGraph?.pipes[0]?.sourceCardId).toBe(FRAME_ID);
    capsule().onRun();
    capsule().onCopyLink();
    expect(input.runGraph).toHaveBeenCalledWith({
      definitionKey: "main",
      groupId: GRAPH_ID,
      nodeIds: ["ocr", "clean"],
    });
    expect(copyLink).toHaveBeenCalledWith(GRAPH_ID);
    act(() => capsule().onToggleIsolate());
    expect(result.current.mutedCardIds).toEqual(new Set(["match", "verify"]));
    act(() => result.current.showAll?.());
    expect(capsule().collapsed).toBe(true);
    act(() => result.current.reveal("clean"));
    expect(capsule().collapsed).toBe(false);
    expect(result.current.visibleGraph).toBe(input.scene);
    act(() => capsule().onToggleCollapsed());
    await rerender({ ...readOnly, definitionKey: "other" });
    expect(capsule().collapsed).toBe(false);
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("follows a shared boundary once after the scene has loaded", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input } = setup();
    const onMissingGraph = vi.fn();
    const initial: Parameters<typeof useCanvasGraphs>[0] = input;
    const { rerender } = await renderHook(useCanvasGraphs, initial);
    const withLink = { ...input, linkTarget: GRAPH_ID, onMissingGraph };
    await rerender(withLink);
    await rerender({ ...withLink, selectedIds: [] });
    expect(input.selection.selectOnly).toHaveBeenCalledExactlyOnceWith({
      graphIds: [GRAPH_ID],
    });
    await rerender({ ...withLink, linkTarget: "gone" });
    expect(onMissingGraph).toHaveBeenCalledOnce();
    expect(input.fit).toHaveBeenCalledOnce();
  });

  it("runs just the steps, names a connected component, and releases cards without rewiring them", async () => {
    const { input, commands } = setup();
    const { result, rerender } = await renderHook(useCanvasGraphs, input);
    const [named, anonymous] = result.current.controls.groups;
    result.current.controls.onRun(named!);
    expect(input.runGraph).toHaveBeenCalledWith({
      definitionKey: "main",
      groupId: GRAPH_ID,
      nodeIds: ["ocr", "clean"],
    });
    result.current.controls.onRename(named!, "Index");
    expect(commands).toContainEqual({
      kind: "rename_graph",
      graph_id: GRAPH_ID,
      name: "Index",
    });
    act(() => result.current.controls.onRename(anonymous!, "Review"));
    const created = commands.at(-1) as Extract<
      GraphCommand,
      { kind: "create_graph" }
    >;
    expect(created).toMatchObject({
      kind: "create_graph",
      graph: { name: "Review" },
    });
    expect(input.selection.selectOnly).toHaveBeenLastCalledWith({
      graphIds: [created.graph.id],
    });
    await rerender({
      ...input,
      selectedIds: ["match"],
    });
    act(() => result.current.controls.onDissolve(named!));
    expect(commands).toContainEqual({
      kind: "dissolve_graph",
      graph_id: GRAPH_ID,
    });
    expect(input.scene.pipes).toHaveLength(3);
    expect(input.document.nodes).toHaveLength(4);
  });

  it("runs an inactive zone or outline row without changing selection or camera", async () => {
    const { input } = setup();
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      selectedIds: ["match"],
    });
    const [named, active] = result.current.controls.groups;
    expect(result.current.activeGraph?.id).toBe(active?.id);
    result.current.namedGraphs.get(GRAPH_ID)?.onRun();
    result.current.controls.onRun(named!);
    const target = {
      definitionKey: "main",
      groupId: GRAPH_ID,
      nodeIds: ["ocr", "clean"],
    };
    expect(input.runGraph.mock.calls).toEqual([[target], [target]]);
    expect(input.selection.selectOnly).not.toHaveBeenCalled();
    expect(input.fit).not.toHaveBeenCalled();
    expect(result.current.activeGraph?.id).toBe(active?.id);
  });

  it("blocks only the group's exact active targets on both the canvas and outline", async () => {
    const { input } = setup();
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      ownRuns: [
        {
          runId: "run-1",
          scope: "selected",
          scopeGraphId: GRAPH_ID,
          skippedNodeIds: [],
          targets: [
            { node_id: "ocr", call_path: [] },
            { node_id: "clean", call_path: [] },
          ],
          progressSnapshot: ["ocr", "clean"],
          startedFingerprint: "v1",
          createdAt: "now",
          status: "running",
          stopping: false,
        },
      ],
    });
    const { controls, namedGraphs } = result.current;
    const [active, idle] = controls.groups;

    controls.onRun(active!);
    controls.onRun(idle!);

    expect(namedGraphs.get(GRAPH_ID)?.canRun).toBe(false);
    expect(controls.canRun(active!)).toBe(false);
    expect(controls.canRun(idle!)).toBe(true);
    expect(input.runGraph).toHaveBeenCalledExactlyOnceWith({
      definitionKey: "main",
      groupId: idle!.id,
      nodeIds: idle!.nodeIds,
    });
  });

  it("refuses authoring and runs without the corresponding capabilities", async () => {
    const { input } = setup();
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      canRun: false,
      canEdit: false,
    });
    const { controls } = result.current;
    const named = controls.groups[0]!;
    controls.onDissolve(named);
    controls.onChangeMembers(named, "remove");
    controls.onNameSelection("New name");
    controls.onRename(named, "Rename");
    controls.onRun(named);
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(input.runGraph).not.toHaveBeenCalled();
  });
});
