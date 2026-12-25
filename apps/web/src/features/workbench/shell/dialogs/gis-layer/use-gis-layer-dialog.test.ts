// @vitest-environment jsdom

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PlacedLibraryItem } from "@/lib/api/library-folder-model";

import { createWorkflowNodeData } from "../../../authoring/types";
import type { WorkflowNode } from "../../../execution/execution-plan";
import { renderHook } from "../../../test/renderHook";
import { nodeSpecFixture } from "../../../test-fixtures";
import { useGisLayerDialog } from "./use-gis-layer-dialog";

const api = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  saveUploadedArtifactToLibrary: vi.fn(),
  getArtifactGpkgLayers: vi.fn(),
}));

vi.mock("@/lib/api/uploads", () => ({ uploadFile: api.uploadFile }));
vi.mock("@/lib/api/library", () => ({
  saveUploadedArtifactToLibrary: api.saveUploadedArtifactToLibrary,
}));
vi.mock("@/lib/api/artifacts", () => ({
  getArtifactGpkgLayers: api.getArtifactGpkgLayers,
}));

function libraryItem(id: string, type: string): PlacedLibraryItem {
  return {
    artifact: {
      artifact_id: id,
      artifact_type: type,
      schema_version: 1,
      content_type: "application/octet-stream",
      sha256: `sha-${id}`,
    },
    folder_id: null,
    name: `${id}.bin`,
    provenance: {
      call_path: [],
      saved_at: "2026-12-25T00:00:00Z",
      source: "upload",
    },
  } as PlacedLibraryItem;
}

function step(id: string, operatorId: string, title: string): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(
      nodeSpecFixture({ operator_id: operatorId, title }),
    ),
  };
}

async function renderDialogHook(
  nodes: readonly WorkflowNode[] = [],
  libraryItems: readonly PlacedLibraryItem[] | undefined = undefined,
) {
  const mutateCache = vi.fn().mockResolvedValue(undefined);
  const rendered = await renderHook(useGisLayerDialog, {
    workspaceId: "ws",
    nodes,
    libraryItems,
    mutateCache,
  });
  return { ...rendered, mutateCache };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useGisLayerDialog.uploadFile", () => {
  it("saves a file the tab can use to the Library and refreshes the tree", async () => {
    api.uploadFile.mockResolvedValue({
      artifact_id: "a1",
      artifact_type: "file.gpkg@1",
      filename: "parcels.gpkg",
    });
    api.saveUploadedArtifactToLibrary.mockResolvedValue(
      libraryItem("a1", "file.gpkg"),
    );
    const { result, mutateCache } = await renderDialogHook();
    const file = new File(["x"], "parcels.gpkg");
    const { signal } = new AbortController();

    const ref = await result.current.uploadFile(file, signal, "gpkg");

    expect(api.uploadFile).toHaveBeenCalledWith("ws", file, signal);
    expect(api.saveUploadedArtifactToLibrary).toHaveBeenCalledWith("ws", {
      artifact_id: "a1",
      original_filename: "parcels.gpkg",
    });
    expect(mutateCache).toHaveBeenCalledWith(["library-tree", "ws"]);
    expect(ref).toEqual({
      artifact_id: "a1",
      artifact_type: "file.gpkg",
      schema_version: 1,
      content_hash: "sha-a1",
    });
  });

  it("returns a file of the wrong type without saving it", async () => {
    api.uploadFile.mockResolvedValue({
      artifact_id: "a1",
      artifact_type: "file.tiff@1",
      filename: "scan.tif",
    });
    const { result, mutateCache } = await renderDialogHook();
    const file = new File(["x"], "scan.tif");

    const ref = await result.current.uploadFile(
      file,
      new AbortController().signal,
      "geojson",
    );

    expect(ref.artifact_type).toBe("file.tiff");
    expect(api.saveUploadedArtifactToLibrary).not.toHaveBeenCalled();
    expect(mutateCache).not.toHaveBeenCalled();
  });

  it("does not save an upload cancelled as its bytes arrived", async () => {
    const controller = new AbortController();
    api.uploadFile.mockImplementation(async () => {
      controller.abort();
      return {
        artifact_id: "a1",
        artifact_type: "file.gpkg@1",
        filename: "parcels.gpkg",
      };
    });
    const { result } = await renderDialogHook();

    const upload = result.current.uploadFile(
      new File(["x"], "parcels.gpkg"),
      controller.signal,
      "gpkg",
    );

    await expect(upload).rejects.toThrow();
    expect(api.saveUploadedArtifactToLibrary).not.toHaveBeenCalled();
  });
});

describe("useGisLayerDialog.loadGpkgLayers", () => {
  it("maps the layer summaries to the dialog's options", async () => {
    api.getArtifactGpkgLayers.mockResolvedValue({
      layers: [
        {
          name: "parcels",
          title: "Parcels",
          geometry_type: "POLYGON",
          feature_count: 7,
          crs: "EPSG:2180",
          readable: true,
        },
      ],
    });
    const { result } = await renderDialogHook();
    const { signal } = new AbortController();

    const layers = await result.current.loadGpkgLayers("a1", signal);

    expect(api.getArtifactGpkgLayers).toHaveBeenCalledWith("ws", "a1", {
      signal,
    });
    expect(layers).toEqual([
      {
        name: "parcels",
        title: "Parcels",
        geometryType: "POLYGON",
        featureCount: 7,
        crs: "EPSG:2180",
        readable: true,
      },
    ]);
  });
});

describe("useGisLayerDialog request", () => {
  const maps = [
    step("map-1", "gis.map.compose", "Compose map"),
    step("other", "table.filter", "Filter rows"),
    step("map-2", "gis.map.compose", "Compose map"),
  ];

  it("lists the open Graph's maps, numbered when there are several", async () => {
    const { result } = await renderDialogHook(maps);

    expect(result.current.composeMaps).toEqual([
      { id: "map-1", title: "Compose map 1" },
      { id: "map-2", title: "Compose map 2" },
    ]);
  });

  it("names each Library file with its ref", async () => {
    const { result } = await renderDialogHook(
      [],
      [libraryItem("a1", "file.gpkg")],
    );

    expect(result.current.libraryItems).toEqual([
      {
        name: "a1.bin",
        ref: {
          artifact_id: "a1",
          artifact_type: "file.gpkg",
          schema_version: 1,
          content_hash: "sha-a1",
        },
      },
    ]);
  });

  it("opens at the asked point, feeding the selected map, and closes", async () => {
    const { result } = await renderDialogHook(maps);

    await act(async () =>
      result.current.open({ at: { x: 3, y: 4 }, composeNodeId: "map-2" }),
    );
    const opened = result.current;
    await act(async () => result.current.close());

    expect(opened).toMatchObject({
      isOpen: true,
      at: { x: 3, y: 4 },
      initialTab: "geojson",
      initialMapTarget: { kind: "existing", nodeId: "map-2" },
    });
    expect(result.current.isOpen).toBe(false);
  });
});
