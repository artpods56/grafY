// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/**
 * The canvas controller composes three command hooks whose return objects are
 * rebuilt every render (their callbacks are the stable part). The controller
 * test only needs identities from those objects, so the hooks become stubs.
 */
const stubs = vi.hoisted(() => ({
  cardVerbs: {
    onArtifactDownload: (_cardId: string) => {},
    onArtifactSaveToLibrary: undefined as undefined,
    onArtifactEdit: undefined as undefined,
    onArtifactDuplicateAndEdit: undefined as undefined,
  },
  onPlaceOutputPort: () => {},
  schemaBuilderOpen: () => {},
}));

const uploadFile = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/uploads")>()),
  uploadFile,
}));
vi.mock("./card-commands", () => ({
  useCardCommands: () => stubs.cardVerbs,
}));
vi.mock("./output-port-click", () => ({
  usePlaceOutputPort: () => stubs.onPlaceOutputPort,
}));
vi.mock("./useSchemaBuilderConversion", () => ({
  useSchemaBuilderConversion: () => ({
    open: stubs.schemaBuilderOpen,
    dialog: null,
  }),
}));

import { CellCanvas } from "../../cell-canvas/CellCanvas";
import type { AutosaveHold } from "../../collaboration/graph-autosave-reducer";
import { useGraphAutosave } from "../../collaboration/useGraphAutosave";
import {
  useCanvasController,
  type CanvasController,
  type CanvasControllerInput,
} from "./useCanvasController";

const roots: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    React.act(() => root.unmount());
    container.remove();
  }
  document.body.innerHTML = "";
});

const CELL_CARD = {
  id: "n1",
  title: "Source",
  subtitle: "test",
  kind: "operator" as const,
  col: 1,
  row: 1,
  widthCells: 8,
  heightCells: 4,
  resizable: true,
  ports: [],
};

function sceneWithCards(cards: readonly unknown[]) {
  return {
    artifactOriginCanvasEdges: [],
    canvasEdges: [],
    artifactCardCanvasEdges: [],
    cellImageNaturalSizes: new Map(),
    onCellArtifactImageLoad: () => {},
    libraryItemsByArtifactId: new Map(),
    cellScene: {
      graph: { cards, pipes: [] },
      surfaceById: { n1: { kind: "operator", configFields: [] } },
    },
  };
}

/**
 * Refs the controller receives from the shell are `useRef` objects and keep
 * one identity for the whole mount; the harness shares them the same way.
 */
const sharedRefs = {
  authoredDocumentRef: { current: { nodes: [] as unknown[], origins: [] } },
  localAuthoringEnabledRef: { current: true },
  presentationRoomSyncRef: {
    current: { submitMove: vi.fn(), submitMoveAnnotations: vi.fn() },
  },
};

