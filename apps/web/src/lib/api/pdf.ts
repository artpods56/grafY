import { API_BASE, request } from "./client";
import type { paths } from "./generated/grafy";

type InfoRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/pdf/info"]["get"];
export type PdfInfo =
  InfoRoute["responses"][200]["content"]["application/json"];

export function pdfPath(workspaceId: string, artifactId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/pdf`;
}

export function getPdfInfo(path: string, signal: AbortSignal) {
  return request<PdfInfo>("GET", `${path}/info`, { signal });
}

export function pdfPageUrl(path: string, page: number) {
  return `${API_BASE}${path}/pages/${page}`;
}
