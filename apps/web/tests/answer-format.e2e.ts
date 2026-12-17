import { expect, test } from "./support/stack";
import {
  addStep,
  currentProject,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
  projectRunButton,
  syncStatus,
} from "./support/workbench";

const FORMAT_PORT =
  'button[data-port-id="json_schema"][data-port-direction="input"]';

/**
 * Defining what to extract starts at the input that asks for it: pull a wire
 * from the empty Answer format input of "Extract structured data", pick a new
 * format, and write its first field on the card that lands there.
 */
test("pull a new Answer format out of the step that needs one", async ({
  browser,
  screen,
  signIn,
  apiAs,
  person,
}) => {
  const slug = await signIn();
  // The stack's Workspaces start without the extraction steps.
  const api = await apiAs(person);
  const workspaces =
    await api.get<readonly { id: string; slug: string }[]>("/v1/workspaces");
  const workspace = workspaces.body.find(
    (candidate) => candidate.slug === slug,
  );
  const switched = await api.send(
    "PUT",
    `/v1/workspaces/${workspace?.id}/packs/ai`,
    { subscribed: true },
  );
  expect(switched.status).toBe(200);
  const handles = { screen, browser };
  await openNewProject(handles);
  await addStep(handles, "Extract structured data");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);

  const port = browser.locator(FORMAT_PORT);
  await expect(port).toHaveAttribute("data-port-connected", "false");
  const from = await browser.evaluate((selector: string) => {
    const box = document.querySelector(selector)!.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, FORMAT_PORT);
  await browser.mouse.move(from.x, from.y);
  await browser.mouse.down();
  await browser.mouse.move(from.x - 60, from.y + 10);
  await browser.mouse.move(from.x - 120, from.y + 20);
  await browser.mouse.up();

  const choices = screen.getByRole("listbox", { name: "Compatible nodes" });
  await expect(choices.getByRole("option").first()).toHaveText(
    "New Answer format",
  );
  await choices.getByRole("option", { name: "New Answer format" }).click();

  // The card lands wired, with its field editor already open.
  const format = browser
    .locator('[data-cell-card="true"]')
    .filter({ has: browser.locator('[data-inline-schema-editor="true"]') });
  await expect(format).toHaveCount(1);
  await expect(port).toHaveAttribute("data-port-connected", "true");

  await format.getByRole("button", { name: "Add field" }).click();
  await format.getByRole("textbox", { name: "Name for field 1" }).fill("kind");
  await format.getByRole("combobox", { name: "Type for kind" }).click();
  await screen.getByRole("option", { name: "Choice", exact: true }).click();
  await format
    .getByRole("textbox", { name: "Choices for kind" })
    .fill("person\nplace");
  // One press leaves the choices and reaches the button under them, although
  // the box closes and the button moves.
  await format.getByRole("button", { name: "Add field" }).click();
  await expect(
    format.getByRole("button", { name: "Edit choices for kind" }),
  ).toHaveText("person, place");
  await format.getByRole("textbox", { name: "Name for field 2" }).fill("city");
  await format.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    browser.locator('[data-inline-schema-editor="true"]'),
  ).toHaveCount(0);
  // Saving writes a new artifact; the wire follows the card to it.
  await expect(port).toHaveAttribute("data-port-connected", "true");
  await expect(syncStatus(screen)).toHaveText(/Saved/);

  // Confirm the persisted graph origin points at the saved artifact containing `city`.
  const { workspaceId, projectId } = await currentProject(browser);
  const savedHead = await api.get<{
    document: {
      graphs: readonly {
        id: string;
        document: {
          origins: readonly {
            to_port: string;
            value: { artifact_id: string; artifact_type: string };
          }[];
        };
      }[];
    };
  }>(`/v1/workspaces/${workspaceId}/projects/${projectId}/head`);
  expect(savedHead.status).toBe(200);
  const schemaOrigin = savedHead.body.document.graphs[0]?.document.origins.find(
    (origin) => origin.to_port === "json_schema",
  );
  expect(schemaOrigin?.value.artifact_type).toBe("json.schema");
  const savedContent = await api.get<{ value: string }>(
    `/v1/workspaces/${workspaceId}/artifacts/${schemaOrigin?.value.artifact_id}/content`,
  );
  expect(savedContent.status).toBe(200);
  expect(JSON.parse(savedContent.body.value)).toMatchObject({
    type: "object",
    properties: { city: { type: "string" } },
  });

  // The View has the same editor with more room. A save there lands on the
  // card, and the wire stays.
  const saved = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "city" });
  await saved.secondaryTap();
  await screen.getByRole("menuitem", { name: "Open large" }).click();
  const pane = browser.locator('[data-schema-pane="edit"]');
  await pane.getByRole("textbox", { name: "Name for field 2" }).fill("town");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect(screen.getByText("Unsaved changes")).toHaveCount(0);
  await screen.getByRole("radio", { name: "Canvas", exact: true }).click();
  const card = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "town" });
  await expect(card).toHaveCount(1);
  await expect(port).toHaveAttribute("data-port-connected", "true");

  // Deleting the card gives the empty input back.
  await card.click({ position: { x: 4, y: 4 } });
  await browser.keyboard.press("Delete");
  await expect(card).toHaveCount(0);
  await expect(port).toHaveAttribute("data-port-connected", "false");

  await screen.getByRole("button", { name: "Undo" }).click();
  await expect(card).toHaveCount(1);
  await expect(port).toHaveAttribute("data-port-connected", "true");
  await expect(screen.getByRole("button", { name: "Undo" })).toHaveCount(0);

  // Deleting again gives the empty input back and reopens New Answer format.
  await browser.keyboard.press("Delete");
  await expect(card).toHaveCount(0);
  await expect(port).toHaveAttribute("data-port-connected", "false");
  await port.click();
  await expect(
    screen
      .getByRole("listbox", { name: "Compatible nodes" })
      .getByRole("option")
      .first(),
  ).toHaveText("New Answer format");
});

