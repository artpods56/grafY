import { researchClient } from "./support/mcp";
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
  const writer = await researchClient(
    app.baseUrl,
    await apiAs(person),
    workspaceId,
    [
      "view_project",
      "view_artifacts",
      "edit_project",
      "view_runs",
      "checkpoint_project",
      "start_run",
    ],
  );
  const graph = { project_id: projectId, graph_id: "register" };
  const card = {
    id: "artifact-viewer-settlements",
    title: "Verified settlements",
    position: { x: 200, y: 90 },
  };
  const apply = (...commands: Record<string, unknown>[]) =>
    writer.call("apply_project_commands", {
      project_id: projectId,
      commands: commands.map((command) => ({
        kind: "in_graph",
        graph_id: graph.graph_id,
        command,
      })),
    });
  async function connectProducer(id: string, name: string) {
    const data = await writer.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [
          { id: "seat", title: "Key", value_type: "text" },
          { id: "name", title: "Place", value_type: "text" },
        ],
        rows: [{ seat: "one", name }],
      },
    });
    await writer.call("add_nodes", {
      ...graph,
      nodes: [
        {
          id,
          operator_id: "table.apply_decisions",
          config: { key_column: "seat", label_column: "name" },
        },
      ],
    });
    await apply(
      {
        kind: "add_origin",
        origin: {
          id: "origin-" + id,
          to_node: id,
          to_port: "items",
          value: {
            artifact_id: data.artifact_id,
            artifact_type: "table.data",
            schema_version: 1,
            content_hash: data.content_hash,
          },
        },
      },
      {
        kind: "replace_presentation",
        presentation: {
          viewers: [card],
          links: [
            {
              id: "artifact-viewer-edge-table",
              source_node_id: id,
              source_port_name: "resolved",
              target_viewer_id: card.id,
            },
          ],
        },
      },
    );
  }
  async function calculate(nodeId: string) {
    await writer.call("checkpoint_project", { project_id: projectId });
    const { id } = await writer.call<{ id: string }>("start_run", graph);
    const result = await writer.call<{ status: string }>("wait_for_run", {
      project_id: projectId,
      run_id: id,
      timeout_seconds: 60,
    });
    expect(result.status).toBe("succeeded");
    const stored = await writer.call<{
      outputs: Record<string, unknown>;
      instance: { state: string };
    }>("get_instance_result", { ...graph, node_id: nodeId });
    expect(stored.instance.state).toBe("fresh");
    expect(Object.keys(stored.outputs)).toContain("resolved");
  }
  try {
    await writer.call("apply_project_commands", {
      project_id: projectId,
      commands: [
        { kind: "add_graph", graph_id: graph.graph_id, name: "Settlements" },
      ],
    });
    await connectProducer("prior", "Maslaki-1890");
    const { view } = await writer.call<{ view: { id: string } }>("save_view", {
      ...graph,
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
    const url = `/workspaces/${slug}/projects/${projectId}?graph=${graph.graph_id}&view=${view.id}&mode=use`;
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

    await apply({ kind: "remove_nodes", node_ids: ["prior"] });
    await openSharedView();
    await expect(
      browser.locator('[data-stage-pane-id="places"]').getByRole("status"),
    ).toHaveText("No data is available in this view yet.");
    await expect(place("Maslaki-1890")).toHaveCount(0);

    await connectProducer("next", "Maslaki-1905");
    await calculate("next");
    await openSharedView();
    await expect(place("Maslaki-1905")).toBeVisible();
    await expect(place("Maslaki-1890")).toHaveCount(0);
  } finally {
    await writer.revoke();
  }
});
