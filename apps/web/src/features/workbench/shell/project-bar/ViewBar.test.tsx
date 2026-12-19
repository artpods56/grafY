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
    const here = get('[data-view-graph="main"]');
    const there = get('[data-view-graph="ocr"][data-view-tab="view-a"]');
    expect(here.textContent).toBe("Places · Canvas");
    expect(there.textContent).toBe("Places · Transcription");
    expect(here.getAttribute("aria-pressed")).toBe("true");
    expect(there.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelectorAll("[data-view-actions]")).toHaveLength(1);
    click(there);
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "ocr", viewId: "view-a" },
      "edit",
    );
    expect(fns.onSelectSavedView).not.toHaveBeenCalled();
    click(here);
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
    for (const selector of [
      "[data-view-canvas]",
      "[data-view-use]",
      '[data-view-graph="ocr"]',
    ]) {
      const target = get(selector);
      expect(target.hasAttribute("disabled")).toBe(true);
      expect(target.title).toContain("Update or reset");
      click(target);
    }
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
    click(get('[data-view-tab="view-only"]'));
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "ocr", viewId: "view-only" },
      "use",
    );
    expect(query("[data-add-view-trigger]")).toBeNull();
  });

  it("blocks cross-definition navigation while edits are pending, including overflow items", () => {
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
    const first = get('[data-view-tab="view-0"]');
    expect(first.hasAttribute("disabled")).toBe(true);
    expect(first.title).toBe("Saving");
    click(get("[data-view-more]"));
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
