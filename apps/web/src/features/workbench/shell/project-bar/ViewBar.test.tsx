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
    onOpenProjectView: vi.fn(),
    onCopyUseLink: vi.fn(),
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
      projectViews={[]}
      openGraphId={null}
      switchBlocked={null}
      openInUse={false}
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

const PROJECT_VIEWS = [
  { graphId: "main", graphName: "Canvas", viewId: "view-a", title: "Places" },
  {
    graphId: "ocr",
    graphName: "Transcription",
    viewId: "view-a",
    title: "Places",
  },
  {
    graphId: "ocr",
    graphName: "Transcription",
    viewId: "view-only",
    title: "Register",
  },
];

describe("Project view navigation", () => {
  it("distinguishes overlapping ids, keeps edit actions on the owner and opens another definition", () => {
    const fns = mount({
      savedViews: [saved("view-a", "Places")],
      openGraphId: "main",
      projectViews: PROJECT_VIEWS,
      activeSavedViewId: "view-a",
      stageOpen: true,
    });
    click(button("Views"));
    const here = get('[data-view-graph="main"]');
    const there = get('[data-view-graph="ocr"][data-view-tab="view-a"]');
    expect(here.textContent).toBe("Places · Canvas");
    expect(there.textContent).toBe("Places · Transcription");
    expect(here.getAttribute("aria-current")).toBe("page");
    expect(there.getAttribute("aria-current")).toBeNull();
    expect(document.querySelectorAll("[data-view-actions]")).toHaveLength(1);
    click(there);
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "ocr", viewId: "view-a" },
      "edit",
    );
    expect(fns.onSelectSavedView).not.toHaveBeenCalled();
    click(button("Views"));
    click(get('[data-view-graph="main"]'));
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-a");
  });

  it("opens Use and copies a link that names the active owner", () => {
    const fns = mount({
      savedViews: [saved("view-a", "Places")],
      openGraphId: "main",
      projectViews: PROJECT_VIEWS,
      activeSavedViewId: "view-a",
      stageOpen: true,
    });
    click(get("[data-view-use]"));
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "main", viewId: "view-a" },
      "use",
    );
    click(get("[data-view-actions]"));
    click(item("Copy Use link"));
    expect(fns.onCopyUseLink).toHaveBeenCalledWith({
      graphId: "main",
      viewId: "view-a",
    });
  });

  it("keeps a dirty layout open until explicitly updated or reset", () => {
    const fns = mount({
      savedViews: [saved("view-a", "Places")],
      openGraphId: "main",
      projectViews: PROJECT_VIEWS,
      activeSavedViewId: "view-a",
      stageOpen: true,
      activeViewDirty: true,
    });
    for (const selector of ["[data-view-canvas]", "[data-view-use]"]) {
      const target = get(selector);
      expect(target.hasAttribute("disabled")).toBe(true);
      expect(target.title).toContain("Update or reset");
      click(target);
    }
    click(button("Views"));
    const remote = get('[data-view-graph="ocr"]');
    expect(remote.getAttribute("aria-disabled")).toBe("true");
    expect(remote.title).toContain("Update or reset");
    click(remote);
    click(button("Views"));
    expect(fns.onOpenProjectView).not.toHaveBeenCalled();
    expect(fns.onSelectCanvas).not.toHaveBeenCalled();
    click(get("[data-view-actions]"));
    click(item("Reset to saved"));
    expect(fns.onResetActiveView).toHaveBeenCalledOnce();
  });

  it("routes reviewers to Use even when the current definition has no saved views", () => {
    const fns = mount({
      openGraphId: "other",
      projectViews: PROJECT_VIEWS,
      canEdit: false,
      openInUse: true,
    });
    click(button("Views"));
    expect(query("[data-add-view-trigger]")).toBeNull();
    click(get('[data-view-tab="view-only"]'));
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "ocr", viewId: "view-only" },
      "use",
    );
  });

  it("blocks cross-definition navigation while edits are pending, including later views", () => {
    const remote = Array.from({ length: 5 }, (_, i) => ({
      graphId: "ocr",
      graphName: "Transcription",
      viewId: `view-${i}`,
      title: `Page ${i}`,
    }));
    const fns = mount({
      openGraphId: "main",
      projectViews: remote,
      switchBlocked: "Saving",
    });
    click(button("Views"));
    const first = get('[data-view-tab="view-0"]');
    expect(first.getAttribute("aria-disabled")).toBe("true");
    expect(first.title).toBe("Saving");
    expect(item("Page 4").getAttribute("aria-disabled")).toBe("true");
    expect(fns.onOpenProjectView).not.toHaveBeenCalled();
  });
});

