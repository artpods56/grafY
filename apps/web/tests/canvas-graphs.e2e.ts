import type { ProjectHead, RunList } from "../src/lib/api/contract";
import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  getJson,
  openNewProject,
  syncStatus,
  type WorkbenchHandles,
} from "./support/workbench";

/** The toolbar offers Add step only while nothing on the canvas is held. */
async function clearSelection({ screen }: WorkbenchHandles): Promise<void> {
  await screen.getByRole("button", { name: "More", exact: true }).click();
  await screen.getByRole("menuitem", { name: "Clear selection" }).click();
}

test("a named graph stays on the project canvas and carries only its members", async ({
  browser,
  screen,
  signIn,
}) => {
  await signIn();
  const handles = { browser, screen };
  await openNewProject(handles);
  const text = await addStep(handles, "Text input");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);
  const projectPath = `/v1/workspaces/${workspaceId}/projects/${projectId}`;
  const canvas = async () =>
    (await getJson<ProjectHead>(browser, `${projectPath}/head`)).document;
  const originalId = (await canvas()).nodes[0]!.id;
  const button = (name: string) =>
    screen.getByRole("button", { name, exact: true });
  const outline = screen.getByRole("group", { name: "Graphs and steps" });
  const action = async (name: string) => {
    const trigger = outline.getByRole("button", {
      name: "Actions for Gazetteer",
      exact: true,
    });
    // Let the preceding menu unmount before opening another at the same spot.
    await expect(browser.locator('[role="menu"]')).toHaveCount(0);
    await trigger.click();
    const item = screen.getByRole("menuitem", { name, exact: true });
    await expect(item).toBeVisible();
    await expect(item).toBeEnabled();
    await item.click();
  };
  await text.getByRole("textbox").fill("с. Маслаки");
  await text.getByRole("textbox").press("Tab");
  await expect(syncStatus(screen)).toHaveText(/Saved/);
  await clearSelection(handles);
  const integer = await addStep(handles, "Integer");
  await expect.poll(async () => (await canvas()).nodes.length).toBe(2);
  await text.getByText("Text input", { exact: true }).click();
  await button("Graphs").click();
  await button("Name selection…").click();
  await screen.getByRole("textbox", { name: "Graph name" }).fill("Gazetteer");
  await button("Name graph").click();
  await expect
    .poll(async () => (await canvas()).graphs.map((graph) => graph.name))
    .toEqual(["Gazetteer"]);
  const id = (await canvas()).graphs[0]!.id;
  const members = (await canvas()).nodes.filter((node) => node.graph_id === id);
  expect(members.map((node) => node.id)).toEqual([originalId]);
  const frame = browser.locator(
    `[data-card-kind="graph"][data-graph-id="${id}"]`,
  );
  await expect(frame).toHaveCount(1);
  for (const [label, layout] of [
    ["Graph navigator", "navigator"],
    ["Visual outline", "visual"],
    ["Minimal outline", "minimal"],
  ] as const) {
    await screen.getByRole("radio", { name: label, exact: true }).click();
    await expect(browser.locator("[data-graph-layout]")).toHaveAttribute(
      "data-graph-layout",
      layout,
    );
    await expect(
      screen.getByRole("button", { name: /^Focus Gazetteer\b/ }),
    ).toBeVisible();
  }

  await expect(button("Focus Gazetteer")).toBeVisible();
  await action("Isolate graph");
  await expect(integer).toBeVisible();
  await expect(browser.locator("[data-graph-muted]")).toHaveAttribute(
    "inert",
    "",
  );
  await expect(text).toBeVisible();
  await action("Exit isolation");
  await expect(browser.locator("[data-graph-muted]")).toHaveCount(0);
  await action("Collapse graph");
  await expect(frame).toHaveAttribute("data-graph-collapsed", "true");
  await expect(text).toHaveCount(0);
  const frameRun = frame.getByRole("button", {
    name: "Run Gazetteer",
    exact: true,
  });
  await expect(frameRun).toBeEnabled();
  await frameRun.click();
  await expect(frame).toContainText("1 of 1 step complete");
  const { runs } = await getJson<RunList>(browser, `${projectPath}/runs`);
  expect(runs[0]?.scope_graph_id).toBe(id);
  await expect(browser.locator("[data-run-stale]")).toBeEnabled();
  await button("Expand Gazetteer").click();
  await expect(text).toBeVisible();
  await expect(integer).toBeVisible();
  await action("Hide graph");
  await expect(frame).toHaveCount(0);
  await expect(text).toHaveCount(0);
  await expect(integer).toBeVisible();
  await action("Show graph");
  await expect(frame).toBeVisible();
  const before = (await canvas()).nodes;
  const box = await browser
    .locator(`[data-graph-id="${id}"] [data-graph-name]`)
    .boundingBox();
  if (!box) throw new Error("Missing named graph header");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await browser.mouse.move(x, y);
  await browser.mouse.down();
  await browser.mouse.move(x, y - 20);
  await browser.mouse.move(x, y - 84);
  await browser.mouse.up();
  const original = before.find((node) => node.id === originalId)!;
  await expect
    .poll(
      async () =>
        (await canvas()).nodes.find((node) => node.id === originalId)?.position
          .y,
    )
    .not.toBe(original.position.y);
  const other = before.find((node) => node.id !== originalId)!;
  expect(
    (await canvas()).nodes.find((node) => node.id === other.id)?.position,
  ).toEqual(other.position);
  await action("Run graph");
  // The graph is selected. Its member's hover-only status is not on screen.
  await expect(
    screen.getByRole("group", { name: "Gazetteer", exact: true }),
  ).toContainText("Up to date");
  await expect(
    screen.getByRole("group", { name: "Loose steps", exact: true }),
  ).toContainText("Not run yet");
  await action("Rename graph…");
  await screen.getByRole("textbox", { name: "Graph name" }).fill("Place names");
  await button("Rename").click();
  await expect
    .poll(async () => (await canvas()).graphs)
    .toMatchObject([{ id, name: "Place names" }]);
  await browser.reload();
  await expectRoomCurrent(handles);
  await expect(frame).toContainText("Place names");
  await button("Data").click();
  const scope = browser.locator('[aria-label="Data scope"]');
  await expect(scope).toBeVisible();
  await scope.getByRole("tab", { name: "Library" }).click();
  await expect(browser.locator('[data-files-scope="library"]')).toBeVisible();
  await scope.getByRole("tab", { name: /^Project/ }).click();
  await expect(browser.locator('[data-files-scope="project"]')).toBeVisible();

  // Another Graph is created only on explicit request, under its own name.
  await button("Graphs").click();
  await button("New graph…").click();
  await screen
    .getByRole("textbox", { name: "Graph name" })
    .fill("Normalise spelling");
  await button("Create graph").click();
  await expect(
    browser.locator('[data-view-canvas="Normalise spelling"]'),
  ).toBeVisible();
  expect((await canvas()).graphs.map((graph) => graph.name)).toEqual([
    "Place names",
    "Normalise spelling",
  ]);
  // Both frames share the canvas, so picking a Graph only moves the focus.
  await browser.locator(`[data-project-graph="${id}"]`).click();
  await expect(
    browser.locator('[data-view-canvas="Place names"]'),
  ).toBeVisible();
  await expect(frame).toBeVisible();
  await expect(text).toBeVisible();
});

