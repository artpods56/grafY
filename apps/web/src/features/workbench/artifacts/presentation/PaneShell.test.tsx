// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Eraser, Pentagon, Square } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PaneChromeSlots } from "./chrome-types";
import {
  samePaneChromeSlots,
  usePaneChrome,
  usePaneSubHeaderPlacement,
} from "./pane-chrome-context";
import { PaneShell } from "./PaneShell";

const noop = () => {};

/** The opening tag of the button with this accessible name, attributes in any order. */
function buttonTag(html: string, label: string): string {
  return (
    html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? ""
  );
}

const fullSlots: PaneChromeSlots = {
  headerTools: <button type="button">Layers</button>,
  editorActions: { kind: "start", label: "Edit regions", onEdit: noop },
  subHeader: <span>Eraser armed</span>,
  toolRail: [
    {
      id: "shapes",
      items: [
        {
          id: "rect",
          label: "Rectangle",
          active: false,
          shortcut: "R",
          icon: Square,
          onSelect: noop,
        },
        {
          id: "polygon",
          label: "Polygon",
          shortcut: "P",
          icon: Pentagon,
          active: true,
          onSelect: noop,
        },
      ],
    },
    {
      id: "edit",
      items: [
        {
          id: "erase",
          label: "Eraser",
          icon: Eraser,
          tone: "danger",
          onSelect: noop,
        },
      ],
    },
  ],
  inspector: {
    title: "Region #12",
    onClose: noop,
    body: <p>Warszawa</p>,
  },
  viewportBar: {
    statusText: "x 1204, y 388",
    pagination: {
      label: "3 / 12",
      canPrev: true,
      canNext: false,
      onPrev: noop,
      onNext: noop,
    },
    zoom: {
      percent: 125.4,
      canZoomIn: true,
      canZoomOut: true,
      onZoomIn: noop,
      onZoomOut: noop,
      onFit: noop,
    },
  },
};

function render(props: Partial<React.ComponentProps<typeof PaneShell>> = {}) {
  return renderToStaticMarkup(
    <PaneShell
      ariaLabel="Scan pane"
      headerLeading={<strong>sheet-27.tiff</strong>}
      {...props}
    >
      {props.children ?? <div>scan body</div>}
    </PaneShell>,
  );
}

describe("PaneShell", () => {
  it("draws the header parts and the body inside a labelled region", () => {
    const html = render({
      headerMeta: "v3",
      headerActions: <button type="button">Close pane</button>,
      paneId: "left",
      active: true,
    });
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Scan pane"');
    expect(html).toContain('data-pane-id="left"');
    expect(html).toContain('data-pane-active="true"');
    expect(html).toContain("sheet-27.tiff");
    expect(html).toContain("v3");
    expect(html).toContain("Close pane");
    expect(html).toContain("scan body");
  });

  it("draws every slot with its role when all are published", () => {
    const html = render({
      headerActions: <button type="button">Close pane</button>,
      initialSlots: fullSlots,
    });
    expect(html).toContain('data-pane-slot="header-tools"');
    expect(html).toContain("Layers");
    expect(html).toContain('data-pane-slot="editor-actions"');
    expect(html).toContain("Edit regions");
    expect(html).toContain('data-pane-slot="sub-header"');
    expect(html).toContain("Eraser armed");

    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-orientation="horizontal"');
    expect(html).toContain('title="Polygon (P)"');
    expect(html).toContain('aria-keyshortcuts="P"');
    expect(buttonTag(html, "Polygon")).toContain('aria-pressed="true"');
    expect(buttonTag(html, "Rectangle")).toContain('aria-pressed="false"');
    // One divider after the title and another between the two tool groups.
    expect(
      html.match(/role="separator" aria-orientation="vertical"/g),
    ).toHaveLength(2);

    expect(html).toContain('role="complementary"');
    expect(html).toContain('aria-label="Region #12"');
    expect(html).toContain("Warszawa");

    expect(html).toContain('data-pane-slot="viewport-bar"');
    expect(html).toContain("3 / 12");
    expect(html).toContain("125%");
    expect(html).toContain("x 1204, y 388");
    expect(buttonTag(html, "Next page")).toContain("disabled");
    expect(buttonTag(html, "Previous page")).not.toContain("disabled");
  });

  it("draws no wrapper for a slot that is absent", () => {
    const html = render();
    expect(html).not.toContain('data-pane-slot="header-tools"');
    expect(html).not.toContain('data-pane-slot="editor-actions"');
    expect(html).not.toContain('data-pane-slot="sub-header"');
    expect(html).not.toContain('data-pane-slot="tool-rail"');
    expect(html).not.toContain('data-pane-slot="inspector"');
    expect(html).not.toContain('data-pane-slot="viewport-bar"');
    expect(html).not.toContain('role="toolbar"');
    expect(html).not.toContain('role="complementary"');
    expect(html).not.toContain("data-pane-active");
    expect(html).toContain('data-pane-slot="body"');
  });

  it("draws no tool rail for an empty group list", () => {
    const html = render({ initialSlots: { toolRail: [] } });
    expect(html).not.toContain('role="toolbar"');
  });

  it("shows a zoom label in place of the percentage when one is given", () => {
    const html = render({
      initialSlots: {
        viewportBar: {
          zoom: {
            ...fullSlots.viewportBar!.zoom!,
            percent: null,
            label: "z 12",
          },
        },
      },
    });
    expect(html).toContain("z 12");
    expect(html).not.toContain("%<");
  });
});

