// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  button,
  cleanup,
  click,
  render,
  typeInto,
} from "../dialogs/test-render";
import type { SavedPresentationView } from "../stage/stage-views-adapter";
import { ViewBar, type ViewBarProps } from "./ViewBar";

afterEach(cleanup);

function saved(id: string, title: string): SavedPresentationView {
  return {
    id,
    title,
    root: { kind: "leaf", pane_id: `${id}-p` },
    panes: [{ id: `${id}-p`, source: { kind: "node", node_id: "n" } }],
    coordinator_kind: "none",
  };
}

function mount(overrides: Partial<ViewBarProps> = {}) {
  const fns = {
    onSelectCanvas: vi.fn(),
    onSelectAdHocView: vi.fn(),
    onSelectSavedView: vi.fn(),
    onSaveNewView: vi.fn(),
    onUpdateActiveView: vi.fn(),
    onResetActiveView: vi.fn(),
    onRenameView: vi.fn(),
    onDuplicateView: vi.fn(),
    onDeleteView: vi.fn(),
    onNewBlankView: vi.fn(),
  };
  render(
    <ViewBar
      savedViews={[]}
      activeSavedViewId={null}
      stageOpen={false}
      activeViewDirty={false}
      canEdit
      canSaveCurrent
      suggestedSaveTitle="Match places"
      {...fns}
      {...overrides}
    />,
  );
  return fns;
}

function query(selector: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(selector);
}

function get(selector: string): HTMLElement {
  const found = query(selector);
  if (!found) throw new Error(`Nothing matches ${selector}`);
  return found;
}

/** The dialog's name field; the segmented switch has inputs of its own. */
function nameInput(): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input',
  );
  if (!found) throw new Error("No name field");
  return found;
}

function item(text: string): HTMLElement {
  const found = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((candidate) => candidate.textContent?.trim() === text);
  if (!found) throw new Error(`No menu item "${text}"`);
  return found;
}

function menuItems(): string[] {
  return Array.from(document.querySelectorAll('[role="menuitem"]')).map(
    (candidate) => candidate.textContent?.trim() ?? "",
  );
}

const TWO = [saved("view-a", "Places"), saved("view-b", "Review")];

describe("ViewBar without saved views", () => {
  it("keeps the compact Canvas | View switch and no save on the canvas", () => {
    const fns = mount();
    expect(query('[role="radiogroup"]')).not.toBeNull();
    expect(query("[data-view-bar]")).toBeNull();
    expect(query("[data-save-view-trigger]")).toBeNull();
    const view = Array.from(
      document.querySelectorAll<HTMLElement>('[role="radio"]'),
    ).find((radio) => radio.textContent?.trim() === "View");
    if (!view) throw new Error("No View radio");
    click(view);
    expect(fns.onSelectAdHocView).toHaveBeenCalledTimes(1);
  });

  it("saves the open layout under the suggested name, or a typed one", () => {
    const fns = mount({ stageOpen: true });
    click(get("[data-save-view-trigger]"));
    expect(nameInput().value).toBe("Match places");
    click(button("Save"));
    expect(fns.onSaveNewView).toHaveBeenCalledWith("Match places");

    click(get("[data-save-view-trigger]"));
    typeInto(nameInput(), "  Mine ");
    click(button("Save"));
    expect(fns.onSaveNewView).toHaveBeenLastCalledWith("Mine");
  });

  it("offers no save to a viewer or for a layout with nothing to keep", () => {
    mount({ stageOpen: true, canEdit: false });
    expect(query("[data-save-view-trigger]")).toBeNull();
    cleanup();
    mount({ stageOpen: true, canSaveCurrent: false });
    expect(query("[data-save-view-trigger]")).toBeNull();
  });
});

