// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  button,
  cleanup,
  click,
  render,
  typeInto,
} from "../../dialogs/test-render";
import { ProjectFilesList } from "./ProjectFilesList";
import { projectFilesModel, type OutputCard } from "./project-files-model";

afterEach(cleanup);

function mount(
  outputCards: readonly OutputCard[],
  open = true,
  filtering = false,
) {
  const { sections } = projectFilesModel({
    graphs: [
      {
        id: "index",
        name: "Parish register",
        cards: [],
        origins: [],
        states: {},
        stepTitles: { read: "Read document" },
        outputCards,
      },
    ],
    openGraphId: open ? "index" : "another",
    library: new Map(),
    fallbackName: (type) => type,
  });
  const onNameResult = vi.fn();
  const onShowUse = vi.fn();
  const onRename = vi.fn();
  render(
    <ProjectFilesList
      sections={sections}
      filtering={filtering}
      workspaceId="workspace"
      canEdit
      itemsById={new Map()}
      onPlace={vi.fn()}
      onUseInStep={vi.fn()}
      onRename={onRename}
      onNameResult={onNameResult}
      onShowUse={onShowUse}
    />,
  );
  return { onNameResult, onShowUse, onRename };
}

function action(label: string) {
  const element = Array.from(
    document.querySelectorAll<HTMLElement>("button, [role=menuitem]"),
  ).find(
    (el) =>
      el.getAttribute("aria-label") === label ||
      el.textContent?.trim() === label,
  );
  if (!element) throw new Error(`Action not found: ${label}`);
  click(element);
}

function nameInput() {
  const input = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input',
  );
  if (!input) throw new Error("Missing name field");
  return input;
}

const card = {
  cardId: "card-a",
  nodeId: "read",
  portTitle: "Rows",
  title: null,
};
const named = { ...card, title: "Births" };

describe("Project results", () => {
  it("chooses a specific card, then submits its trimmed name without renaming a Library item", () => {
    const { onNameResult, onRename } = mount([
      card,
      { ...card, cardId: "card-b" },
    ]);
    click(button("Name result…"));
    action("Read document · Rows (2)");
    expect(nameInput().value).toBe("Read document · Rows (2)");
    expect(onNameResult).not.toHaveBeenCalled();
    typeInto(nameInput(), "  Deaths  ");
    click(button("Add"));
    expect(onNameResult).toHaveBeenCalledWith("card-b", "Deaths");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("lets a person accept the single suggested name or cancel first", () => {
    const { onNameResult } = mount([card]);
    click(button("Name result…"));
    click(button("Cancel"));
    expect(onNameResult).not.toHaveBeenCalled();
    click(button("Name result…"));
    click(button("Add"));
    expect(onNameResult).toHaveBeenCalledWith("card-a", "Read document · Rows");
  });

  it("follows a result's provenance to its producer in the owning graph", () => {
    const { onShowUse } = mount([named], false, true);
    expect(document.querySelector("[data-files-graph]")).toBeNull();
    expect(document.body.textContent).toContain("Parish register");
    action("Show step Read document · Rows");
    expect(onShowUse).toHaveBeenCalledWith({
      graphId: "index",
      cardId: null,
      nodeId: "read",
    });
    expect(
      document.querySelector('[aria-label="Actions for Births"]'),
    ).toBeNull();
  });

  it("can fold the named results and reveal them again", () => {
    mount([named]);
    const toggle = document.querySelector<HTMLElement>(
      '[data-project-group="results"] button[aria-label="Results 1"]',
    )!;
    const content = document.getElementById(
      toggle.getAttribute("aria-controls")!,
    )!;
    expect(content.hidden).toBe(false);
    click(toggle);
    expect(content.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    click(toggle);
    expect(content.hidden).toBe(false);
  });

  it("reveals, renames and clears the title of the same output card", () => {
    const { onNameResult, onShowUse, onRename } = mount([named]);
    action("Show Births on canvas");
    expect(onShowUse).toHaveBeenCalledWith({
      graphId: "index",
      cardId: "card-a",
      nodeId: null,
    });
    action("Actions for Births");
    action("Rename");
    typeInto(nameInput(), "Parish births");
    click(button("Rename"));
    expect(onNameResult).toHaveBeenCalledWith("card-a", "Parish births");
    action("Actions for Births");
    action("Clear result name");
    expect(onNameResult).toHaveBeenLastCalledWith("card-a", null);
    expect(onRename).not.toHaveBeenCalled();
  });

  it("reveals a result in its owning definition without editing a card on the current canvas", () => {
    const { onNameResult, onShowUse } = mount([named], false);
    action("Show or hide Parish register");
    action("Show Births on canvas");
    expect(onShowUse).toHaveBeenCalledWith({
      graphId: "index",
      cardId: "card-a",
      nodeId: null,
    });
    expect(
      document.querySelector('[aria-label="Actions for Births"]'),
    ).toBeNull();
    expect(onNameResult).not.toHaveBeenCalled();
  });
});
