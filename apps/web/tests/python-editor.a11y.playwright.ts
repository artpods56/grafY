import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./fixtures/a11y";
import { createProject, firstWorkspace } from "./fixtures/api";
import { signIn } from "./fixtures/session";

test("Python editor, port names and keyboard navigation", async ({ page }) => {
  await signIn(page);
  const workspace = await firstWorkspace(page);
  const csrf = (await page.context().cookies()).find(
    (cookie) => cookie.name === "grafy_csrf",
  )!.value;
  const subscription = await page.request.put(
    `/api/v1/workspaces/${workspace.id}/packs/code`,
    {
      headers: {
        Origin: process.env.E2E_STACK_ORIGIN ?? "",
        "X-CSRF-Token": decodeURIComponent(csrf),
      },
      data: { subscribed: true },
    },
  );
  expect(subscription.ok()).toBe(true);
  const project = await createProject(page, "Python editor scan");
  await page.goto(project.path);
  await page
    .getByRole("complementary", { name: "Canvas actions" })
    .getByRole("button", { name: "Add step", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Search steps" })
    .fill("Run Python code");
  await page.getByRole("option", { name: /^Run Python code/ }).dblclick();
  await page.getByRole("button", { name: "Expand", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Python code" });
  const code = dialog.getByRole("textbox", { name: "Python code" });
  await expect(
    dialog.getByRole("textbox", { name: "New name for input text" }),
  ).toBeEnabled();

  await code.press("Tab");
  await expect(code).toBeFocused();
  await expect(dialog.getByText("Unapplied changes")).toBeVisible();
  await code.press("Escape");
  await code.press("Tab");

  await expect(code).not.toBeFocused();
  await expect(dialog).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoA11yViolations(page, {
      name: `Python editor (${colorScheme})`,
      include: '[role="dialog"]',
    });
  }
  for (const [width, height] of [
    [1440, 900],
    [820, 1180],
    [390, 844],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(
      dialog.getByRole("button", { name: "Apply", exact: true }),
    ).toBeInViewport();
    await expect(code).toBeInViewport();
  }
});
