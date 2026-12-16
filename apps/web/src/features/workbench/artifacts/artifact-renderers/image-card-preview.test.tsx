// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { components } from "@/lib/api/generated/grafy";

import { ViewSessionPaneProvider } from "../presentation/view-session-context";
import { ImageCardPreview } from "./image-card-preview";

vi.mock("@/components/ui/button", () => ({
  IconButton: ({
    label,
    children,
    ...props
  }: React.ComponentProps<"button"> & {
    label: string;
    size?: string;
    variant?: string;
    xstyle?: unknown;
  }) => {
    const rest = { ...props };
    delete rest.size;
    delete rest.variant;
    delete rest.xstyle;
    return (
      <button type="button" aria-label={label} {...rest}>
        {children}
      </button>
    );
  },
  Button: ({
    children,
    ...props
  }: React.ComponentProps<"button"> & {
    size?: string;
    variant?: string;
    xstyle?: unknown;
  }) => {
    const rest = { ...props };
    delete rest.size;
    delete rest.variant;
    delete rest.xstyle;
    return (
      <button type="button" {...rest}>
        {children}
      </button>
    );
  },
}));

const mountedRoots: Array<{ root: Root; host: HTMLElement }> = [];

function mount(element: React.ReactElement): HTMLElement {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(element);
  });
  mountedRoots.push({ root, host });
  return host;
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.host.remove();
  }
});