describe("usePaneChrome", () => {
  function Probe() {
    const hosted = usePaneChrome(null);
    return <span>{hosted ? "hosted" : "standalone"}</span>;
  }

  it("says whether a pane hosts the presentation", () => {
    expect(renderToStaticMarkup(<Probe />)).toContain("standalone");
    expect(render({ children: <Probe /> })).toContain("hosted");
  });
});

describe("samePaneChromeSlots", () => {
  it("compares the slots by identity one level down", () => {
    const rail = fullSlots.toolRail!;
    expect(samePaneChromeSlots({}, {})).toBe(true);
    expect(samePaneChromeSlots(fullSlots, { ...fullSlots })).toBe(true);
    expect(
      samePaneChromeSlots({ toolRail: rail }, { toolRail: [...rail] }),
    ).toBe(false);
    expect(samePaneChromeSlots({ subHeader: "a" }, { subHeader: "b" })).toBe(
      false,
    );
    expect(samePaneChromeSlots({ inspector: null }, {})).toBe(true);
    expect(
      samePaneChromeSlots(
        { inspector: fullSlots.inspector },
        { inspector: null },
      ),
    ).toBe(false);
  });
});

describe("PaneShell header layout", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

  let paneWidth = 0;
  let resize: (() => void) | null = null;
  const roots: Root[] = [];

  class FakeResizeObserver {
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      resize = () =>
        this.callback(
          [
            {
              target,
              contentRect: { width: paneWidth } as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
    }
    disconnect() {
      resize = null;
    }
    unobserve() {}
  }

  afterEach(() => {
    for (const root of roots.splice(0)) React.act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resize = null;
  });

  function Strip() {
    return <span data-strip={usePaneSubHeaderPlacement()}>Review bar</span>;
  }

  function Publisher({ slots }: { slots: PaneChromeSlots }) {
    usePaneChrome(slots);
    return <p>Rows</p>;
  }

  function mountPane(width: number, body: React.ReactNode) {
    paneWidth = width;
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ width: paneWidth }) as DOMRect,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() => {
      root.render(
        <PaneShell ariaLabel="Review" headerLeading={<span>Review seats</span>}>
          {body}
        </PaneShell>,
      );
    });
    return container;
  }

  const foldable: PaneChromeSlots = {
    subHeader: <Strip />,
    subHeaderFoldWidth: 1200,
  };

  it("places the horizontal toolbar right after the title and its divider", () => {
    const pane = mountPane(
      900,
      <Publisher slots={{ toolRail: fullSlots.toolRail }} />,
    );

    const tools = pane.querySelector('header [role="toolbar"]');
    const divider = tools?.previousElementSibling;

    expect(tools?.getAttribute("aria-orientation")).toBe("horizontal");
    expect(divider?.getAttribute("role")).toBe("separator");
    expect(divider?.getAttribute("aria-orientation")).toBe("vertical");
    expect(divider?.previousElementSibling?.textContent).toBe("Review seats");
    expect(pane.querySelector('[data-pane-slot="sub-header"]')).toBeNull();
  });

  it("keeps the same tools operable in the header of a narrow split", async () => {
    const onSelect = vi.fn();
    const toolRail = [
      {
        id: "draw",
        items: [{ id: "polygon", label: "Polygon", icon: Pentagon, onSelect }],
      },
    ];
    const pane = mountPane(255, <Publisher slots={{ toolRail }} />);
    const resizePane = resize;
    const trigger = pane.querySelector<HTMLButtonElement>(
      'header button[aria-label="Editing tools"]',
    );

    await React.act(async () => trigger?.click());
    const item = document.querySelector<HTMLElement>('[role="menuitem"]');
    await React.act(async () => item?.click());

    expect(item?.textContent).toBe("Polygon");
    expect(onSelect).toHaveBeenCalledOnce();

    paneWidth = 900;
    React.act(() => resizePane?.());

    expect(
      pane.querySelector('header [role="toolbar"] [aria-label="Polygon"]'),
    ).not.toBeNull();
    expect(pane.querySelector('button[aria-label="Editing tools"]')).toBeNull();
  });

  it("lets Escape cancel an area edit from the closed tools menu", () => {
    const onEscape = vi.fn();
    const toolRail = [
      {
        id: "area",
        onEscape,
        items: [{ id: "draw", label: "Draw", icon: Square, onSelect: noop }],
      },
    ];
    const pane = mountPane(300, <Publisher slots={{ toolRail }} />);
    const trigger = pane.querySelector('button[aria-label="Editing tools"]');

    React.act(() => {
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(onEscape).toHaveBeenCalledOnce();
  });

  it("keeps the editor action after live tools even when the editor mounts first", () => {
    const edit = vi.fn();
    const container = mountPane(
      900,
      <>
        <Publisher
          slots={{
            editorActions: {
              kind: "start",
              label: "Edit regions",
              onEdit: edit,
            },
          }}
        />
        <Publisher slots={{ headerTools: <button>Detect text</button> }} />
      </>,
    );

    const buttons =
      container.querySelectorAll<HTMLButtonElement>("header button");
    React.act(() => buttons[1]?.click());

    expect([...buttons].map((button) => button.textContent)).toEqual([
      "Detect text",
      "Edit regions",
    ]);
    expect(edit).toHaveBeenCalledOnce();
  });

  it("draws the strip in the header once the pane is wide enough", () => {
    const container = mountPane(1400, <Publisher slots={foldable} />);
    const fold = container.querySelector(
      "header [data-pane-slot='header-fold']",
    );
    expect(
      fold?.querySelector("[data-strip]")?.getAttribute("data-strip"),
    ).toBe("header");
    expect(container.querySelector("[data-pane-slot='sub-header']")).toBeNull();
  });

  it("tells a strip outside any pane that it stands alone", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() => root.render(<Strip />));
    expect(
      container.querySelector("[data-strip]")?.getAttribute("data-strip"),
    ).toBe("standalone");
  });

  it("keeps the strip on its own row in a narrow pane", () => {
    const container = mountPane(900, <Publisher slots={foldable} />);
    expect(
      container.querySelector("[data-pane-slot='header-fold']"),
    ).toBeNull();
    expect(
      container
        .querySelector("[data-pane-slot='sub-header'] [data-strip]")
        ?.getAttribute("data-strip"),
    ).toBe("row");
  });

  it("moves the strip as the pane is resized, leaving the body mounted", () => {
    const container = mountPane(900, <Publisher slots={foldable} />);
    const body = container.querySelector("[data-pane-slot='body'] p");
    paneWidth = 1300;
    React.act(() => resize?.());
    expect(
      container.querySelector("[data-pane-slot='header-fold'] [data-strip]"),
    ).not.toBeNull();
    paneWidth = 1000;
    React.act(() => resize?.());
    expect(
      container.querySelector("[data-pane-slot='sub-header'] [data-strip]"),
    ).not.toBeNull();
    expect(container.querySelector("[data-pane-slot='body'] p")).toBe(body);
  });

  it("never folds a strip that names no fold width", () => {
    const container = mountPane(
      2000,
      <Publisher slots={{ subHeader: <Strip /> }} />,
    );
    expect(
      container.querySelector("[data-pane-slot='header-fold']"),
    ).toBeNull();
    expect(
      container.querySelector("[data-pane-slot='sub-header']"),
    ).not.toBeNull();
  });

  it("folds merged strips only when every one of them allows it", () => {
    const container = mountPane(
      2000,
      <>
        <Publisher slots={foldable} />
        <Publisher slots={{ subHeader: <span>Notice</span> }} />
      </>,
    );
    expect(
      container.querySelector("[data-pane-slot='header-fold']"),
    ).toBeNull();
    expect(
      container.querySelector("[data-pane-slot='sub-header']")?.textContent,
    ).toBe("Review barNotice");
  });
});

