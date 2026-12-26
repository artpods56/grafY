import { researchClient } from "./support/mcp";
import { submitRecord } from "./support/review";
import { expect, test } from "./support/stack";
import {
  currentProject,
  addStep,
  openNewProject,
  expectDraftSaved,
  expectRoomCurrent,
} from "./support/workbench";

test("the same Use URL follows a named output once its producer is replaced", async ({
  app,
  browser,
  screen,
  signIn,
  person,
  apiAs,
}) => {
  const slug = await signIn();
  const ui = { browser, screen };
  await openNewProject(ui);
  await addStep(ui, "Text input");
  await expectDraftSaved(ui);
  await expectRoomCurrent(ui);
  const { workspaceId, projectId } = await currentProject(browser);
  const owner = await apiAs(person);
  const writer = await researchClient(app.baseUrl, owner, workspaceId, [
    "view_project",
    "view_artifacts",
    "edit_project",
    "view_runs",
    "checkpoint_project",
    "start_run",
  ]);
  const project = { project_id: projectId };
  const graphId = "register";
  const card = {
    id: "card-settlements",
    title: "Verified settlements",
    position: { x: 200, y: 90 },
  };
  const resolvedBy = (nodeId: string) => ({
    kind: "output",
    node_id: nodeId,
    port: "resolved",
  });
  const apply = (...commands: Record<string, unknown>[]) =>
    writer.call("apply_project_commands", {
      project_id: projectId,
      commands,
    });
  async function items(name: string, position: number) {
    const data = await writer.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [
          {
            id: "seat",
            title: "Key",
            value_type: "text",
            identity_hint: "natural_key",
          },
          {
            id: "position",
            title: "Row",
            value_type: "integer",
            identity_hint: "ordinal",
          },
          { id: "name", title: "Place", value_type: "text" },
        ],
        rows: [{ seat: "one", name, position }],
      },
    });
    return {
      artifact_id: data.artifact_id,
      artifact_type: "table.data",
      schema_version: 1,
      content_hash: data.content_hash,
    };
  }
  async function connectProducer(id: string, name: string) {
    await writer.call("add_nodes", {
      ...project,
      graph_id: graphId,
      nodes: [
        {
          id,
          operator_id: "table.apply_decisions",
          config: {
            key_column: "seat",
            label_column: "name",
            ignored_item_columns: ["position"],
          },
        },
      ],
    });
    const origin = {
      id: "origin-" + id,
      to_node: id,
      to_port: "items",
      value: await items(name, 1),
    };
    await apply({ kind: "add_origin", origin });
    return origin;
  }
  async function calculate(nodeId: string) {
    await writer.call("checkpoint_project", { project_id: projectId });
    const { id } = await writer.call<{ id: string }>("start_run", {
      ...project,
      graph_id: graphId,
    });
    const result = await writer.call<{ status: string }>("wait_for_run", {
      project_id: projectId,
      run_id: id,
      timeout_seconds: 60,
    });
    expect(result.status).toBe("succeeded");
    const stored = await writer.call<{
      outputs: Record<string, unknown>;
      instance: { state: string };
    }>("get_instance_result", { ...project, node_id: nodeId });
    expect(stored.instance.state).toBe("fresh");
    expect(Object.keys(stored.outputs)).toContain("resolved");
  }
  try {
    await writer.call("create_graph", {
      ...project,
      graph_id: graphId,
      name: "Settlements",
    });
    await connectProducer("prior", "Maslaki-1890");
    await apply({
      kind: "add_card",
      card: { ...card, graph_id: graphId, source: resolvedBy("prior") },
    });
    const { view } = await writer.call<{ view: { id: string } }>("save_view", {
      ...project,
      view: {
        title: "Review settlements",
        panes: [
          {
            id: "places",
            source: { kind: "output", node_id: "prior", port: "resolved" },
          },
        ],
      },
    });
    const url = `/workspaces/${slug}/projects/${projectId}?view=${view.id}&mode=use`;
    const place = (name: string) =>
      browser
        .locator('[data-stage-pane-id="places"]')
        .getByRole("cell", { name, exact: true });
    const openSharedView = async () => {
      await app.open(url);
      await expect(
        screen.getByRole("heading", { name: "Review settlements" }),
      ).toBeVisible();
      await expect(browser.locator('[data-view-mode="use"]')).toBeVisible();
      await expect(
        browser.locator("[data-view-canvas],[data-cell-card],[data-view-tab]"),
      ).toHaveCount(0);
    };

    await calculate("prior");
    await openSharedView();
    await expect(place("Maslaki-1890")).toBeVisible();

    // The View moves to the card that showed the output, now without a source.
    await apply({ kind: "remove_nodes", node_ids: ["prior"] });
    await openSharedView();
    await expect(
      browser.locator('[data-stage-pane-id="places"]').getByRole("status"),
    ).toHaveText("No data is available in this view yet.");
    await expect(place("Maslaki-1890")).toHaveCount(0);

    let current = await connectProducer("next", "Maslaki-1905");
    await apply({
      kind: "update_card",
      card_id: card.id,
      expected: { source: null },
      patch: { source: resolvedBy("next") },
    });
    await calculate("next");
    await openSharedView();
    await expect(place("Maslaki-1905")).toBeVisible();
    await expect(place("Maslaki-1890")).toHaveCount(0);

    const { view: queue } = await writer.call<{ view: { id: string } }>(
      "save_view",
      {
        ...project,
        view: {
          title: "Check settlements",
          coordinator: { kind: "decision-queue", node_id: "next" },
          panes: [
            {
              id: "queue",
              source: { kind: "decision-queue", node_id: "next" },
            },
          ],
        },
      },
    );
    await app.open(url.replace(view.id, queue.id));
    await expect(browser.locator('[data-view-mode="use"]')).toBeVisible();
    await submitRecord(
      browser,
      owner,
      `/v1/workspaces/${workspaceId}/projects/${projectId}/reviews/next/decisions`,
      "one",
    );

    // A rerun may change the ordinal. A new reading of the same place needs review.
    for (const [name, status] of [
      ["Maslaki-1905", "approved"],
      ["Maslaki-1906", "stale"],
    ] as const) {
      const origin = { ...current, value: await items(name, 2) };
      await apply({ kind: "update_origin", origin, expected_origin: current });
      current = origin;
      await calculate("next");
      await openSharedView();
      await expect(place(name)).toBeVisible();
      await expect(place(status)).toBeVisible();
    }
  } finally {
    await writer.revoke();
  }
});
