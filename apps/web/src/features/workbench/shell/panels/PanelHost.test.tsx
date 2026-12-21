// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canvasKeysReachingWindow } from "../../test/canvas-keys";

import { PanelHost } from "./PanelHost";
import type { PanelContext } from "./panel-module";
import { SIDE_PANEL_MOTION_MS, type WorkbenchPanelState } from "./panel-state";

const listTree = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  libraryFoldersApi: { listTree },
  saveUploadedArtifactToLibrary: vi.fn(),
}));
vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  listRuns: vi.fn(async () => ({ runs: [] })),
}));
vi.mock("@/lib/api/uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/uploads")>()),
  uploadFile: vi.fn(),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

function state(
  overrides: Partial<WorkbenchPanelState> = {},
): WorkbenchPanelState {
  return {
    tier: "wide",
    presentation: "docked",
    docked: true,
    open: true,
    width: 276,
    view: "files",
    setOpen: vi.fn(),
    toggle: vi.fn(),
    setWidth: vi.fn(),
    setView: vi.fn(),
    toggleView: vi.fn(),
    openView: vi.fn(),
    ...overrides,
  };
}

const context: PanelContext = {
  workspaceId: "workspace-1",
  projectId: "project-1",
  graphId: null,
  nodeTitles: {},
  registry: null,
  canSave: false,
  refreshToken: 0,
};

async function renderPanel(
  panel: WorkbenchPanelState,
  panelContext: PanelContext = context,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (next: WorkbenchPanelState) =>
    React.act(async () => {
      root.render(<PanelHost panel={next} context={panelContext} />);
    });
  await render(panel);
  if (!panel.open) return render;
  await React.act(async () => vi.dynamicImportSettled());
  if (panel.view !== "files") return render;
  await React.act(async () => {
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("The Library is empty"),
    );
  });
  return render;
}

function docked(): HTMLElement | null {
  return document.querySelector<HTMLElement>("aside#grafy-side-panel");
}

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  listTree.mockReset();
});

beforeEach(() => {
  listTree.mockResolvedValue({ folders: [], items: [] });
});