function stubViewportGeometry(
  viewport: HTMLElement,
  {
    clientWidth,
    clientHeight,
    cssScale = 1,
  }: { clientWidth: number; clientHeight: number; cssScale?: number },
) {
  Object.defineProperty(viewport, "clientWidth", {
    value: clientWidth,
    configurable: true,
  });
  Object.defineProperty(viewport, "clientHeight", {
    value: clientHeight,
    configurable: true,
  });
  viewport.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: clientWidth * cssScale,
      height: clientHeight * cssScale,
      right: clientWidth * cssScale,
      bottom: clientHeight * cssScale,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe("ImageCardPreview", () => {
  it("renders a static image on the canvas without zoom controls", () => {
    const host = mount(
      <ImageCardPreview imageUrl="/artifact/1.jpg" alt="Sample scan" />,
    );
    expect(host.querySelector("img")?.getAttribute("src")).toBe(
      "/artifact/1.jpg",
    );
    expect(host.querySelector("[data-image-viewport]")).toBeNull();
    expect(host.querySelector("[data-image-viewport-controls]")).toBeNull();
  });

  it("supports zooming in, zooming out below 100%, panning, and resetting when focused", () => {
    const host = mount(
      <ImageCardPreview imageUrl="/artifact/1.jpg" alt="Sample scan" focused />,
    );
    const viewport = host.querySelector<HTMLElement>("[data-image-viewport]");
    const img = host.querySelector<HTMLImageElement>("img");
    if (!viewport || !img) throw new Error("Missing focused image viewport");

    // A pane that has scaled the card 1.5x.
    stubViewportGeometry(viewport, {
      clientWidth: 800,
      clientHeight: 500,
      cssScale: 1.5,
    });

    const zoomOut = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom out"]',
    );
    const zoomIn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    );
    const fitButton = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Fit image"]',
    );
    const zoomLabel = host.querySelector<HTMLButtonElement>(
      "[data-image-zoom-label]",
    );
    if (!zoomOut || !zoomIn || !fitButton || !zoomLabel) {
      throw new Error("Missing image viewport controls");
    }

    expect(zoomLabel.textContent).toBe("100%");
    expect(fitButton.disabled).toBe(true);
    expect(img.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

    // Zoom out below 100%.
    act(() => {
      zoomOut.click();
    });
    expect(zoomLabel.textContent).toBe("75%");
    expect(fitButton.disabled).toBe(false);

    // Zoom back in past 100%.
    act(() => {
      zoomIn.click();
      zoomIn.click();
    });
    expect(zoomLabel.textContent).toBe("125%");

    // Drag by 150 screen px under 1.5x ancestor scale -> 100 local px pan.
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 200,
          clientY: 200,
        }),
      );
      viewport.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: 350,
          clientY: 125,
        }),
      );
      viewport.dispatchEvent(
        new MouseEvent("pointerup", {
          bubbles: true,
          clientX: 350,
          clientY: 125,
        }),
      );
    });
    expect(img.style.transform).toBe(
      "translate3d(100px, -50px, 0) scale(1.25)",
    );

    // Fit resets both zoom and pan.
    act(() => {
      fitButton.click();
    });
    expect(zoomLabel.textContent).toBe("100%");
    expect(img.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
    expect(fitButton.disabled).toBe(true);
  });

  it("zooms on wheel and toggles zoom on double-click when focused", () => {
    const host = mount(
      <ImageCardPreview imageUrl="/artifact/1.jpg" alt="Sample scan" focused />,
    );
    const viewport = host.querySelector<HTMLElement>("[data-image-viewport]");
    const zoomLabel = host.querySelector<HTMLButtonElement>(
      "[data-image-zoom-label]",
    );
    if (!viewport || !zoomLabel) throw new Error("Missing viewport");

    stubViewportGeometry(viewport, { clientWidth: 800, clientHeight: 500 });

    const wheelEvent = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 120,
      clientX: 400,
      clientY: 250,
    });
    act(() => {
      viewport.dispatchEvent(wheelEvent);
    });
    expect(wheelEvent.defaultPrevented).toBe(true);
    expect(Number(viewport.dataset.imageZoom)).toBeLessThan(1);

    // Double-click resets when not at default, then zooms to 200% on the next double-click.
    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          clientX: 400,
          clientY: 250,
        }),
      );
    });
    expect(zoomLabel.textContent).toBe("100%");

    act(() => {
      viewport.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          clientX: 400,
          clientY: 250,
        }),
      );
    });
    expect(zoomLabel.textContent).toBe("200%");
  });

  it("supports keyboard arrow panning, zoom shortcuts, and 0 reset when focused", () => {
    const host = mount(
      <ImageCardPreview imageUrl="/artifact/1.jpg" alt="Sample scan" focused />,
    );
    const viewport = host.querySelector<HTMLElement>("[data-image-viewport]");
    const img = host.querySelector<HTMLImageElement>("img");
    const zoomLabel = host.querySelector<HTMLButtonElement>(
      "[data-image-zoom-label]",
    );
    if (!viewport || !img || !zoomLabel) throw new Error("Missing viewport");

    stubViewportGeometry(viewport, { clientWidth: 800, clientHeight: 500 });
    expect(viewport.tabIndex).toBe(0);

    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", { key: "+", bubbles: true }),
      );
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          shiftKey: true,
          bubbles: true,
        }),
      );
    });
    expect(zoomLabel.textContent).toBe("125%");
    expect(img.style.transform).toBe(
      "translate3d(-48px, -120px, 0) scale(1.25)",
    );

    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", { key: "0", bubbles: true }),
      );
    });
    expect(zoomLabel.textContent).toBe("100%");
    expect(img.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  });

  it("steps through pages in focused view and resets zoom on page change", () => {
    const host = mount(
      <ImageCardPreview
        imageUrl="/pdf/pages/0"
        alt="Sample document"
        focused
        unit="page"
        pages={[
          { imageUrl: "/pdf/pages/0", label: "Page 1" },
          { imageUrl: "/pdf/pages/1", label: "Page 2" },
          { imageUrl: "/pdf/pages/2", label: "Page 3" },
        ]}
      />,
    );
    const prev = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Previous page"]',
    );
    const next = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Next page"]',
    );
    const zoomIn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    );
    const pageLabel = host.querySelector("[data-image-page-label]");
    const zoomLabel = host.querySelector("[data-image-zoom-label]");
    if (!prev || !next || !zoomIn || !pageLabel || !zoomLabel) {
      throw new Error("Missing focused page controls");
    }

    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(pageLabel.textContent).toBe("1 / 3");
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/pdf/pages/0");

    act(() => {
      zoomIn.click();
    });
    expect(zoomLabel.textContent).toBe("125%");

    act(() => {
      next.click();
    });
    expect(pageLabel.textContent).toBe("2 / 3");
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/pdf/pages/1");
    expect(zoomLabel.textContent).toBe("100%");
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);

    act(() => {
      next.click();
    });
    expect(pageLabel.textContent).toBe("3 / 3");
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/pdf/pages/2");
    expect(next.disabled).toBe(true);
  });

  describe("View Session follow", () => {
    function sessionPane(
      revision: number,
      viewport: components["schemas"]["ViewSessionImageViewport"],
    ) {
      return {
        session_id: "session-1",
        revision,
        pane_id: "pane-1",
        selection: null,
        filters: [],
        candidates: null,
        viewport,
      };
    }

    function imageViewport(
      overrides: Partial<
        components["schemas"]["ViewSessionImageViewport"]
      > = {},
    ): components["schemas"]["ViewSessionImageViewport"] {
      return {
        kind: "image",
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        page: 0,
        ...overrides,
      };
    }

    function loadScan(host: HTMLElement) {
      const img = host.querySelector("img");
      if (!img) throw new Error("Missing scan");
      Object.defineProperties(img, {
        naturalWidth: { value: 800 },
        naturalHeight: { value: 500 },
      });
      act(() => {
        img.dispatchEvent(new Event("load"));
      });
    }

    function mountFollow(
      initialPane: React.ComponentProps<
        typeof ViewSessionPaneProvider
      >["value"],
    ) {
      (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = true;
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      mountedRoots.push({ root, host });
      const render = (
        pane: React.ComponentProps<typeof ViewSessionPaneProvider>["value"],
        pages?: readonly { imageUrl: string; label: string }[],
      ) => {
        act(() => {
          root.render(
            <ViewSessionPaneProvider value={pane}>
              <ImageCardPreview
                imageUrl="/artifact/1.jpg"
                alt="Sample scan"
                focused
                unit="page"
                pages={pages}
              />
            </ViewSessionPaneProvider>,
          );
        });
      };
      render(initialPane);
      return { host, render };
    }

    it("applies each new session revision once and never after a takeover", () => {
      const { host, render } = mountFollow(null);
      const viewport = host.querySelector<HTMLElement>("[data-image-viewport]");
      const img = host.querySelector<HTMLImageElement>("img");
      if (!viewport || !img) throw new Error("Missing focused image viewport");
      // jsdom lays nothing out: a known frame makes the region math exact.
      // The fitted image fills it, so the top-left quadrant lands at zoom 2
      // with pan (400, 250).
      stubViewportGeometry(viewport, { clientWidth: 800, clientHeight: 500 });

      render(
        sessionPane(1, imageViewport({ x: 0, y: 0, width: 0.5, height: 0.5 })),
      );
      expect(viewport.dataset.imageZoom).toBe("1.00");
      loadScan(host);
      expect(img.style.transform).toBe("translate3d(400px, 250px, 0) scale(2)");

      // The person pans: the pane holds their camera.
      act(() => {
        viewport.dispatchEvent(
          new MouseEvent("pointerdown", {
            bubbles: true,
            button: 0,
            clientX: 10,
            clientY: 10,
          }),
        );
        viewport.dispatchEvent(
          new MouseEvent("pointermove", {
            bubbles: true,
            clientX: 30,
            clientY: 10,
          }),
        );
        viewport.dispatchEvent(
          new MouseEvent("pointerup", {
            bubbles: true,
            clientX: 30,
            clientY: 10,
          }),
        );
      });
      const takenOver = img.style.transform;
      expect(takenOver).toBe("translate3d(420px, 250px, 0) scale(2)");

      // A re-render of the same revision, even naming another region, must not
      // pull the camera back.
      render(
        sessionPane(
          1,
          imageViewport({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }),
        ),
      );
      expect(img.style.transform).toBe(takenOver);

      // A new revision is a new instruction and lands.
      render(
        sessionPane(2, imageViewport({ x: 0, y: 0, width: 1, height: 1 })),
      );
      expect(img.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
    });

    it("turns to the page a session revision names, then frames its region", () => {
      const pages = [
        { imageUrl: "/pdf/pages/0", label: "Page 1" },
        { imageUrl: "/pdf/pages/1", label: "Page 2" },
        { imageUrl: "/pdf/pages/2", label: "Page 3" },
      ];
      const { host, render } = mountFollow(null);
      const viewport = host.querySelector<HTMLElement>("[data-image-viewport]");
      if (!viewport) throw new Error("Missing focused image viewport");
      stubViewportGeometry(viewport, { clientWidth: 800, clientHeight: 500 });

      render(
        sessionPane(
          1,
          imageViewport({ page: 2, x: 0, y: 0, width: 0.5, height: 0.5 }),
        ),
        pages,
      );
      loadScan(host);
      expect(host.querySelector("img")?.getAttribute("src")).toBe(
        "/pdf/pages/2",
      );
      expect(host.querySelector("[data-image-page-label]")?.textContent).toBe(
        "3 / 3",
      );
      expect(host.querySelector("img")?.style.transform).toBe(
        "translate3d(400px, 250px, 0) scale(2)",
      );
    });
  });
});
