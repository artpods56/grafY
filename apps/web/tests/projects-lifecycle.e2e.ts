import { expect, test } from "./support/stack";
import { addStep, expectDraftSaved, openNewProject } from "./support/workbench";

/**
 * A Project's life on the Projects page: rename, file into a folder, star,
 * duplicate, archive and restore, move to Trash and restore. Every way in has
 * its way out (AGENTS.md "Reverse states"): unstar, restore from archive,
 * and restore from Trash.
 */
test("rename, file, star, duplicate, archive, trash and restore a Project", async ({
  app,
  browser,
  screen,
  signIn,
}) => {
  const slug = await signIn();
  const projects = `/workspaces/${slug}/projects`;
  const handles = { screen, browser };

  // A Project exists once its draft saves, so make one the way a person does.
  await openNewProject(handles);
  const card = await addStep(handles, "Text input");
  await card.getByRole("textbox").fill("lifecycle");
  // An open edit holds the draft back, so leave the field to let it save.
  await card.getByRole("textbox").press("Tab");
  await expectDraftSaved(handles);
  await screen.getByRole("link", { name: "All projects" }).click();
  await expect(browser).toHaveURL(new RegExp(`${projects}$`));

  const view = screen.getByRole("radiogroup", { name: "Project views" });
  await view.getByRole("radio", { name: "All" }).click();
  const list = screen.getByRole("list", { name: "Projects" });
  await expect(list.getByRole("listitem")).toHaveCount(1);

  // Rename. The dialog has two Cancel buttons (its close X and its footer).
  await screen
    .getByRole("button", { name: "Actions for Untitled project" })
    .click();
  await screen.getByRole("menuitem", { name: "Rename…" }).click();
  await screen.getByRole("textbox", { name: "Project name" }).fill("Atlas");
  await screen.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(list.getByRole("link", { name: /^Atlas\b/ })).toBeVisible();

  // File it into a new folder.
  await screen.getByRole("button", { name: "Actions for Atlas" }).click();
  await screen.getByRole("menuitem", { name: "Move to folder…" }).click();
  await screen.getByRole("textbox", { name: "New folder name" }).fill("Maps");
  await screen.getByRole("button", { name: "Create and move" }).click();
  await expect(
    screen.getByRole("dialog", { name: /^Move “Atlas”/ }),
  ).toBeHidden();

  // Star, and see it in the Starred view; the row's star is its own way back.
  await screen.getByRole("button", { name: "Star Atlas" }).click();
  await expect(
    screen.getByRole("button", { name: "Unstar Atlas" }),
  ).toBeVisible();
  await view.getByRole("radio", { name: "Starred" }).click();
  await expect(list.getByRole("link", { name: /^Atlas\b/ })).toBeVisible();
  await view.getByRole("radio", { name: "All" }).click();
  // The rename, folder and star are saved on the server, not only on screen.
  await app.open(projects);
  await view.getByRole("radio", { name: "All" }).click();
  await expect(list.getByRole("link", { name: /^Atlas Maps\b/ })).toBeVisible();
  await expect(
    screen.getByRole("button", { name: "Unstar Atlas" }),
  ).toBeVisible();

  // Duplicate: the copy is a second Project named "Atlas copy".
  await screen.getByRole("button", { name: "Actions for Atlas" }).click();
  await screen.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(screen.getByText("Duplicated as “Atlas copy”.")).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(2);

  // Archive the copy: gone from All, listed under Archived, and restorable.
  await screen.getByRole("button", { name: "Actions for Atlas copy" }).click();
  await screen.getByRole("menuitem", { name: "Archive" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await view.getByRole("radio", { name: "Archived" }).click();
  await expect(list.getByRole("link", { name: /^Atlas copy\b/ })).toBeVisible();
  await screen.getByRole("button", { name: "Actions for Atlas copy" }).click();
  await screen.getByRole("menuitem", { name: "Restore from archive" }).click();
  await expect(screen.getByText("Nothing archived.")).toBeVisible();
  await view.getByRole("radio", { name: "All" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(2);

  // Move the copy to Trash, and the original stays.
  await screen.getByRole("button", { name: "Actions for Atlas copy" }).click();
  await screen.getByRole("menuitem", { name: "Delete…" }).click();
  const confirm = screen.getByRole("dialog", {
    name: "Move project to Trash?",
  });
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Move to Trash", exact: true })
    .click();
  await expect(screen.getByText("Moved “Atlas copy” to Trash.")).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("link", { name: /^Atlas\b/ })).toBeVisible();

  // Trash holds the copy; Restore returns it to the list.
  await screen.getByRole("button", { name: "Trash" }).click();
  const trash = screen.getByRole("dialog", { name: "Trash" });
  const trashedRow = trash
    .getByRole("listitem")
    .filter({ hasText: "Atlas copy" });
  await expect(trashedRow).toBeVisible();
  await trashedRow.getByRole("button", { name: "Restore" }).click();
  await expect(
    screen.getByText("Restored “Atlas copy” to its previous location."),
  ).toBeVisible();
  await expect(trash).toBeHidden();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("link", { name: /^Atlas copy\b/ })).toBeVisible();

  // Trash is empty again once the copy is restored.
  await screen.getByRole("button", { name: "Trash" }).click();
  const emptiedTrash = screen.getByRole("dialog", { name: "Trash" });
  await expect(emptiedTrash.getByText("No projects in Trash.")).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(emptiedTrash).toBeHidden();
});
