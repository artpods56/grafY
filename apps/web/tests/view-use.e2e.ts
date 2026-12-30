import { researchClient } from "./support/mcp";
import { submitRecord } from "./support/review";
import { expect, test, uniquePerson } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

test("Edit and Use submit to the same queue and revoking the reviewer grant stops writes", async ({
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
  const project = { project_id: projectId };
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
          { seat_id: "k", name: "Krakowiec" },
        ],
      },
    });
    // The full ID belongs to the source even when it starts with the old prefix.
    const candidateId = "related:atlas".padEnd(255, "x");
    const candidates = await agent.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [
          { id: "seat_id", title: "Seat", value_type: "text" },
          { id: "candidate_id", title: "Source", value_type: "text" },
          { id: "name", title: "Place", value_type: "text" },
        ],
        rows: [{ seat_id: "k", candidate_id: candidateId, name: "Krakovets" }],
      },
    });
    await agent.call("add_nodes", {
      ...project,
      nodes: [
        {
          id: "matches",
          operator_id: "table.apply_decisions",
          config: { key_column: "seat_id" },
        },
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
        ...Object.entries({ review: table, matches: candidates }).map(
          ([node, artifact]) => ({
            kind: "add_origin",
            origin: {
              id: node + "-items",
              to_node: node,
              to_port: "items",
              value: {
                artifact_id: artifact.artifact_id,
                content_hash: artifact.content_hash,
                artifact_type: "table.data",
                schema_version: 1,
              },
            },
          }),
        ),
        {
          kind: "add_edge",
          edge: {
            id: "review-candidates",
            from_node: "matches",
            from_port: "resolved",
            to_node: "review",
            to_port: "candidates",
          },
        },
      ],
    });
    const { view } = await agent.call<{ view: { id: string } }>("save_view", {
      ...project,
      view: {
        title: "Historical gazetteer",
        coordinator: { kind: "decision-queue", node_id: "review" },
        layout: { axis: "col", first: "places", second: "matches" },
        panes: [
          {
            id: "matches",
            mode: "candidates",
            source: { kind: "decision-queue", node_id: "review" },
          },
          {
            id: "places",
            filters: [{ column: "seat_id", op: "ne", value: "c" }],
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
      new URLSearchParams({ view: view.id, mode: "use" });
    const queue = browser.locator("[data-decision-queue-pane]");
    const row = browser.locator(
      '[data-decision-queue-pane] tr[data-review-key="m"]',
    );
    const approve = browser.locator("[data-decision-approve]");
    const save = browser.locator("[data-decision-save]");
    await screen
      .getByRole("button", { name: "Historical gazetteer", exact: true })
      .click();
    const matches = browser.locator("[data-related-candidates]");
    await expect(queue).toContainText("Not run yet");
    await expect(matches).toContainText("Not run yet");
    await expect(browser.locator("[data-decision-load-error]")).toHaveCount(0);

    await app.screenshot("waiting-edit");
    await app.open(useHref);
    await expect(queue).toContainText("Waiting for data");
    await expect(matches).toContainText("Waiting for data");
    await expect(
      queue.getByRole("button", { name: "Run", exact: true }),
    ).toHaveCount(0);

    await app.screenshot("waiting-use");
    await screen.getByRole("button", { name: "Edit", exact: true }).click();
    await matches.getByRole("button", { name: "Run", exact: true }).click();
    await expect(row).toBeVisible();
    await expect(
      screen.getByRole("button", { name: "Data", exact: true }),
    ).toBeVisible();
    const hidden = browser.locator('tr[data-review-key="c"]');
    await expect(row).toBeVisible();
    await expect(hidden).toHaveCount(0);
    await app.screenshot("filters-edit");
    await browser.locator("[data-view-actions]").click();
    await screen
      .getByRole("menuitem", { name: "Open in Use mode", exact: true })
      .click();
    await expect(browser).toHaveURL(/[?&]mode=use/);
    await expect(row).toBeVisible();
    await expect(browser.locator("[data-view-canvas]")).toHaveCount(0);
    await app.screenshot("filters-use");
    await screen
      .getByRole("button", { name: "Disable filter Seat does not equal c" })
      .click();
    await expect(hidden).toBeVisible();
    await app.screenshot("filters-use-disabled");
    await screen.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(browser.locator("[data-view-canvas]")).toBeVisible();
    await expect(queue).toBeVisible();
    await expect(hidden).toHaveCount(0);
    const decisionsPath = `${base}/projects/${projectId}/reviews/review/decisions`;
    await submitRecord(browser, owner, decisionsPath, "k", candidateId);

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
    await submitRecord(browser, guest, decisionsPath, "m");
    await expect
      .poll(
        async () =>
          (
            await agent.call<{ counts: { verified: number } }>(
              "list_review_decisions",
              { ...project, node_id: "review" },
            )
          ).counts.verified,
      )
      .toBe(2);
    await allowReview(false);
    await app.open(useHref);
    await expect(screen.getByText("View only", { exact: true })).toBeVisible();
    await screen
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    await expect(queue).toContainText("с. Черноручье");
    await expect(row).toHaveCount(0);
    await browser.locator("[data-decision-filter-menu]").click();
    await browser.locator('[data-decision-filter="all"]').click();
    // The All filter groups approved, edited and picked records under Verified.
    await expect(row).toContainText("Verified");
    await expect(browser.locator('tr[data-review-key="k"]')).toContainText(
      "Krakovets",
    );
    await browser.keyboard.press("Escape");
    await row.click();
    await browser.keyboard.press("a");
    await expect(approve).toHaveCount(0);
    await expect(save).toHaveCount(0);
    const refused = await guest.send("POST", decisionsPath, {
      expected_decisions_artifact_id: null,
      changes: [],
      reset_keys: ["m"],
    });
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
