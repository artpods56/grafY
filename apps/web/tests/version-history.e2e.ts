import { readFile } from "node:fs/promises";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  getJson,
  openNewProject,
} from "./support/workbench";

/**
 * Versions are the Project's append-only checkpoints (CONTEXT.md "Graph
 * document"). Restoring never rewrites one: it makes the old state the new
 * head, after saving the current one. A Project is checkpointed when its live
 * room empties (and after 30 s idle), so the flow leaves the Project to cut a
 * version rather than waiting out a timer, and polls the server's own list
 * before relying on it.
 */
test("restore an earlier version of a Project", async ({
  browser,
  screen,
  signIn,
}) => {
  const slug = await signIn();
  const handles = { screen, browser };
  const steps = browser.locator('[data-cell-card="true"]');

  // Version one: a single step.
  await openNewProject(handles);
  const first = await addStep(handles, "Text input");
  await first.getByRole("textbox").fill("first draft");
  await first.getByRole("textbox").press("Tab");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);

  const checkpointCount = async (): Promise<number> => {
    const listed = await getJson<{ checkpoints: readonly unknown[] }>(
      browser,
      `/v1/workspaces/${workspaceId}/projects/${projectId}/checkpoints`,
    );
    return listed.checkpoints.length;
  };
  const leave = async (): Promise<void> => {
    await screen.getByRole("link", { name: "All projects" }).click();
    await expect(browser).toHaveURL(
      new RegExp(`/workspaces/${slug}/projects$`),
    );
  };
  const reopen = async (): Promise<void> => {
    await screen
      .getByRole("list", { name: "Projects" })
      .getByRole("link", { name: /^Untitled project\b/ })
      .click();
    await expect(browser).toHaveURL(new RegExp(`/projects/${projectId}`));
    await expectRoomCurrent(handles);
  };

  await leave();
  await expect
    .poll(checkpointCount, { timeout: 60_000 })
    .toBeGreaterThanOrEqual(1);
  const afterFirst = await checkpointCount();

  // Version two: a second step beside it.
  await reopen();
  await expect(steps).toHaveCount(1);
  await addStep(handles, "Text input");
  await expect(steps).toHaveCount(2);
  await expectDraftSaved(handles);
  await leave();
  await expect
    .poll(checkpointCount, { timeout: 60_000 })
    .toBeGreaterThan(afterFirst);

  // Open the history from the Project menu and look at the oldest version.
  await reopen();
  await expect(steps).toHaveCount(2);
  const beforeRestore = await checkpointCount();
  await screen.getByRole("button", { name: /^Project: / }).click();
  await screen
    .getByRole("menu", { name: /^Project: / })
    .getByRole("menuitem", { name: /^Actions for / })
    .click();
  await screen.getByRole("menuitem", { name: "Version history…" }).click();
  const history = screen.getByRole("dialog", { name: "Version history" });
  await expect(history).toBeVisible();
  const versions = history
    .getByRole("list", { name: "Versions" })
    .getByRole("button");
  await expect(versions).toHaveCount(beforeRestore);
  await versions.last().click();
  await expect(history.getByText("0 graphs · 1 step")).toBeVisible();
  await expect(
    history.getByText("Compared with now: 1 step removed"),
  ).toBeVisible();

  // A version can leave as a file without being restored.
  const download = await browser.waitForDownload(() =>
    history.getByRole("button", { name: "Download this version" }).tap(),
  );
  const exported = await readFile(download.absolutePath, "utf8");
  expect(JSON.parse(exported)).toBeTruthy();
  expect(exported).toContain("first draft");

  // Restore asks first; the current version is saved before it is replaced.
  await history.getByRole("button", { name: "Restore this version" }).click();
  const confirm = screen.getByRole("dialog", { name: "Restore this version?" });
  await confirm.getByRole("button", { name: "Restore this version" }).click();
  // The dialog closes once the restored head is the Project everyone sees.
  await expect(history).toBeHidden();
  await expect(steps).toHaveCount(1);
  await expect(steps.first().getByRole("textbox")).toHaveValue("first draft");

  // History is append-only: nothing was lost, and "before the restore" is a
  // version of its own.
  await expect
    .poll(checkpointCount, { timeout: 60_000 })
    .toBeGreaterThan(beforeRestore);
});
