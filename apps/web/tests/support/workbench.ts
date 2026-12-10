import type { Browser } from "@e2e-dev/web";
import { expect, type Locator, type Screen } from "e2e";

/**
 * Steps every flow on the disposable stack repeats: open an unsaved Project,
 * add a step from the catalog, and wait for the draft to save. They wait on
 * what the screen shows (the Sync status, the URL) and never on time.
 */

const SAVED_PROJECT_URL = /\/workspaces\/[^/]+\/projects\/[0-9a-f-]{36}$/;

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
 * Add a catalog step from the toolbar and return its canvas card. The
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
  await screen
    .getByRole("option", { name: new RegExp(`^${title}`) })
    .dblclick();
  const card = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: title });
  await expect(card).toHaveCount(1);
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
  screen,
  browser,
}: WorkbenchHandles): Promise<void> {
  await expect(
    browser.locator('[role="status"]').filter({ hasText: "Graph current" }),
  ).toHaveCount(1);
  await expect(screen.getByRole("button", { name: /^Graph: / })).toBeVisible();
}

/** The project bar's Run button, which names its count in full ("Run 1 step"). */
export function projectRunButton(screen: Screen): Locator {
  return screen.getByRole("button", { name: /^Run \d+ steps?$/ });
}
