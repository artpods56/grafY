// @vitest-environment jsdom

import * as React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";

import type { PlacedLibraryItem } from "@/lib/api";

import { DEFAULT_ARTIFACT_CARD_WIDTH } from "../../artifacts/artifact-card";
import type { ArtifactDropPayload } from "../../artifacts/artifact-drop";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { deferred } from "../../test/deferred";
import { renderHook } from "../../test/renderHook";
import type { CanvasPlacementTarget } from "../initiatingGraphPlacement";
import type { PendingFolderDropState } from "../session/shell-ui-reducer";
import {
  useCanvasFilePlacement,
  type UseCanvasFilePlacementInput,
} from "./useCanvasFilePlacement";

const api = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  saveUploadedArtifactToLibrary: vi.fn(),
  listTree: vi.fn(),
  createFolder: vi.fn(),
  moveItems: vi.fn(),
}));

vi.mock("@/lib/api/uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/uploads")>()),
  uploadFile: api.uploadFile,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  saveUploadedArtifactToLibrary: api.saveUploadedArtifactToLibrary,
  libraryFoldersApi: {
    listTree: api.listTree,
    createFolder: api.createFolder,
    moveItems: api.moveItems,
  },
}));

const placedItem = (artifactId: string): PlacedLibraryItem =>
  ({
    artifact: {
      artifact_id: artifactId,
      artifact_type: "scalar.text",
      schema_version: 1,
      content_type: "text/plain",
    },
    folder_id: null,
    name: `${artifactId}.txt`,
    provenance: {},
  }) as unknown as PlacedLibraryItem;

const textValue = (artifactId: string) => ({
  artifact_id: artifactId,
  artifact_type: "scalar.text",
  schema_version: 1,
});

const dropPayload = (artifactId: string): ArtifactDropPayload => ({
  value: textValue(artifactId),
  shape: "one",
});

const emptyDocument: AuthoredGraphDocument = {
  name: "Graph",
  nodes: [],
  edges: [],
  origins: [],
  graphs: [],
  cards: [],
  bindings: [],
  notes: [],
  views: [],
};

/** A supported node with one artifact input called "in". */
function consumerNode(accepts: "scalar.text" | "scalar.number") {
  const spec = nodeSpecFixture({
    operator_id: "consume",
    inputs: [
      artifactPortFixture({
        name: "in",
        direction: "input",
        artifact_type: { id: accepts, schema_version: 1 },
      }),
    ],
  });
  return {
    id: "n1",
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(spec),
  };
}

function harness(overrides: Partial<UseCanvasFilePlacementInput> = {}): {
  input: UseCanvasFilePlacementInput;
  canvasTargetRef: { current: CanvasPlacementTarget | null };
  spies: {
    requestAddFiles: ReturnType<typeof vi.fn>;
    mutateCache: ReturnType<typeof vi.fn>;
    setRunError: ReturnType<typeof vi.fn>;
    setCanvasUpload: ReturnType<typeof vi.fn>;
    applyAuthoringCommands: ReturnType<typeof vi.fn>;
    addArtifactCards: ReturnType<typeof vi.fn>;
    setPendingFolderDrop: ReturnType<typeof vi.fn>;
  };
} {
  const canvasTargetRef = {
    current: { kind: "draft", sessionId: "s1" } as CanvasPlacementTarget | null,
  };
  const spies = {
    requestAddFiles: vi.fn(),
    mutateCache: vi.fn().mockResolvedValue(undefined),
    setRunError: vi.fn(),
    setCanvasUpload: vi.fn(),
    applyAuthoringCommands: vi.fn(),
    addArtifactCards: vi.fn().mockReturnValue([]),
    setPendingFolderDrop: vi.fn(),
  };
  const input: UseCanvasFilePlacementInput = {
    workspaceId: "ws",
    projectName: "Atlas",
    registry: undefined,
    localAuthoringEnabled: true,
    localAuthoringEnabledRef: { current: true },
    canvasTargetRef,
    canEditProject: true,
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    authoredDocumentRef: { current: emptyDocument },
    cellScene: null,
    graphAtPoint: () => null,
    canvasSectionRef: { current: null },
    screenToCanvasPoint: (point: { x: number; y: number }) => point,
    pendingFolderDrop: null as PendingFolderDropState | null,
    ...spies,
    ...overrides,
  };
  return { input, canvasTargetRef, spies };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.listTree.mockResolvedValue({ folders: [] });
  api.createFolder.mockResolvedValue({ folder_id: "folder-1" });
});

