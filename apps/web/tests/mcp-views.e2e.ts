import { researchClient } from "./support/mcp";
import { expect, test } from "./support/stack";
import {
  currentProject,
  addStep,
  openNewProject,
  expectDraftSaved,
  expectRoomCurrent,
} from "./support/workbench";

test("a historian can open an agent's research View without losing the canvas", async ({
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
  const graph = { project_id: projectId, graph_id: graphId };
  const agent = await researchClient(
    app.baseUrl,
    await apiAs(person),
    workspaceId,
    ["view_project", "view_artifacts", "edit_project"],
  );
  try {
    const table = await agent.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [
          { id: "id", title: "Id", value_type: "text" },
          { id: "label", title: "Place", value_type: "text" },
        ],
        rows: [
          { id: "a", label: "Kraków" },
          { id: "b", label: "Krakowiec" },
        ],
      },
    });
    const card = await agent.call<{ card_id: string }>("add_card", {
      ...graph,
      artifacts: [
        {
          artifact_id: table.artifact_id,
          artifact_type: "table.data@1",
          content_hash: table.content_hash,
        },
      ],
    });
    const { view } = await agent.call<{
      view: { id: string; version: string };
    }>("save_view", {
      ...graph,
      view: {
        title: "Historical sources",
        panes: [
          { id: "places", source: { kind: "card", card_id: card.card_id } },
        ],
      },
    });
    const tab = screen.getByRole("button", {
      name: "Historical sources",
      exact: true,
    });
    await expect(tab).toBeVisible();
    await expect(
      browser.locator('[data-view-canvas][aria-pressed="true"]'),
    ).toBeVisible();
    await tab.click();
    await expect(
      browser.locator('[data-view-tab][aria-pressed="true"]'),
    ).toBeVisible();
    await expect(
      screen
        .getByRole("region", { name: "Historical sources" })
        .getByRole("cell", { name: "Krakowiec", exact: true }),
    ).toBeVisible();
    await app.screenshot("agent-created-view");
    await browser.locator("[data-view-canvas]").click();
    await agent.call("delete_view", {
      ...graph,
      view_id: view.id,
      expected_version: view.version,
    });
    await expect(tab).toHaveCount(0);
    await expect(browser.locator('[data-cell-card="true"]')).toHaveCount(2);
  } finally {
    await agent.revoke();
  }
});
