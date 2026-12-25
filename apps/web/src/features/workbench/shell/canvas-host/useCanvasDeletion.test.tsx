// @vitest-environment jsdom

import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import {
  DEFAULT_CANVAS_COLOR,
  DEFAULT_NOTE_LAYOUT,
} from "../../authoring/annotations";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import { createWorkflowNodeData } from "../../authoring/types";
import { renderHook } from "../../test/renderHook";
import { nodeSpecFixture } from "../../test-fixtures";
import { canvasPlacementTarget } from "../initiatingGraphPlacement";
import {
  useCanvasDeletion,
  type UseCanvasDeletionInput,
} from "./useCanvasDeletion";

/**
 * The removal split and the delete-undo algebra are pure and own their tests
 * (`workbench-cell-canvas.test.ts`, `delete-undo.test.ts` live beside them).
 * Here they are fakes: what this file checks is the hook — the microtask
 * batching, the notice's life, and which call reaches which command.
 */
const deleteUndo = vi.hoisted(() => ({
  snapshot: { tag: "delete-snapshot" },
  batch: {
    commands: [{ kind: "add_edge" as const, edge: { id: "pipe-1" } }],
    restored: {
      nodeIds: [] as string[],
      cardIds: [] as string[],
      noteIds: [] as string[],
    },
  },
  snapshotDelete: vi.fn(() => ({ tag: "delete-snapshot" })),
  deleteNoticeFor: vi.fn(() => ({
    kind: "notice.deleted" as const,
    count: 1,
  })),
  undoBatch: vi.fn(),
}));
vi.mock("../commands/delete-undo", () => deleteUndo);

const removals = vi.hoisted(() => ({
  partitionCellRemovals: vi.fn((..._args: unknown[]) => ({
    graphCommands: [] as GraphCommand[],
    removedCardIds: [] as string[],
    frozenCards: [],
    removedEmptyPreviewCardIds: [],
  })),
}));
vi.mock("../workbench-cell-canvas", () => ({
  partitionCellRemovals: removals.partitionCellRemovals,
}));

function emptyDocument(): AuthoredGraphDocument {
  return {
    name: "graph",
    graphs: [],
    nodes: [],
    edges: [],
    origins: [],
    cards: [],
    bindings: [],
    notes: [],
    views: [],
  };
}

function emptyCards(): ArtifactCardCanvasState {
  return { nodes: [], edges: [], bindings: [], notes: [], views: [] };
}

function makeInput(
  overrides: Partial<UseCanvasDeletionInput> = {},
): UseCanvasDeletionInput {
  const document = emptyDocument();
  const cards = emptyCards();
  return {
    canvasTargetRef: { current: { kind: "draft", sessionId: "draft" } },
    authoredDocument: document,
    authoredDocumentRef: { current: document },
    nodes: [],
    nodesRef: { current: [] },
    cardLayer: cards,
    cardLayerRef: { current: cards },
    artifactOriginCanvasEdges: [],
    canvasSelection: {
      clearWorkflowSelection: vi.fn(),
      selectOnly: vi.fn(),
    },
    applyAuthoringCommands: vi.fn(),
    commitCardLayer: vi.fn(() => true),
    updateArtifactCardActivity: vi.fn(),
    pruneInspectedPipes: vi.fn(),
    localAuthoringEnabled: true,
    localAuthoringEnabledRef: { current: true },
    canvasReady: true,
    selectedNodeIds: [],
    selectionScope: {
      cardIds: new Set(["card-1", "card-2", "n1", "n2"]),
      pipeIds: new Set(["pipe-1", "pipe-2"]),
    },
    selectedEdgeIdSet: new Set<string>(),
    running: false,
    setPendingConnectionRoute: vi.fn(),
    setRunError: vi.fn(),
    toastManager: {
      add: vi.fn(),
    } as unknown as UseCanvasDeletionInput["toastManager"],
    ...overrides,
  };
}

