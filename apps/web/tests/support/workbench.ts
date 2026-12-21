import type { Browser } from "@e2e-dev/web";
import { expect, type Locator, type Screen } from "e2e";

/**
 * Steps every flow on the disposable stack repeats: open an unsaved Project,
 * add a step from the catalog, and wait for the draft to save. They wait on
 * what the screen shows (the Sync status, the URL) and never on time.
 */

const SAVED_PROJECT_URL =
  /\/workspaces\/[^/]+\/projects\/[0-9a-f-]{36}(?:\?.*)?$/;

export interface WorkbenchHandles {
  readonly screen: Screen;
  readonly browser: Browser;
}

/** From a Projects page, open an unsaved Project (the header and the empty state both offer New project). */
export async function openNewProject({
  screen,
  browser,
}: WorkbenchHandles): Promise<void> {
  await screen.getByRole("button", { name: "New project" }).first().click();
  await expect(browser).toHaveURL(/\/workspaces\/[^/]+\/projects\/new$/, {
    timeout: 120_000,
  });
  await expect(screen.getByRole("button", { name: "Zoom in" })).toBeVisible();
}

/**
 * Add a catalog step from the toolbar and return the canvas cards titled
 * `title` (one, unless the canvas already held some). The
 * empty-canvas starter covers the middle of a new canvas, so the toolbar is the
 * one reliable way in.
 */
export async function addStep(
  { screen, browser }: WorkbenchHandles,
  title: string,
): Promise<Locator> {
  const canvasActions = screen.getByRole("complementary", {
    name: "Canvas actions",
  });
  const addNode = canvasActions.getByRole("button", {
    name: "Add step",
    exact: true,
  });
  await expect(addNode).toBeVisible();
  await addNode.click();
  const search = screen.getByRole("textbox", {
    name: "Search steps",
    exact: true,
  });
  await search.fill(title);
  const card = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: title });
  const before = await card.count();
  await screen
    .getByRole("option", { name: new RegExp(`^${title}`) })
    .dblclick();
  await expect(card).toHaveCount(before + 1);
  return card;
}

/** The Project bar's save indicator. */
export function syncStatus(screen: Screen): Locator {
  return screen.getByRole("status", { name: "Sync status" });
}

/**
 * A draft saves itself a second after the first edit, with no name prompt: it
 * leaves `/projects/new` for the saved Project's URL and the indicator reads
 * Saved. Resolves once both hold.
 */
export async function expectDraftSaved({
  screen,
  browser,
}: WorkbenchHandles): Promise<void> {
  await expect(browser).toHaveURL(SAVED_PROJECT_URL);
  await expect(syncStatus(screen)).toHaveText(/Saved/);
}

/**
 * Saving opens the Project's live room, which drops the selection as it loads.
 * Wait for the room before an interaction that depends on the selection.
 */
export async function expectRoomCurrent({
  browser,
}: WorkbenchHandles): Promise<void> {
  await expect(
    browser.locator('[role="status"]').filter({ hasText: "Graph current" }),
  ).toHaveCount(1);
}

/** Open the Graphs panel (if not already open) and run all out-of-date steps. */
export async function runStaleSteps({
  screen,
  browser,
}: WorkbenchHandles): Promise<void> {
  const trigger = browser.locator("[data-run-stale]");
  if ((await trigger.count()) === 0) {
    await screen.getByRole("button", { name: "Graphs" }).click();
  }
  await expect(trigger).toBeEnabled();
  await trigger.click();
}

/** The ids a saved Project's URL carries, and the Workspace's id for the API. */
export interface SavedProject {
  readonly workspaceId: string;
  readonly projectId: string;
}

/**
 * Read from the page's own session (cookies included), so a flow can ask the
 * server what it holds without a second login. GET only: a write goes through
 * the UI the flow is testing.
 */
export async function getJson<T>(browser: Browser, path: string): Promise<T> {
  // `evaluate` returns JSON, so the body crosses as text and is parsed here.
  const body = await browser.evaluate(async (target: string) => {
    const response = await fetch(`/api${target}`);
    if (!response.ok) throw new Error(`GET ${target}: HTTP ${response.status}`);
    return await response.text();
  }, path);
  return JSON.parse(body) as T;
}

/** The open saved Project's ids: its Workspace's id comes from the API, because the URL holds a slug. */
export async function currentProject(browser: Browser): Promise<SavedProject> {
  const match = /\/workspaces\/([^/]+)\/projects\/([0-9a-f-]{36})/.exec(
    await browser.evaluate(() => window.location.pathname),
  );
  if (!match?.[1] || !match[2]) throw new Error("No saved Project is open");
  const slug = match[1];
  const workspaces = await getJson<readonly { id: string; slug: string }[]>(
    browser,
    "/v1/workspaces",
  );
  const workspace = workspaces.find((candidate) => candidate.slug === slug);
  if (!workspace) throw new Error(`No Workspace with slug ${slug}`);
  return { workspaceId: workspace.id, projectId: match[2] };
}
