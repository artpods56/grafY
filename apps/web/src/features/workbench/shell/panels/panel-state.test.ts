// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PANEL_OVERLAY_WIDTH } from "../layout/frame-layout";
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

interface TrackedPanel {
  /** Reads the hook's latest state. */
  current: () => WorkbenchPanelState;
  /** How many times the probe has rendered. */
  renderCount: () => number;
}

/** Mounts the hook and hands back a reader plus a render counter. */
async function mountPanelTracked(): Promise<TrackedPanel> {
  let latest!: WorkbenchPanelState;
  let renders = 0;
  function Probe(): React.ReactElement {
    renders += 1;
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
  return { current: () => latest, renderCount: () => renders };
}

/** Mounts the hook and hands back a reader, so assertions see the live state. */
async function mountPanel(): Promise<() => WorkbenchPanelState> {
  const { current } = await mountPanelTracked();
  return current;
}

/** Moves the jsdom viewport and fires the event a real window resize fires. */
const mediaListeners = new Map<
  string,
  Set<(event: MediaQueryListEvent) => void>
>();

async function resizeTo(width: number): Promise<void> {
  const previousMatches = new Map<string, boolean>();
  for (const query of mediaListeners.keys()) {
    previousMatches.set(query, matchesQuery(query, viewportWidth));
  }
  viewportWidth = width;
  vi.stubGlobal("innerWidth", width);
  await React.act(async () => {
    for (const [query, listeners] of mediaListeners) {
      const next = matchesQuery(query, viewportWidth);
      if (next !== previousMatches.get(query)) {
        const event = { matches: next, media: query } as MediaQueryListEvent;
        for (const listener of [...listeners]) listener(event);
      }
    }
    window.dispatchEvent(new Event("resize"));
  });
}

function matchesQuery(query: string, width: number): boolean {
  const minWidth = /min-width:\s*(\d+)px/.exec(query)?.[1];
  const maxWidth = /max-width:\s*(\d+)px/.exec(query)?.[1];
  if (minWidth) return width >= Number(minWidth);
  if (maxWidth) return width <= Number(maxWidth);
  return false;
}

beforeEach(() => {
  store = new Map();
  mediaListeners.clear();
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
            return matchesQuery(query, viewportWidth);
          },
          media: query,
          onchange: null,
          addEventListener: vi.fn((_type: string, listener: EventListener) => {
            const set = mediaListeners.get(query) ?? new Set();
            set.add(listener as (event: MediaQueryListEvent) => void);
            mediaListeners.set(query, set);
          }),
          removeEventListener: vi.fn(
            (_type: string, listener: EventListener) => {
              mediaListeners
                .get(query)
                ?.delete(listener as (event: MediaQueryListEvent) => void);
            },
          ),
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

  it("does not rerender when a docked resize keeps the derived width identical", async () => {
    const { current, renderCount } = await mountPanelTracked();
    expect(current().docked).toBe(true);
    expect(current().width).toBe(360);
    expect(renderCount()).toBe(1);

    // Default 360 stays 360 across the whole roomy range.
    await resizeTo(1_700);
    await resizeTo(1_900);
    expect(current().width).toBe(360);
    expect(renderCount()).toBe(1);

    // A stored width behaves the same while no clamp boundary is crossed.
    await React.act(async () => {
      current().setWidth(320);
    });
    expect(current().width).toBe(320);
    const afterSetWidth = renderCount();
    await resizeTo(1_600);
    await resizeTo(2_000);
    expect(current().width).toBe(320);
    expect(renderCount()).toBe(afterSetWidth);
  });

  it("rerenders with the new width when a docked resize crosses the roomy tier", async () => {
    viewportWidth = 1_200;
    vi.stubGlobal("innerWidth", 1_200);
    const { current, renderCount } = await mountPanelTracked();
    expect(current().docked).toBe(true);
    expect(current().width).toBe(320);
    expect(renderCount()).toBe(1);

    await resizeTo(1_300);

    expect(current().width).toBe(360);
    expect(renderCount()).toBe(2);
  });

  it("rerenders with the new clamped width when a docked resize crosses the canvas floor", async () => {
    viewportWidth = 900;
    vi.stubGlobal("innerWidth", 900);
    store.set("grafy-side-panel-width", "420");
    const { current, renderCount } = await mountPanelTracked();
    expect(current().docked).toBe(true);
    expect(current().width).toBe(356); // 900 - 64 activity bar - 480 canvas
    expect(renderCount()).toBe(1);

    await resizeTo(1_000);

    expect(current().width).toBe(420);
    expect(renderCount()).toBe(2);
  });

  it("attaches no resize listener and ignores resizes while the panel overlays", async () => {
    viewportWidth = 768;
    vi.stubGlobal("innerWidth", 768);
    const addEventListener = vi.spyOn(window, "addEventListener");
    try {
      const { current, renderCount } = await mountPanelTracked();
      expect(current().docked).toBe(false);
      expect(current().width).toBe(PANEL_OVERLAY_WIDTH);
      expect(renderCount()).toBe(1);
      expect(addEventListener.mock.calls.map(([type]) => type)).not.toContain(
        "resize",
      );

      // Resizes inside the medium tier change nothing the panel reads.
      await resizeTo(800);
      await resizeTo(860);

      expect(current().docked).toBe(false);
      expect(current().width).toBe(PANEL_OVERLAY_WIDTH);
      expect(renderCount()).toBe(1);
    } finally {
      addEventListener.mockRestore();
    }
  });

  it("applies setWidth immediately while docked", async () => {
    const { current, renderCount } = await mountPanelTracked();
    expect(current().width).toBe(360);
    const before = renderCount();

    await React.act(async () => {
      current().setWidth(300);
    });

    expect(store.get("grafy-side-panel-width")).toBe("300");
    expect(current().width).toBe(300);
    expect(renderCount()).toBe(before + 1);
  });

  it("switches cleanly across docked <-> undocked media-query transitions and preserves stored width", async () => {
    store.set("grafy-side-panel-width", "310");
    const { current, renderCount } = await mountPanelTracked();
    expect(current().docked).toBe(true);
    expect(current().width).toBe(310);

    // Cross into overlay (< 900px wide breakpoint): switches to PANEL_OVERLAY_WIDTH
    await resizeTo(820);
    expect(current().docked).toBe(false);
    expect(current().width).toBe(PANEL_OVERLAY_WIDTH);
    const rendersAtOverlay = renderCount();

    // Further resizes inside overlay cause 0 rerenders
    await resizeTo(780);
    expect(renderCount()).toBe(rendersAtOverlay);

    // Cross back to docked (>= 900px): restores stored 310 width
    await resizeTo(1_400);
    expect(current().docked).toBe(true);
    expect(current().width).toBe(310);
  });
});