describe("PanelHost", () => {
  it.each(['[role="separator"]', "header button"])(
    "keeps canvas shortcuts out of the dock's %s",
    async (selector) => {
      await renderPanel(state());
      const control = docked()!.querySelector<HTMLElement>(selector)!;

      const escaped = canvasKeysReachingWindow(control);

      expect(escaped).toEqual([]);
    },
  );

  it("parks an empty, inert column while closed", async () => {
    await renderPanel(state({ open: false }));

    expect(docked()?.hasAttribute("inert")).toBe(true);
    expect(docked()?.dataset.state).toBe("closed");
    expect(docked()?.childElementCount).toBe(0);
  });

  it("keeps its contents through the closing slide, then lets them go", async () => {
    const panel = state();
    const render = await renderPanel(panel);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await render({ ...panel, open: false });

      expect(docked()?.dataset.state).toBe("closed");
      expect(docked()?.hasAttribute("inert")).toBe(true);
      expect(docked()?.querySelector('[role="tree"]')).not.toBeNull();

      await React.act(async () => {
        vi.advanceTimersByTime(SIDE_PANEL_MOTION_MS);
      });
      expect(docked()?.querySelector('[role="tree"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("docks Data with the Library body and no view title", async () => {
    await renderPanel(state());

    expect(docked()?.getAttribute("aria-label")).toBe("Data");
    expect(docked()?.querySelector("h2")).toBeNull();
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();
    expect(
      document.querySelector('[role="tree"][aria-label="Workspace Library"]'),
    ).not.toBeNull();
  });

  it("hosts the Graphs panel without a Graphs title", async () => {
    await renderPanel(state({ view: "steps" }));

    expect(docked()?.getAttribute("aria-label")).toBe("Graphs");
    expect(docked()?.querySelector("h2")).toBeNull();
    // Without the Workbench's steps context it reads as the draft.
    expect(docked()?.textContent).toContain(
      "Outputs appear once a step has run.",
    );
  });

  it("tells the draft that runs come after the first save", async () => {
    await renderPanel(state({ view: "runs" }), { ...context, projectId: null });

    expect(docked()?.textContent).toContain(
      "Runs appear after the project is saved.",
    );
  });

  it("opens as a non-modal sheet on compact, a fit obstacle swiped by its header", async () => {
    await renderPanel(
      state({
        tier: "compact",
        presentation: "overlay",
        docked: false,
        view: "steps",
      }),
    );

    const sheet = document.getElementById("grafy-side-panel");
    expect(sheet?.getAttribute("data-side")).toBe("bottom");
    expect(sheet?.getAttribute("data-canvas-fit-clearance")).toBe("true");
    expect(sheet?.getAttribute("data-canvas-fit-snap")).toBe("0.5");
    expect(sheet?.getAttribute("data-panel-view")).toBe("steps");
    const title = sheet?.querySelector("h2");
    expect(title?.textContent).toBe("Graphs");
    expect(title?.className).toBe("titleHidden");
    expect(
      sheet?.querySelector(
        '[data-cell-canvas-chrome] button[aria-label="Hide panel"]',
      ),
    ).not.toBeNull();
    expect(sheet?.querySelector("[data-base-ui-swipe-ignore]")).not.toBeNull();
    expect(document.querySelector("aside#grafy-side-panel")).toBeNull();
  });

  it("hides the panel from its header", async () => {
    const panel = state();
    await renderPanel(panel);

    await React.act(async () => {
      docked()
        ?.querySelector<HTMLButtonElement>('button[aria-label="Hide panel"]')
        ?.click();
    });

    expect(panel.setOpen).toHaveBeenCalledWith(false);
  });

  it("resizes by keyboard from the separator", async () => {
    vi.stubGlobal("innerWidth", 1440);
    const panel = state();
    await renderPanel(panel);
    const separator =
      docked()?.querySelector<HTMLElement>('[role="separator"]');

    await React.act(async () => {
      separator?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(panel.setWidth).toHaveBeenLastCalledWith(292);

    await React.act(async () => {
      separator?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(panel.setWidth).toHaveBeenLastCalledWith(260);
  });

  it("keeps a Backspace pressed in the panel from reaching the canvas", async () => {
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    window.addEventListener("keydown", listener);
    try {
      await renderPanel(state());
      const filter = docked()?.querySelector<HTMLInputElement>(
        'input[type="search"]',
      );
      filter?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
      );
      expect(seen).toEqual([]);
    } finally {
      window.removeEventListener("keydown", listener);
    }
  });

  it("overlays the canvas edge without a scrim when it cannot dock, and Escape closes it", async () => {
    const panel = state({ docked: false, presentation: "overlay" });
    await renderPanel(panel);

    expect(docked()).toBeNull();
    const popup = document.querySelector<HTMLElement>("#grafy-side-panel");
    expect(popup).not.toBeNull();
    expect(document.body.textContent).toContain("The Library is empty");

    await React.act(async () => {
      popup
        ?.querySelector("button")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
    });
    expect(panel.setOpen).toHaveBeenCalledWith(false);
  });
});

it("tracks the viewport limit for the dock's keyboard and accessible range", async () => {
  vi.stubGlobal("innerWidth", 900);
  const panel = state();
  await renderPanel(panel);
  const handle = docked()!.querySelector<HTMLElement>('[role="separator"]')!;

  React.act(() => {
    for (const key of ["Home", "End"])
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });

  expect(handle.getAttribute("aria-controls")).toBe(docked()?.id);
  expect(handle.getAttribute("aria-valuetext")).toBe("276 pixels");
  expect(handle.getAttribute("aria-valuemin")).toBe("240");
  expect(handle.getAttribute("aria-valuemax")).toBe("356");
  expect(vi.mocked(panel.setWidth).mock.calls).toEqual([[240], [356], [320]]);
});

it("returns to the activity item on Enter", async () => {
  const panel = state();
  const item = document.createElement("button");
  item.dataset.activityItem = panel.view;
  document.body.append(item);
  await renderPanel(panel);
  const handle = docked()!.querySelector<HTMLElement>('[role="separator"]')!;
  handle.focus();

  React.act(() => {
    handle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });

  expect(panel.setOpen).toHaveBeenCalledWith(false);
  expect(document.activeElement).toBe(item);
});

it("expands and reduces the compact sheet without a swipe", async () => {
  await renderPanel(
    state({
      tier: "compact",
      presentation: "overlay",
      docked: false,
      view: "steps",
    }),
  );
  const sheet = document.getElementById("grafy-side-panel")!;
  const toggle = sheet.querySelector<HTMLButtonElement>(
    '[aria-label="Expand panel"]',
  )!;

  React.act(() => toggle.click());

  expect(sheet.dataset.canvasFitSnap).toBe("1");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("Reduce panel");

  React.act(() => {
    toggle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });

  expect(sheet.dataset.canvasFitSnap).toBe("0.5");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});
