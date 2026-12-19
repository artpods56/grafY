import { researchClient } from "./support/mcp";
import { expect, test, uniquePerson } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

test("a reviewer uses a shared View and can submit decisions only while granted", async ({
  app,
  browser,
  screen,
  signIn,
  person,
  apiAs,
}) => {
  const name = uniquePerson("reviewer");
  const owner = await apiAs(person);
  const guest = await apiAs(name);
  const email = name + "@grafy.local";
  const team = await owner.send<{ id: string; slug: string }>(
    "POST",
    "/v1/workspaces",
    {
      name: "Historical atlas",
      slug: "atlas-" + person.slice(-12),
    },
  );
  expect(team.status).toBeLessThan(300);
  const base = "/v1/workspaces/" + team.body.id;
  const invitation = await owner.send("POST", base + "/invitations", {
    email,
    role: "viewer",
  });
  expect(invitation.status).toBeLessThan(300);
  const invitations = await guest.get<{ id: string }[]>("/v1/me/invitations");
  const accepted = await guest.send(
    "POST",
    "/v1/me/invitations/" + invitations.body[0]!.id + "/accept",
  );
  expect(accepted.status).toBeLessThan(300);
  const roster = await owner.get<{ user: { id: string; email: string } }[]>(
    base + "/members",
  );
  const id = roster.body.find((m) => m.user.email === email)?.user.id;
  if (!id) throw new Error("Reviewer did not join");
  async function allowReview(allow: boolean) {
    const changed = await owner.send("PATCH", base + "/members/" + id, {
      role: "viewer",
      can_submit_decisions: allow,
    });
    expect(changed.status).toBeLessThan(300);
  }
  await allowReview(true);
  await signIn();
  const projectPath = "/workspaces/" + team.body.slug + "/projects";
  await app.open(projectPath);
  const handles = { browser, screen };
  await openNewProject(handles);
  await addStep(handles, "Text input");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);
  expect(workspaceId).toBe(team.body.id);
  await expect(browser).toHaveURL(/[?&]graph=[^&]+/);
  const graphId = await browser.evaluate(() =>
    new URL(window.location.href).searchParams.get("graph"),
  );
  if (!graphId) throw new Error("Missing graph");
  const graph = { project_id: projectId, graph_id: graphId };
  const agent = await researchClient(app.baseUrl, owner, workspaceId, [
    "view_project",
    "view_artifacts",
    "edit_project",
  ]);
  try {
    const table = await agent.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [
          { id: "seat_id", title: "Seat", value_type: "text" },
          { id: "name", title: "Place", value_type: "text" },
        ],
        rows: [
          { seat_id: "m", name: "с. Маслаки" },
          { seat_id: "c", name: "с. Черноручье" },
        ],
      },
    });
    await agent.call("add_nodes", {
      ...graph,
      nodes: [
        {
          id: "review",
          operator_id: "table.apply_decisions",
          config: { key_column: "seat_id", label_column: "name" },
        },
      ],
    });
    await agent.call("apply_project_commands", {
      project_id: projectId,
      commands: [
        {
          kind: "in_graph",
          graph_id: graphId,
          command: {
            kind: "add_origin",
            origin: {
              id: "review-items",
              to_node: "review",
              to_port: "items",
              value: {
                artifact_id: table.artifact_id,
                content_hash: table.content_hash,
                artifact_type: "table.data",
                schema_version: 1,
              },
            },
          },
        },
      ],
    });
    const { view } = await agent.call<{ view: { id: string } }>("save_view", {
      ...graph,
      view: {
        title: "Historical gazetteer",
        coordinator: { kind: "decision-queue", node_id: "review" },
        panes: [
          {
            id: "places",
            source: { kind: "decision-queue", node_id: "review" },
          },
        ],
      },
    });
    const useHref =
      projectPath +
      "/" +
      projectId +
      "?" +
      new URLSearchParams({ graph: graphId, view: view.id, mode: "use" });
    const queue = browser.locator("[data-decision-queue-pane]");
    const row = browser.locator(
      '[data-decision-queue-pane] tr[data-review-key="m"]',
    );
    const approve = browser.locator("[data-decision-approve]");
    const save = browser.locator("[data-decision-save]");
    await screen
      .getByRole("button", { name: "Historical gazetteer", exact: true })
      .click();
    await expect(queue).toBeVisible();
    await expect(
      screen.getByRole("button", { name: "Data", exact: true }),
    ).toBeVisible();
    await screen.getByRole("button", { name: "Use", exact: true }).click();
    await expect(browser).toHaveURL(/[?&]mode=use/);
    await expect(row).toBeVisible();
    await expect(browser.locator("[data-view-canvas]")).toHaveCount(0);
    await screen.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(browser.locator("[data-view-canvas]")).toBeVisible();
    await expect(queue).toBeVisible();
    await signIn(name);
    await app.open(useHref);
    await expect(row).toContainText("с. Маслаки");
    await expect(
      browser.locator("[data-view-canvas], [data-cell-card], [data-view-tab]"),
    ).toHaveCount(0);
    for (const action of [
      "Data",
      "Graphs",
      "Nodes",
      "Runs",
      "Edit",
      "Zoom in",
    ]) {
      await expect(
        screen.getByRole("button", { name: action, exact: true }),
      ).toHaveCount(0);
    }
    await browser.keyboard.press("Escape");
    await expect(queue).toBeVisible();
    await row.click();
    await approve.click();
    await save.click();
    await expect(save).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (
            await agent.call<{ counts: { verified: number } }>(
              "list_review_decisions",
              { ...graph, node_id: "review" },
            )
          ).counts.verified,
      )
      .toBe(1);
    await allowReview(false);
    await app.open(useHref);
    await expect(screen.getByText("View only", { exact: true })).toBeVisible();
    await expect(queue).toContainText("с. Черноручье");
    await expect(row).toHaveCount(0);
    await browser.locator("[data-decision-filter-menu]").click();
    await browser.locator('[data-decision-filter="all"]').click();
    // The All filter groups approved, edited and picked records under Verified.
    await expect(row).toContainText("Verified");
    await browser.keyboard.press("Escape");
    await row.click();
    await browser.keyboard.press("a");
    await expect(approve).toHaveCount(0);
    await expect(save).toHaveCount(0);
    const refused = await guest.send(
      "POST",
      base +
        "/projects/" +
        projectId +
        "/graphs/" +
        graphId +
        "/reviews/review/decisions",
      {
        expected_decisions_artifact_id: null,
        changes: [],
        reset_keys: ["m"],
      },
    );
    expect(refused.status).toBe(403);
    await app.open(useHref.replace(view.id, "view-unavailable"));
    await expect(browser.locator("[data-use-unavailable]")).toBeVisible();
    await expect(
      browser.locator(
        "[data-cell-card], [data-view-canvas], [data-decision-queue-pane]",
      ),
    ).toHaveCount(0);
  } finally {
    await agent.revoke();
  }
});
