// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  ARTIFACT_VIEWER_NODE_TYPE,
  type ArtifactViewerCanvasState,
} from "../../artifacts/artifact-viewer";
import { createAnnotationNode } from "../../authoring/annotations";
import type { AuthoredGraphNode } from "../../authoring/graph-document";
import { CellCanvas } from "../../cell-canvas/CellCanvas";
import { CELL_SIZE, type CellGraph } from "../../cell-canvas/cell-model";
import { renderHook } from "../../test/renderHook";
import {
  headAfterDelete,
  snapshotDelete,
  undoBatch,
} from "../commands/delete-undo";
import { changeGraphMembers } from "./canvas-graph-members";
import { useCanvasGraphs } from "./useCanvasGraphs";

const step = (id: string, x: number): AuthoredGraphNode => ({
  id,
  kind: "builtin",
  operator_id: "text.split",
  operator_version: 1,
  position: { x, y: 0 },
  config: {},
  input_plugs: [],
  artifact_type_bindings: [],
});

function setup() {
  const title = "Names from the map";
  const frame = createAnnotationNode(
    "section",
    { x: 0, y: 0 },
    "annotation-names",
  );
  const note = createAnnotationNode(
    "text",
    { x: 0, y: 300 },
    "annotation-note",
  );
  frame.data.title = title;
  frame.data.memberIds = ["ocr", "clean", note.id];
  const presentation: ArtifactViewerCanvasState = {
    views: [],
    nodes: [],
    edges: [],
    bindings: [],
    annotations: [frame, note],
  };
  const nodes = ["ocr", "clean", "match", "verify"].map((id, i) =>
    step(id, i * 320),
  );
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
  const scene: CellGraph = {
    cards: [...nodes, note, frame].map(({ id }, col) => ({
      id,
      title: id,
      subtitle: "",
      col,
      row: 0,
      widthCells: 14,
      heightCells: 8,
      ports: [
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
      ],
    })),
    pipes: edges.map(({ id, source, target }) => ({
      id,
      sourceCardId: source,
      targetCardId: target,
      sourcePortId: "out",
      targetPortId: "in",
    })),
  };
  let saved = presentation;
  const input = {
    definitionKey: "main",
    document: { name: "Main", nodes, edges: [], origins: [], agents: [] },
    presentation,
    edges,
    scene,
    canEdit: true,
    canRun: true,
    ownRunsOnOpenGraph: [],
    selectedIds: ["ocr"],
    selectedPipeIds: new Set<string>(),
    commit: vi.fn(
      (
        update: (state: ArtifactViewerCanvasState) => ArtifactViewerCanvasState,
      ) => {
        saved = update(saved);
        return true;
      },
    ),
    selection: { selectOnly: vi.fn(), clearWorkflowSelection: vi.fn() },
    fit: vi.fn(),
    runGraph: vi.fn(),
  };
  return { input, title, frame, note, saved: () => saved };
}

afterEach(() => vi.unstubAllGlobals());

