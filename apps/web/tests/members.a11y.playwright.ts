import { expect, test } from "@playwright/test";

import { expectNoA11yViolations } from "./fixtures/a11y";
import { signIn } from "./fixtures/session";

for (const scheme of ["light", "dark"] as const) {
  test(`members confirmation dialog (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    await page.waitForURL(/\/workspaces\/([^/]+)\/projects$/);
    const match = /\/workspaces\/([^/]+)\/projects/.exec(page.url());
    if (!match) throw new Error(`No workspace slug in ${page.url()}`);

    const teamName = `Members scan ${scheme} ${Date.now()}`;
    await page.goto(`/workspaces/${match[1]}/projects?settings=teams`);
    await page.getByRole("button", { name: "Create team" }).first().click();
    await page.getByRole("textbox", { name: "Team name" }).fill(teamName);
    await page.getByRole("button", { name: "Create team" }).last().click();
    await expect(
      page.getByRole("button", { name: `Workspace: ${teamName}` }),
    ).toBeVisible();
    const teamMatch = /\/workspaces\/([^/]+)\/projects/.exec(page.url());
    if (!teamMatch) throw new Error(`No team slug in ${page.url()}`);

    await page.goto(`/workspaces/${teamMatch[1]}/projects?settings=members`);
    const members = page.getByRole("region", { name: "Members" });
    await expect(
      members.getByRole("button", { name: /^Remove / }),
    ).toBeVisible();
    await members
      .getByRole("button", { name: /^Remove / })
      .first()
      .click();

    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toBeVisible();
    await expectNoA11yViolations(page, {
      name: `Members confirmation dialog (${scheme})`,
      include: '[role="alertdialog"]',
    });

    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
  });
}
