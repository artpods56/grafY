export const NEW_PROJECT_ROUTE_ID = "new";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A Workbench address names a Project; a Project holds the Graphs. */
export function isSupportedWorkbenchProjectRoute(
  _workspaceSlug: string,
  projectId: string,
): boolean {
  return projectId === NEW_PROJECT_ROUTE_ID || UUID_PATTERN.test(projectId);
}

export function workbenchProjectPath(
  workspaceSlug: string,
  projectId: string,
): string {
  return `/workspaces/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}`;
}

/** The Workbench query params Review owns (§2.3): `?review=…&output=…&item=…`. */
export const REVIEW_PARAM = "review";
export const REVIEW_OUTPUT_PARAM = "output";
export const REVIEW_ITEM_PARAM = "item";
/** `previous` or an output history entry id: Review compares with it. */
export const REVIEW_COMPARE_PARAM = "compare";
/** An output history entry id: Review shows that output, read-only. */
export const REVIEW_HISTORY_PARAM = "history";

/** One output of one step, and the 1-based item Review shows. */
export interface ReviewAddress {
  readonly graphId?: string | null;
  readonly nodeId: string;
  readonly port: string;
  /** 1-based, as on screen; 1 when absent. */
  readonly item?: number;
}

/**
 * A link that opens Review of one output (§2.2): the Project route with
 * `graph`, `review`, `output` and `item`. Stored indexes stay 0-based; `item`
 * is the 1-based page a person reads.
 */
export function projectReviewHref(
  workspaceSlug: string,
  projectId: string,
  { graphId, nodeId, port, item = 1 }: ReviewAddress,
): string {
  const params = new URLSearchParams();
  if (graphId) params.set("graph", graphId);
  params.set(REVIEW_PARAM, nodeId);
  params.set(REVIEW_OUTPUT_PARAM, port);
  params.set(
    REVIEW_ITEM_PARAM,
    String(Math.max(1, Math.floor(Number.isFinite(item) ? item : 1))),
  );
  return `${workbenchProjectPath(workspaceSlug, projectId)}?${params.toString()}`;
}
