import { expect, test } from "@playwright/test";

import { expectNoA11yViolations } from "./fixtures/a11y";
import { createProject } from "./fixtures/api";
import { signIn } from "./fixtures/session";

for (const scheme of ["light", "dark"] as const) {
  test(`schema editor and file import (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    const project = await createProject(page, `Schema scan ${scheme}`);
    await page.goto(project.path);
    await page
      .getByRole("complementary", { name: "Canvas actions" })
      .getByRole("button", { name: "Add step", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Search steps" })
      .fill("Schema Builder");
    await page.getByRole("option", { name: /^Schema Builder/ }).dblclick();
    const edit = page.getByRole("button", { name: "Edit or import schema" });
    await edit.click();
    const dialog = page.getByRole("dialog", { name: "Edit schema" });
    await dialog.getByRole("radio", { name: "Import JSON" }).click();
    await dialog
      .getByLabel("JSON Schema file")
      .setInputFiles("../../tests/e2e/fixtures/chwalewik/schema.json");
    await expect(
      dialog.getByRole("button", { name: "Review schema" }),
    ).toBeEnabled();
    await expectNoA11yViolations(page, {
      name: `Import JSON (${scheme})`,
      include: '[role="dialog"]',
    });

    await dialog.getByRole("button", { name: "Review schema" }).click();
    await dialog.getByText("records", { exact: true }).click();
    await expect(
      dialog.getByText("Nullable items", { exact: true }),
    ).toBeVisible();
    await expectNoA11yViolations(page, {
      name: `Schema fields and references (${scheme})`,
      include: '[role="dialog"]',
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
}
