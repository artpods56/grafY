import {
  artifactInlineContentUrl,
  getArtifactTableSchema,
  thumbnailUrlAtEdge,
} from "@/lib/api/artifacts";
import type { TableSchema, ThumbnailEdge } from "@/lib/api/contract";
import { getImageInfo, imagePath, imageTileUrl } from "@/lib/api/images";

import { isGeoJsonFileArtifact } from "../../artifacts/artifact-card";
import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
} from "../../artifacts/artifact-renderers/card-text";
import { fetchEvalPayload } from "../../artifacts/artifact-renderers/eval/eval-artifact-renderer";
import {
  htmlPageKey,
  loadHtmlPage,
} from "../../artifacts/artifact-renderers/html-page";
import {
  firstTablePage,
  tableSchemaKey,
} from "../../artifacts/artifact-renderers/table/first-page";
import {
  currentTiffOverlay,
  fetchTiffTextOverlay,
} from "../../artifacts/artifact-renderers/tiff-text-renderer";
import {
  isPictureCached,
  loadPicture,
  pictureKey,
} from "../../artifacts/preview-queue/load-picture";
import type { PreviewLane } from "../../artifacts/preview-queue/preview-queue-reducer";
import type { PreviewRun } from "../../artifacts/preview-queue/preview-queue-store";
import {
  cachedData,
  isCached,
  warmCache,
  type PreviewCache,
} from "../../artifacts/preview-queue/warm-cache";
import type { ArtifactCardSurfaceData } from "../cell-contracts";
import {
  tiffTextCardImageUrl,
  tiffTextCardPictureRect,
} from "./tiff-text-card-preview";
import { previewTiles } from "./TiffWindowPreview";

type TiffOverlayData = Awaited<ReturnType<typeof fetchTiffTextOverlay>>;

/** What a settled card has to load before its renderer can draw it whole. */
export interface PlatePreviewLoad {
  readonly key: string;
  readonly lane: PreviewLane;
  readonly run: PreviewRun;
  /** Everything is in the cache: draw it without a turn in the queue. */
  readonly cached: boolean;
  /** The surface to draw, its picture at the size asked for. */
  readonly surface: ArtifactCardSurfaceData;
}

/**
 * The load of an artifact card's settled preview, or null for a card with
 * nothing to wait for. Maps are not here: `StaticMapPreview` holds its frame
 * itself, because a live map can hand one over at any time.
 */
export function platePreviewLoad(
  surface: ArtifactCardSurfaceData,
  edge: ThumbnailEdge,
  swr: PreviewCache,
): PlatePreviewLoad | null {
  const { workspaceId, artifact, previewKind } = surface;
  switch (previewKind) {
    case "image":
    case "tiff":
    case "pdf": {
      if (!surface.imageUrl || surface.previewError) return null;
      const imageUrl = thumbnailUrlAtEdge(surface.imageUrl, edge);
      return {
        lane: "light",
        key: pictureKey(imageUrl),
        run: (signal) => loadPicture(imageUrl, signal),
        cached: isPictureCached(imageUrl),
        surface: { ...surface, imageUrl },
      };
    }
    case "tiff-text": {
      const url = tiffTextUrl(surface);
      const linked = surface.tiffText?.linkedWindow;
      if (!workspaceId || (!url && !linked)) return null;
      const data = url ? cachedData<TiffOverlayData>(swr, url) : undefined;
      const { imageUrl } = tiffTextPicture(surface, data, edge);
      return {
        lane: "heavy",
        key: `tiff-text:${JSON.stringify([workspaceId, url, linked?.artifactId, linked?.selection.window, edge])}`,
        run: (signal) => loadTiffText(surface, workspaceId, edge, swr, signal),
        cached:
          (!url || data !== undefined) &&
          imageUrl !== null &&
          isPictureCached(imageUrl),
        surface,
      };
    }
    case "table": {
      if (!workspaceId || !artifact) return null;
      const schemaKey = tableSchemaKey(workspaceId, artifact.artifact_id);
      const cachedSchema = cachedData<TableSchema>(swr, schemaKey);
      return {
        lane: "heavy",
        key: `table:${workspaceId}:${artifact.artifact_id}`,
        run: async (signal) => {
          const schema = await warmCache(
            swr,
            schemaKey,
            () =>
              getArtifactTableSchema(workspaceId, artifact.artifact_id, signal),
            signal,
          );
          const page = firstTablePage(
            workspaceId,
            artifact.artifact_id,
            schema,
          );
          await warmCache(swr, page.key, () => page.fetch(signal), signal);
        },
        cached:
          cachedSchema !== undefined &&
          isCached(
            swr,
            firstTablePage(workspaceId, artifact.artifact_id, cachedSchema).key,
          ),
        surface,
      };
    }
    case "html-page": {
      if (!workspaceId || !artifact) return null;
      const key = htmlPageKey(workspaceId, artifact.artifact_id);
      return {
        lane: "heavy",
        key: key.join(":"),
        run: (signal) =>
          warmCache(
            swr,
            key,
            () => loadHtmlPage(workspaceId, artifact.artifact_id, signal),
            signal,
          ),
        cached: isCached(swr, key),
        surface,
      };
    }
    case "text":
    case "markdown": {
      if (!workspaceId || !artifact || surface.previewText != null) return null;
      if (isGeoJsonFileArtifact(artifact)) return null;
      const key = cardTextKey(
        workspaceId,
        artifact.artifact_id,
        cardTextLimit(artifact),
      );
      return {
        lane: "light",
        key: key.join(":"),
        run: (signal) => warmCache(swr, key, fetchCardText, signal),
        cached: isCached(swr, key),
        surface,
      };
    }
    case "eval-result":
    case "eval-summary":
    case "eval-comparison": {
      if (!workspaceId || !artifact) return null;
      const url = artifactInlineContentUrl(workspaceId, artifact.artifact_id);
      return {
        lane: "light",
        key: `eval:${url}`,
        run: (signal) => warmCache(swr, url, fetchEvalPayload, signal),
        cached: isCached(swr, url),
        surface,
      };
    }
    case "map":
    case "file":
      return null;
    default: {
      const _exhaustive: never = previewKind;
      return _exhaustive;
    }
  }
}

