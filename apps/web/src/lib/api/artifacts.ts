import { isStoredNumber, stringifyLosslessJson } from "../lossless-json";
import { API_BASE, request } from "./client";
import type {
  ArtifactRef,
  ArtifactSourceNamesRequest,
  ArtifactSourceNamesResponse,
  ArtifactValueFilter,
  CreateArtifactRequest,
  CreateArtifactResponse,
  GeoExactFeature,
  GeoFeatureQuery,
  GpkgLayersResponse,
  RelatedLineageRequest,
  RelatedLineageResponse,
  ResolveLineageRequest,
  ResolveLineageResponse,
  TableCell,
  TablePage,
  TableSchema,
  TableTextArtifacts,
  ThumbnailEdge,
  TiffRegionDiff,
} from "./contract";

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ArtifactInteractionScalar = string | number | boolean | null;

export interface TableExactMatchInput {
  values: Record<string, ArtifactInteractionScalar>;
}

export interface TableExactMatchGroupInput {
  rows: TableExactMatchInput[];
}

export interface TableQueryInput {
  session_filters?: readonly ArtifactValueFilter[];
  value_filters?: readonly ArtifactValueFilter[];
  focus_row_index?: number;
  filter_groups: TableExactMatchGroupInput[];
  highlight_groups: TableExactMatchGroupInput[];
  filter_row_indices?: number[];
  highlight_row_indices?: number[];
  offset: number;
  limit: number;
  column_ids?: string[];
  max_cell_characters: number;
}

export interface GeoFeatureQueryInput {
  rows: TableExactMatchInput[];
}

export function artifactContentUrl(
  workspaceId: string,
  contentUrl: string | null | undefined,
): string | null {
  if (!contentUrl) return null;

  if (/^[a-z][a-z\d+.-]*:/i.test(contentUrl)) return contentUrl;
  if (contentUrl.startsWith("/api/")) return contentUrl;
  if (contentUrl.startsWith("/v1/")) return `${API_BASE}${contentUrl}`;

  const resolved = new URL(
    contentUrl,
    `https://grafy.invalid/api/v1/workspaces/${encodeURIComponent(workspaceId)}/`,
  );
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

/**
 * Resolve the URL that serves an artifact's own bytes, typed with its stored
 * content type. Unlike `/download`, it asks for no export format, so it shows
 * any artifact the caller can name by id — a library file or a run output.
 */
export function artifactInlineContentUrl(
  workspaceId: string,
  artifactId: string,
): string {
  return artifactContentUrl(
    workspaceId,
    `./artifacts/${encodeURIComponent(artifactId)}/content`,
  ) as string;
}

/**
 * A small WebP of an image artifact or one PDF page, for anything that shows a
 * picture smaller than the stored file. Pages are 0-based.
 */
export function artifactThumbnailUrl(
  workspaceId: string,
  artifactId: string,
  edge: ThumbnailEdge,
  page = 0,
): string {
  return `${API_BASE}/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/thumbnail?edge=${edge}&page=${page}`;
}

/**
 * The same thumbnail with a shorter long side, for a card drawn small. A URL
 * that is no thumbnail, or already that small, comes back as it is.
 */
export function thumbnailUrlAtEdge(url: string, edge: ThumbnailEdge): string {
  const [path = "", query] = url.split("?");
  if (!query || !path.endsWith("/thumbnail")) return url;
  const params = new URLSearchParams(query);
  if (Number(params.get("edge")) <= edge) return url;
  params.set("edge", String(edge));
  return `${path}?${params}`;
}

/**
 * Resolve the download URL for an artifact in the given format. The artifact
 * summary carries `download_formats`; the caller picks one format and builds
 * the relative `/download` URL.
 */
export function artifactDownloadUrl(
  workspaceId: string,
  artifactId: string,
  format: string,
): string {
  return artifactContentUrl(
    workspaceId,
    `./artifacts/${encodeURIComponent(artifactId)}/download?format=${encodeURIComponent(format)}`,
  ) as string;
}

export function getArtifactTablePage(
  workspaceId: string,
  artifactId: string,
  offset: number,
  limit: number,
  columnIds: readonly string[],
  maxCellCharacters: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    offset: String(offset),
    limit: String(limit),
    max_cell_characters: String(maxCellCharacters),
  });
  for (const columnId of columnIds) {
    query.append("column_ids", columnId);
  }
  return request<TablePage>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/table/page?${query}`,
    { signal },
  );
}

export function getArtifactTableSchema(
  workspaceId: string,
  artifactId: string,
  signal?: AbortSignal,
) {
  return request<TableSchema>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/table/schema`,
    { signal },
  );
}