describe("useCanvasFilePlacement.placeArtifactGroups", () => {
  const blocker = {
    id: "read",
    title: "Read a spreadsheet",
    subtitle: "",
    col: 0,
    row: 0,
    widthCells: 12,
    heightCells: 8,
    ports: [],
  };
  const cellScene = { graph: { cards: [blocker], pipes: [] }, surfaceById: {} };

  it("moves a mixed Library drop off an existing step as a single row", async () => {
    const { input, spies } = harness({ cellScene });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    const table = {
      ...dropPayload("table"),
      value: { ...textValue("table"), artifact_type: "table.data" },
    };
    // The pointer is over free space, but the left card would cover the step.
    rendered.result.current.placeArtifactGroups([table, dropPayload("notes")], {
      x: 510,
      y: 120,
    });
    expect(spies.addArtifactCards).toHaveBeenCalledTimes(1);
    const [cards] = spies.addArtifactCards.mock.calls[0] as [
      { position: { x: number; y: number } }[],
    ];
    expect(cards).toHaveLength(2);
    const left = cards[0]!.position;
    const right = cards[1]!.position;
    expect(right.y).toBe(left.y);
    expect(right.x - left.x).toBeGreaterThanOrEqual(600);
    expect(
      left.x >= 300 || left.y >= 200 || left.y + 360 <= 0 || right.x + 250 <= 0,
    ).toBe(true);
  });

  it("leaves a precise single-card drop at the pointer", async () => {
    const { input, spies } = harness({ cellScene });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    rendered.result.current.placeArtifactGroups([dropPayload("notes")], {
      x: 310,
      y: 120,
    });
    expect(spies.addArtifactCards).toHaveBeenCalledWith([
      {
        value: textValue("notes"),
        position: { x: 185, y: 96 },
        graphId: null,
      },
    ]);
  });
});

describe("useCanvasFilePlacement.addFilesFrom", () => {
  it("asks the Add files dialog for several files and uploads one directly", async () => {
    const { input, spies } = harness();
    const rendered = await renderHook(useCanvasFilePlacement, input);
    const first = new File(["a"], "a.txt", { type: "text/plain" });
    const second = new File(["b"], "b.txt", { type: "text/plain" });

    rendered.result.current.addFilesFrom(
      {
        entries: [
          { file: first, path: "a.txt" },
          { file: second, path: "b.txt" },
        ],
        fromFolder: false,
      },
      { x: 12, y: 20 },
    );
    expect(input.requestAddFiles).toHaveBeenCalledWith({
      entries: [
        { file: first, path: "a.txt" },
        { file: second, path: "b.txt" },
      ],
      folderName: null,
      point: { x: 12, y: 20 },
    });
    expect(api.uploadFile).not.toHaveBeenCalled();

    api.uploadFile.mockResolvedValue({
      artifact_id: "a1",
      filename: "a.txt",
    });
    api.saveUploadedArtifactToLibrary.mockResolvedValue(placedItem("a1"));
    await React.act(async () => {
      rendered.result.current.addFilesFrom({
        entries: [{ file: first, path: "a.txt" }],
        fromFolder: false,
      });
    });

    expect(input.requestAddFiles).toHaveBeenCalledTimes(1);
    expect(api.uploadFile).toHaveBeenCalledWith("ws", first);
    expect(api.saveUploadedArtifactToLibrary).toHaveBeenCalledWith("ws", {
      artifact_id: "a1",
      original_filename: "a.txt",
    });
    // The upload's card carries the uploaded artifact.
    expect(input.addArtifactCards).toHaveBeenCalledTimes(1);
    const [cards] = spies.addArtifactCards.mock.calls[0] as [
      { value: { artifact_id?: string } }[],
    ];
    expect(cards).toHaveLength(1);
    expect(cards[0]?.value).toMatchObject({ artifact_id: "a1" });
    // Filed in the Project's folder (created when missing) and the tree refreshes.
    expect(api.createFolder).toHaveBeenCalledWith({
      workspaceId: "ws",
      name: "Atlas",
      parentId: null,
    });
    expect(api.moveItems).toHaveBeenCalledWith({
      workspaceId: "ws",
      artifactIds: ["a1"],
      folderId: "folder-1",
    });
    expect(input.mutateCache).toHaveBeenCalledWith(["library-tree", "ws"]);
    expect(input.setCanvasUpload).toHaveBeenLastCalledWith(null);
  });
});

