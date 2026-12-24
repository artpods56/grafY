import type { ProjectHead } from "../src/lib/api/contract";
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
  const graph = { project_id: projectId, graph_id: "register" };
  const card = {
    id: "card-settlements",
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
      ...graph,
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
    // Removing the original producer rebinds the saved View to its card.
    // Keep that updated pane source when replacing the card's feed.
    const head = await owner.get<ProjectHead>(
      `/v1/workspaces/${workspaceId}/projects/${projectId}/head`,
    );
    const register = head.body.document.graphs.find(
      (entry) => entry.id === graph.graph_id,
    );
    if (!register) throw new Error("Missing settlements graph");
    await apply(
      { kind: "add_origin", origin },
      {
        kind: "replace_presentation",
        presentation: {
          views: register.document.presentation?.views ?? [],
          cards: [card],
          links: [
            {
              id: "card-link-table",
              source_node_id: id,
              source_port_name: "resolved",
              target_card_id: card.id,
            },
          ],
        },
      },
    );
    return origin;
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

    let current = await connectProducer("next", "Maslaki-1905");
    await calculate("next");
    await openSharedView();
    await expect(place("Maslaki-1905")).toBeVisible();
    await expect(place("Maslaki-1890")).toHaveCount(0);

    const { view: queue } = await writer.call<{ view: { id: string } }>(
      "save_view",
      {
        ...graph,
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
      `/v1/workspaces/${workspaceId}/projects/${projectId}/graphs/${graph.graph_id}/reviews/next/decisions`,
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