function makeInput(overrides: Record<string, unknown> = {}) {
  const authoredDocumentRef = sharedRefs.authoredDocumentRef;
  const input = {
    workspaceId: "ws-1",
    projectId: "p-1",
    projectName: "Project",
    requestAddFiles: vi.fn(),
    openGraphId: "graph-1",
    registry: undefined,
    mutateCache: vi.fn(),
    toastManager: { add: vi.fn() },
    authoring: {
      authoredDocumentRef,
      selectedNodeIdSet: new Set<string>(),
      selectedEdgeIdSet: new Set<string>(),
      applyAuthoringCommands: vi.fn(),
    },
    shellUi: {
      setCanvasUpload: vi.fn(),
      collapsedAppendices: new Set<string>(),
      toggleAppendix: vi.fn(),
      configSections: {},
      setConfigSection: vi.fn(),
      libraryInsertAt: null,
      setLibraryOpen: vi.fn(),
      setShapesMenuOpen: vi.fn(),
      contextualDiscovery: null,
      openContextualDiscovery: vi.fn(),
      closeContextualDiscovery: vi.fn(),
      toggleInspectedPipe: vi.fn(),
      closeInspectedPipe: vi.fn(),
      pruneInspectedPipes: vi.fn(),
      closeCanvasPopovers: vi.fn(),
      setPendingConnectionRoute: vi.fn(),
      pendingFolderDrop: null,
      setPendingFolderDrop: vi.fn(),
    },
    authoredDocument: { origins: [] },
    localAuthoringEnabled: true,
    localAuthoringEnabledRef: sharedRefs.localAuthoringEnabledRef,
    localAuthoringBlockedMessage: "",
    canvasTargetRef: { current: null },
    canEditProject: true,
    setRunError: vi.fn(),
    clearRunError: vi.fn(),
    nodes: [],
    edges: [],
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    cardLayer: { nodes: [], edges: [], notes: [] },
    cardLayerRef: { current: { nodes: [], edges: [], notes: [] } },
    setCardLayer: vi.fn(),
    cardLayerCommands: {
      commitCardLayer: vi.fn(),
      removeAnnotation: vi.fn(),
      removeArtifactCard: vi.fn(),
      updateNoteColor: vi.fn(),
      updateNoteText: vi.fn(),
      updateArtifactCardEdge: vi.fn(),
      updateArtifactCardLayout: vi.fn(),
      updateArtifactCardTitle: vi.fn(),
    },
    cardCommands: {
      addArtifactCard: vi.fn(),
      addArtifactCards: vi.fn(),
      canMergeArtifactCards: vi.fn(),
      duplicateArtifactCard: vi.fn(),
      extractArtifactCardItem: vi.fn(),
      insertArtifactCardIntoSequence: vi.fn(),
      mergeArtifactCardRun: vi.fn(),
      mergeArtifactCards: vi.fn(),
      removeArtifactCardItem: vi.fn(),
      reorderArtifactCardItem: vi.fn(),
      replaceArtifactCardRef: vi.fn(() => ({ ok: true as const })),
      ungroupArtifacts: vi.fn(),
    },
    nodeCommands: {
      addNodeInputPlug: vi.fn(),
      removeNodeInputPlug: vi.fn(),
      reorderNodeInputPlug: vi.fn(),
    },
    canvasSelection: {
      selectOnly: vi.fn(),
      toggle: vi.fn(),
      clear: vi.fn(),
    },
    presentationRoomSyncRef: sharedRefs.presentationRoomSyncRef,
    canvasSectionRef: { current: null },
    cellCanvasHandle: null,
    setCellCanvasHandle: vi.fn(),
    screenToCanvasPoint: vi.fn(() => undefined),
    canvasReady: true,
    selectedNodeIds: [],
    selectedEdgeIdSet: new Set<string>(),
    selectionScope: { cardIds: new Set<string>(), pipeIds: new Set<string>() },
    running: false,
    runWorkflow: vi.fn(),
    nodeInstanceStates: {},
    engine: {
      notice: null,
      dismissNotice: vi.fn(),
      pickEngine: vi.fn(),
      connectFromWireDrop: vi.fn(),
      chooseProvider: vi.fn(),
      closePrompt: vi.fn(),
    },
    projectRoom: { presenceStore: {}, localSessionId: "session-1" },
    onDragCardsProgress: vi.fn(),
    setAutosaveHold: vi.fn(),
    closeGridPanel: vi.fn(),
    cleanupPanelOpen: false,
    setCleanupPanelOpen: vi.fn(),
    cleanupWrapRef: { current: null },
    scene: sceneWithCards([CELL_CARD]),
    look: {},
    routing: {},
    updateConfig: vi.fn(),
    onOutputPortClick: vi.fn(),
    revealCanvasCard: vi.fn(),
    ...overrides,
  };
  return input as unknown as CanvasControllerInput;
}

type Captured = {
  canvasProps: Record<string, unknown> | null;
  controller: CanvasController;
};