describe("useCanvasFilePlacement.uploadFilesOntoCanvas", () => {
  it("skips a canvas that changed mid-upload, clears progress, and reports failures", async () => {
    const { input, canvasTargetRef } = harness();
    const rendered = await renderHook(useCanvasFilePlacement, input);
    const kept = new File(["a"], "kept.txt", { type: "text/plain" });
    const lost = new File(["b"], "lost.txt", { type: "text/plain" });
    api.uploadFile
      .mockImplementationOnce(async () => {
        // The person switches Graph while this upload is in flight.
        canvasTargetRef.current = { kind: "draft", sessionId: "s2" };
        return { artifact_id: "a1", filename: "kept.txt" };
      })
      .mockRejectedValueOnce(new Error("disk on fire"));
    api.saveUploadedArtifactToLibrary.mockResolvedValue(placedItem("a1"));

    await React.act(async () => {
      await rendered.result.current.uploadFilesOntoCanvas([kept, lost]);
    });

    // The card the finished upload earned stays off the no-longer-initiating canvas.
    expect(input.addArtifactCards).not.toHaveBeenCalled();
    // The Library still got the artifact and its tree refresh.
    expect(input.mutateCache).toHaveBeenCalledWith(["library-tree", "ws"]);
    expect(input.setCanvasUpload).toHaveBeenLastCalledWith(null);
    expect(input.setRunError).toHaveBeenCalledWith(
      "Couldn't upload lost.txt (disk on fire).",
    );
  });

  it("places nothing when authoring is off", async () => {
    const { input } = harness({
      localAuthoringEnabledRef: { current: false },
    });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    await React.act(async () => {
      await rendered.result.current.uploadFilesOntoCanvas([
        new File(["a"], "a.txt", { type: "text/plain" }),
      ]);
    });
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(input.addArtifactCards).not.toHaveBeenCalled();
  });

  it.each([
    ["succeeds", () => Promise.resolve({ artifact_id: "a1", filename: "a" })],
    ["fails", () => Promise.reject(new Error("disk on fire"))],
  ])("holds the autosave until an upload that %s ends", async (_case, run) => {
    const onUploadActiveChange = vi.fn();
    const { input } = harness({ onUploadActiveChange });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    api.uploadFile.mockImplementation(run);
    api.saveUploadedArtifactToLibrary.mockResolvedValue(placedItem("a1"));

    await React.act(async () => {
      await rendered.result.current.uploadFilesOntoCanvas([
        new File(["a"], "a.txt", { type: "text/plain" }),
      ]);
    });

    const [taken, released] = onUploadActiveChange.mock.calls;
    expect(taken).toEqual([expect.any(String), true]);
    expect(released).toEqual([taken?.[0], false]);
  });

  it("releases the hold once the uploaded cards are placed", async () => {
    const onUploadActiveChange = vi.fn();
    const { input, spies } = harness({ onUploadActiveChange });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    api.uploadFile.mockResolvedValue({ artifact_id: "a1", filename: "a.txt" });
    api.saveUploadedArtifactToLibrary.mockResolvedValue(placedItem("a1"));

    await React.act(async () => {
      await rendered.result.current.uploadFilesOntoCanvas([
        new File(["a"], "a.txt", { type: "text/plain" }),
      ]);
    });

    const placedAt = spies.addArtifactCards.mock.invocationCallOrder[0]!;
    const releasedAt = onUploadActiveChange.mock.invocationCallOrder[1]!;
    expect(placedAt).toBeLessThan(releasedAt);
  });

  it("keeps one upload's hold while another finishes", async () => {
    const onUploadActiveChange = vi.fn();
    const { input } = harness({ onUploadActiveChange });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    const first = deferred<{ artifact_id: string; filename: string }>();
    const second = deferred<{ artifact_id: string; filename: string }>();
    api.uploadFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    api.saveUploadedArtifactToLibrary.mockResolvedValue(placedItem("a1"));
    let uploads!: Promise<void>[];
    await React.act(async () => {
      uploads = ["a.txt", "b.txt"].map((name) =>
        rendered.result.current.uploadFilesOntoCanvas([
          new File(["a"], name, { type: "text/plain" }),
        ]),
      );
    });
    const firstId = onUploadActiveChange.mock.calls[0]?.[0];
    const secondId = onUploadActiveChange.mock.calls[1]?.[0];

    await React.act(async () => {
      first.resolve({ artifact_id: "a1", filename: "a.txt" });
      await uploads[0];
    });
    const callsWithSecondInFlight = [...onUploadActiveChange.mock.calls];
    await React.act(async () => {
      second.resolve({ artifact_id: "a2", filename: "b.txt" });
      await uploads[1];
    });

    expect(secondId).not.toBe(firstId);
    expect(callsWithSecondInFlight).toEqual([
      [firstId, true],
      [secondId, true],
      [firstId, false],
    ]);
    expect(onUploadActiveChange).toHaveBeenLastCalledWith(secondId, false);
  });

  it("releases an upload still in flight on unmount, once", async () => {
    const onUploadActiveChange = vi.fn();
    const { input } = harness({ onUploadActiveChange });
    const rendered = await renderHook(useCanvasFilePlacement, input);
    const pending = deferred<{ artifact_id: string; filename: string }>();
    api.uploadFile.mockReturnValue(pending.promise);
    api.saveUploadedArtifactToLibrary.mockResolvedValue(placedItem("a1"));
    let upload!: Promise<void>;
    await React.act(async () => {
      upload = rendered.result.current.uploadFilesOntoCanvas([
        new File(["a"], "a.txt", { type: "text/plain" }),
      ]);
    });
    const uploadId = onUploadActiveChange.mock.calls[0]?.[0];

    await rendered.unmount();
    const callsAtUnmount = [...onUploadActiveChange.mock.calls];
    await React.act(async () => {
      pending.resolve({ artifact_id: "a1", filename: "a.txt" });
      await upload;
    });

    expect(callsAtUnmount).toEqual([
      [uploadId, true],
      [uploadId, false],
    ]);
    expect(onUploadActiveChange).toHaveBeenCalledTimes(2);
  });
});

