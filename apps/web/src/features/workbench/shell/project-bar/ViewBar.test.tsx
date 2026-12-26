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
import {
  MAX_SAVED_VIEWS,
  type SavedPresentationView,
} from "../stage/stage-views-adapter";
import type { GraphMenuModel } from "./use-graph-menu";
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

function query(selector: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(selector);
}

function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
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

const PROJECT_VIEWS = [
  { viewId: "view-a", title: "Places" },
  { viewId: "view-b", title: "Review" },
  { viewId: "view-only", title: "Register" },
];

const TWO = [saved("view-a", "Places"), saved("view-b", "Review")];

describe("ViewBar without saved views", () => {
  it("renders a calm + View button on Canvas with zero saved views", () => {
    const fns = mount();
    expect(query("[data-view-pill]")).toBeNull();
    const trigger = get("[data-add-view-trigger]");
    expect(trigger.textContent).toBe("View");
    click(trigger);
    expect(fns.onNewBlankView).toHaveBeenCalledTimes(1);
  });

  it("lets a viewer open an ad-hoc View when no saved views exist", () => {
    const fns = mount({ canEdit: false });
    const trigger = get("[data-view-calm]");
    expect(trigger.textContent).toBe("View");
    click(trigger);
    expect(fns.onSelectAdHocView).toHaveBeenCalledTimes(1);
  });

  it("shows an unsaved layout inline with Save and Dismiss inside the pill", () => {
    const fns = mount({ stageOpen: true });
    expect(get("[data-view-draft]").textContent).toBe("Match places");
    click(get("[data-save-view-trigger]"));
    expect(nameInput().value).toBe("Match places");
    click(button("Save"));
    expect(fns.onSaveNewView).toHaveBeenCalledWith("Match places");

    click(get("[data-save-view-trigger]"));
    typeInto(nameInput(), "  Mine ");
    click(button("Save"));
    expect(fns.onSaveNewView).toHaveBeenLastCalledWith("Mine");

    click(get("[data-dismiss-view]"));
    expect(fns.onSelectCanvas).toHaveBeenCalledTimes(1);
  });

  it("disables inline Save when nothing persistable is open and hides it for viewers", () => {
    mount({ stageOpen: true, canSaveCurrent: false });
    expect(get<HTMLButtonElement>("[data-save-view-trigger]").disabled).toBe(
      true,
    );
    cleanup();
    mount({ stageOpen: true, canEdit: false });
    expect(query("[data-save-view-trigger]")).toBeNull();
  });
});