function tiffTextUrl({ tiffText }: ArtifactCardSurfaceData): string | null {
  return tiffText?.url ?? tiffText?.inputRegionsUrl ?? null;
}

export function tiffPageInfoKey(path: string, page: number) {
  return ["tiff-text-page-size", path, page] as const;
}

/** Which scan and which crop of it a settled `tiff-text` plate paints. */
export function tiffTextPicture(
  surface: ArtifactCardSurfaceData,
  data: Parameters<typeof currentTiffOverlay>[0],
  edge: ThumbnailEdge,
) {
  const { workspaceId, tiffText } = surface;
  const linked = tiffText?.linkedWindow;
  const overlay = currentTiffOverlay(
    data,
    tiffTextUrl(surface),
    linked?.artifactId,
  );
  const scanId =
    overlay?.rasterRef?.artifact_id ??
    overlay?.sourceRef.artifact_id ??
    linked?.artifactId ??
    null;
  const window = overlay?.bounds ?? linked?.selection.window ?? null;
  const imageUrl =
    workspaceId && scanId
      ? tiffTextCardImageUrl({ workspaceId, scanId, window, maxEdge: edge })
      : null;
  return { overlay, scanId, window, imageUrl };
}

async function loadTiffText(
  surface: ArtifactCardSurfaceData,
  workspaceId: string,
  edge: ThumbnailEdge,
  swr: PreviewCache,
  signal: AbortSignal,
) {
  const url = tiffTextUrl(surface);
  const linked = surface.tiffText?.linkedWindow;
  let data: TiffOverlayData | undefined;
  if (url) {
    try {
      data = await warmCache(swr, url, fetchTiffTextOverlay, signal);
    } catch (error) {
      // The wired scan still makes a picture without the regions.
      if (signal.aborted || !linked) throw error;
    }
  }
  const { scanId, window, imageUrl } = tiffTextPicture(surface, data, edge);
  if (imageUrl) return loadPicture(imageUrl, signal);
  const rect = tiffTextCardPictureRect(window);
  if (!scanId || !window || !rect) return undefined;
  const path = imagePath(workspaceId, scanId);
  const info = await warmCache(
    swr,
    tiffPageInfoKey(path, window.page),
    () => getImageInfo(path, window.page, signal),
    signal,
  );
  return Promise.all(
    previewTiles(info, rect).tiles.map(({ z, x, y }) =>
      loadPicture(
        imageTileUrl(path, window.page, {
          z,
          x,
          y,
          extension: info.tile_format,
        }),
        signal,
      ),
    ),
  );
}
