import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { researchClient } from "./support/mcp";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
} from "./support/workbench";

interface RenderPaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ViewRenderMeta {
  kind: "view";
  width: number;
  height: number;
  view_id: string;
  session_id: string | null;
  active_pane_id: string | null;
  panes: Array<{
    pane_id: string;
    rect: RenderPaneRect;
    active: boolean;
    selected_count: number;
  }>;
}

interface CanvasRenderMeta {
  kind: "canvas";
  width: number;
  height: number;
  node_count: number;
  card_count: number;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Valid 160x120 beige+red landmark PNG for upload_file
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAKAAAAB4CAIAAAD6wG44AAABf0lEQVR4nO3dsY3CQBBAUYOuHyqhCBI6oIrrgIQiqISEIhxSAR1ccLbF8vVebmmlr7GT0Xr3mp8TXftPH4BtCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncNzPkoevl9N6J+Ev59/b9C8mOE7guEWv6OUvELb+CJrgOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHj1lnZ2drjOOj65uE++q6SCY4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjvuMSlvHvOhmWCY4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOE7gOIHjBI4TOG6dlZ3rZdD/GmGC4wSO273m56fPwIZMcJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAU9sbSE4STjFAmxQAAAAASUVORK5CYII=";

test("headless MCP renders match the Workbench split layout without a connected viewer", async ({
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
    const scan = await agent.call<{
      artifact_id: string;
      artifact_type: string;
      content_hash: string;
    }>("upload_file", {
      filename: "map-fragment.png",
      content_base64: SAMPLE_PNG_BASE64,
    });
    const scanType = scan.artifact_type.includes("@")
      ? scan.artifact_type
      : `${scan.artifact_type}@1`;
    const tableCard = await agent.call<{ card_id: string }>("add_card", {
      ...graph,
      x: 420,
      y: 120,
      artifacts: [
        {
          artifact_id: table.artifact_id,
          artifact_type: "table.data@1",
          content_hash: table.content_hash,
        },
      ],
    });
    const scanCard = await agent.call<{ card_id: string }>("add_card", {
      ...graph,
      x: 780,
      y: 120,
      artifacts: [
        {
          artifact_id: scan.artifact_id,
          artifact_type: scanType,
          content_hash: scan.content_hash,
        },
      ],
    });
    const { view } = await agent.call<{
      view: { id: string; version: string };
    }>("save_view", {
      ...graph,
      view: {
        title: "Comparison view",
        layout: {
          axis: "row",
          ratio: 0.4,
          first: "places",
          second: "scan",
        },
        panes: [
          {
            id: "places",
            source: { kind: "card", card_id: tableCard.card_id },
          },
          {
            id: "scan",
            source: { kind: "card", card_id: scanCard.card_id },
          },
        ],
      },
    });

    const session = await agent.call<{ session_id: string; revision: number }>(
      "open_view_session",
      { ...graph, view_id: view.id, active_pane_id: "places" },
    );
    await agent.call("update_view_session", {
      project_id: projectId,
      session_id: session.session_id,
      expected_revision: session.revision,
      panes: [
        {
          pane_id: "places",
          selection: {
            artifact_id: table.artifact_id,
            items: [{ kind: "row", index: 1 }],
          },
        },
      ],
    });

    // Browser is still on Canvas — View has ZERO connected humans yet!
    await expect(
      browser.locator('[data-view-canvas][aria-pressed="true"]'),
    ).toBeVisible();

    const canvasRender = await agent.callImage<CanvasRenderMeta>(
      "render_canvas",
      { ...graph, width: 1200, height: 750 },
    );
    expect(canvasRender.png.subarray(0, 8)).toEqual(PNG_MAGIC);
    expect(canvasRender.meta.node_count).toBeGreaterThanOrEqual(1);
    expect(canvasRender.meta.card_count).toBe(2);

    const viewRender = await agent.callImage<ViewRenderMeta>("render_view", {
      ...graph,
      view_id: view.id,
      width: 1200,
      height: 750,
      session_id: session.session_id,
    });
    expect(viewRender.png.subarray(0, 8)).toEqual(PNG_MAGIC);
    expect(viewRender.meta.active_pane_id).toBe("places");

    const outDir = join(process.cwd(), ".e2e", "headless-renders");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "headless-canvas.png"), canvasRender.png);
    writeFileSync(join(outDir, "headless-view.png"), viewRender.png);

    // Now follow in the real Workbench and compare split proportions against DOM
    const roster = screen.getByRole("button", {
      name: /others? in this project:.*your agent/i,
    });
    await roster.click();
    await screen
      .getByRole("dialog", { name: "In this project" })
      .getByRole("button", { name: /^follow your agent$/i })
      .click();
    await expect(
      browser.locator('[data-stage-pane-id="places"] tr[aria-selected="true"]'),
    ).toContainText("Krakowiec");
    await expect(browser.locator('[data-stage-pane-id="scan"]')).toBeVisible();
    await app.screenshot("workbench-view");

    const domRatios = await browser.evaluate(() => {
      const left = document
        .querySelector('[data-stage-pane-id="places"]')
        ?.getBoundingClientRect();
      const right = document
        .querySelector('[data-stage-pane-id="scan"]')
        ?.getBoundingClientRect();
      if (!left || !right) return null;
      return {
        leftWidth: left.width,
        rightWidth: right.width,
        leftShare: left.width / (left.width + right.width),
      };
    });
    expect(domRatios).not.toBeNull();

    const headlessLeft = viewRender.meta.panes.find(
      (pane) => pane.pane_id === "places",
    )!;
    const headlessRight = viewRender.meta.panes.find(
      (pane) => pane.pane_id === "scan",
    )!;
    const headlessShare =
      headlessLeft.rect.width /
      (headlessLeft.rect.width + headlessRight.rect.width);
    // Headless render split ratio matches the live Workbench DOM ratio!
    expect(Math.abs(headlessShare - domRatios!.leftShare)).toBeLessThan(0.03);
  } finally {
    await agent.revoke();
  }
});