describe("ViewBar with saved views", () => {
  it("renders Canvas and up to three inline saved views in one pill", () => {
    const fns = mount({ savedViews: TWO });
    expect(get("[data-view-canvas]").getAttribute("aria-pressed")).toBe("true");
    expect(get('[data-view-tab="view-a"]').textContent).toBe("Places");
    expect(get('[data-view-tab="view-b"]').textContent).toBe("Review");
    expect(query("[data-view-overflow]")).toBeNull();
    click(get('[data-view-tab="view-b"]'));
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-b");
    click(get("[data-add-view-trigger]"));
    expect(fns.onNewBlankView).toHaveBeenCalledTimes(1);
  });

  it("keeps Use mode and Copy Use link inside the active view's inline ⋯ menu", () => {
    const fns = mount({
      savedViews: [saved("view-a", "Places")],
      projectViews: PROJECT_VIEWS,
      activeSavedViewId: "view-a",
      stageOpen: true,
    });
    // No standalone Use button outside the menu.
    expect(query("[data-view-use]")).toBeNull();
    click(get('[data-view-actions="view-a"]'));
    click(item("Open in Use mode"));
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { viewId: "view-a" },
      "use",
    );
    click(get('[data-view-actions="view-a"]'));
    click(item("Copy Use link"));
    expect(fns.onCopyUseLink).toHaveBeenCalledWith({ viewId: "view-a" });
  });

  it("holds leaving a dirty layout with a resumable warning banner and inline Save", () => {
    const fns = mount({
      savedViews: TWO,
      projectViews: [
        { viewId: "view-a", title: "Places" },
        { viewId: "view-b", title: "Review" },
      ],
      activeSavedViewId: "view-a",
      stageOpen: true,
      activeViewDirty: true,
    });
    expect(query("[data-view-dirty]")).not.toBeNull();
    click(get("[data-view-inline-save]"));
    expect(fns.onUpdateActiveView).toHaveBeenCalledTimes(1);

    // Trying to return to Canvas holds navigation behind the warning banner.
    click(get("[data-view-canvas]"));
    expect(fns.onSelectCanvas).not.toHaveBeenCalled();
    expect(query("[data-view-dirty-banner]")).not.toBeNull();

    // Keep editing clears the banner without leaving.
    click(button("Keep editing"));
    expect(query("[data-view-dirty-banner]")).toBeNull();
    expect(fns.onSelectCanvas).not.toHaveBeenCalled();

    // Switching to another View and choosing Discard changes resets and resumes.
    click(get('[data-view-tab="view-b"]'));
    expect(fns.onSelectSavedView).not.toHaveBeenCalled();
    click(button("Discard changes"));
    expect(fns.onResetActiveView).toHaveBeenCalledTimes(1);
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-b");

    // Choosing Update view saves first and resumes the held action.
    click(get("[data-view-canvas]"));
    click(button("Update view"));
    expect(fns.onUpdateActiveView).toHaveBeenCalledTimes(2);
    expect(fns.onSelectCanvas).toHaveBeenCalledTimes(1);
  });

  it("confirms deletion before deleting the active view and supports rename and duplicate", () => {
    const fns = mount({
      savedViews: TWO,
      stageOpen: true,
      activeSavedViewId: "view-a",
    });
    click(get('[data-view-actions="view-a"]'));
    expect(menuItems()).toEqual([
      "Copy Use link",
      "Open in Use mode",
      "Rename…",
      "Duplicate",
      "Delete view",
    ]);
    click(item("Rename…"));
    const input = nameInput();
    expect(input.value).toBe("Places");
    typeInto(input, "Places by parish");
    click(button("Rename"));
    expect(fns.onRenameView).toHaveBeenCalledWith("view-a", "Places by parish");

    click(get('[data-view-actions="view-a"]'));
    click(item("Duplicate"));
    expect(fns.onDuplicateView).toHaveBeenCalledWith("view-a");

    click(get('[data-view-actions="view-a"]'));
    click(item("Delete view"));
    expect(fns.onDeleteView).not.toHaveBeenCalled();
    click(button("Delete"));
    expect(fns.onDeleteView).toHaveBeenCalledWith("view-a");
  });

  it.each(["Enter", "Escape"])(
    "keeps the View picker open during IME %s",
    (key) => {
      const views = [...PROJECT_VIEWS, { viewId: "more", title: "More" }];
      const fns = mount({ projectViews: views });
      click(get("[data-view-overflow]"));
      const search = get<HTMLInputElement>("[data-view-search]");
      typeInto(search, "Register");
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });

      React.act(() => {
        search.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(query("[data-view-search]")).toBe(search);
      expect(fns.onOpenProjectView).not.toHaveBeenCalled();
    },
  );

  it("overflows beyond 3 views into a searchable Polish-accent-folding popover and promotes the active view", () => {
    const views = [
      { viewId: "v0", title: "Overview" },
      { viewId: "v1", title: "Errors" },
      { viewId: "v2", title: "Maps" },
      { viewId: "v3", title: "Łódź catalog" },
      { viewId: "v4", title: "Śląsk index" },
    ];
    const fns = mount({
      savedViews: views.map((v) => saved(v.viewId, v.title)),
      projectViews: views,
      stageOpen: true,
      activeSavedViewId: "v4",
    });
    // Active overflow view is promoted into the 3rd inline slot.
    expect(get('[data-view-tab="v4"]').getAttribute("aria-current")).toBe(
      "page",
    );
    const more = get('[data-view-overflow="2"]');
    expect(more.textContent).toBe("+2");
    click(more);
    const search = get<HTMLInputElement>("[data-view-search]");
    typeInto(search, "lodz");
    const rows = Array.from(document.querySelectorAll("[data-view-row]"));
    expect(rows.map((row) => row.textContent)).toEqual(["Łódź catalog"]);
    click(rows[0] as HTMLElement);
    expect(fns.onSelectSavedView).toHaveBeenCalledWith("v3");
  });

  function graphMenu(
    openGraphId: string,
    overrides: Partial<GraphMenuModel> = {},
  ): GraphMenuModel {
    const graphs = [
      { id: "main", name: "Main" },
      { id: "sub", name: "Normalise spelling" },
    ];
    return {
      graphs,
      openGraph: graphs.find((graph) => graph.id === openGraphId) ?? null,
      canSwitch: true,
      backLabel: null,
      switchTo: vi.fn(),
      back: vi.fn(),
      ...overrides,
    } as unknown as GraphMenuModel;
  }

  it.each([
    ["main", "Main"],
    ["sub", "Normalise spelling"],
  ])("names the open peer Graph %s without a way back", (id, name) => {
    const menu = graphMenu(id);
    mount({ graphMenu: menu });
    const canvas = get("[data-view-canvas]");
    expect(canvas.textContent).toBe(name);
    expect(canvas.querySelector("svg")).toBeNull();
    click(canvas);
    expect(menu.back).not.toHaveBeenCalled();
    expect(menu.switchTo).not.toHaveBeenCalled();
  });

  it("leads back to the caller from a Graph opened through a call", () => {
    const menu = graphMenu("sub", { backLabel: "Back to Main" });
    mount({ graphMenu: menu });
    const canvas = get('[data-view-canvas="Normalise spelling"]');
    expect(canvas.textContent).toBe("Normalise spelling");
    expect(canvas.title).toBe("Back to Main");
    expect(canvas.querySelector("svg")).not.toBeNull();
    click(canvas);
    expect(menu.back).toHaveBeenCalledTimes(1);
  });

  it("stays calm with one Graph and no Views", () => {
    const only = { id: "main", name: "Main" } as GraphMenuModel["graphs"][0];
    mount({ graphMenu: graphMenu("main", { graphs: [only] }) });
    expect(query("[data-view-pill]")).toBeNull();
    expect(query("[data-view-canvas]")).toBeNull();
  });

  it("routes viewers to Use and stops adding at the Project's View limit", () => {
    const full = Array.from({ length: MAX_SAVED_VIEWS }, (_, index) =>
      saved(`view-${index}`, `V${index}`),
    );
    mount({ savedViews: full, stageOpen: true, activeSavedViewId: "view-0" });
    expect(query("[data-add-view-trigger]")).toBeNull();
    click(get('[data-view-actions="view-0"]'));
    expect(menuItems()).toEqual([
      "Copy Use link",
      "Open in Use mode",
      "Rename…",
      "Delete view",
    ]);

    cleanup();
    const fns = mount({
      projectViews: PROJECT_VIEWS,
      canEdit: false,
      openInUse: true,
    });
    expect(query("[data-add-view-trigger]")).toBeNull();
    click(get('[data-view-tab="view-only"]'));
    expect(fns.onOpenProjectView).toHaveBeenCalledWith(
      { viewId: "view-only" },
      "use",
    );
  });
});

it("selects the first matching View on Enter", () => {
  const fns = mount({
    projectViews: [...PROJECT_VIEWS, { viewId: "extra", title: "Extra" }],
  });
  click(get("[data-view-overflow]"));

  React.act(() => {
    get("[data-view-search]").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });

  expect(fns.onSelectSavedView).toHaveBeenCalledWith("view-a");
  expect(fns.onOpenProjectView).not.toHaveBeenCalled();
});
