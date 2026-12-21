import { readFileSync } from "node:fs";
import { expect, test } from "./support/stack";
import {
  addStep,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
  runStaleSteps,
} from "./support/workbench";

/** The empty Answer format input of "Extract structured data". */
const FORMAT_INPUT_PORT =
  'button[data-port-id="json_schema"][data-port-direction="input"]';
/** The output of a saved Answer format card. */
const FORMAT_OUTPUT_PORT =
  'button[data-port-id="artifact-card-output"][data-port-direction="output"]';
/** A Schema Builder field's own port: the `schemas` port plus the plug it owns. */
const FIELD_PORT = 'button[data-port-id^="schemas::"]';

/** The viewport centre of a port, where a real pointer drag must start and land. */
async function centreOf(locator: {
  boundingBox(): Promise<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>;
}) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The drag endpoint is not on the screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * A Schema Builder's fields own their ports. One type choice gives a field a
 * port that carries the field's name and keeps it through a rename, nothing of
 * the internal id is shown, and a real pointer drag wires a child Answer format
 * into the field's port.
 */
test("a Schema Builder field names its port, and a dragged wire reaches it", async ({
  browser,
  screen,
  signIn,
  apiAs,
  person,
}) => {
  // Watch the page from its first document on: a clean wire is a clean page.
  await browser.addInitScript(() => {
    const host = window as unknown as { __grafyErrors?: string[] };
    host.__grafyErrors = [];
    const original = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      host.__grafyErrors!.push(args.map((part) => String(part)).join(" "));
      original(...args);
    };
    window.addEventListener("error", (event) =>
      host.__grafyErrors!.push(event.message),
    );
  });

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

  // Start from the input that needs a format: pull a new Answer format out of
  // "Extract structured data" and save it, so the card owns a real artifact.
  await addStep(handles, "Extract structured data");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const emptyInput = browser.locator(FORMAT_INPUT_PORT);
  await expect(emptyInput).toHaveAttribute("data-port-connected", "false");
  const feedFrom = await centreOf(browser.locator(FORMAT_INPUT_PORT));
  await browser.mouse.move(feedFrom.x, feedFrom.y);
  await browser.mouse.down();
  await browser.mouse.move(feedFrom.x - 60, feedFrom.y + 10);
  await browser.mouse.move(feedFrom.x - 120, feedFrom.y + 20);
  await browser.mouse.up();
  const choices = screen.getByRole("listbox", { name: "Compatible nodes" });
  await choices.getByRole("option", { name: "New Answer format" }).click();
  const format = browser
    .locator('[data-cell-card="true"]')
    .filter({ has: browser.locator('[data-inline-schema-editor="true"]') });
  await expect(format).toHaveCount(1);
  await format.getByRole("button", { name: "Add field" }).click();
  await format.getByRole("textbox", { name: "Name for field 1" }).fill("name");
  await format.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    browser.locator('[data-inline-schema-editor="true"]'),
  ).toHaveCount(0);
  const formatOutput = browser.locator(FORMAT_OUTPUT_PORT);
  await expect(formatOutput).toHaveCount(1);
  // The saved card keeps the selection, and the selection toolbar replaces the
  // catalog one: clear it so the "Add step" button is there to press.
  await browser.keyboard.press("Escape");

  // The Schema Builder, written on its own card: type character-by-character
  // to prove focus survives every keystroke, then pick a connected-format type.
  const builder = await addStep(handles, "Schema Builder");
  await builder.getByRole("button", { name: "Add field" }).click();
  const fieldName = builder.getByRole("textbox", {
    name: "Name for field 1",
  });
  await expect(fieldName).toBeFocused();
  await fieldName.pressSequentially("witness");
  await expect(fieldName).toHaveValue("witness");
  await expect(fieldName).toBeFocused();
  await builder.getByRole("combobox", { name: "Type for witness" }).click();
  await screen
    .getByRole("option", { name: "List of connected formats" })
    .click();

  // The field owns its port, the port carries the field's name, and the id is
  // nowhere on the card.
  const fieldPort = browser.locator(FIELD_PORT);
  await expect(fieldPort).toHaveCount(1);
  await expect(fieldPort).toHaveAttribute("data-port-direction", "input");
  await expect(fieldPort).toHaveAttribute("data-port-connected", "false");
  await expect(fieldPort).toHaveAttribute("aria-label", /input witness/);
  const portId = await fieldPort.getAttribute("data-port-id");
  expect(portId).toMatch(/^schemas::/);
  await expect(builder.getByRole("textbox", { name: /^id\b/i })).toHaveCount(0);

  // Wire the child Answer format FIRST, so the rename proves a live connection
  // stays attached to the same plug.
  const output = browser.locator(FORMAT_OUTPUT_PORT);
  await output.scrollIntoView();
  await fieldPort.scrollIntoView();
  const from = await centreOf(output);
  const to = await centreOf(fieldPort);
  await browser.mouse.move(from.x, from.y);
  await browser.mouse.down();
  await browser.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
  await browser.mouse.move(to.x, to.y - 4);
  await browser.mouse.move(to.x, to.y);
  await browser.mouse.up();
  await expect(fieldPort).toHaveAttribute("data-port-connected", "true");

  // Rename the connected field sequentially and commit with Enter: its port
  // updates its name, keeps the same plug id, and keeps its wire.
  await fieldName.click();
  await fieldName.pressSequentially("es");
  await expect(fieldName).toHaveValue("witnesses");
  await fieldName.press("Enter");
  await expect(fieldPort).toHaveAttribute("aria-label", /input witnesses/);
  expect(await fieldPort.getAttribute("data-port-id")).toBe(portId);
  await expect(fieldPort).toHaveAttribute("data-port-connected", "true");

  // Pressing Delete or Backspace while focused on field controls must never
  // delete the selected Schema Builder card.
  const required = builder.getByRole("checkbox", {
    name: "Required for witnesses",
  });
  await required.focus();
  await browser.keyboard.press("Delete");
  await browser.keyboard.press("Backspace");
  await expect(builder).toHaveCount(1);
  const noteButton = builder.getByRole("button", {
    name: "Add note to witnesses",
  });
  await noteButton.focus();
  await browser.keyboard.press("Delete");
  await expect(builder).toHaveCount(1);

  // Opening a note grows the card cleanly and saves on blur.
  await noteButton.click();
  const noteBox = builder.getByRole("textbox", {
    name: "Note text for witnesses",
  });
  await expect(noteBox).toBeFocused();
  await noteBox.pressSequentially("People mentioned as witnesses");
  await browser.keyboard.press("Tab");
  await expect(
    builder.getByRole("button", { name: "Note for witnesses" }),
  ).toHaveCount(1);
  await expectDraftSaved(handles);

  // The wire came down cleanly: the page logged no error on the way.
  const errors = await browser.evaluate(
    () =>
      (window as unknown as { __grafyErrors?: string[] }).__grafyErrors ?? [],
  );
  expect(errors).toEqual([]);
});

