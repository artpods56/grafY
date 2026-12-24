import { expect, test, type Locator, type Page } from "@playwright/test";

import { createProject } from "./fixtures/api";
import { signIn } from "./fixtures/session";

async function openRowMenu(page: Page, row: Locator) {
  await row.press("Shift+F10");
  await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
}

test("Delete keeps focus inside its dialog after the Project menu exits", async ({
  page,
}) => {
  await signIn(page);
  const project = await createProject(page, `Delete dialog ${Date.now()}`);
  await page.goto(project.projectsPath);
  const row = page.locator(`[data-project-row="${project.id}"]`);
  await openRowMenu(page, row);

  await page.getByRole("menuitem", { name: "Delete…" }).click();

  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(page.locator('[role="dialog"]:focus-within')).toBeVisible();

  await page.keyboard.press("Escape");

  await expect(row).toBeFocused();
});

for (const action of ["Archive", "Delete…"]) {
  test(`${action} returns focus to the next Project when the list refreshes during exit`, async ({
    page,
  }) => {
    await signIn(page);
    const next = await createProject(page, `Keep ${Date.now()}`);
    const target = await createProject(page, `Remove ${Date.now()}`);
    await page.goto(target.projectsPath);
    const row = page.locator(`[data-project-row="${target.id}"]`);
    const neighbor = page.locator(`[data-project-row="${next.id}"]`);
    // Keep the exit in flight while the disposable backend updates the list.
    await page.addStyleTag({
      content:
        '[role="menu"][data-ending-style], [role="dialog"][data-ending-style] { transition-duration: 1s !important; }',
    });
    await openRowMenu(page, row);

    await page
      .getByRole("menuitem", { name: action, exact: true })
      .press("Enter");
    if (action === "Delete…") {
      await expect(page.locator('[role="menu"]')).toHaveCount(0);
      await expect(page.getByRole("dialog")).toHaveCSS("opacity", "1");
      await page.getByRole("button", { name: "Move to Trash" }).click();
    }
    await expect(row).toHaveCount(0);
    await expect(page.locator('[role="menu"],[role="dialog"]')).toHaveCount(0);

    await expect(neighbor).toBeFocused();
    await expect(neighbor).toHaveAttribute("tabindex", "0");
  });
}

test("F2 rename returns focus to the next Project when the filter drops the row during exit", async ({
  page,
}) => {
  await signIn(page);
  const query = `Rename ${Date.now()}`;
  const next = await createProject(page, `${query} neighbor`);
  const target = await createProject(page, `${query} target`);
  await page.goto(`${target.projectsPath}?q=${encodeURIComponent(query)}`);
  const row = page.locator(`[data-project-row="${target.id}"]`);
  const neighbor = page.locator(`[data-project-row="${next.id}"]`);
  await page.addStyleTag({
    content:
      '[role="dialog"][data-ending-style] { transition-duration: 1s !important; }',
  });
  await row.press("F2");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCSS("opacity", "1");
  const name = dialog.getByRole("textbox", { name: "Project name" });
  await name.fill("Outside the filter");

  await name.press("Enter");

  await expect(row).toHaveCount(0);
  await expect(page.locator('[role="dialog"][data-ending-style]')).toHaveCount(
    1,
  );
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(neighbor).toBeFocused();
  await expect(neighbor).toHaveAttribute("tabindex", "0");
});

async function openLibrary(page: Page, count: number) {
  await signIn(page);
  const project = await createProject(page, `Library ${Date.now()}`);
  let folders = Array.from({ length: count }, (_, index) => ({
    folder_id: String(index),
    name: `Folder ${index}`,
    parent_id: null,
  }));
  await page.route("**/library/folders", (route) =>
    route.fulfill({ json: { folders } }),
  );
  await page.route("**/library/folders/0", (route) => {
    folders = folders.slice(1);
    return route.fulfill({ status: 204 });
  });
  await page.evaluate(() => {
    localStorage.setItem("grafy-side-panel-open", "1");
    localStorage.setItem("grafy-files-scope", "library");
  });
  await page.goto(project.path);
  const first = page.locator('[data-tree-label="Folder 0"]');
  await expect(first).toBeVisible();
  return first;
}