/** Let the queued microtask flush run, inside act so the notice renders. */
async function flushMicrotasks() {
  await React.act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  deleteUndo.batch.restored = { nodeIds: [], cardIds: [], noteIds: [] };
  deleteUndo.snapshotDelete.mockImplementation(() => deleteUndo.snapshot);
  deleteUndo.deleteNoticeFor.mockImplementation(() => ({
    kind: "notice.deleted",
    count: 1,
  }));
  deleteUndo.undoBatch.mockImplementation(() => deleteUndo.batch);
  removals.partitionCellRemovals.mockImplementation(() => ({
    graphCommands: [],
    removedCardIds: [],
    frozenCards: [],
    removedEmptyPreviewCardIds: [],
  }));
});

describe("useCanvasDeletion.duplicateSelectedNodes", () => {
  it.each([true, false])(
    "duplicates during a Run only with local authoring enabled (%s)",
    async (localAuthoringEnabled) => {
      const node = {
        id: "n1",
        data: createWorkflowNodeData(
          nodeSpecFixture({ operator_id: "text.transform" }),
        ),
        selected: true,
        position: { x: 0, y: 0 },
      };
      const input = makeInput({
        running: true,
        localAuthoringEnabled,
        nodes: [node],
        authoredDocument: {
          ...emptyDocument(),
          nodes: [addNodeCommand(node.id, node.data, node.position).node],
        },
      });
      const { result } = await renderHook(useCanvasDeletion, input);

      result.current.duplicateSelectedNodes();

      expect(input.applyAuthoringCommands).toHaveBeenCalledTimes(
        localAuthoringEnabled ? 1 : 0,
      );
      expect(input.canvasSelection.selectOnly).toHaveBeenCalledTimes(
        localAuthoringEnabled ? 1 : 0,
      );
    },
  );
});

describe("useCanvasDeletion.removeWithUndo", () => {
  it("coalesces a card call and a pipe call into one batch with one notice", async () => {
    const input = makeInput();
    const { result } = await renderHook(useCanvasDeletion, input);

    // The canvas's ⌫ reports its two layers in two synchronous calls.
    result.current.removeWithUndo(["card-1"], []);
    result.current.removeWithUndo([], ["pipe-1"]);
    expect(removals.partitionCellRemovals).not.toHaveBeenCalled();

    await flushMicrotasks();

    expect(deleteUndo.snapshotDelete).toHaveBeenCalledTimes(1);
    expect(removals.partitionCellRemovals).toHaveBeenCalledTimes(1);
    const flushCall = removals.partitionCellRemovals.mock.calls[0];
    expect(flushCall?.[0]).toEqual(["card-1"]);
    expect(flushCall?.[1]).toEqual(["pipe-1"]);
    expect(input.pruneInspectedPipes).toHaveBeenCalledWith(["pipe-1"]);
    expect(deleteUndo.deleteNoticeFor).toHaveBeenCalledWith(
      deleteUndo.snapshot,
      ["card-1"],
    );
    const [notice] = result.current.deleteUndo.notices;
    expect(result.current.deleteUndo.notices).toHaveLength(1);
    expect(typeof notice?.key).toBe("string");
    expect(typeof notice?.lead).toBe("string");
  });

  it("excludes stale cards and wires from the removal and its Undo snapshot", async () => {
    const document = {
      ...emptyDocument(),
      notes: [
        {
          id: "n1",
          text: "",
          position: { x: 0, y: 0 },
          color: DEFAULT_CANVAS_COLOR,
          layout: DEFAULT_NOTE_LAYOUT,
        },
      ],
    };
    const input = makeInput({
      authoredDocument: document,
      authoredDocumentRef: { current: document },
      selectionScope: {
        cardIds: new Set(["n1"]),
        pipeIds: new Set(["pipe-1"]),
      },
    });
    removals.partitionCellRemovals.mockImplementation(() => ({
      graphCommands: [{ kind: "remove_notes", note_ids: ["n1"] }],
      removedCardIds: [],
      frozenCards: [],
      removedEmptyPreviewCardIds: [],
    }));
    const { result } = await renderHook(useCanvasDeletion, input);

    result.current.removeWithUndo(["n1", "n2"], ["pipe-1", "pipe-2"]);
    await flushMicrotasks();

    expect(removals.partitionCellRemovals.mock.calls[0]?.slice(0, 2)).toEqual([
      ["n1"],
      ["pipe-1"],
    ]);
    expect(deleteUndo.snapshotDelete).toHaveBeenCalledExactlyOnceWith(
      document,
      expect.objectContaining({ notes: [] }),
    );
    expect(deleteUndo.deleteNoticeFor).toHaveBeenCalledWith(
      deleteUndo.snapshot,
      ["n1"],
    );
  });

  it("ignores an empty request entirely", async () => {
    const input = makeInput();
    const { result } = await renderHook(useCanvasDeletion, input);
    result.current.removeWithUndo([], []);
    await flushMicrotasks();
    expect(deleteUndo.snapshotDelete).not.toHaveBeenCalled();
    expect(result.current.deleteUndo.notices).toHaveLength(0);
  });
});

