import { researchClient } from "./support/mcp";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

test("the owner's MCP client edits the live canvas as a separate participant", async ({
  app,
  browser,
  screen,
  signIn,
  person,
  apiAs,
}) => {
  await signIn();
  const handles = { browser, screen };
  await openNewProject(handles);
  await addStep(handles, "Text input");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);
  await expect(browser).toHaveURL(/[?&]graph=[^&]+/);
  const graphId = await browser.evaluate(() =>
    new URL(window.location.href).searchParams.get("graph"),
  );
  const owner = await apiAs(person);
  const agent = await researchClient(app.baseUrl, owner, workspaceId, [
    "view_project",
    "edit_project",
  ]);
  try {
    await agent.call("add_nodes", {
      project_id: projectId,
      graph_id: graphId,
      nodes: [
        {
          id: "research-count",
          operator_id: "value.integer",
          config: { value: 50 },
        },
      ],
    });
    await expect(browser.locator('[data-cell-card="true"]')).toHaveCount(2);
    const roster = screen.getByRole("button", {
      name: /other in this project: your agent/i,
    });
    await expect(
      browser.locator('[data-remote-focus="research-count"]'),
    ).toContainText(/your agent/i);
    await roster.click();
    const dialog = screen.getByRole("dialog", { name: "In this project" });
    await expect(dialog).toContainText(/Editing Integer/i);
    await app.screenshot("agent-presence");
    await dialog.getByRole("button", { name: /^follow your agent$/i }).click();
    const following = screen
      .getByRole("status")
      .filter({ hasText: /following your agent/i });
    await expect(following).toBeVisible();
    await screen
      .getByRole("button", { name: /stop following your agent/i })
      .click();
    await expect(following).toHaveCount(0);
  } finally {
    await agent.revoke();
  }
  await expect(browser.locator('[data-participant-kind="agent"]')).toHaveCount(
    0,
  );
});
