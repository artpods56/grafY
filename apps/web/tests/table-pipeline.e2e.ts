import { readFile } from "node:fs/promises";
import { expect, test } from "./support/stack";
import {
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
  runStaleSteps,
  syncStatus,
} from "./support/workbench";

/**
 * From a file to a result, without a provider: upload a CSV (a `file.csv@1`
 * container, not yet a table), feed it to "Read a spreadsheet" the way the
 * toolbar's "Use in a step…" does, run, and read the Table artifact in Review.
 * The Table viewer and its CSV download are the surface a person ends up on
 * after every table-producing pipeline, and none of it needs the tiler, a map
 * tile server, or a model.
 */
test("upload a CSV, read it as a table, run, and download the result", async ({
  browser,
  screen,
  signIn,
}) => {
  await signIn();
  const handles = { screen, browser };
  await openNewProject(handles);

  // A single file lands on the canvas as a card, with no dialog in between.
  await browser
    .locator('input[type="file"]')
    .first()
    .setInputFiles("tests/fixtures/cities.csv");
  const file = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "cities.csv" });
  await expect(file).toHaveCount(1);
  // The upload is the draft's first edit: it saves itself like a typed one.
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);

  // Selecting the card offers "Use in a step…"; its default step reads CSV.
  await file.getByText("CSV file", { exact: true }).first().click();
  await screen.getByRole("button", { name: "More", exact: true }).click();
  await screen.getByRole("menuitem", { name: "Use in a step…" }).click();
  const useFile = screen.getByRole("dialog", { name: "Use 1 file in a step" });
  await expect(
    useFile.getByRole("combobox", { name: "Which step" }),
  ).toHaveText(/Read a spreadsheet/);
  await useFile.getByRole("button", { name: "Use 1 file" }).click();
  const sheet = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "Read a spreadsheet" });
  await expect(sheet).toHaveCount(1);

  // Running before the edit is saved would be refused ("Waiting for recent
  // edits to finish saving"), so wait for Saved before running stale steps.
  await expect(syncStatus(screen)).toHaveText(/Saved/);
  await runStaleSteps(handles);
  await expect(
    sheet.getByRole("status", { name: "Read a spreadsheet done" }),
  ).toBeVisible();

  // The output row opens Review with the Source and the Table side by side.
  const output = browser
    .locator(
      '[data-cell-card="true"]:has-text("Read a spreadsheet") [data-appendix-output-action]',
    )
    .first();
  await expect(output).toBeVisible();
  await expect(sheet).toContainText("Gdansk");
  await output.click();
  await expect(browser).toHaveURL(/[?&]review=/);
  const review = screen.getByRole("region", { name: "Review" });
  await expect(review).toBeVisible();
  const source = review.getByRole("region", { name: "Source" });
  await expect(
    source.getByRole("link", { name: "Download" }).first(),
  ).toBeVisible();

  const table = review.getByRole("region", { name: "Table" });
  const preview = table.getByRole("region", { name: "Table preview" });
  // A single page in a pane has no summary or pager. Count the rendered grid.
  await expect(preview.getByRole("rowheader")).toHaveCount(6);
  await expect(preview.getByRole("columnheader")).toHaveCount(4);
  for (const name of ["#", "name", "city", "population"]) {
    await expect(
      preview.getByRole("columnheader", { name, exact: true }),
    ).toBeVisible();
  }
  await expect(preview.getByRole("cell", { name: "Gdansk" })).toBeVisible();
  await expect(preview.getByRole("cell", { name: "340000" })).toBeVisible();
  await expect(
    table.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);

  // Download hands back what the viewer shows, as CSV.
  await table.getByRole("button", { name: "Download", exact: true }).click();
  const download = await browser.waitForDownload(() =>
    screen.getByRole("menuitem", { name: /CSV/ }).tap(),
  );
  const csv = await readFile(download.absolutePath, "utf8");
  expect(csv).toContain("Gdansk");
  expect(csv.trim().split("\n")).toHaveLength(7);

  // Preview leaves the canvas alone. Only explicit placement adds a card,
  // and a second placement brings that same card back into view.
  await browser.locator("[data-view-canvas]").click();
  const cards = browser.locator('[data-cell-card="true"]');
  await expect(cards).toHaveCount(2);
  // Placing a card centres it, which would slide the step under the open panel.
  await screen.getByRole("button", { name: "Hide panel" }).click();
  const place = sheet.getByRole("button", { name: "Place Table on canvas" });
  await place.click();
  await expect(cards).toHaveCount(3);
  const tableCard = browser.locator(
    '[data-cell-card="true"][data-selected="true"]',
  );
  await expect(tableCard).toContainText("Gdansk");
  await place.click();
  await expect(cards).toHaveCount(3);
  await expect(tableCard).toContainText("Gdansk");
});
