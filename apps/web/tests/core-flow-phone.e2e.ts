import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("on a phone: sign in, add a step from the tab bar, and run it", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/");
  await screen.getByRole("button", { name: "Continue with SSO" }).click();
  // The rail and its account email are hidden at this width.
  const newProject = screen
    .getByRole("button", { name: "New project" })
    .first();
  await expect(newProject).toBeVisible({ timeout: 120_000 });

  await newProject.click();
  await expect(browser).toHaveURL(/\/workspaces\/[^/]+\/projects\/new$/, {
    timeout: 120_000,
  });
  const touchAction = await browser.evaluate(() => {
    const shell = document.querySelector('section[aria-label="Canvas"]');
    const main = shell?.closest("main");
    return main ? getComputedStyle(main).touchAction : null;
  });
  expect(touchAction).toBe("pan-x pan-y");

  const tabs = screen.getByRole("navigation", { name: "Project tabs" });
  await tabs.getByRole("button", { name: "Add", exact: true }).click();
  await screen.getByRole("button", { name: "Add step", exact: true }).click();
  const search = screen.getByRole("textbox", {
    name: "Search steps",
    exact: true,
  });
  await search.fill("Text input");
  // On a phone a tap opens the step's details; its button adds the step.
  await screen.getByRole("option", { name: /^Text input/ }).click();
  await screen.getByRole("button", { name: "Add to canvas" }).click();

  const node = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "Text input" });
  await expect(node).toHaveCount(1);
  await node.getByRole("textbox").fill("Hello from a phone");
  await node.getByRole("textbox").press("Tab");
  await expect(screen.getByRole("status", { name: "Sync status" })).toHaveText(
    /Saved/,
  );
  await expect(browser).toHaveURL(
    /\/workspaces\/[^/]+\/projects\/[0-9a-f-]{36}$/,
  );

  // Opening the live room after the first save resets the draft selection.
  await expect(
    browser.locator('[role="status"]').filter({ hasText: "Graph current" }),
  ).toHaveCount(1);

  // Holding the card swaps the tab bar for the selection action bar.
  await node.getByText("Text input", { exact: true }).click();
  const selection = screen.getByRole("toolbar", { name: "Selection actions" });
  await expect(selection).toBeVisible();
  await selection.getByRole("button", { name: "Clear selection" }).click();
  await expect(
    screen.getByRole("navigation", { name: "Project tabs" }),
  ).toBeVisible();

  // The top bar's Run: "Run 1" on screen, the full label as its name.
  const run = screen.getByRole("button", { name: /^Run \d+ steps?$/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(
    screen.getByRole("button", { name: "Up to date", exact: true }),
  ).toBeVisible();
  // A card shows its run status in the header only while it is selected.
  await node.getByText("Text input", { exact: true }).click();
  await expect(
    node.getByRole("status", { name: "Text input done", exact: true }),
  ).toBeVisible();
  await screen
    .getByRole("toolbar", { name: "Selection actions" })
    .getByRole("button", { name: "Clear selection" })
    .click();

  // The View tab opens Review; its ‹ returns to the canvas and the tab bar.
  await screen
    .getByRole("navigation", { name: "Project tabs" })
    .getByRole("button", { name: "View", exact: true })
    .click();
  await expect(screen.getByRole("region", { name: "Review" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to canvas" }).click();
  await expect(
    screen.getByRole("navigation", { name: "Project tabs" }),
  ).toBeVisible();
});
