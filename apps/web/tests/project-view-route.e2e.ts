import { researchClient } from "./support/mcp";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

test("a Project View opens from the canvas and from a direct Use link, and names no Graph", async ({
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
  const project = { project_id: projectId };
  try {
    await writer.call("create_graph", {
      ...project,
      graph_id: "register",
      name: "Gazetteer",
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
      ...project,
      graph_id: "register",
      artifacts: [
        {
          artifact_id: data.artifact_id,
          artifact_type: "table.data@1",
          content_hash: data.content_hash,
        },
      ],
    });
    const { view } = await writer.call<{ view: { id: string } }>("save_view", {
      ...project,
      view: {
        title: "Historical index",
        panes: [
          { id: "index", source: { kind: "card", card_id: card.card_id } },
        ],
      },
    });

    const viewTab = screen.getByRole("button", {
      name: "Historical index",
      exact: true,
    });
    await expect(viewTab).toBeVisible();
    await viewTab.click();
    const seen = browser
      .locator('[data-stage-pane-id="index"]')
      .getByRole("cell", { name: "Mogilev", exact: true });
    await expect(seen).toBeVisible();
    await expect(browser).toHaveURL(new RegExp(`\\?view=${view.id}$`));
    await browser.locator("[data-view-canvas]").click();
    await expect(
      browser.locator('[data-card-kind="graph"][data-graph-id="register"]'),
    ).toContainText("Gazetteer");
    await expect(
      browser.locator(`[data-card-id="${card.card_id}"]`),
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
    await expect(browser).not.toHaveURL(/[?&]graph=/);
    await expect(
      browser.locator("[data-view-canvas], [data-cell-card], [data-view-tab]"),
    ).toHaveCount(0);
    await browser.keyboard.press("Escape");
    await expect(seen).toBeVisible();
  } finally {
    await writer.revoke();
  }
});
