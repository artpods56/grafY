import { researchClient } from "./support/mcp";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

test("a project View opens its own definition from the main canvas and a direct Use link", async ({
  app,
  browser,
  screen,
  signIn,
  person,
  apiAs,
}) => {
  const slug = await signIn();
  const handles = { browser, screen };
  await openNewProject(handles);
  await addStep(handles, "Text input");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);
  const writer = await researchClient(
    app.baseUrl,
    await apiAs(person),
    workspaceId,
    ["view_project", "view_artifacts", "edit_project"],
  );
  const graph = { project_id: projectId, graph_id: "register" };
  try {
    await writer.call("apply_project_commands", {
      project_id: projectId,
      commands: [
        { kind: "add_graph", graph_id: graph.graph_id, name: "Gazetteer" },
      ],
    });
    const data = await writer.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [{ id: "name", title: "Place", value_type: "text" }],
        rows: [{ name: "Mogilev" }],
      },
    });
    const card = await writer.call<{ card_id: string }>("add_card", {
      ...graph,
      artifacts: [
        {
          artifact_id: data.artifact_id,
          artifact_type: "table.data@1",
          content_hash: data.content_hash,
        },
      ],
    });
    const { view } = await writer.call<{ view: { id: string } }>("save_view", {
      ...graph,
      view: {
        title: "Historical index",
        panes: [
          { id: "index", source: { kind: "card", card_id: card.card_id } },
        ],
      },
    });

    await expect(
      screen.getByRole("button", { name: "Graph: Canvas", exact: true }),
    ).toBeVisible();
    await browser.locator('[data-view-picker][aria-haspopup="menu"]').click();
    await screen
      .getByRole("menuitem", { name: "Historical index", exact: true })
      .click();
    const seen = browser
      .locator('[data-stage-pane-id="index"]')
      .getByRole("cell", { name: "Mogilev", exact: true });
    await expect(seen).toBeVisible();
    await expect(browser).toHaveURL(/[?&]graph=register(?:&|$)/);
    await browser.locator("[data-view-canvas]").click();
    await expect(
      screen.getByRole("button", { name: "Graph: Gazetteer", exact: true }),
    ).toBeVisible();

    await app.open(
      "/workspaces/" +
        slug +
        "/projects/" +
        projectId +
        "?view=" +
        view.id +
        "&mode=use",
    );
    await expect(seen).toBeVisible();
    await expect(browser).toHaveURL(/[?&]graph=register(?:&|$)/);
    await expect(
      browser.locator("[data-view-canvas], [data-cell-card], [data-view-tab]"),
    ).toHaveCount(0);
    await browser.keyboard.press("Escape");
    await expect(seen).toBeVisible();
  } finally {
    await writer.revoke();
  }
});
