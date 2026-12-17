import { API_BASE, request } from "./client";
import type { paths } from "./generated/grafy";

type InfoRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/info"]["get"];
export type ImageInfo =
  InfoRoute["responses"][200]["content"]["application/json"];
type TileRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/tiles/{z}/{x}/{y}.{extension}"]["get"];

export function imagePath(workspaceId: string, artifactId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/image`;
}

export function getImageInfo(path: string, page: number, signal?: AbortSignal) {
  return request<ImageInfo>("GET", `${path}/info?page=${page}`, { signal });
}

export function imageTileUrl(
  path: string,
  page: number,
  tile: Pick<TileRoute["parameters"]["path"], "z" | "x" | "y" | "extension">,
) {
  return `${API_BASE}${path}/tiles/${tile.z}/${tile.x}/${tile.y}.${tile.extension}?page=${page}`;
}

export function imageThumbnailUrl(path: string, page: number) {
  return `${API_BASE}${path}/thumbnail?edge=512&page=${page}`;
}

/** A pixel rectangle on one page of a scan, served as a single PNG crop. */
export type SourceRegion = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly page?: number;
  /** Longest side of the returned PNG; the route allows 64…1024. */
  readonly maxEdge?: number;
};

/**
 * A PNG crop of one region of a scan — the area a `window` points at. Works
 * for `file.tiff@1` and `image.virtual_raster@1` artifacts alike, so a card can
 * show the exact window a detection ran on instead of the whole sheet.
 */
export function sourceRegionUrl(
  workspaceId: string,
  artifactId: string,
  region: SourceRegion,
): string {
  const params = new URLSearchParams({
    x: String(region.x),
    y: String(region.y),
    width: String(region.width),
    height: String(region.height),
    page: String(region.page ?? 0),
    max_edge: String(region.maxEdge ?? 512),
  });
  return `${API_BASE}/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/source/region?${params}`;
}