test("Move keeps focus inside its dialog after the Library menu exits", async ({
  page,
}) => {
  const row = await openLibrary(page, 2);
  await openRowMenu(page, row);

  await page.getByRole("menuitem", { name: "Move to folder…" }).click();

  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(page.locator('[role="dialog"]:focus-within')).toBeVisible();

  await page.keyboard.press("Escape");

  await expect(row).toBeFocused();
});

test("deleting a folder before the menu exits focuses its neighbor", async ({
  page,
}) => {
  const row = await openLibrary(page, 2);
  await page.addStyleTag({
    content:
      '[role="menu"][data-ending-style] { transition-duration: 1s !important; }',
  });
  await openRowMenu(page, row);

  await page.getByRole("menuitem", { name: "Delete folder" }).press("Enter");
  await expect(row).toHaveCount(0);

  await expect(page.locator('[data-tree-label="Folder 1"]')).toBeFocused();
});

test("folder deletion keeps focus when the menu exits during refresh", async ({
  page,
}) => {
  const row = await openLibrary(page, 2);
  await openRowMenu(page, row);
  await page.route("**/library/folders", async (route) => {
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    await route.fallback();
  });

  await page.getByRole("menuitem", { name: "Delete folder" }).press("Enter");
  await expect(row).toHaveCount(0);

  await expect(page.locator('[data-tree-label="Folder 1"]')).toBeFocused();
});

test.describe("coarse pointer", () => {
  test.use({ hasTouch: true });

  test("dragging the Library scrollbar scrolls without resizing the dock", async ({
    page,
  }) => {
    await openLibrary(page, 60);
    const panel = page.getByRole("region", { name: "Workspace Library files" });
    const viewport = panel.locator('[data-id$="-viewport"]');
    const thumb = panel.locator('[data-id$="-scrollbar"] > div');
    const resizer = page.locator('#grafy-side-panel [role="separator"]');
    await expect(resizer).toHaveAttribute("aria-valuenow", "360");
    await expect(thumb).toBeVisible();
    const box = (await thumb.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y + 50, { steps: 5 });
    await page.mouse.up();

    await expect(resizer).toHaveAttribute("aria-valuenow", "360");
    await expect
      .poll(() => viewport.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
  });
});

test("double-clicking the expanded Workspace sidebar resets it", async ({
  page,
}) => {
  await signIn(page);
  await page.route("**/api/v1/workspaces", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.goto("/workspaces");
  const rail = page.getByRole("separator", { name: "Resize sidebar" });
  await expect(rail).toHaveAttribute("aria-valuenow", "220");

  await rail.dblclick();

  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("grafy-workspace-rail-collapsed"),
      ),
    )
    .toBe("0");
  await expect(rail).toHaveAttribute("aria-valuenow", "220");
});

test("switching to compact cancels an active split and leaves the next drag usable", async ({
  page,
}) => {
  await signIn(page);
  const project = await createProject(page, `Split ${Date.now()}`);
  await page.goto(project.path);
  await page
    .getByRole("complementary", { name: "Canvas actions" })
    .getByRole("button", { name: "Add step", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Search steps" }).fill("Text input");
  await page.getByRole("option", { name: /^Text input/ }).dblclick();
  const card = page
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "Text input" });
  await expect(card).toHaveCount(1);
  await expect(page.getByRole("status", { name: "Sync status" })).toHaveText(
    /Saved/,
  );
  const nodeId = await card.getAttribute("data-card-id");
  expect(nodeId).toBeTruthy();
  await page.goto(`${project.path}?graph=main&pane=node:${nodeId}`);
  await page.locator("[data-pane-menu]").click();
  await page.getByRole("menuitem", { name: "Split right" }).click();
  const divider = page.getByRole("separator", { name: "Resize split panes" });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  const box = (await divider.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await divider.hover();
  await page.mouse.down();
  await page.mouse.move(x + 100, y);
  await expect(divider).not.toHaveAttribute("aria-valuenow", "50");

  await page.setViewportSize({ width: 640, height: 900 });
  await expect(divider).toHaveCount(0);
  await page.mouse.up();
  await page.setViewportSize({ width: 1440, height: 900 });

  await expect(divider).toHaveAttribute("aria-valuenow", "50");

  await divider.hover();
  await page.mouse.down();
  await expect(divider).toHaveAttribute("data-dragging", "");
  await page.mouse.move(x - 100, y);
  await page.mouse.up();

  await expect(divider).not.toHaveAttribute("aria-valuenow", "50");
});
