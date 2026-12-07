import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("sign in, create a Graph, and run after a live edit", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/");
  await screen.getByRole("button", { name: "Continue with SSO" }).click();
  const account = screen.getByRole("button", { name: "Account menu" });
  await expect(account).toBeVisible({ timeout: 120_000 });
  await account.click();
  const accountMenu = screen.getByRole("menu", { name: "Account menu" });
  await expect(accountMenu).toContainText("dev@grafy.local");
  await accountMenu.press("Escape");

  // The header and the empty state both offer New project.
  await screen.getByRole("button", { name: "New project" }).first().click();
  await expect(browser).toHaveURL(/\/workspaces\/[^/]+\/projects\/new$/, {
    timeout: 120_000,
  });
  await expect(screen.getByRole("button", { name: "Zoom in" })).toBeVisible();
  const workbenchTouchAction = await browser.evaluate(() => {
    const zoomControls = document.querySelector(
      '[aria-label="Canvas zoom controls"]',
    );
    const shell = zoomControls?.closest("main");
    return shell ? getComputedStyle(shell).touchAction : null;
  });
  expect(workbenchTouchAction).toBe("pan-x pan-y");

  const canvasActions = screen.getByRole("complementary", {
    name: "Canvas actions",
  });
  const addNode = canvasActions.getByRole("button", {
    name: "Add step",
    exact: true,
  });
  await expect(addNode).toBeVisible();
  await expect(
    canvasActions.getByRole("button", { name: "Add Agent", exact: true }),
  ).toHaveCount(0);
  // The empty-canvas starter covers the middle of a new canvas, so add the
  // step from the toolbar.
  await addNode.click();
  const search = screen.getByRole("textbox", {
    name: "Search steps",
    exact: true,
  });
  await search.fill("Text input");
  await screen.getByRole("option", { name: /^Text input/ }).dblclick();
  const node = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "Text input" });
  await expect(node).toHaveCount(1);
  await node.getByRole("textbox").fill("Hello from e2e");
  // The draft saves itself a second after the edit, with no name prompt.
  await expect(browser).toHaveURL(
    /\/workspaces\/[^/]+\/projects\/[0-9a-f-]{36}$/,
  );
  const syncStatus = screen.getByRole("status", { name: "Sync status" });
  await expect(syncStatus).toHaveText(/Saved/);

  // Saving opens the Project's live room, which drops the selection as it loads.
  await expect(
    browser.locator('[role="status"]').filter({ hasText: "Graph current" }),
  ).toHaveCount(1);
  await expect(screen.getByRole("button", { name: /^Graph: / })).toBeVisible();
  const sectionSelection = await browser.evaluate(() => {
    const section = document.querySelector('section[aria-label="Canvas"]');
    return section ? getComputedStyle(section).userSelect : null;
  });
  expect(sectionSelection).toBe("none");

  await node.getByText("Text input", { exact: true }).click();
  const run = node.getByRole("button", { name: "Run Text input", exact: true });
  await expect(run).toBeEnabled();
  const input = node.getByRole("textbox");
  await input.fill("Hello from the live room");
  await input.press("ControlOrMeta+A");
  const selectedText = await browser.evaluate(() => {
    const field = document.activeElement;
    if (!(
      field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
    )) {
      return null;
    }
    return field.value.slice(
      field.selectionStart ?? 0,
      field.selectionEnd ?? 0,
    );
  });
  expect(selectedText).toBe("Hello from the live room");
  await input.press("Tab");
  await expect(syncStatus).toHaveText(/Saved/);
  // The project bar's Run names its count in full; the anchored pattern never
  // matches the card's own "Run Text input".
  await expect(
    screen.getByRole("button", { name: /^Run \d+ steps?$/ }),
  ).toBeEnabled();
  await run.click();
  await expect(
    node.getByRole("status", { name: "Text input done", exact: true }),
  ).toBeVisible();
  await expect(
    screen.getByRole("button", { name: "Up to date", exact: true }),
  ).toBeVisible();

  // A text output's row opens Review of it (§15.3 #25); Esc closes it.
  await browser
    .locator('[data-cell-card="true"] [data-appendix-output-action]')
    .first()
    .click();
  await expect(browser).toHaveURL(/[?&]review=[^&]+/);
  await expect(browser).toHaveURL(/[?&]output=[^&]+/);
  const review = screen.getByRole("region", { name: "Review" });
  await expect(review).toBeVisible();
  await review.getByRole("button", { name: "Go to Item" }).press("Escape");
  await expect(browser).not.toHaveURL(/[?&]review=/);
});
