// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SIDE_PANEL_MAX_WIDTH,
  clampSidePanelWidth,
  useWorkbenchPanel,
  type WorkbenchPanelState,
} from "./panel-state";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];
let store = new Map<string, string>();
let viewportWidth = 1_600;

/** Mounts the hook and hands back a reader, so assertions see the live state. */
async function mountPanel(): Promise<() => WorkbenchPanelState> {
  let latest!: WorkbenchPanelState;
  function Probe(): React.ReactElement {
    latest = useWorkbenchPanel();
    return React.createElement("span");
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await React.act(async () => {
    root.render(React.createElement(Probe));
  });
  return () => latest;
}

beforeEach(() => {
  store = new Map();
  viewportWidth = 1_600;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  });
  vi.stubGlobal("innerWidth", viewportWidth);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(
      (query: string): MediaQueryList =>
        ({
          get matches() {
            const minWidth = /min-width:\s*(\d+)px/.exec(query)?.[1];
            const maxWidth = /max-width:\s*(\d+)px/.exec(query)?.[1];
            if (minWidth) return viewportWidth >= Number(minWidth);
            if (maxWidth) return viewportWidth <= Number(maxWidth);
            return false;
          },
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) satisfies MediaQueryList,
    ),
  );
});

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-side-panel");
  document.documentElement.style.removeProperty(
    "--grafy-side-panel-expanded-width",
  );
  vi.unstubAllGlobals();
});

describe("clampSidePanelWidth", () => {
  it("keeps the panel between a usable minimum and maximum", () => {
    expect(clampSidePanelWidth(100)).toBe(240);
    expect(clampSidePanelWidth(4_000)).toBe(SIDE_PANEL_MAX_WIDTH);
    expect(clampSidePanelWidth(Number.NaN)).toBe(360);
  });
});

describe("useWorkbenchPanel", () => {
  it("starts closed, also on a first visit to a wide screen", async () => {
    const current = await mountPanel();

    expect(current().docked).toBe(true);
    expect(current().open).toBe(false);
    expect(current().view).toBe("files");
    expect(document.documentElement.dataset.sidePanel).toBe("closed");
  });

  it("keeps a stored open choice and mirrors it onto the document", async () => {
    store.set("grafy-side-panel-open", "1");
    const current = await mountPanel();

    expect(current().open).toBe(true);
    expect(current().width).toBe(360);
    expect(document.documentElement.dataset.sidePanel).toBe("open");
  });

  it("reads an old stored view as Files", async () => {
    store.set("grafy-side-panel-view", "generated");
    const current = await mountPanel();

    expect(current().view).toBe("files");
  });

  it("toggles a view: a second press of the same view closes it", async () => {
    const current = await mountPanel();

    await React.act(async () => current().toggleView("steps"));
    expect(current().open).toBe(true);
    expect(current().view).toBe("steps");

    await React.act(async () => current().toggleView("runs"));
    expect(current().open).toBe(true);
    expect(current().view).toBe("runs");

    await React.act(async () => current().toggleView("runs"));
    expect(current().open).toBe(false);
  });

  it("persists the panel width", async () => {
    const current = await mountPanel();

    await React.act(async () => {
      current().setWidth(333.6);
    });

    expect(store.get("grafy-side-panel-width")).toBe("334");
    expect(current().width).toBe(334);
  });

  it("defaults to 320 below 1280 and narrows to keep the canvas 480", async () => {
    viewportWidth = 900;
    vi.stubGlobal("innerWidth", 900);
    store.set("grafy-side-panel-width", "420");
    const current = await mountPanel();

    expect(current().docked).toBe(true);
    expect(current().width).toBe(356);
  });

  it("overlays a medium canvas and never persists the overlay", async () => {
    viewportWidth = 768;
    vi.stubGlobal("innerWidth", 768);
    const current = await mountPanel();

    expect(current().docked).toBe(false);
    expect(current().presentation).toBe("overlay");
    expect(current().open).toBe(false);

    await React.act(async () => {
      current().setOpen(true);
    });
    expect(current().open).toBe(true);
    expect(store.has("grafy-side-panel-open")).toBe(false);
    expect(document.documentElement.dataset.sidePanel).toBe("closed");
    await React.act(async () => current().setOpen(false));
  });
});