describe("PaneShell menu", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function Publisher({ slots }: { slots: PaneChromeSlots }) {
    usePaneChrome(slots);
    return <p>Rows</p>;
  }

  it("draws a checked setting as a checkbox item that flips on select", async () => {
    const onSelect = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(
        <PaneShell
          ariaLabel="Review"
          headerLeading={<span>Review seats</span>}
          onClose={noop}
        >
          <Publisher
            slots={{
              menuItems: [
                {
                  id: "advance",
                  label: "Advance to next row after decision",
                  checked: true,
                  onSelect,
                },
                { id: "add-step", label: "Add a step", onSelect: noop },
              ],
            }}
          />
        </PaneShell>,
      );
    });
    const trigger =
      container.querySelector<HTMLButtonElement>("[data-pane-menu]");
    await React.act(async () => trigger?.click());

    const setting = document.querySelector("[data-pane-menu-item='advance']");
    expect(setting?.getAttribute("role")).toBe("menuitemcheckbox");
    expect(setting?.getAttribute("aria-checked")).toBe("true");
    const action = document.querySelector("[data-pane-menu-item='add-step']");
    expect(action?.getAttribute("role")).toBe("menuitem");

    await React.act(async () => (setting as HTMLElement).click());
    expect(onSelect).toHaveBeenCalledTimes(1);
    await React.act(async () => root.unmount());
  });
});
