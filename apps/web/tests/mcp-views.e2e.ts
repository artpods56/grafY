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
    const picker = browser.locator('[data-view-picker][aria-haspopup="menu"]');
    await picker.click();
    const tab = screen.getByRole("menuitem", {
      name: "Historical sources",
      exact: true,
    });
    await expect(tab).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(
      browser.locator('[data-view-canvas][aria-pressed="true"]'),
    ).toBeVisible();
    const session = await agent.call<{ session_id: string; revision: number }>(
      "open_view_session",
      {
        ...graph,
        view_id: view.id,
        active_pane_id: "places",
      },
    );
    const address = { project_id: projectId, session_id: session.session_id };
    const select = (expected_revision: number, index: number) =>
      agent.call<{ revision: number }>("update_view_session", {
        ...address,
        expected_revision,
        panes: [
          {
            pane_id: "places",
            selection: {
              artifact_id: table.artifact_id,
              items: [{ kind: "row", index }],
            },
          },
        ],
      });
    const first = await select(session.revision, 0);
    const roster = screen.getByRole("button", {
      name: /others? in this project:.*your agent/i,
    });
    await roster.click();
    const dialog = screen.getByRole("dialog", { name: "In this project" });
    await dialog.getByRole("button", { name: /^follow your agent$/i }).click();
    await expect(
      browser.locator('[data-view-picker][aria-pressed="true"]'),
    ).toBeVisible();
    await expect(
      screen
        .getByRole("region", { name: "Historical sources" })
        .getByRole("cell", { name: "Krakowiec", exact: true }),
    ).toBeVisible();
    const selected = browser.locator(
      '[data-stage-pane-id="places"] tr[aria-selected="true"]',
    );
    await expect(selected).toContainText("Kraków");
    const second = await select(first.revision, 1);
    await expect(selected).toContainText("Krakowiec");
    await app.screenshot("agent-follow");
    const takeover = screen.getByRole("button", {
      name: "Take over",
      exact: true,
    });
    await takeover.click();
    await expect(takeover).toHaveCount(0);
    await select(second.revision, 0);
    await agent.call("close_view_session", address);
    await expect(selected).toContainText("Krakowiec");
    await app.screenshot("agent-takeover");
    const clear = screen.getByRole("button", { name: "Clear inspection" });
    await clear.click();
    await expect(clear).toHaveCount(0);
    await browser.locator("[data-view-canvas]").click();
    await agent.call("delete_view", {
      ...graph,
      view_id: view.id,
      expected_version: view.version,
    });
    await expect(picker).toHaveCount(0);
    await expect(browser.locator('[data-cell-card="true"]')).toHaveCount(2);
  } finally {
    await agent.revoke();
  }
});
