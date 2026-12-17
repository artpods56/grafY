import { expect, test } from "./support/stack";
import {
  addStep,
  expectDraftSaved,
  expectRoomCurrent,
  openNewProject,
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
  await format.getByRole("textbox", { name: "Name for field 1" }).fill("city");
  await format.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    browser.locator('[data-inline-schema-editor="true"]'),
  ).toHaveCount(0);
  // Saving writes a new artifact; the wire follows the card to it.
  await expect(port).toHaveAttribute("data-port-connected", "true");
  await expect(syncStatus(screen)).toHaveText(/Saved/);

  // The saved card is still selected; deleting it gives the empty input back.
  const card = browser
    .locator('[data-cell-card="true"]')
    .filter({ hasText: "city" });
  await browser.keyboard.press("Delete");
  await expect(card).toHaveCount(0);
  await expect(port).toHaveAttribute("data-port-connected", "false");
});
