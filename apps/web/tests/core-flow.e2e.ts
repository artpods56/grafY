import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("sign in, create a Graph, and run after a live edit", async ({
  app,
  browser,
  screen,
}) => {
  await browser.onDialog((dialog) => dialog.accept("E2E pilot"));
  await app.open("/");
  await screen.getByRole("button", { name: "Continue with SSO" }).click();
  await expect(
    browser.locator(".grafy-workspace-rail__account-email"),
  ).toContainText("dev@grafy.local", { timeout: 120_000 });

  const rail = screen.getByRole("navigation", { name: "Projects" });
  await rail.getByRole("button", { name: "New project" }).click();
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
  await rail.getByRole("button", { name: /^Save/ }).click();
  await expect(browser).toHaveURL(
    /\/workspaces\/[^/]+\/projects\/[0-9a-f-]{36}$/,
  );
  await expect(
    rail.getByRole("button", { name: "Saved", exact: true }),
  ).toBeDisabled();

  // Saving opens the Project's live room, which drops the selection as it loads.
  await expect(
    browser.locator('[role="status"]').filter({ hasText: "Graph current" }),
  ).toHaveCount(1);
  await expect(screen.getByRole("tab", { selected: true })).toBeVisible();
  const sectionSelection = await browser.evaluate(() => {
    const section = document.querySelector(
      'section[aria-label="Workflow canvas"]',
    );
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
  await expect(
    rail.getByRole("button", { name: "Saved", exact: true }),
  ).toBeDisabled();
  await run.click();
  await expect(
    node.getByRole("status", { name: "Text input done", exact: true }),
  ).toBeVisible();
});