describe("useCanvasDeletion.deleteUndo", () => {
  /** Delete one card and let the batch flush, so a notice stands ready. */
  async function deletedWithNotice(input: UseCanvasDeletionInput) {
    const rendered = await renderHook(useCanvasDeletion, input);
    rendered.result.current.removeWithUndo(["card-1"], []);
    await flushMicrotasks();
    expect(rendered.result.current.deleteUndo.notices).toHaveLength(1);
    // The flush itself applies the (empty) removal batch; the undo starts clean.
    vi.mocked(input.applyAuthoringCommands).mockClear();
    return {
      ...rendered,
      key: rendered.result.current.deleteUndo.notices[0]!.key,
    };
  }

  it("keeps each independent deletion paired with its own snapshot", async () => {
    const input = makeInput();
    const first = { tag: "first" };
    const second = { tag: "second" };
    deleteUndo.snapshotDelete
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const { result, key } = await deletedWithNotice(input);

    result.current.removeWithUndo(["card-2"], []);
    await flushMicrotasks();

    const notices = result.current.deleteUndo.notices;
    expect(notices).toHaveLength(2);
    const otherKey = notices[1]!.key;
    expect(otherKey).not.toBe(key);

    React.act(() => result.current.deleteUndo.undo(key));

    expect(deleteUndo.undoBatch).toHaveBeenCalledWith(first, expect.anything());
    expect(
      result.current.deleteUndo.notices.map((notice) => notice.key),
    ).toEqual([otherKey]);

    React.act(() => result.current.deleteUndo.undo(otherKey));

    expect(deleteUndo.undoBatch).toHaveBeenLastCalledWith(
      second,
      expect.anything(),
    );
    expect(result.current.deleteUndo.notices).toHaveLength(0);
  });

  it("dismissing an older notice leaves the later Undo intact", async () => {
    const input = makeInput();
    const { result, key } = await deletedWithNotice(input);
    result.current.removeWithUndo(["card-2"], []);
    await flushMicrotasks();
    const second = result.current.deleteUndo.notices[1];

    React.act(() => result.current.deleteUndo.dismiss(key));

    expect(result.current.deleteUndo.notices).toEqual([second]);
    expect(deleteUndo.undoBatch).not.toHaveBeenCalled();
  });

  it("undo during a Run restores the document and the selection", async () => {
    const input = makeInput({ running: true });
    const restoredSelection = {
      nodeIds: ["card-1"],
      cardIds: [],
      noteIds: [],
    };
    deleteUndo.batch.restored = restoredSelection;

    const { result, key } = await deletedWithNotice(input);

    await React.act(async () => {
      result.current.deleteUndo.undo(key);
    });

    expect(deleteUndo.undoBatch).toHaveBeenCalledWith(
      deleteUndo.snapshot,
      input.authoredDocumentRef.current,
    );
    expect(input.applyAuthoringCommands).toHaveBeenCalledExactlyOnceWith(
      deleteUndo.batch.commands,
    );
    expect(input.canvasSelection.selectOnly).toHaveBeenCalledWith(
      restoredSelection,
    );
    expect(result.current.deleteUndo.notices).toHaveLength(0);
  });

  it("toasts and keeps nothing when the batch cannot be replayed", async () => {
    const input = makeInput();
    const { result, key } = await deletedWithNotice(input);
    deleteUndo.undoBatch.mockImplementation(() => null);

    await React.act(async () => {
      result.current.deleteUndo.undo(key);
    });

    expect(input.toastManager.add).toHaveBeenCalledWith({
      title: expect.any(String),
      type: "error",
    });
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(input.canvasSelection.selectOnly).not.toHaveBeenCalled();
    expect(result.current.deleteUndo.notices).toHaveLength(0);
  });

  it("toasts when authoring no longer allows the undo", async () => {
    const input = makeInput();
    const { result, key } = await deletedWithNotice(input);
    input.localAuthoringEnabledRef.current = false;

    await React.act(async () => {
      result.current.deleteUndo.undo(key);
    });

    expect(input.toastManager.add).toHaveBeenCalledWith({
      title: expect.any(String),
      type: "error",
    });
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("refuses to replay a retained deletion in another Project's graph", async () => {
    const input = makeInput({
      canvasTargetRef: {
        current: { kind: "saved", projectId: "one" },
      },
    });
    const { result, key } = await deletedWithNotice(input);
    input.canvasTargetRef.current = {
      kind: "saved",
      projectId: "two",
    };

    React.act(() => result.current.deleteUndo.undo(key));

    expect(deleteUndo.undoBatch).not.toHaveBeenCalled();
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(input.toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" }),
    );
  });

  it("restores a draft deletion once the draft has been saved", async () => {
    const input = makeInput();
    const { result, key } = await deletedWithNotice(input);
    input.canvasTargetRef.current = canvasPlacementTarget({
      projectId: "project-a",
      draftSessionId: "draft",
      createdFromDraftProjectId: "project-a",
    });

    await React.act(async () => {
      result.current.deleteUndo.undo(key);
    });

    expect(input.applyAuthoringCommands).toHaveBeenCalledWith(
      deleteUndo.batch.commands,
    );
    expect(input.toastManager.add).not.toHaveBeenCalled();
  });

  it("dismiss clears the notice without touching the document", async () => {
    const input = makeInput();
    const { result, key } = await deletedWithNotice(input);

    await React.act(async () => {
      result.current.deleteUndo.dismiss(key);
    });

    expect(result.current.deleteUndo.notices).toHaveLength(0);
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(deleteUndo.undoBatch).not.toHaveBeenCalled();
  });
});

describe("useCanvasDeletion.deleteGraph", () => {
  function withGraph(callers: AuthoredGraphDocument["nodes"] = []) {
    const step = addNodeCommand(
      "step",
      createWorkflowNodeData(nodeSpecFixture({ operator_id: "text.clean" })),
      { x: 0, y: 0 },
      "clean",
    ).node;
    const document: AuthoredGraphDocument = {
      ...emptyDocument(),
      graphs: [{ id: "clean", name: "Clean", color: DEFAULT_CANVAS_COLOR }],
      nodes: [step, ...callers],
    };
    return makeInput({
      authoredDocument: document,
      authoredDocumentRef: { current: document },
    });
  }

  it("removes the frame with its members and offers one Undo", async () => {
    const input = withGraph();
    const { result } = await renderHook(useCanvasDeletion, input);

    React.act(() => result.current.deleteGraph("clean"));

    expect(removals.partitionCellRemovals.mock.calls[0]?.[0]).toEqual(["step"]);
    expect(input.applyAuthoringCommands).toHaveBeenCalledExactlyOnceWith([
      { kind: "remove_graph", graph_id: "clean" },
    ]);
    expect(result.current.deleteUndo.notices).toHaveLength(1);
  });

  it("keeps a Graph that is still called and names the caller", async () => {
    const input = withGraph([
      {
        ...addNodeCommand(
          "call",
          createWorkflowNodeData(nodeSpecFixture({ operator_id: "clean" })),
          { x: 400, y: 0 },
        ).node,
        kind: "call",
      },
    ]);
    const { result } = await renderHook(useCanvasDeletion, input);

    React.act(() => result.current.deleteGraph("clean"));

    expect(input.setRunError).toHaveBeenCalledExactlyOnceWith(
      "“Clean” is still called from outside any Graph. Remove those call nodes first.",
    );
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(result.current.deleteUndo.notices).toHaveLength(0);
  });
});

describe("useCanvasDeletion.deleteSelectedNodes and deleteSelection", () => {
  it("deleteSelectedNodes queues the selected steps during a Run", async () => {
    const input = makeInput({ running: true, selectedNodeIds: ["n1", "n2"] });
    const { result } = await renderHook(useCanvasDeletion, input);
    result.current.deleteSelectedNodes();
    await flushMicrotasks();
    expect(removals.partitionCellRemovals.mock.calls[0]?.[0]).toEqual([
      "n1",
      "n2",
    ]);
    expect(input.setPendingConnectionRoute).toHaveBeenCalledWith(null);
    expect(input.setRunError).toHaveBeenCalledWith(null);
  });

  it("deleteSelectedNodes no-ops before the canvas is ready or when read-only", async () => {
    for (const overrides of [
      { canvasReady: false, selectedNodeIds: ["n1"] },
      { localAuthoringEnabled: false, selectedNodeIds: ["n1"] },
    ] satisfies Partial<UseCanvasDeletionInput>[]) {
      const input = makeInput(overrides);
      const { result, unmount } = await renderHook(useCanvasDeletion, input);
      result.current.deleteSelectedNodes();
      await flushMicrotasks();
      expect(removals.partitionCellRemovals).not.toHaveBeenCalled();
      expect(input.setPendingConnectionRoute).not.toHaveBeenCalled();
      await unmount();
      vi.clearAllMocks();
    }
  });

  it("deleteSelection takes pipes and cards during a Run", async () => {
    const input = makeInput({
      running: true,
      selectedNodeIds: ["n1"],
      selectedEdgeIdSet: new Set(["pipe-1", "pipe-2"]),
    });
    const { result } = await renderHook(useCanvasDeletion, input);
    result.current.deleteSelection();
    await flushMicrotasks();
    const selectionCall = removals.partitionCellRemovals.mock.calls[0];
    expect(selectionCall?.[0]).toEqual(["n1"]);
    expect(selectionCall?.[1]).toEqual(["pipe-1", "pipe-2"]);
  });

  it("deleteSelection no-ops before the canvas is ready, when read-only, and on an empty selection", async () => {
    for (const overrides of [
      { canvasReady: false, selectedNodeIds: ["n1"] },
      { localAuthoringEnabled: false, selectedNodeIds: ["n1"] },
      { selectedNodeIds: [], selectedEdgeIdSet: new Set<string>() },
    ] satisfies Partial<UseCanvasDeletionInput>[]) {
      const input = makeInput(overrides);
      const { result, unmount } = await renderHook(useCanvasDeletion, input);
      result.current.deleteSelection();
      await flushMicrotasks();
      expect(removals.partitionCellRemovals).not.toHaveBeenCalled();
      expect(input.setPendingConnectionRoute).not.toHaveBeenCalled();
      await unmount();
      vi.clearAllMocks();
    }
  });
});
