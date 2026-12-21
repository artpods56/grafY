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

import {
  useCanvasController,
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
    artifactViewerCanvasEdges: [],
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
  authoredDocumentRef: { current: { origins: [] } },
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
      selectedAgentIds: [] as string[],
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
    artifactViewers: { nodes: [], edges: [], annotations: [] },
    artifactViewersRef: { current: { nodes: [], edges: [], annotations: [] } },
    setArtifactViewers: vi.fn(),
    viewerCommands: {
      commitArtifactViewers: vi.fn(),
      removeAnnotation: vi.fn(),
      removeArtifactViewer: vi.fn(),
      updateAnnotationColor: vi.fn(),
      updateAnnotationLayout: vi.fn(),
      updateAnnotationText: vi.fn(),
      updateAnnotationTitle: vi.fn(),
      updateArtifactViewerEdge: vi.fn(),
      updateArtifactViewerLayout: vi.fn(),
      updateArtifactViewerTitle: vi.fn(),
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
    nodeCommands: { addNodeInputPlug: vi.fn(), removeNodeInputPlug: vi.fn() },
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

type Captured = { canvasProps: Record<string, unknown> | null };

function mountController(initial: CanvasControllerInput) {
  const captures: Captured[] = [];
  function Harness({ input }: { input: CanvasControllerInput }) {
    const controller = useCanvasController(input);
    captures.push({ canvasProps: controller.canvasProps as never });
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
        artifactViewers: { nodes: [], edges: [], annotations: [] },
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
