import { API_BASE, request } from "./client";
import type { PdfInfo } from "./contract";

export function pdfPath(workspaceId: string, artifactId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/pdf`;
}

export function getPdfInfo(path: string, signal: AbortSignal) {
  return request<PdfInfo>("GET", `${path}/info`, { signal });
}

export function pdfPageUrl(path: string, page: number) {
  return `${API_BASE}${path}/pages/${page}`;
}