describe("the live canvas and the Graphs outline", () => {
  it.each([
    {
      change: "onToggleHidden",
      nodes: ["match", "verify"],
      annotations: [],
      pipes: ["2"],
      selectAllPipes: ["2"],
    },
    {
      change: "onToggleIsolate",
      nodes: ["ocr", "clean"],
      annotations: ["annotation-names", "annotation-note"],
      pipes: ["0"],
      selectAllPipes: ["0"],
    },
    {
      change: "onToggleCollapsed",
      nodes: ["match", "verify"],
      annotations: ["annotation-names"],
      pipes: ["1", "2"],
      selectAllPipes: ["2"],
    },
  ] as const)(
    "limits Select All, Delete and Undo after $change",
    async ({ change, nodes, annotations, pipes, selectAllPipes }) => {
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
        new Set([...nodes, ...annotations]),
      );
      expect(input.selection.selectOnly).toHaveBeenLastCalledWith(
        expect.objectContaining({
          nodeIds: nodes,
          annotationIds: annotations,
          edgeIds: pipes,
        }),
      );

      input.selection.selectOnly.mockClear();
      result.current.selectAll();

      expect(input.selection.selectOnly).toHaveBeenCalledExactlyOnceWith({
        nodeIds: nodes,
        annotationIds: annotations,
        edgeIds: selectAllPipes,
        agentIds: [],
        viewerIds: [],
      });
      const selected = input.selection.selectOnly.mock.calls[0]![0];
      const after = headAfterDelete(
        input,
        [...selected.nodeIds, ...selected.annotationIds],
        selected.edgeIds,
      );

      expect(after.document.nodes.map((node) => node.id)).toEqual(
        input.document.nodes
          .map((node) => node.id)
          .filter((id) => !(nodes as readonly string[]).includes(id)),
      );
      expect(after.presentation.annotations.map((note) => note.id)).toEqual(
        input.presentation.annotations
          .map((note) => note.id)
          .filter((id) => !(annotations as readonly string[]).includes(id)),
      );

      const snapshot = snapshotDelete(input, after);
      expect(snapshot).not.toBeNull();

      const undo = undoBatch(snapshot!, after);

      expect(undo?.restored).toMatchObject({
        nodeIds: nodes,
        annotationIds: annotations,
      });
    },
  );

  async function setupPreviewFeed() {
    const { input, frame } = setup();
    frame.data.memberIds = ["ocr", "preview"];
    const presentation: ArtifactViewerCanvasState = {
      ...input.presentation,
      nodes: [
        {
          id: "preview",
          type: ARTIFACT_VIEWER_NODE_TYPE,
          position: { x: 700, y: 0 },
          data: { layout: null, mode: "artifact", title: "Preview" },
        },
      ],
      edges: [
        {
          id: "feed",
          type: ARTIFACT_VIEWER_EDGE_TYPE,
          source: "match",
          target: "preview",
          targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
          data: { sourcePortName: "out" },
        },
      ],
    };
    const source = input.scene.cards[2]!;
    const scene: CellGraph = {
      cards: [
        source,
        { ...source, id: "preview", col: 28 },
        { ...source, id: frame.id, col: 28 },
      ],
      pipes: [
        {
          id: "feed",
          sourceCardId: "match",
          sourcePortId: "out",
          targetCardId: "preview",
          targetPortId: "in",
        },
      ],
    };
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      scene,
      presentation,
    });
    return { input, presentation, result };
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
      const { input, presentation, result } = await setupPreviewFeed();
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
              selectedPipeIds={new Set(held === "feed" ? ["feed"] : [])}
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
      const after = headAfterDelete(
        { document: input.document, presentation },
        removedCards,
        removedPipes,
      );

      expect(after.presentation.nodes).toEqual(presentation.nodes);
      expect(after.presentation.edges).toEqual(presentation.edges);
    },
  );

  it("isolates, reveals and hides locally including notes and cross-boundary pipes", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input, frame, title } = setup();
    const { result, rerender } = await renderHook(useCanvasGraphs, input);
    const [named, other] = result.current.controls.groups;
    expect(result.current.title).toBe(title);
    act(() => result.current.controls.onToggleIsolate(named!));
    expect(result.current.visibleGraph).toBe(input.scene);
    expect(result.current.mutedCardIds).toEqual(new Set(["match", "verify"]));
    expect(result.current.controls.isolatedId).toBe(frame.id);
    expect(input.selection.selectOnly).toHaveBeenCalledWith({
      annotationIds: [frame.id],
    });
    expect(input.fit).toHaveBeenCalledWith(
      expect.objectContaining({ nodes: [{ id: frame.id }] }),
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
    expect(input.commit).not.toHaveBeenCalled();
  });

  it("folds a read-only graph without losing its execution scope, type or original layout", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input, frame } = setup();
    const copyLink = vi.fn();
    const readOnly = {
      ...input,
      canEdit: false,
      selectedIds: [frame.id],
      copyLink,
      artifactTypes: [
        { key: { id: "text", schema_version: 2 }, title: "Text" },
      ],
    };
    const { result, rerender } = await renderHook(useCanvasGraphs, readOnly);
    const capsule = () => result.current.namedGraphs.get(frame.id)!;
    act(() => capsule().onToggleCollapsed());
    expect(capsule().collapsed).toBe(true);
    expect(result.current.activeGraph?.nodeIds).toEqual(["ocr", "clean"]);
    expect(result.current.visibleGraph?.cards.map((card) => card.id)).toEqual([
      "match",
      "verify",
      frame.id,
    ]);
    const [port] = result.current.visibleGraph!.cards.at(-1)!.ports;
    expect(port?.name).toBe("Recognised text");
    expect(capsule().portTypeLabel(port!)).toBe("List of Text · v2");
    expect(result.current.visibleGraph?.pipes[0]?.sourceCardId).toBe(frame.id);
    capsule().onRun();
    capsule().onCopyLink();
    expect(input.runGraph).toHaveBeenCalledWith({
      definitionKey: "main",
      groupId: frame.id,
      nodeIds: ["ocr", "clean"],
    });
    expect(copyLink).toHaveBeenCalledWith(frame.id);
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
    expect(input.commit).not.toHaveBeenCalled();
  });

  it("follows a shared boundary once after the scene has loaded", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input, frame } = setup();
    const onMissingGraph = vi.fn();
    const initial: Parameters<typeof useCanvasGraphs>[0] = input;
    const { rerender } = await renderHook(useCanvasGraphs, initial);
    const withLink = { ...input, linkTarget: frame.id, onMissingGraph };
    await rerender(withLink);
    await rerender({ ...withLink, selectedIds: [] });
    expect(input.selection.selectOnly).toHaveBeenCalledExactlyOnceWith({
      annotationIds: [frame.id],
    });
    await rerender({ ...withLink, linkTarget: "gone" });
    expect(onMissingGraph).toHaveBeenCalledOnce();
    expect(input.fit).toHaveBeenCalledOnce();
  });

  it("runs just the steps, names a connected component, and releases cards without rewiring them", async () => {
    const { input, saved, frame } = setup();
    const { result, rerender } = await renderHook(useCanvasGraphs, input);
    const [named, anonymous] = result.current.controls.groups;
    result.current.controls.onRun(named!);
    expect(input.runGraph).toHaveBeenCalledWith({
      definitionKey: "main",
      groupId: frame.id,
      nodeIds: ["ocr", "clean"],
    });
    result.current.controls.onRename(named!, "Index");
    expect(saved().annotations[0]?.id).toBe(frame.id);
    expect(saved().annotations[0]?.data.title).toBe("Index");
    act(() => result.current.controls.onRename(anonymous!, "Review"));
    const fresh = saved().annotations.at(-1)!;
    expect(fresh.data.memberIds).toEqual(["match", "verify"]);
    expect(saved().annotations.filter((a) => a.selected)).toEqual([fresh]);
    expect(input.selection.clearWorkflowSelection).toHaveBeenCalledOnce();
    await rerender({
      ...input,
      presentation: saved(),
      selectedIds: [fresh.id],
    });
    expect(result.current.title).toBe("Review");
    act(() => result.current.controls.onDissolve(named!));
    expect(saved().annotations.some((a) => a.id === frame.id)).toBe(false);
    expect(input.scene.pipes).toHaveLength(3);
    expect(input.document.nodes).toHaveLength(4);
  });

  it("runs an inactive zone or outline row without changing selection or camera", async () => {
    const { input, frame } = setup();
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      selectedIds: ["match"],
    });
    const [named, active] = result.current.controls.groups;
    expect(result.current.activeGraph?.id).toBe(active?.id);
    result.current.namedGraphs.get(frame.id)?.onRun();
    result.current.controls.onRun(named!);
    const target = {
      definitionKey: "main",
      groupId: frame.id,
      nodeIds: ["ocr", "clean"],
    };
    expect(input.runGraph.mock.calls).toEqual([[target], [target]]);
    expect(input.selection.selectOnly).not.toHaveBeenCalled();
    expect(input.fit).not.toHaveBeenCalled();
    expect(result.current.activeGraph?.id).toBe(active?.id);
  });

  it("moves only the selected members and never nests frames", () => {
    const { frame, note } = setup();
    const target = createAnnotationNode(
      "section",
      { x: 400, y: 0 },
      "annotation-next",
    );
    const moved = changeGraphMembers(
      [frame, target, note],
      target.id,
      ["clean", note.id, frame.id],
      "add",
    );
    expect(moved[0]?.data.memberIds).toEqual(["ocr"]);
    expect(moved[1]?.data.memberIds).toEqual(["clean", note.id]);
    const released = changeGraphMembers(
      moved,
      target.id,
      ["clean", "ocr"],
      "remove",
    );
    expect(released[1]?.data.memberIds).toEqual([note.id]);
    expect(released[0]?.data.memberIds).toEqual(["ocr"]);
  });

  it("blocks only the group's exact active targets on both the canvas and outline", async () => {
    const { input, frame } = setup();
    const { result } = await renderHook(useCanvasGraphs, {
      ...input,
      ownRunsOnOpenGraph: [
        {
          runId: "run-1",
          graphId: "main",
          scope: "selected",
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

    expect(namedGraphs.get(frame.id)?.canRun).toBe(false);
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
    expect(input.commit).not.toHaveBeenCalled();
    expect(input.runGraph).not.toHaveBeenCalled();
  });
});