describe("useCanvasFilePlacement.placeFolderDropGroups", () => {
  it("clears the pending drop and lays a chosen group on the canvas point", async () => {
    const pending: PendingFolderDropState = {
      drop: { folderName: "Field notes", groups: [], canPlaceAll: true },
      destination: { kind: "canvas", point: { x: 40, y: 60 } },
    };
    const { input, spies } = harness({ pendingFolderDrop: pending });
    const rendered = await renderHook(useCanvasFilePlacement, input);

    rendered.result.current.placeFolderDropGroups([dropPayload("a1")]);

    expect(input.setPendingFolderDrop).toHaveBeenCalledWith(null);
    expect(input.addArtifactCards).toHaveBeenCalledTimes(1);
    const [cards] = spies.addArtifactCards.mock.calls[0] as [
      { value: { artifact_id?: string }; position: { x: number; y: number } }[],
    ];
    expect(cards?.[0]?.value).toMatchObject({ artifact_id: "a1" });
    // Dropped, not button-placed: centred on the drop point, one card high.
    expect(cards?.[0]?.position).toEqual({
      x: 40 - DEFAULT_ARTIFACT_CARD_WIDTH / 2,
      y: 36,
    });
  });

  it("routes a single group to an input row and reports a refused type", async () => {
    const node = consumerNode("scalar.number");
    const pending: PendingFolderDropState = {
      drop: { folderName: "Field notes", groups: [], canPlaceAll: false },
      destination: {
        kind: "input",
        target: { nodeId: "n1", portName: "in", plugId: null },
      },
    };
    const { input } = harness({
      pendingFolderDrop: pending,
      nodesRef: { current: [node] },
    });
    const rendered = await renderHook(useCanvasFilePlacement, input);

    rendered.result.current.placeFolderDropGroups([dropPayload("a1")]);

    expect(input.setPendingFolderDrop).toHaveBeenCalledWith(null);
    // The text artifact reached the number input: placed nowhere, and said.
    expect(input.addArtifactCards).not.toHaveBeenCalled();
    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(input.setRunError).toHaveBeenCalledWith(
      expect.stringContaining("That input will not take"),
    );
  });
});