test("imports, edits and runs Chwalewik in one Schema Builder", async ({
  browser,
  screen,
  signIn,
  apiAs,
  person,
}) => {
  const schema = readFileSync(
    "../../tests/e2e/fixtures/chwalewik/schema.json",
    "utf8",
  );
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
  const builder = await addStep(handles, "Schema Builder");
  await expectDraftSaved(handles);
  await expectRoomCurrent(handles);
  const edit = builder.getByRole("button", { name: "Edit or import schema" });
  await edit.click();
  const dialog = screen.getByRole("dialog", { name: "Edit schema" });
  await dialog.getByRole("radio", { name: "Import JSON" }).click();
  await dialog.getByRole("textbox", { name: "Paste JSON Schema" }).fill(schema);
  await dialog.getByRole("button", { name: "Review schema" }).click();

  await expect(
    dialog.getByRole("textbox", { name: "Format name" }),
  ).toHaveValue("ChwalewikPage");
  await dialog.getByRole("radio", { name: "Definitions" }).click();
  await dialog.getByText("RecordCategory", { exact: true }).click();
  await dialog
    .getByRole("textbox", { name: "Choice 14 for RecordCategory" })
    .fill("unknown");
  await dialog.getByRole("button", { name: "Apply schema" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(
    builder.getByRole("textbox", { name: "Name for field 2" }),
  ).toHaveValue("records");
  await expect(browser.locator(FIELD_PORT)).toHaveCount(0);
  await expectDraftSaved(handles);
  await edit.click();
  await dialog.getByRole("radio", { name: "Definitions" }).click();
  await dialog.getByText("RecordCategory", { exact: true }).click();
  await expect(
    dialog.getByRole("textbox", { name: "Choice 14 for RecordCategory" }),
  ).toHaveValue("unknown");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await runStaleSteps(handles);
  await expect(
    builder.getByRole("button", { name: "Preview Answer format" }),
  ).toBeVisible();
});
