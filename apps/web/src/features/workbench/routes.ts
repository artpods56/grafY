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

/**
 * Legacy `?focus=` value. Stage reads it so an old link still opens one or
 * two cards or steps.
 */
export const FOCUS_PARAM = "focus";
/** Pane sources (`?pane=`), repeated or comma-separated. */
export const STAGE_PANE_PARAM = "pane";
/** Split tree (`?layout=`). Omitted for one pane or a default row of two. */
export const STAGE_LAYOUT_PARAM = "layout";
/** Panes beside Review's source and output (`?extra=`). */
export const STAGE_EXTRA_PARAM = "extra";
/** `?view=<id>`: a saved Named View of the open Graph, opened in the Stage. */
export const STAGE_VIEW_PARAM = "view";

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

export function workspaceProjectsPath(workspaceSlug: string): string {
  return `/workspaces/${encodeURIComponent(workspaceSlug)}/projects`;
}

/**
 * The operator Feedback reports page. The inbox itself is account-wide; it
 * lives in a Workspace's frame (`WorkspaceLayout`) so the shell, the active
 * Workspace and the Settings overlay stay put around it.
 */
export function workspaceFeedbackReportsPath(workspaceSlug: string): string {
  return `/workspaces/${encodeURIComponent(workspaceSlug)}/admin/feedback`;
}

/** The query param the Settings overlay owns (§2.3). */
export const SETTINGS_PARAM = "settings";

/** The Settings overlay's sections, in nav order. */
export const SETTINGS_SECTIONS = [
  "general",
  "members",
  "teams",
  "invitations",
  "keys",
  "packs",
  "tokens",
  "mcp",
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export function isSettingsSection(value: string): value is SettingsSectionId {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/**
 * The section a `?settings=` value opens: `null` when the param is absent or
 * empty (Settings closed), `general` for a value it does not know (§2.3 rule 5).
 */
export function parseSettingsSection(
  raw: string | null | undefined,
): SettingsSectionId | null {
  if (!raw) return null;
  return isSettingsSection(raw) ? raw : "general";
}

const BASE = "http://grafy.invalid";

/**
 * `href` (absolute, or a same-origin path) with `?settings={section}` set and
 * every other param kept. Returns a same-origin path.
 */
export function withSettingsParam(
  href: string,
  section: SettingsSectionId,
): string {
  const url = new URL(href, BASE);
  url.searchParams.set(SETTINGS_PARAM, section);
  const query = url.searchParams.toString();
  return `${url.pathname}${query ? `?${query}` : ""}${url.hash}`;
}

/**
 * The section a link opens in place, or null: a link opens Settings over the
 * current page when it points at the same origin and path (`currentHref`) and
 * carries a `settings` param. Card links built with `withSettingsParam` read
 * this way, so the canvas host can open the overlay instead of navigating.
 */
export function settingsSectionOfLink(
  linkHref: string,
  currentHref: string,
): SettingsSectionId | null {
  let link: URL;
  let current: URL;
  try {
    current = new URL(currentHref, BASE);
    link = new URL(linkHref, current);
  } catch {
    return null;
  }
  if (link.origin !== current.origin || link.pathname !== current.pathname) {
    return null;
  }
  return parseSettingsSection(link.searchParams.get(SETTINGS_PARAM));
}
