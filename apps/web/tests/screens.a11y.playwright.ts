import { expect, test } from "@playwright/test";

import { expectNoA11yViolations } from "./fixtures/a11y";
import { SHELL_EXCEPTIONS } from "./fixtures/a11y-exceptions";
import { createProject } from "./fixtures/api";
import { signIn } from "./fixtures/session";

const exceptions = SHELL_EXCEPTIONS;

for (const scheme of ["light", "dark"] as const) {
  test(`projects list and workbench (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    await page.waitForURL(/\/workspaces\/[^/]+\/projects$/);
    await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
    await expectNoA11yViolations(page, {
      name: `projects, empty (${scheme})`,
      exceptions,
    });

    const name = `Accessibility scan ${scheme} ${Date.now()}`;
    const project = await createProject(page, name);
    await page.goto(project.projectsPath);
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expectNoA11yViolations(page, {
      name: `projects, one row (${scheme})`,
      exceptions,
    });

    await page.goto(project.path);
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
    await expectNoA11yViolations(page, {
      name: `workbench, empty canvas (${scheme})`,
      exceptions,
    });

    await page
      .getByRole("complementary", { name: "Canvas actions" })
      .getByRole("button", { name: "Add step", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Search steps" })
      .fill("Text input");
    await expectNoA11yViolations(page, {
      name: `workbench, add-step picker (${scheme})`,
      exceptions,
    });

    await page.getByRole("option", { name: /^Text input/ }).dblclick();
    const node = page
      .locator('[data-cell-card="true"]')
      .filter({ hasText: "Text input" });
    await expect(node).toHaveCount(1);
    await expectNoA11yViolations(page, {
      name: `workbench, canvas with a step (${scheme})`,
      exceptions,
    });

    // Stage: the same step opened in its own pane through the pane link. A
    // TIFF or other artifact needs the tiler, which this disposable stack lacks.
    await expect(page.getByRole("status", { name: "Sync status" })).toHaveText(
      /Saved/,
    );
    const nodeId = await node.getAttribute("data-card-id");
    expect(nodeId).toBeTruthy();
    await page.goto(`${project.path}?graph=main&pane=node:${nodeId}`);
    await expect(
      page.getByRole("button", { name: "Show on canvas" }),
    ).toBeVisible();
    await expectNoA11yViolations(page, {
      name: `Stage, a step in a pane (${scheme})`,
      exceptions,
    });
  });
}
