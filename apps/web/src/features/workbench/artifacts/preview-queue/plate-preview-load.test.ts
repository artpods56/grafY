// @vitest-environment jsdom
import { mutate, unstable_serialize } from "swr";
import { afterEach, expect, it, vi } from "vitest";

import type { TableSchema } from "@/lib/api/contract";
import {
  platePreviewLoad,
  tiffTextPicture,
} from "../../cell-canvas/cards/plate-preview-load";
import type { ArtifactCardSurfaceData } from "../../cell-canvas/cell-contracts";
import {
  firstTablePage,
  tableSchemaKey,
} from "../artifact-renderers/table/first-page";
import { loadPicture } from "./load-picture";
import type { PreviewCache } from "./warm-cache";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["text", "markdown"] as const)(
  "leaves GeoJSON files on the map queue for a %s surface",
  (previewKind) => {
    const swr: PreviewCache = { cache: new Map(), mutate };
    const surface: ArtifactCardSurfaceData = {
      kind: "artifact",
      previewKind,
      artifactTypeId: "file.geojson",
      typeLabel: "GeoJSON",
      workspaceId: "ws",
      artifact: {
        artifact_id: "upload",
        artifact_type: "file.geojson",
        schema_version: 1,
      },
    };

    const load = platePreviewLoad(surface, 256, swr);

    expect(load).toBeNull();
  },
);

it("requires the schema and the matching first page to draw a cached table", () => {
  const swr: PreviewCache = { cache: new Map(), mutate };
  const schema: TableSchema = {
    columns: [{ id: "name", title: "Name", value_type: "text" }],
    total_rows: 1,
  };
  const surface: ArtifactCardSurfaceData = {
    kind: "artifact",
    previewKind: "table",
    artifactTypeId: "table.rows",
    typeLabel: "Table",
    workspaceId: "ws",
    artifact: {
      artifact_id: "a",
      artifact_type: "table.rows",
      schema_version: 1,
    },
  };
  swr.cache.set(unstable_serialize(tableSchemaKey("ws", "a")), {
    data: schema,
  });

  const partial = platePreviewLoad(surface, 256, swr);
  expect(partial?.cached).toBe(false);

  swr.cache.set(unstable_serialize(firstTablePage("ws", "a", schema).key), {
    data: { rows: [] },
  });
  const complete = platePreviewLoad(surface, 256, swr);

  expect(complete).toMatchObject({ lane: "heavy", cached: true });
});

class LoadedImage {
  onload?: () => void;
  set src(url: string) {
    if (url) this.onload?.();
  }
}

it.each(["image", "pdf", "tiff"] as const)(
  "reuses a loaded %s at the same edge only",
  async (previewKind) => {
    vi.stubGlobal("Image", LoadedImage);
    const swr: PreviewCache = { cache: new Map(), mutate };
    const surface: ArtifactCardSurfaceData = {
      kind: "artifact",
      previewKind,
      artifactTypeId: "image.raster",
      typeLabel: "Image",
      imageUrl: `/artifacts/${previewKind}/thumbnail?edge=1024&page=0`,
    };
    const load = platePreviewLoad(surface, 256, swr)!;
    expect(load).toMatchObject({ lane: "light", cached: false });

    await load.run(new AbortController().signal);
    const same = platePreviewLoad(surface, 256, swr);
    const sharper = platePreviewLoad(surface, 512, swr);

    expect(same?.cached).toBe(true);
    expect(sharper?.cached).toBe(false);
  },
);

it("requires an overlay only when the scan has an overlay URL", async () => {
  vi.stubGlobal("Image", LoadedImage);
  const swr: PreviewCache = { cache: new Map(), mutate };
  const linkedWindow = {
    artifactId: "scan",
    selection: { window: { page: 0, row: 0, col: 0, width: 400, height: 300 } },
  };
  const surface: ArtifactCardSurfaceData = {
    kind: "artifact",
    previewKind: "tiff-text",
    artifactTypeId: "ocr.tiff_recognized_text",
    typeLabel: "Text",
    workspaceId: "ws",
    tiffText: { url: null, recognized: true, linkedWindow },
  };
  const { imageUrl } = tiffTextPicture(surface, undefined, 256);
  await loadPicture(imageUrl!, new AbortController().signal);

  const linked = platePreviewLoad(surface, 256, swr);
  const missing = platePreviewLoad(
    {
      ...surface,
      tiffText: { url: "/overlay", recognized: true, linkedWindow },
    },
    256,
    swr,
  );

  expect(linked).toMatchObject({ lane: "heavy", cached: true });
  expect(missing?.cached).toBe(false);
});