function mountController(initial: CanvasControllerInput) {
  const captures: Captured[] = [];
  function Harness({ input }: { input: CanvasControllerInput }) {
    const controller = useCanvasController(input);
    captures.push({
      canvasProps: controller.canvasProps as never,
      controller,
    });
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  React.act(() => {
    root.render(<Harness input={initial} />);
  });
  const rerender = (input: CanvasControllerInput) => {
    React.act(() => {
      root.render(<Harness input={input} />);
    });
  };
  return { captures, rerender };
}

const STABLE_CALLBACK_KEYS = [
  "onCanConnect",
  "onConnect",
  "onRemoveCards",
  "onRemovePipes",
  "onSelectionChange",
  "onPaneClick",
  "onSelectEdgeAttachment",
  "onOperatorRun",
  "onOperatorPromoteConfigField",
  "onOperatorUnbindConfigField",
  "onOperatorRemovePlug",
  "onOperatorReorderPlug",
  "onPickServiceEngine",
  "onCollectionRemoveMember",
] as const;

function expectCanvasProps(captures: Captured[]) {
  const props = captures.at(-1)!.canvasProps;
  if (!props) throw new Error("canvasProps is null; the scene was missing");
  return props;
}

describe("useCanvasController canvasProps bindings", () => {
  it("keeps Stage previews in read-only mode and hides placement", () => {
    const preview = vi.fn();
    const input = makeInput({ onOutputPortClick: preview });
    const { captures, rerender } = mountController(input);
    expect(expectCanvasProps(captures).onPlaceOutputPort).toBe(
      stubs.onPlaceOutputPort,
    );
    rerender({ ...input, localAuthoringEnabled: false });
    expect(expectCanvasProps(captures).onOutputPortClick).toBe(preview);
    expect(expectCanvasProps(captures).onPlaceOutputPort).toBeUndefined();
  });

  it("reorders a plug with the latest node commands and the port-local index", () => {
    const { captures, rerender } = mountController(makeInput());
    const bindings = captures.at(-1)!.controller.canvasProps;
    const latest = makeInput();
    rerender(latest);

    bindings?.onOperatorReorderPlug?.("map", "layers", "layers::roads", 1);

    expect(latest.nodeCommands.reorderNodeInputPlug).toHaveBeenCalledWith(
      "map",
      "layers",
      "roads",
      1,
    );
  });

  it("prefers an exact raw plug ID before decoding a composite ID", () => {
    const previous = sharedRefs.authoredDocumentRef.current;
    sharedRefs.authoredDocumentRef.current = {
      nodes: [
        {
          id: "map",
          operator_id: "gis.map.compose",
          operator_version: 2,
          config: {},
          position: { x: 0, y: 0 },
          input_plugs: [
            { id: "roads", port: "layers" },
            { id: "layers::roads", port: "layers" },
          ],
          artifact_type_bindings: [],
        },
      ],
      origins: [],
    };
    try {
      const input = makeInput();
      const { captures } = mountController(input);
      const bindings = captures.at(-1)!.controller.canvasProps;

      bindings?.onOperatorReorderPlug?.("map", "layers", "layers::roads", 0);

      expect(input.nodeCommands.reorderNodeInputPlug).toHaveBeenCalledWith(
        "map",
        "layers",
        "layers::roads",
        0,
      );
    } finally {
      sharedRefs.authoredDocumentRef.current = previous;
    }
  });

  it("holds the canvasProps object while no drawn value moves", () => {
    const input = makeInput();
    const { captures, rerender } = mountController(input);
    const first = expectCanvasProps(captures);
    expect(first.onPickServiceEngine).toBeTypeOf("function");

    rerender(input);

    expect(expectCanvasProps(captures)).toBe(first);
  });

  it("keeps every card callback the same function while the graph changes", () => {
    const { captures, rerender } = mountController(makeInput());
    const first = expectCanvasProps(captures);

    // A volatile frame: the node list, the card models, the artifact-card
    // layer and the presence room all arrive as fresh values. The handlers
    // keep their identity so the memoized cards hold; the props that *are*
    // the data move on.
    rerender(
      makeInput({
        nodes: [{ id: "n1", data: {} }],
        nodesRef: { current: [{ id: "n1", data: {} }] },
        cardLayer: { nodes: [], edges: [], notes: [] },
        projectRoom: { presenceStore: {}, localSessionId: "session-1" },
        scene: sceneWithCards([{ ...CELL_CARD, col: 3 }]),
      }),
    );

    const next = expectCanvasProps(captures);
    expect(next).not.toBe(first); // the card moved; the scene did change
    for (const key of STABLE_CALLBACK_KEYS) {
      expect(next[key], key).toBe(first[key]);
    }
  });

  it("reads the newest values, not the render that created the callback", () => {
    const firstCloseGridPanel = vi.fn();
    const firstRunWorkflow = vi.fn();
    const { captures, rerender } = mountController(
      makeInput({
        closeGridPanel: firstCloseGridPanel,
        runWorkflow: firstRunWorkflow,
      }),
    );
    const bindings = expectCanvasProps(captures);

    const nextCloseGridPanel = vi.fn();
    const nextRunWorkflow = vi.fn();
    rerender(
      makeInput({
        closeGridPanel: nextCloseGridPanel,
        runWorkflow: nextRunWorkflow,
      }),
    );
    const latest = expectCanvasProps(captures);

    // Same functions as the first render — so their closures must be live.
    expect(latest.onPaneClick).toBe(bindings.onPaneClick);
    React.act(() => {
      (latest.onPaneClick as () => void)();
    });
    expect(firstCloseGridPanel).not.toHaveBeenCalled();
    expect(nextCloseGridPanel).toHaveBeenCalledTimes(1);

    expect(latest.onOperatorRun).toBe(bindings.onOperatorRun);
    React.act(() => {
      (latest.onOperatorRun as (cardId: string) => void)("n1");
    });
    expect(firstRunWorkflow).not.toHaveBeenCalled();
    expect(nextRunWorkflow).toHaveBeenCalledWith("selected", ["n1"]);
  });

  it("gates onPickServiceEngine on local authoring without churning the rest", () => {
    const { captures, rerender } = mountController(makeInput());
    const authoring = expectCanvasProps(captures);

    rerender(
      makeInput({
        localAuthoringEnabled: false,
        canEditProject: false,
      }),
    );
    const readOnly = expectCanvasProps(captures);
    expect(readOnly.editable).toBe(false);
    expect(readOnly.onPickServiceEngine).toBeUndefined();
    expect(readOnly.onConvertToSchemaBuilder).toBeUndefined();

    rerender(makeInput());
    const restored = expectCanvasProps(captures);
    expect(restored.onPickServiceEngine).toBe(authoring.onPickServiceEngine);
  });
});

/** The one note on the canvas, as the card layer and the scene know it. */
const NOTE_LAYER = { nodes: [], edges: [], notes: [{ id: "note-1" }] };

function noteScene() {
  const scene = sceneWithCards([
    {
      id: "note-1",
      title: "",
      subtitle: "",
      kind: "annotation",
      col: 1,
      row: 1,
      widthCells: 10,
      heightCells: 6,
      ports: [],
    },
  ]);
  scene.cellScene.surfaceById = {
    "note-1": {
      kind: "annotation",
      bodyText: "",
      color: "slate",
    },
  } as never;
  return scene;
}

describe("useCanvasController autosave holds", () => {
  function mountHeld(overrides: Record<string, unknown> = {}) {
    const setAutosaveHold = vi.fn();
    const mounted = mountController(
      makeInput({ setAutosaveHold, ...overrides }),
    );
    setAutosaveHold.mockClear();
    return { ...mounted, setAutosaveHold };
  }

  it.each([
    ["onGestureActiveChange", "canvas"],
    ["onSpreadGestureActiveChange", "spread-gesture"],
  ])("holds for a gesture reported by %s", (name, id) => {
    const { captures, setAutosaveHold } = mountHeld();
    const report = expectCanvasProps(captures)[name] as (
      active: boolean,
    ) => void;

    React.act(() => report(true));
    React.act(() => report(false));

    expect(setAutosaveHold.mock.calls).toEqual([
      ["gesture", id, true],
      ["gesture", id, false],
    ]);
  });

  it("holds for as long as an upload runs", async () => {
    uploadFile.mockRejectedValue(new Error("disk on fire"));
    const { captures, setAutosaveHold } = mountHeld();

    await React.act(async () => {
      await captures
        .at(-1)!
        .controller.uploadFilesOntoCanvas([new File(["a"], "a.txt")]);
    });

    expect(setAutosaveHold.mock.calls).toEqual([
      ["upload", "canvas-upload-1", true],
      ["upload", "canvas-upload-1", false],
    ]);
  });

  it("holds while a card is open for typing", () => {
    const { captures, setAutosaveHold } = mountHeld({ cardLayer: NOTE_LAYER });
    const open = (cardId: string | null) =>
      React.act(() => {
        (
          expectCanvasProps(captures).onSetInlineEditingCardId as (
            id: string | null,
          ) => void
        )(cardId);
      });

    open("note-1");
    const whileOpen = setAutosaveHold.mock.calls.at(-1);
    open(null);

    expect(whileOpen).toEqual(["textDraft", "inline-editor", true]);
    expect(setAutosaveHold.mock.calls.at(-1)).toEqual([
      "textDraft",
      "inline-editor",
      false,
    ]);
  });

  it("lets go of an open card that left the canvas", () => {
    const { captures, rerender, setAutosaveHold } = mountHeld({
      cardLayer: NOTE_LAYER,
    });
    React.act(() => {
      (
        expectCanvasProps(captures).onSetInlineEditingCardId as (
          id: string,
        ) => void
      )("note-1");
    });

    // A new draft replaces the card layer without blurring anything.
    rerender(makeInput({ setAutosaveHold }));

    expect(setAutosaveHold.mock.calls.at(-1)).toEqual([
      "textDraft",
      "inline-editor",
      false,
    ]);
  });

  it("does not save a draft while a note is being typed", async () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn(async () => "saved" as const);
      const noHolds: ReadonlySet<AutosaveHold> = new Set();
      const base = {
        cardLayer: NOTE_LAYER,
        cardLayerRef: { current: NOTE_LAYER },
        scene: noteScene(),
        projectId: null,
      };
      function Draft() {
        const autosave = useGraphAutosave({
          scope: "draft:0",
          dirty: true,
          fingerprint: "a",
          holds: noHolds,
          save,
        });
        const [input] = React.useState(() =>
          makeInput({ ...base, setAutosaveHold: autosave.setHold }),
        );
        const { canvasProps } = useCanvasController(input);
        return canvasProps ? <CellCanvas {...canvasProps} /> : null;
      }
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push({ root, container });
      await React.act(async () => root.render(<Draft />));
      await React.act(async () => {
        container
          .querySelector('[data-card-id="note-1"]')!
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      const editor = container.querySelector<HTMLTextAreaElement>(
        '[data-annotation-editor="text"]',
      )!;

      editor.value = "Half a sentence";
      await React.act(async () => vi.advanceTimersByTimeAsync(5000));
      const callsWhileTyping = save.mock.calls.length;
      const textWhileTyping = container.querySelector<HTMLTextAreaElement>(
        '[data-annotation-editor="text"]',
      )?.value;
      await React.act(async () => editor.blur());
      await React.act(async () => vi.advanceTimersByTimeAsync(1000));

      expect(callsWhileTyping).toBe(0);
      expect(textWhileTyping).toBe("Half a sentence");
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