test("deleting a graph takes its steps along and Undo brings them back", async ({
  browser,
  screen,
  signIn,
}) => {
  await signIn();
  const handles = { browser, screen };
  await openNewProject(handles);
  const text = await addStep(handles, "Text input");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);
  const canvas = async () =>
    (
      await getJson<ProjectHead>(
        browser,
        `/v1/workspaces/${workspaceId}/projects/${projectId}/head`,
      )
    ).document;
  const button = (name: string) =>
    screen.getByRole("button", { name, exact: true });
  await clearSelection(handles);
  const integer = await addStep(handles, "Integer");
  await expect.poll(async () => (await canvas()).nodes.length).toBe(2);
  await text.getByText("Text input", { exact: true }).click();
  await button("Graphs").click();
  await button("Name selection…").click();
  await screen.getByRole("textbox", { name: "Graph name" }).fill("Gazetteer");
  await button("Name graph").click();
  await expect.poll(async () => (await canvas()).graphs.length).toBe(1);
  const before = await canvas();
  const frame = browser.locator('[data-card-kind="graph"]');

  await screen
    .getByRole("group", { name: "Graphs", exact: true })
    .getByRole("button", { name: "Actions for Gazetteer", exact: true })
    .click();
  await screen.getByRole("menuitem", { name: "Delete graph…" }).click();
  await screen
    .getByRole("dialog", { name: "Delete graph" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();

  await expect(frame).toHaveCount(0);
  await expect(text).toHaveCount(0);
  await expect(integer).toBeVisible();
  await expect.poll(async () => (await canvas()).graphs).toEqual([]);

  await button("Undo").click();

  await expect(frame).toContainText("Gazetteer");
  await expect(text).toBeVisible();
  await expect
    .poll(async () =>
      (await canvas()).graphs.map(({ id, name }) => ({ id, name })),
    )
    .toEqual(before.graphs.map(({ id, name }) => ({ id, name })));
  const restored = (await canvas()).nodes.map(({ id, graph_id }) => ({
    id,
    graph_id,
  }));
  expect(restored).toHaveLength(2);
  expect(restored).toEqual(
    expect.arrayContaining(
      before.nodes.map(({ id, graph_id }) => ({ id, graph_id })),
    ),
  );
});

test("a step put down on a graph's frame joins that graph", async ({
  browser,
  screen,
  signIn,
}) => {
  await signIn();
  const handles = { browser, screen };
  await openNewProject(handles);
  const text = await addStep(handles, "Text input");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const { workspaceId, projectId } = await currentProject(browser);
  const canvas = async () =>
    (
      await getJson<ProjectHead>(
        browser,
        `/v1/workspaces/${workspaceId}/projects/${projectId}/head`,
      )
    ).document;
  const button = (name: string) =>
    screen.getByRole("button", { name, exact: true });
  await text.getByText("Text input", { exact: true }).click();
  await button("Graphs").click();
  await button("Name selection…").click();
  await screen.getByRole("textbox", { name: "Graph name" }).fill("Gazetteer");
  await button("Name graph").click();
  await expect.poll(async () => (await canvas()).graphs.length).toBe(1);
  await clearSelection(handles);

  // The step goes to the middle of the view, which the frame covers.
  await addStep(handles, "Integer");

  await expect.poll(async () => (await canvas()).nodes.length).toBe(2);
  const { graphs, nodes } = await canvas();
  expect(nodes.map((node) => node.graph_id)).toEqual([
    graphs[0]!.id,
    graphs[0]!.id,
  ]);
});
