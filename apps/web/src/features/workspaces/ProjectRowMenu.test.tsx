// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { ProjectRowMenu } from "./ProjectRowMenu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  document.body.replaceChildren();
});

function item(text: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>("[role^='menuitem']"),
  ].find((element) => element.textContent?.includes(text));
  if (!found) throw new Error(`No menu item ${text}`);
  return found;
}

async function renderMenu(
  permissions = { canEdit: true, canDuplicate: true, canDelete: true },
  project = { id: "p1", name: "Census 1850", starred: true, archived: false },
) {
  const onAction = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ProjectRowMenu
        project={project}
        permissions={permissions}
        open
        onOpenChange={() => undefined}
        onAction={onAction}
      />,
    ),
  );
  return onAction;
}

it("offers the W4 items in order and reports the one chosen", async () => {
  const onAction = await renderMenu();
  const labels = [
    ...document.querySelectorAll<HTMLElement>("[role^='menuitem']"),
  ].map((element) => element.textContent);
  expect(labels).toEqual([
    "Open",
    "Rename…",
    "Unstar",
    "Move to folder…",
    "Duplicate",
    "Copy to another workspace…",
    "Export project file",
    "Archive",
    "Move to Trash…",
  ]);
  await act(async () => item("Duplicate").click());
  expect(onAction).toHaveBeenCalledWith("duplicate");
});

it("disables editing items for a viewer and says why", async () => {
  await renderMenu({ canEdit: false, canDuplicate: false, canDelete: false });
  for (const label of [
    "Rename…",
    "Move to folder…",
    "Duplicate",
    "Archive",
    "Move to Trash…",
  ]) {
    expect(item(label).getAttribute("aria-disabled")).toBe("true");
    expect(item(label).getAttribute("title")).toBe("Only editors can do this.");
  }
  expect(item("Open").getAttribute("aria-disabled")).not.toBe("true");
  expect(item("Export project file").getAttribute("aria-disabled")).not.toBe(
    "true",
  );
});
