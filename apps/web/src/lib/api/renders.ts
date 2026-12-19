import { request } from "./client";
import type { GeoRenderDescriptor, GeoRenderRequest } from "./contract";

export function getArtifactGeoRender(
  workspaceId: string,
  artifactId: string,
  signal?: AbortSignal,
) {
  return request<GeoRenderDescriptor>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/geo/render`,
    { signal },
  );
}

export function renderGeoArtifacts(
  workspaceId: string,
  body: Omit<GeoRenderRequest, "basemap"> & {
    basemap?: GeoRenderRequest["basemap"];
  },
  signal?: AbortSignal,
) {
  return request<GeoRenderDescriptor>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/geo/render`,
    { body, signal },
  );
}
