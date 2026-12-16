import { researchClient } from "./support/mcp";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

test("a historian accepts, corrects, rejects and hands back an agent's proposals", async ({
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
  if (!graphId) throw new Error("Missing graph id");
  const graph = { project_id: projectId, graph_id: graphId };
  const agent = await researchClient(
    app.baseUrl,
    await apiAs(person),
    workspaceId,
    ["view_project", "view_artifacts", "edit_project"],
  );
  try {
    const rows = Array.from({ length: 50 }, (_, index) => {
      const number = String(index + 1).padStart(2, "0");
      return {
        seat_id: `p${number}`,
        name: `Settlement ${number}`,
        longitude: 19.0 + index / 100,
        latitude: 50.0 + index / 100,
      };
    });
    const table = await agent.call<{
      artifact_id: string;
      content_hash: string;
    }>("create_artifact", {
      artifact_type: "table.data",
      payload: {
        columns: [
          { id: "seat_id", title: "Seat", value_type: "text" },
          { id: "name", title: "Place", value_type: "text" },
          { id: "longitude", title: "Longitude", value_type: "number" },
          { id: "latitude", title: "Latitude", value_type: "number" },
        ],
        rows,
      },
    });
    await agent.call("add_nodes", {
      ...graph,
      nodes: [
        {
          id: "review",
          operator_id: "table.apply_decisions",
          config: {
            key_column: "seat_id",
            label_column: "name",
            lon_column: "longitude",
            lat_column: "latitude",
          },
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
              id: "items-review",
              to_node: "review",
              to_port: "items",
              value: {
                artifact_id: table.artifact_id,
                artifact_type: "table.data",
                schema_version: 1,
                content_hash: table.content_hash,
              },
            },
          },
        },
      ],
    });
    const { view } = await agent.call<{
      view: { id: string; version: string };
    }>("save_view", {
      ...graph,
      view: {
        title: "Settlement review",
        coordinator: { kind: "decision-queue", node_id: "review" },
        panes: [
          {
            id: "queue",
            source: { kind: "decision-queue", node_id: "review" },
          },
        ],
      },
    });
    await agent.call("propose_review_decisions", {
      ...graph,
      node_id: "review",
      proposals: rows.map((row, index) => ({
        record_key: row.seat_id,
        note: `agent note ${row.seat_id}`,
        evidence: {
          summary: `OCR reads ${row.name}`,
          confidence: 0.86,
          sources: [
            {
              kind: "table_row",
              label: `row ${index + 1}`,
              row_index: index,
            },
          ],
        },
        inspection_context: {
          graph_id: graphId,
          view_id: view.id,
          view_version: view.version,
          view_title: "Settlement review",
          active_pane_id: "queue",
        },
      })),
    });

    const tab = screen.getByRole("button", {
      name: "Settlement review",
      exact: true,
    });
    await expect(tab).toBeVisible();
    await tab.click();
    const queue = browser.locator("[data-decision-queue-pane]");
    await expect(queue).toBeVisible();
    // Pending is empty: every record is a proposal, so the table offers All.
    await screen.getByRole("button", { name: "Show all rows" }).click();
    const row = (key: string) =>
      browser.locator(
        `[data-decision-queue-pane] tr[data-review-key="${key}"]`,
      );
    await expect(row("p01")).toBeVisible();

    await row("p01").click();
    await browser.locator("[data-proposal-evidence]").click();
    await expect(screen.getByText("OCR reads Settlement 01")).toBeVisible();
    await expect(screen.getByText("86% confidence")).toBeVisible();
    await browser.locator("[data-reopen-inspection]").waitFor();
    await browser.keyboard.press("Escape");

    await browser.locator("[data-decision-approve]").click();

    await row("p02").click();
    await browser
      .locator(
        `[data-decision-queue-pane] tr[data-review-key="p02"] td[data-column-id="name"]`,
      )
      .dblclick();
    const editor = screen.getByRole("textbox", { name: /Edit Place on row/ });
    await editor.fill("Osada poprawiona");
    await editor.press("Enter");

    await row("p03").click();
    await browser.locator("[data-decision-reject]").click();

    await row("p04").click();
    await browser.locator("[data-decision-handback]").click();
    const guidance = screen.getByRole("textbox", {
      name: "Hand-back guidance for the agent",
    });
    await guidance.fill("sprawdź skan ponownie");
    await browser.locator("[data-decision-handback-submit]").click();

    const save = browser.locator("[data-decision-save]");
    await expect(save).toBeVisible();
    await save.click();
    await expect(save).toHaveCount(0);

    await expect
      .poll(async () => {
        const listed = await agent.call<{
          counts: {
            proposed: number;
            handback: number;
            verified: number;
            rejected: number;
            total: number;
          };
          decisions: Array<{
            record_key: string;
            decision_status: string;
            decision_note: string | null;
            field_overrides: Record<string, unknown>;
          }>;
        }>("list_review_decisions", { ...graph, node_id: "review" });
        const byKey = Object.fromEntries(
          listed.decisions.map((decision) => [
            decision.record_key,
            {
              status: decision.decision_status,
              note: decision.decision_note,
              name: decision.field_overrides.name ?? null,
            },
          ]),
        );
        return {
          p01: byKey.p01,
          p02: byKey.p02,
          p03: byKey.p03,
          p04: byKey.p04,
          ...listed.counts,
        };
      })
      .toEqual({
        p01: { status: "approved", note: "agent note p01", name: null },
        p02: {
          status: "edited",
          note: "agent note p02",
          name: "Osada poprawiona",
        },
        p03: { status: "rejected", note: "agent note p03", name: null },
        p04: {
          status: "handback",
          note: "sprawdź skan ponownie",
          name: null,
        },
        pending: 0,
        proposed: 46,
        handback: 1,
        verified: 2,
        rejected: 1,
        total: 50,
      });
    await app.screenshot("review-proposals");
  } finally {
    await agent.revoke();
  }
});