function query(selector: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(selector);
}

function get(selector: string): HTMLElement {
  const found = query(selector);
  if (!found) throw new Error(`Nothing matches ${selector}`);
  return found;
}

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
  it("opens the Stage from the same Views control before the first save", () => {
    const fns = mount();
    expect(get("[data-view-canvas]").getAttribute("aria-pressed")).toBe("true");
    expect(get("[data-view-picker]").textContent).toBe("Views");
    expect(query("[data-save-view-trigger]")).toBeNull();
    click(button("Views"));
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
  it("keeps Canvas and Views in place and opens saved layouts from Views", () => {
    const fns = mount({ savedViews: TWO });
    const bar = get("[data-view-bar]");
    expect(bar.textContent).toBe("CanvasViews");
    expect(get("[data-view-canvas]").getAttribute("aria-pressed")).toBe("true");
    click(button("Views"));
    expect(menuItems()).toEqual(["Places", "Review", "New view"]);
    click(get('[data-view-tab="view-b"]'));
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-b");
    click(button("Canvas"));
    expect(fns.onSelectCanvas).toHaveBeenCalledTimes(1);
  });

  it("marks the active view and unsaved state, with actions for that view only", () => {
    mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
      activeViewDirty: true,
    });
    expect(button("Views").getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-view-dirty]")).not.toBeNull();
    expect(
      query('[data-view-actions="view-a"]')?.getAttribute("aria-label"),
    ).toBe("Actions for Places");
    expect(query('[data-view-actions="view-b"]')).toBeNull();
    click(button("Views"));
    expect(get('[data-view-tab="view-a"]').getAttribute("aria-current")).toBe(
      "page",
    );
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

  it("keeps all saved views in one picker with a stable action for the last one", () => {
    const six = Array.from({ length: 6 }, (_, index) =>
      saved(`view-${index}`, `V${index}`),
    );
    const fns = mount({ savedViews: six });
    click(button("Views"));
    expect(menuItems()).toEqual([
      "V0",
      "V1",
      "V2",
      "V3",
      "V4",
      "V5",
      "New view",
    ]);
    click(item("V5"));
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-5");

    cleanup();
    mount({ savedViews: six, stageOpen: true, activeSavedViewId: "view-5" });
    expect(get("[data-view-actions]").getAttribute("aria-label")).toBe(
      "Actions for V5",
    );
    click(button("Views"));
    expect(item("V5").getAttribute("aria-current")).toBe("page");
  });

  it("lets an ad-hoc layout be saved while other views exist", () => {
    const fns = mount({ savedViews: TWO, stageOpen: true });
    expect(get("[data-view-picker]").getAttribute("aria-pressed")).toBe("true");
    click(get("[data-save-view-trigger]"));
    click(button("Save"));
    expect(fns.onSaveNewView).toHaveBeenCalledWith("Match places");
  });

  it("adds a view by saving the current layout or starting blank", () => {
    const fns = mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
    });
    click(button("Views"));
    expect(menuItems()).toEqual([
      "Places",
      "Review",
      "Save current layout…",
      "New view",
    ]);
    click(item("New view"));
    expect(fns.onNewBlankView).toHaveBeenCalledTimes(1);
    cleanup();
    mount({ savedViews: TWO });
    click(button("Views"));
    expect(menuItems()).toEqual(["Places", "Review", "New view"]);
  });

  it("stops adding at the limit of twenty views", () => {
    const full = Array.from({ length: 20 }, (_, index) =>
      saved(`view-${index}`, `V${index}`),
    );
    mount({ savedViews: full, stageOpen: true, activeSavedViewId: "view-0" });
    click(button("Views"));
    expect(query("[data-add-view-trigger]")).toBeNull();
    click(button("Views"));
    click(get('[data-view-actions="view-0"]'));
    expect(menuItems()).toEqual(["Rename…", "Delete view"]);
  });

  it("draws no Flow toggle: Data flow is a Stage tile, not bar chrome", () => {
    mount({ stageOpen: true });
    expect(query("[data-stage-flow-toggle]")).toBeNull();
    cleanup();
    mount({
      savedViews: [saved("view-0", "Places")],
      activeSavedViewId: "view-0",
      stageOpen: true,
    });
    expect(query("[data-stage-flow-toggle]")).toBeNull();
  });
});
