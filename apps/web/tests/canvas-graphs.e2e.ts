import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  getJson,
  openNewProject,
  syncStatus,
} from "./support/workbench";

interface StoredCanvas {
  readonly document: {
    readonly graphs: readonly {
      readonly name: string;
      readonly document: {
        readonly nodes: readonly {
          id: string;
          position: { x: number; y: number };
        }[];
        readonly presentation: {
          annotations: readonly {
            id: string;
            title: string;
            member_ids?: readonly string[];
          }[];
        };
      };
    }[];
  };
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
  const read = async () =>
    (
      await getJson<StoredCanvas>(
        browser,
        `/v1/workspaces/${workspaceId}/projects/${projectId}/head`,
      )
    ).document.graphs;
  const canvas = async () => (await read())[0]!.document;
  const originalId = (await canvas()).nodes[0]!.id;
  const button = (name: string) =>
    screen.getByRole("button", { name, exact: true });
  const action = async (name: string) => {
    const trigger = button("Actions for Gazetteer");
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
  await text.getByText("Text input", { exact: true }).click();
  await button("Graphs").click();
  await button("Name selection…").click();
  await screen.getByRole("textbox", { name: "Graph name" }).fill("Gazetteer");
  await button("Name graph").click();
  await expect(button("Graph: Gazetteer")).toBeVisible();
  await expect
    .poll(async () => (await canvas()).presentation.annotations[0]?.member_ids)
    .toEqual([originalId]);
  expect(await read()).toHaveLength(1);
  const id = (await canvas()).presentation.annotations[0]!.id;
  const frame = browser.locator('[data-annotation-variant="section"]');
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

  await button("More").click();
  await screen.getByRole("menuitem", { name: "Clear selection" }).click();
  const integer = await addStep(handles, "Integer");
  await expect.poll(async () => (await canvas()).nodes.length).toBe(2);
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
  const projectRun = browser
    .locator("header")
    .getByRole("button", { name: "Run Gazetteer", exact: true });
  await expect(projectRun).toBeEnabled();
  await projectRun.click();
  await expect(frame).toContainText("1 of 1 step complete");
  const { runs } = await getJson<{
    runs: { targets: { node_id: string }[] }[];
  }>(browser, `/v1/workspaces/${workspaceId}/projects/${projectId}/runs`);
  expect(runs[0]?.targets.map((target) => target.node_id)).toEqual([
    originalId,
  ]);
  await button("Graph: Gazetteer").click();
  await screen.getByRole("menuitem", { name: "Show entire canvas" }).click();
  await expect(button("Graph: Canvas")).toBeVisible();
  await expect(button("Run 1 step")).toBeEnabled();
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
  const box = await frame.boundingBox();
  if (!box) throw new Error("Missing named graph frame");
  const x = box.x + box.width / 2;
  const y = box.y + 7;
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
    .poll(async () => (await canvas()).presentation.annotations[0]?.title)
    .toBe("Place names");
  expect((await canvas()).presentation.annotations[0]?.id).toBe(id);
  await browser.reload();
  await expectRoomCurrent(handles);
  await expect(frame).toContainText("Place names");
  expect(await read()).toHaveLength(1);
  await button("Data").click();
  const scope = browser.locator('[aria-label="Data scope"]');
  await expect(scope).toBeVisible();
  await scope.getByRole("tab", { name: "Library" }).click();
  await expect(browser.locator('[data-files-scope="library"]')).toBeVisible();
  await scope.getByRole("tab", { name: /^Project/ }).click();
  await expect(browser.locator('[data-files-scope="project"]')).toBeVisible();

  // A callable definition is created only on explicit request, under its own name.
  await button("Graph: Canvas").click();
  await screen
    .getByRole("menuitem", { name: "New callable subgraph…" })
    .click();
  await screen
    .getByRole("textbox", { name: "Graph name" })
    .fill("Normalise spelling");
  await button("Create subgraph").click();
  await expect(button("Graph: Normalise spelling")).toBeVisible();
  expect((await read()).map((def) => def.name)).toEqual([
    "Main",
    "Normalise spelling",
  ]);
  await button("Graph: Normalise spelling").click();
  await screen
    .getByRole("menuitemradio", { name: "Canvas", exact: true })
    .click();
  await expect(frame).toContainText("Place names");
});