describe("useCanvasFilePlacement.placeArtifactOnInput", () => {
  it("binds an accepted artifact to the input slot", async () => {
    const node = consumerNode("scalar.text");
    const { input, spies } = harness({ nodesRef: { current: [node] } });
    const rendered = await renderHook(useCanvasFilePlacement, input);

    rendered.result.current.placeArtifactOnInput(dropPayload("a1"), {
      nodeId: "n1",
      portName: "in",
      plugId: null,
    });

    expect(input.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const [commands] = spies.applyAuthoringCommands.mock.calls[0] as [
      { kind: string; origin?: { to_node: string; to_port: string } }[],
    ];
    expect(commands).toMatchObject([
      { kind: "add_origin", origin: { to_node: "n1", to_port: "in" } },
    ]);
    expect(input.setRunError).not.toHaveBeenCalled();
  });

  it("reports why an input refuses the dropped type", async () => {
    const node = consumerNode("scalar.number");
    const { input } = harness({ nodesRef: { current: [node] } });
    const rendered = await renderHook(useCanvasFilePlacement, input);

    rendered.result.current.placeArtifactOnInput(dropPayload("a1"), {
      nodeId: "n1",
      portName: "in",
      plugId: null,
    });

    expect(input.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(input.setRunError).toHaveBeenCalledWith(
      expect.stringContaining(
        ": the port refuses the type, or two conversions tie.",
      ),
    );
  });
});

describe("useCanvasFilePlacement file drops", () => {
  it.each([
    ["takes a file dropped on the canvas", false, 1],
    ["leaves a drop that something above already handled", true, 0],
  ])("%s", async (_, handled, calls) => {
    const canvas = document.createElement("div");
    canvas.setAttribute("data-cell-canvas", "true");
    document.body.append(canvas);
    // jsdom lays nothing out: the canvas is under every point.
    document.elementsFromPoint = () => [canvas];
    const { input } = harness();
    await renderHook(useCanvasFilePlacement, input);
    const files = [new File(["a"], "a.txt"), new File(["b"], "b.txt")];
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { types: ["Files"], files },
    });
    if (handled) drop.preventDefault();

    await React.act(async () => {
      document.body.dispatchEvent(drop);
    });

    expect(input.requestAddFiles).toHaveBeenCalledTimes(calls);
    canvas.remove();
    Reflect.deleteProperty(document, "elementsFromPoint");
  });
});

it("drops a Library file onto a new Python input as one origin request", async () => {
  const addPythonInput = vi.fn();
  const python = {
    ...consumerNode("scalar.text"),
    data: createWorkflowNodeData(
      nodeSpecFixture({ operator_id: "python.execute" }),
    ),
  };
  const { input, spies } = harness({
    addPythonInput,
    nodesRef: { current: [python] },
  });
  const hook = await renderHook(useCanvasFilePlacement, input);
  const value = { ...textValue("csv"), artifact_type: "file.csv" };

  hook.result.current.placeArtifactOnInput(
    { value, shape: "one" },
    {
      nodeId: "n1",
      portName: ":python-add-input",
      addPythonInput: true,
      plugId: null,
    },
  );

  expect(addPythonInput).toHaveBeenCalledExactlyOnceWith("n1", {
    name_hint: "csv",
    artifact_type: { id: "file.csv", schema_version: 1 },
    shape: "one",
    required: true,
    origin: {
      value,
      role: "constant",
      collection_mode: "direct",
      conversion_path: [],
      source_card_ids: [null],
    },
  });
  expect(spies.applyAuthoringCommands).not.toHaveBeenCalled();
});