/** What changed in these TIFF text regions since the artifact they began as. */
export function getTiffRegionDiff(
  workspaceId: string,
  artifactId: string,
  signal?: AbortSignal,
) {
  return request<TiffRegionDiff>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/regions/diff?baseline=origin`,
    { signal },
  );
}

export function queryArtifactTablePage(
  workspaceId: string,
  artifactId: string,
  query: TableQueryInput,
  signal?: AbortSignal,
) {
  return request<TablePage>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/table/query`,
    { body: query, signal },
  );
}

export function queryArtifactGeoFeatures(
  workspaceId: string,
  artifactId: string,
  query: GeoFeatureQueryInput,
  signal?: AbortSignal,
) {
  return request<GeoFeatureQuery>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/geo/query`,
    { body: query, signal },
  );
}

export function getArtifactGeoExactFeature(
  workspaceId: string,
  sourceArtifactId: string,
  featureIndex: number,
  signal?: AbortSignal,
) {
  return request<GeoExactFeature>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(sourceArtifactId)}/geo/features/${featureIndex}`,
    { signal },
  );
}

/** The vector layers of a stored GeoPackage, for choosing one to read. */
export function getArtifactGpkgLayers(
  workspaceId: string,
  artifactId: string,
  options: { signal?: AbortSignal } = {},
): Promise<GpkgLayersResponse> {
  return request<GpkgLayersResponse>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/gpkg/layers`,
    { signal: options.signal },
  );
}

/** Only references missing from the Library need a metadata lookup. */
export async function getArtifactSourceNames(
  workspaceId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  const batchSize = 1000;
  for (let start = 0; start < ids.length; start += batchSize) {
    const body: ArtifactSourceNamesRequest = {
      artifact_ids: ids.slice(start, start + batchSize),
    };
    const result = await request<ArtifactSourceNamesResponse>(
      "POST",
      `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/source-names`,
      { body },
    );
    for (const [id, name] of Object.entries(result.names)) names.set(id, name);
  }
  return names;
}

export function resolveArtifactLineage(
  workspaceId: string,
  body: ResolveLineageRequest,
  signal?: AbortSignal,
) {
  return request<ResolveLineageResponse>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/lineage/resolve`,
    { body, signal },
  );
}

export function getRelatedArtifactLineage(
  workspaceId: string,
  body: RelatedLineageRequest,
  signal?: AbortSignal,
) {
  return request<RelatedLineageResponse>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/lineage/related`,
    { body, signal },
  );
}

export function getArtifactTableCell(
  workspaceId: string,
  artifactId: string,
  rowIndex: number,
  columnId: string,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    row_index: String(rowIndex),
    column_id: columnId,
  });
  return request<TableCell>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/table/cell?${query}`,
    { signal },
  );
}

/** Each row's text in one column, made ready to be dragged out as its own artifact. */
export function createTableTextArtifacts(
  workspaceId: string,
  artifactId: string,
  columnId: string,
  limit: number,
  signal?: AbortSignal,
) {
  return request<TableTextArtifacts>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/table/text-artifacts`,
    { body: { column_id: columnId, offset: 0, limit }, signal },
  );
}

/**
 * Create an immutable authored artifact. Passing `derived_from_artifact_id`
 * records the source this version was edited from; the original is unchanged.
 */
export function createArtifact(
  workspaceId: string,
  body: CreateArtifactRequest,
  signal?: AbortSignal,
): Promise<CreateArtifactResponse> {
  return request<CreateArtifactResponse>(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts`,
    { body, signal, stringifyJson: stringifyLosslessJson },
  );
}

/**
 * Read an artifact's JSON payload. Authorable types store an object the
 * editors can round-trip; anything else is rejected rather than silently
 * wrapped.
 */
export async function fetchArtifactJsonPayload(
  workspaceId: string,
  artifactId: string,
  signal?: AbortSignal,
  parseJson?: (text: string) => unknown,
): Promise<Record<string, unknown>> {
  const payload = await request<unknown>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/content`,
    { signal, parseJson },
  );
  if (!isJsonObject(payload) || isStoredNumber(payload)) {
    throw new Error("Artifact content is not a JSON object");
  }
  return payload;
}

/** The canvas card ref for a newly created artifact. */
export function createdArtifactToRef(
  created: CreateArtifactResponse,
): ArtifactRef {
  return {
    artifact_id: created.artifact_id,
    artifact_type: created.artifact_type,
    schema_version: created.schema_version,
    content_hash: created.content_hash ?? null,
  };
}
