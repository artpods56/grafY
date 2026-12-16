import { API_BASE, putUploadBytes, request } from "./client";
import type { components, paths } from "./generated/grafy";
import type {
  GeoExactFeature,
  GeoFeatureQuery,
  GeoRenderDescriptor,
  RelatedLineageRequest,
  RelatedLineageResponse,
  ResolveLineageRequest,
  ResolveLineageResponse,
  TableCell,
  TablePage,
  TableSchema,
  TableTextArtifacts,
  UploadResponse,
  UploadTarget,
} from "./contract";

export type ArtifactInteractionScalar = string | number | boolean | null;

export interface TableExactMatchInput {
  values: Record<string, ArtifactInteractionScalar>;
}

export interface TableExactMatchGroupInput {
  rows: TableExactMatchInput[];
}

export interface TableQueryInput {
  value_filters?: readonly components["schemas"]["ArtifactValueFilter"][];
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
 * Resolve the download URL for an artifact in the given format. The artifact
 * summary carries `download_formats`; the caller picks one format and builds
 * the relative `/download` URL.
 */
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

type ThumbnailRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/thumbnail"]["get"];

/** Longest sides the thumbnail route renders; pick the smallest that covers the display size. */
export type ThumbnailEdge = NonNullable<
  NonNullable<ThumbnailRoute["parameters"]["query"]>["edge"]
>;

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

type GeoRenderRequest = components["schemas"]["GeoRenderRequest"];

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
 * Upload a file the person picked or dropped, and return what it became.
 *
 * Three calls, because the API decides who holds the bytes: reserve a target,
 * send the file to that target (this API, or object storage behind a signed URL),
 * then complete, which is where the file turns into an artifact. The caller then
 * decides whether the artifact joins the Library — an upload that lands in
 * storage is not yet something anyone else can see.
 */
export async function uploadFile(
  workspaceId: string,
  file: File,
  signal?: AbortSignal,
): Promise<UploadResponse> {
  const path = `/v1/workspaces/${encodeURIComponent(workspaceId)}/uploads`;
  const target = await request<UploadTarget>("POST", path, {
    body: {
      filename: file.name,
      byte_size: file.size,
      content_type: file.type || null,
    },
    signal,
  });
  await putUploadBytes(
    { ...target, url: uploadTargetUrl(target) },
    file,
    file.type || "application/octet-stream",
    signal,
  );
  return request<UploadResponse>(
    "POST",
    `${path}/${encodeURIComponent(target.upload_id)}/complete`,
    { body: {}, signal },
  );
}

/**
 * Where the bytes actually go. A storage target is a signed absolute URL; an
 * API-owned target is a path relative to the API base, and the base is this
 * client's business, not the server's.
 */
function uploadTargetUrl(target: UploadTarget): string {
  const url = target.url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  return url.startsWith(API_BASE) ? url : `${API_BASE}${url}`;
}

export type NodeFieldOptionsStatus =
  components["schemas"]["FieldOptionsStatus"];
export type NodeFieldOption = components["schemas"]["NodeFieldOptionResponse"];
export type NodeFieldOptions =
  components["schemas"]["NodeFieldOptionsResponse"];

export interface NodeFieldAddress {
  workspaceId: string;
  projectId: string;
  graphId: string;
  nodeId: string;
  fieldName: string;
  includeAll?: boolean;
}

/**
 * The choices one saved node's field could hold, read from the live head.
 *
 * Any value stays acceptable: this is a list of suggestions, not a constraint,
 * and a status other than `ok` says why there are none right now.
 */
export function listNodeFieldOptions(
  address: NodeFieldAddress,
  signal?: AbortSignal,
) {
  const { workspaceId, projectId, graphId, nodeId, fieldName, includeAll } =
    address;
  const query = includeAll ? "?include_all=true" : "";
  return request<NodeFieldOptions>(
    "GET",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/graphs/${encodeURIComponent(graphId)}/nodes/${encodeURIComponent(nodeId)}/fields/${encodeURIComponent(fieldName)}/options${query}`,
    { signal },
  );
}

// --- Review: Checked marks and output history -------------------------------

export type OutputCheck = components["schemas"]["OutputCheckResponse"];
export type OutputCheckList = components["schemas"]["OutputCheckListResponse"];
export type OutputCheckWrite = components["schemas"]["OutputCheckWriteItem"];
export type InstanceHistory = components["schemas"]["InstanceHistoryResponse"];
export type InstanceHistoryEntry =
  components["schemas"]["InstanceHistoryEntryResponse"];

/** One output port of one step: what a Checked mark is about. */
export interface OutputPortAddress {
  graphId: string;
  nodeId: string;
  port: string;
}

function projectPath(workspaceId: string, projectId: string, suffix: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}${suffix}`;
}

/** The Checked marks on one output port, each naming who checked it. */
export function getOutputChecks(
  workspaceId: string,
  projectId: string,
  output: OutputPortAddress,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    graph_id: output.graphId,
    node_id: output.nodeId,
    port: output.port,
  });
  return request<OutputCheckList>(
    "GET",
    `${projectPath(workspaceId, projectId, "/output-checks")}?${query}`,
    { signal },
  );
}

/**
 * Mark items of one output as checked, all at once or not at all. There is no
 * DELETE: an item with `seen_artifact_id: null` removes its mark. An `index:`
 * key needs the `source_sequence_id` of the list it was read on.
 */
export function putOutputChecks(
  workspaceId: string,
  projectId: string,
  output: OutputPortAddress,
  items: readonly OutputCheckWrite[],
  signal?: AbortSignal,
) {
  return request<void>(
    "PUT",
    projectPath(workspaceId, projectId, "/output-checks"),
    {
      body: {
        graph_id: output.graphId,
        node_id: output.nodeId,
        port: output.port,
        items,
      },
      signal,
    },
  );
}

/**
 * The outputs one step instance had, newest first (at most 20), with the
 * settings and Run that produced each. `current` marks the one the step shows
 * now, which is not always the newest.
 */
export function getInstanceHistory(
  workspaceId: string,
  projectId: string,
  instance: {
    graphId: string;
    nodeId: string;
    callPath?: readonly string[];
    limit?: number;
  },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    graph_id: instance.graphId,
    node_id: instance.nodeId,
  });
  for (const segment of instance.callPath ?? []) {
    query.append("call_path", segment);
  }
  if (instance.limit !== undefined) query.set("limit", String(instance.limit));
  return request<InstanceHistory>(
    "GET",
    `${projectPath(workspaceId, projectId, "/instance-history")}?${query}`,
    { signal },
  );
}