describe("ViewBar with saved views", () => {
  it("draws Canvas and each view as buttons in a group, and opens the one clicked", () => {
    const fns = mount({ savedViews: TWO });
    const bar = get("[data-view-bar]");
    expect(bar.getAttribute("role")).toBe("group");
    expect(bar.getAttribute("aria-label")).toBe("Views");
    const tabs = Array.from(
      bar.querySelectorAll("[data-view-canvas], [data-view-tab]"),
    );
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Canvas",
      "Places",
      "Review",
    ]);
    expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");
    click(get('[data-view-tab="view-b"]'));
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-b");
    click(tabs[0] as HTMLElement);
    expect(fns.onSelectCanvas).toHaveBeenCalledTimes(1);
  });

  it("marks the active view, its unsaved dot, and only its actions", () => {
    mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
      activeViewDirty: true,
    });
    expect(get('[data-view-tab="view-a"]').getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(query('[data-view-tab="view-a"] [data-view-dirty]')).not.toBeNull();
    expect(
      query('[data-view-actions="view-a"]')?.getAttribute("aria-label"),
    ).toBe("Actions for Places");
    expect(query('[data-view-actions="view-b"]')).toBeNull();
  });

  it("updates, resets, duplicates and deletes the active view", () => {
    const fns = mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
      activeViewDirty: true,
    });
    click(get('[data-view-actions="view-a"]'));
    expect(menuItems()).toEqual([
      "Update view",
      "Reset to saved",
      "Rename…",
      "Duplicate",
      "Delete view",
    ]);
    click(item("Update view"));
    expect(fns.onUpdateActiveView).toHaveBeenCalledTimes(1);
    click(get('[data-view-actions="view-a"]'));
    click(item("Reset to saved"));
    expect(fns.onResetActiveView).toHaveBeenCalledTimes(1);
    click(get('[data-view-actions="view-a"]'));
    click(item("Duplicate"));
    expect(fns.onDuplicateView).toHaveBeenCalledWith("view-a");
    click(get('[data-view-actions="view-a"]'));
    click(item("Delete view"));
    expect(fns.onDeleteView).toHaveBeenCalledWith("view-a");
  });

  it("renames the active view through the kit dialog", () => {
    const fns = mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
    });
    click(get('[data-view-actions="view-a"]'));
    expect(menuItems()).toEqual(["Rename…", "Duplicate", "Delete view"]);
    click(item("Rename…"));
    const input = nameInput();
    expect(input.value).toBe("Places");
    typeInto(input, "Places by parish");
    click(button("Rename"));
    expect(fns.onRenameView).toHaveBeenCalledWith("view-a", "Places by parish");
  });

  it("lets a viewer reset local changes but not edit the view", () => {
    mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
      activeViewDirty: true,
      canEdit: false,
    });
    click(get('[data-view-actions="view-a"]'));
    expect(menuItems()).toEqual(["Reset to saved"]);
    expect(query("[data-add-view-trigger]")).toBeNull();
  });

  it("puts views past four behind More and keeps an active one inline", () => {
    const six = Array.from({ length: 6 }, (_, index) =>
      saved(`view-${index}`, `V${index}`),
    );
    const fns = mount({ savedViews: six });
    const inline = () =>
      Array.from(
        document.querySelectorAll("[data-view-bar] [data-view-tab]"),
      ).map((tab) => tab.textContent);
    expect(inline()).toEqual(["V0", "V1", "V2", "V3"]);
    const more = get("[data-view-more]");
    expect(more.textContent).toContain("More (2)");
    click(more);
    click(item("V5"));
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-5");

    cleanup();
    mount({ savedViews: six, stageOpen: true, activeSavedViewId: "view-5" });
    expect(inline()).toEqual(["V0", "V1", "V2", "V5"]);
    expect(get("[data-view-more]").textContent).toContain("More (2)");
  });

  it("shows an unsaved layout as View with Save… in place of +", () => {
    const fns = mount({ savedViews: TWO, stageOpen: true });
    expect(get("[data-view-adhoc]").getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-add-view-trigger]")).toBeNull();
    click(get("[data-save-view-trigger]"));
    click(button("Save"));
    expect(fns.onSaveNewView).toHaveBeenCalledWith("Match places");
  });

  it("adds a view from + by saving the current layout or starting blank", () => {
    const fns = mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
    });
    click(get("[data-add-view-trigger]"));
    expect(menuItems()).toEqual(["Save current layout…", "New view"]);
    click(item("New view"));
    expect(fns.onNewBlankView).toHaveBeenCalledTimes(1);

    cleanup();
    mount({ savedViews: TWO });
    click(get("[data-add-view-trigger]"));
    expect(menuItems()).toEqual(["New view"]);
  });

  it("stops adding at the limit of twenty views", () => {
    const full = Array.from({ length: 20 }, (_, index) =>
      saved(`view-${index}`, `V${index}`),
    );
    mount({ savedViews: full, stageOpen: true, activeSavedViewId: "view-0" });
    expect(query("[data-add-view-trigger]")).toBeNull();
    click(get('[data-view-actions="view-0"]'));
    expect(menuItems()).toEqual(["Rename…", "Delete view"]);
  });

  it("offers the Flow toggle only with the Stage open and a handler", () => {
    mount({ stageOpen: false, onToggleFlow: vi.fn() });
    expect(query("[data-stage-flow-toggle]")).toBeNull();
    cleanup();
    mount({ stageOpen: true });
    expect(query("[data-stage-flow-toggle]")).toBeNull();
  });

  it("toggles Flow beside Canvas | View and says whether it is open", () => {
    const onToggleFlow = vi.fn();
    mount({ stageOpen: true, flowOpen: false, onToggleFlow });
    const toggle = get("[data-stage-flow-toggle]");
    expect(toggle.textContent).toBe("Flow");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    click(toggle);
    expect(onToggleFlow).toHaveBeenCalledTimes(1);
    cleanup();
    mount({ stageOpen: true, flowOpen: true, onToggleFlow });
    expect(get("[data-stage-flow-toggle]").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("keeps the Flow toggle beside saved view tabs", () => {
    mount({
      savedViews: [saved("view-0", "Places")],
      activeSavedViewId: "view-0",
      stageOpen: true,
      onToggleFlow: vi.fn(),
    });
    expect(query("[data-view-bar]")).not.toBeNull();
    expect(query("[data-stage-flow-toggle]")).not.toBeNull();
  });
});
