// @vitest-environment jsdom

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Eraser, Pentagon, Square } from "lucide-react";
import { describe, expect, it } from "vitest";

import type { PaneChromeSlots } from "./chrome-types";
import { samePaneChromeSlots, usePaneChrome } from "./pane-chrome-context";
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
  subHeader: <span>Eraser armed</span>,
  toolRail: [
    {
      id: "shapes",
      items: [
        {
          id: "rect",
          label: "Rectangle",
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
    expect(html).toContain('data-pane-slot="sub-header"');
    expect(html).toContain("Eraser armed");

    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('title="Polygon (P)"');
    expect(html).toContain('aria-keyshortcuts="P"');
    expect(buttonTag(html, "Polygon")).toContain('aria-pressed="true"');
    expect(buttonTag(html, "Rectangle")).toContain('aria-pressed="false"');
    // Two groups, one hairline between them.
    expect(html.match(/role="separator"/g)).toHaveLength(1);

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