test("loads and runs a saved graph containing Schema Builder", async ({
  app,
  browser,
  screen,
  signIn,
  apiAs,
  person,
}) => {
  const slug = await signIn();
  const api = await apiAs(person);
  const workspaces =
    await api.get<readonly { id: string; slug: string }[]>("/v1/workspaces");
  const workspace = workspaces.body.find(
    (candidate) => candidate.slug === slug,
  );
  const created = await api.send<{ id: string }>(
    "POST",
    `/v1/workspaces/${workspace?.id}/projects`,
    {
      name: "Saved Schema Builder",
      graph_id: "main",
      graph_name: "Main",
      graph_document: {
        schema_version: 7,
        nodes: [
          {
            id: "builder-1",
            kind: "builtin",
            operator_id: "schema.builder",
            operator_version: 1,
            position: { x: 120, y: 120 },
            config: {
              title: "Saved schema",
              fields: [
                {
                  id: "city",
                  name: "city",
                  kind: "string",
                  required: true,
                  description: "",
                  item_kind: null,
                },
              ],
            },
            input_plugs: [],
            artifact_type_bindings: [],
          },
        ],
        edges: [],
        origins: [],
        agents: [],
      },
    },
  );
  expect(created.status).toBe(201);

  await app.open(`/workspaces/${slug}/projects/${created.body.id}`);
  await expectRoomCurrent({ screen, browser });
  const builder = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "Schema Builder" });
  await expect(builder).toHaveCount(1);

  await expect(projectRunButton(screen)).toBeEnabled();
  await projectRunButton(screen).click();
  await expect(
    screen.getByRole("button", { name: "Up to date" }),
  ).toBeVisible();
  await expect(
    builder.getByRole("button", { name: "Answer format 1" }),
  ).toBeVisible();
});
