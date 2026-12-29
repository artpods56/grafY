// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ArtifactCardCanvasState,
  ArtifactCardEdge,
} from "../../artifacts/card-presentation";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import {
  libraryNameForCard,
  useCardCommands,
  type CardCommandProps,
  type CardCommandsDeps,
} from "./card-commands";

const api = vi.hoisted(() => ({
  saveArtifactToLibrary: vi.fn(),
  download: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  artifactDownloadUrl: (ws: string, id: string, format: string) =>
    `/download/${ws}/${id}.${format}`,
  artifactInlineContentUrl: (ws: string, id: string) => `/inline/${ws}/${id}`,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  saveArtifactToLibrary: api.saveArtifactToLibrary,
}));

vi.mock("../../artifacts/artifact-download", () => ({
  triggerArtifactDownload: api.download,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = new Date(2026, 11, 4, 15, 30);

const STEP: CellCardModel = {
  id: "step",
  title: "Text input",
  subtitle: "text.input",
  kind: "operator",
  col: 0,
  row: 0,
  widthCells: 12,
  heightCells: 8,
  ports: [
    {
      id: "text",
      name: "Text",
      direction: "output",
      rowOffset: 2,
      artifactTypeId: "scalar.text",
      shape: "one",
    },
  ],
};

const OUTPUT_LINK = {
  id: "link",
  source: STEP.id,
  target: "card",
  data: { sourcePortName: "text" },
} as ArtifactCardEdge;

const SURFACE = { filename: "notes.txt", typeLabel: "Text value" };

describe("libraryNameForCard", () => {
  it("names an output card after its step, output and day", () => {
    expect(
      libraryNameForCard({
        cardId: "card",
        surface: SURFACE,
        artifactId: "0123456789abcdef",
        cardEdges: [OUTPUT_LINK],
        cards: [STEP],
        now: NOW,
      }),
    ).toBe("Text input – Text – Dec 4, 2026");
  });

  it("falls back to the port's own name when the step no longer shows it", () => {
    expect(
      libraryNameForCard({
        cardId: "card",
        surface: SURFACE,
        artifactId: "0123456789abcdef",
        cardEdges: [OUTPUT_LINK],
        cards: [{ ...STEP, ports: [] }],
        now: NOW,
      }),
    ).toBe("Text input – text – Dec 4, 2026");
  });

  it("keeps a hand-made card's file name, else its type and id", () => {
    const base = {
      cardId: "card",
      artifactId: "0123456789abcdef",
      cardEdges: [],
      cards: [STEP],
      now: NOW,
    };
    expect(libraryNameForCard({ ...base, surface: SURFACE })).toBe("notes.txt");
    expect(
      libraryNameForCard({
        ...base,
        surface: { filename: "  ", typeLabel: "Text value" },
      }),
    ).toBe("Text value · 01234567");
  });

  it("cuts a long name to the Library's 160 characters", () => {
    const name = libraryNameForCard({
      cardId: "card",
      surface: SURFACE,
      artifactId: "0123456789abcdef",
      cardEdges: [OUTPUT_LINK],
      cards: [{ ...STEP, title: "x".repeat(200) }],
      now: NOW,
    });
    expect(Array.from(name)).toHaveLength(160);
  });
});

describe("useCardCommands", () => {
  const roots: Root[] = [];

  afterEach(() => {
    React.act(() => {
      for (const root of roots.splice(0)) root.unmount();
    });
    vi.clearAllMocks();
  });

  const outputSurface: CellCardSurfaceData = {
    kind: "artifact",
    typeLabel: "Text value",
    artifact: {
      artifact_id: "0123456789abcdef",
      artifact_type: "scalar.text",
      schema_version: 1,
    },
  } as CellCardSurfaceData;

  function mount(overrides: Partial<CardCommandsDeps> = {}) {
    let props: CardCommandProps = {};
    const toastManager = { add: vi.fn() };
    const mutateCache = vi.fn();
    const deps: CardCommandsDeps = {
      workspaceId: "ws",
      canEditProject: true,
      localAuthoringEnabled: true,
      cellScene: {
        graph: { cards: [STEP] },
        surfaceById: { card: outputSurface },
      },
      cardLayer: {
        nodes: [],
        edges: [OUTPUT_LINK],
        notes: [],
      } as unknown as ArtifactCardCanvasState,
      nodes: [],
      mutateCache: mutateCache as unknown as CardCommandsDeps["mutateCache"],
      toastManager: toastManager as unknown as CardCommandsDeps["toastManager"],
      setArtifactEditor: vi.fn(),
      setInlineEditingCardId: vi.fn(),
      duplicateArtifactCard: vi.fn(),
      ...overrides,
    };
    function Probe(current: CardCommandsDeps) {
      props = useCardCommands(current);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    roots.push(root);
    const render = (next: Partial<CardCommandsDeps>) =>
      React.act(() =>
        root.render(React.createElement(Probe, { ...deps, ...next })),
      );
    render({});
    return { props: () => props, toastManager, mutateCache, render };
  }

  it("keeps card handlers while using the latest scene and permissions", () => {
    const { props, render } = mount();
    const initial = props();

    render({
      nodes: [],
      cellScene: null,
      cardLayer: {
        nodes: [],
        edges: [],
        notes: [],
        views: [],
        bindings: [],
      },
    });
    initial.onArtifactDownload?.("card", null);

    expect(props().onArtifactDownload).toBe(initial.onArtifactDownload);
    expect(props().onArtifactSaveToLibrary).toBe(
      initial.onArtifactSaveToLibrary,
    );
    expect(props().onArtifactEdit).toBe(initial.onArtifactEdit);
    expect(props().onArtifactDuplicateAndEdit).toBe(
      initial.onArtifactDuplicateAndEdit,
    );
    expect(api.download).not.toHaveBeenCalled();

    render({ canEditProject: false, localAuthoringEnabled: false });
    initial.onArtifactSaveToLibrary?.("card");

    expect(props().onArtifactEdit).toBeUndefined();
    expect(props().onArtifactDuplicateAndEdit).toBeUndefined();
    expect(props().onArtifactSaveToLibrary).toBeUndefined();
    expect(api.saveArtifactToLibrary).not.toHaveBeenCalled();
  });

  it("saves an output card to the Library under its automatic name, without asking", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      api.saveArtifactToLibrary.mockResolvedValue({
        name: "Text input – Text – Dec 4, 2026",
      });
      const { props, toastManager, mutateCache } = mount();
      await React.act(async () => {
        await props().onArtifactSaveToLibrary?.("card");
      });
      expect(api.saveArtifactToLibrary).toHaveBeenCalledExactlyOnceWith("ws", {
        artifact_id: "0123456789abcdef",
        name: "Text input – Text – Dec 4, 2026",
      });
      expect(mutateCache).toHaveBeenCalledWith(["library-tree", "ws"]);
      expect(toastManager.add).toHaveBeenCalledWith({
        title: "Saved to Library",
        description: "Text input – Text – Dec 4, 2026",
        type: "success",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when the Library refuses", async () => {
    api.saveArtifactToLibrary.mockRejectedValue(new Error("Quota reached"));
    const { props, toastManager } = mount();
    await React.act(async () => {
      await props().onArtifactSaveToLibrary?.("card");
    });
    expect(toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't save to Library",
        description: "Quota reached",
        type: "error",
      }),
    );
  });

  it("does not save a card that is already in the Library", async () => {
    const { props } = mount({
      cellScene: {
        graph: { cards: [STEP] },
        surfaceById: {
          card: { ...outputSurface, inLibrary: true } as CellCardSurfaceData,
        },
      },
    });
    await React.act(async () => {
      await props().onArtifactSaveToLibrary?.("card");
    });
    expect(api.saveArtifactToLibrary).not.toHaveBeenCalled();
  });

  it("downloads the card's artifact in the asked format or inline", () => {
    const { props } = mount();
    props().onArtifactDownload?.("card", "txt");
    props().onArtifactDownload?.("card", null);
    expect(api.download.mock.calls).toEqual([
      ["/download/ws/0123456789abcdef.txt"],
      ["/inline/ws/0123456789abcdef"],
    ]);
  });

  it.each([
    { widthCells: 10, heightCells: 7, expected: "inline" },
    { widthCells: 8, heightCells: 7, expected: "dialog" },
    { widthCells: 10, heightCells: 4, expected: "dialog" },
  ])(
    "routes schema edits using the $widthCells by $heightCells card size",
    ({ widthCells, heightCells, expected }) => {
      const artifact = {
        artifact_id: "schema",
        artifact_type: "json.schema",
        schema_version: 1,
      };
      const setArtifactEditor = vi.fn();
      const setInlineEditingCardId = vi.fn();
      const duplicateArtifactCard = vi.fn().mockReturnValue("duplicate");
      const { props } = mount({
        cellScene: {
          graph: { cards: [{ ...STEP, id: "card", widthCells, heightCells }] },
          surfaceById: {},
        },
        cardLayer: {
          views: [],
          nodes: [
            {
              id: "card",
              position: { x: 0, y: 0 },
              data: { artifactRef: artifact, layout: null, mode: null },
            },
          ],
          edges: [],
          notes: [],
          bindings: [],
        },
        duplicateArtifactCard,
        setInlineEditingCardId,
        setArtifactEditor,
      });
      props().onArtifactEdit?.("card");
      props().onArtifactDuplicateAndEdit?.("card");
      if (expected === "inline") {
        expect(setInlineEditingCardId.mock.calls).toEqual([
          ["card"],
          ["duplicate"],
        ]);
        expect(setArtifactEditor).not.toHaveBeenCalled();
      } else {
        expect(duplicateArtifactCard).not.toHaveBeenCalled();
        expect(setArtifactEditor.mock.calls).toEqual([
          [{ kind: "edit", cardId: "card", sourceRef: artifact }],
          [{ kind: "duplicate", sourceCardId: "card", sourceRef: artifact }],
        ]);
      }
      props().onArtifactEdit?.("card", { dialog: true });
      expect(setArtifactEditor).toHaveBeenLastCalledWith({
        kind: "edit",
        cardId: "card",
        sourceRef: artifact,
      });
    },
  );

  it("offers no verb a person may not use", () => {
    const { props } = mount({
      canEditProject: false,
      localAuthoringEnabled: false,
    });
    expect(props().onArtifactDownload).toBeTypeOf("function");
    expect(props().onArtifactSaveToLibrary).toBeUndefined();
    expect(props().onArtifactEdit).toBeUndefined();
    expect(props().onArtifactDuplicateAndEdit).toBeUndefined();
  });

  it.each([
    ["scalar.text", 1],
    ["text.markdown", 1],
    ["scalar.boolean", 1],
    ["scalar.integer", 1],
    ["scalar.number", 1],
    ["json.raw", 1],
  ])(
    "opens %s@%s inline for Edit and Duplicate & Edit",
    (artifact_type, schema_version) => {
      const setInlineEditingCardId = vi.fn();
      const setArtifactEditor = vi.fn();
      const duplicateArtifactCard = vi.fn(() => "copy");
      const artifactRef = {
        artifact_id: "art-1",
        artifact_type,
        schema_version,
      };
      const { props } = mount({
        setInlineEditingCardId,
        setArtifactEditor,
        duplicateArtifactCard,
        cardLayer: {
          views: [],
          nodes: [
            {
              id: "card",
              position: { x: 0, y: 0 },
              data: { layout: null, mode: null, artifactRef },
            },
          ],
          edges: [],
          bindings: [],
          notes: [],
        },
      });
      props().onArtifactEdit?.("card");
      props().onArtifactDuplicateAndEdit?.("card");
      expect(duplicateArtifactCard).toHaveBeenCalledExactlyOnceWith(
        "card",
        artifactRef,
      );
      expect(setInlineEditingCardId.mock.calls).toEqual([["card"], ["copy"]]);
      expect(setArtifactEditor).not.toHaveBeenCalled();
    },
  );

  function mountConnectedOutput(artifact_type: string) {
    const artifactRef = {
      artifact_id: "current",
      artifact_type,
      schema_version: 1,
    };
    const setArtifactEditor = vi.fn();
    const duplicateArtifactCard = vi.fn(() => "copy");
    const setInlineEditingCardId = vi.fn();
    const { props } = mount({
      setArtifactEditor,
      duplicateArtifactCard,
      setInlineEditingCardId,
      cardLayer: {
        views: [],
        nodes: [
          {
            id: "card",
            position: { x: 0, y: 0 },
            data: { layout: null, mode: null, artifactRef },
          },
        ],
        edges: [OUTPUT_LINK],
        bindings: [],
        notes: [],
      },
      nodes: [
        {
          id: STEP.id,
          data: {
            run: {
              status: "succeeded",
              outputs: [
                {
                  port: "text",
                  value: artifactRef,
                  artifacts: [artifactRef],
                },
              ],
            },
          },
        },
      ] as unknown as CardCommandsDeps["nodes"],
    });

    return {
      props,
      artifactRef,
      setArtifactEditor,
      duplicateArtifactCard,
      setInlineEditingCardId,
    };
  }

  it.each([
    "ocr.tiff_text_regions",
    "ocr.tiff_recognized_text",
    "scalar.text",
    "text.markdown",
    "table.data",
  ])(
    "opens a standalone copy of a connected %s output inline",
    (artifact_type) => {
      const {
        props,
        artifactRef,
        setArtifactEditor,
        duplicateArtifactCard,
        setInlineEditingCardId,
      } = mountConnectedOutput(artifact_type);

      props().onArtifactDuplicateAndEdit?.("card");

      expect(setArtifactEditor).not.toHaveBeenCalled();
      expect(duplicateArtifactCard).toHaveBeenCalledExactlyOnceWith(
        "card",
        artifactRef,
      );
      expect(setInlineEditingCardId).toHaveBeenCalledExactlyOnceWith("copy");
    },
  );

  it("opens the duplicate dialog for a connected output without an inline editor", () => {
    const { props, artifactRef, setArtifactEditor } =
      mountConnectedOutput("json.data");

    props().onArtifactDuplicateAndEdit?.("card");

    expect(setArtifactEditor).toHaveBeenCalledExactlyOnceWith({
      kind: "duplicate",
      sourceCardId: "card",
      sourceRef: artifactRef,
    });
  });

  it("routes table.data@1 edit and duplicate-and-edit to their inline cards", () => {
    const setInlineEditingCardId = vi.fn();
    const setArtifactEditor = vi.fn();
    const duplicateArtifactCard = vi.fn().mockReturnValue("table-copy");
    const table = {
      artifact_id: "table-art-1",
      artifact_type: "table.data",
      schema_version: 1,
    };
    const { props } = mount({
      setInlineEditingCardId,
      setArtifactEditor,
      duplicateArtifactCard,
      cardLayer: {
        views: [],
        nodes: [
          {
            id: "table-card",
            position: { x: 0, y: 0 },
            data: { layout: null, mode: null, artifactRef: table },
          },
        ],
        edges: [],
        bindings: [],
        notes: [],
      },
    });

    props().onArtifactEdit?.("table-card");
    props().onArtifactDuplicateAndEdit?.("table-card");
    expect(setInlineEditingCardId.mock.calls).toEqual([
      ["table-card"],
      ["table-copy"],
    ]);
    expect(duplicateArtifactCard).toHaveBeenCalledExactlyOnceWith(
      "table-card",
      table,
    );
    expect(setArtifactEditor).not.toHaveBeenCalled();
  });

  it("prefers a card's custom title when saving to the Library", () => {
    const name = libraryNameForCard({
      cardId: "text-card",
      surface: {
        customTitle: "System Prompt",
        typeLabel: "Text",
      },
      artifactId: "0123456789abcdef",
      cardEdges: [],
      cards: [],
      now: new Date("2026-04-12T00:00:00Z"),
    });
    expect(name).toBe("System Prompt");
  });
});
