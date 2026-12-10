import { expect, test } from "@playwright/test";

import { createProject } from "./fixtures/api";
import { tabTo } from "./fixtures/keyboard";
import { signIn } from "./fixtures/session";

// The mouse signs in and seeds the Project; everything after is keyboard only.
test("open a Project, add a step, and close its dialogs with Esc", async ({
  page,
}) => {
  await signIn(page);
  const name = `Keyboard flow ${Date.now()}`;
  const project = await createProject(page, name);
  await page.goto(project.projectsPath);

  // The list has one roving stop. F2 renames; Esc must hand focus back to the row.
  const row = page.locator("[data-project-row]").filter({ hasText: name });
  await expect(row).toBeVisible();
  await tabTo(page, row);
  await page.keyboard.press("F2");
  const rename = page.getByRole("dialog");
  await expect(rename).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rename).toBeHidden();
  await expect(row).toBeFocused();

  // Enter opens the Project.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`));
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();

  // The step picker opens from the canvas actions and returns focus on Esc.
  const addStep = page
    .getByRole("complementary", { name: "Canvas actions" })
    .getByRole("button", { name: "Add step", exact: true });
  // Disabled until the room is live; a disabled control is not a stop.
  await expect(addStep).toBeEnabled();
  await tabTo(page, addStep);
  await page.keyboard.press("Enter");
  const search = page.getByRole("textbox", { name: "Search steps" });
  await expect(search).toBeFocused();
  await page.keyboard.type("Text input");
  // The first Esc clears the query, the second closes the picker.
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(addStep).toBeFocused();

  // Add the step by keyboard.
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  await page.keyboard.type("Text input");
  await page.keyboard.press("Enter");
  const card = page
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "Text input" });
  await expect(card).toHaveCount(1);

  // The card's editor opens a dialog; Esc returns focus to the control.
  const expand = card.getByRole("button", { name: "Expand Text" });
  await tabTo(page, expand);
  await page.keyboard.press("Enter");
  const editor = page.getByRole("dialog");
  await expect(editor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(expand).toBeFocused();
});
