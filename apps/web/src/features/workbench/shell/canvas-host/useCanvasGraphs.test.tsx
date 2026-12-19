// @vitest-environment jsdom

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { createAnnotationNode } from "../../authoring/annotations";
import type { AuthoredGraphNode } from "../../authoring/graph-document";
import { renderHook } from "../../test/renderHook";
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
  const scene = {
    cards: [...nodes, note, frame].map(({ id }, col) => ({
      id,
      title: id,
      subtitle: "",
      col,
      row: 0,
      widthCells: 14,
      heightCells: 8,
      ports: [],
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
    definitionId: "main",
    document: { name: "Main", nodes, edges: [], origins: [], agents: [] },
    presentation,
    edges,
    scene,
    canEdit: true,
    canRun: true,
    selectedIds: ["ocr"],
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
    runSteps: vi.fn(),
  };
  return { input, title, frame, note, saved: () => saved };
}

afterEach(() => vi.unstubAllGlobals());

describe("the live canvas and the Graphs outline", () => {
  it("isolates, reveals and hides locally including notes and cross-boundary pipes", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
    const { input, frame, note, title } = setup();
    const { result, rerender } = await renderHook(useCanvasGraphs, input);
    const [named, other] = result.current.controls.groups;
    expect(result.current.title).toBe(title);
    act(() => result.current.controls.onToggleIsolate(named!));
    expect(result.current.visibleGraph?.cards.map((c) => c.id)).toEqual([
      "ocr",
      "clean",
      note.id,
      frame.id,
    ]);
    expect(result.current.visibleGraph?.pipes.map((p) => p.id)).toEqual(["0"]);
    expect(input.selection.selectOnly).toHaveBeenCalledWith({
      annotationIds: [frame.id],
    });
    expect(input.fit).toHaveBeenCalledWith(
      expect.objectContaining({ nodes: [{ id: frame.id }] }),
    );
    act(() => result.current.reveal("verify"));
    expect(result.current.visibleGraph).toBe(input.scene);
    act(() => result.current.controls.onToggleHidden(named!));
    expect(result.current.visibleGraph?.cards.map((c) => c.id)).toEqual(
      other?.nodeIds,
    );
    expect(result.current.visibleGraph?.pipes.map((p) => p.id)).toEqual(["2"]);
    await rerender({ ...input, definitionId: "legacy-copy", selectedIds: [] });
    expect(result.current.visibleGraph).toBe(input.scene);
    expect(input.commit).not.toHaveBeenCalled();
  });

  it("runs just the steps, names a connected component, and releases cards without rewiring them", async () => {
    const { input, saved, frame } = setup();
    const { result, rerender } = await renderHook(useCanvasGraphs, input);
    const [named, anonymous] = result.current.controls.groups;
    result.current.controls.onRun(named!);
    expect(input.runSteps).toHaveBeenCalledWith(["ocr", "clean"]);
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
    expect(input.runSteps).not.toHaveBeenCalled();
  });
});
