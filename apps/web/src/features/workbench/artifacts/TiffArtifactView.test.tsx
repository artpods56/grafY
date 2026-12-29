// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ViewSessionImageViewport } from "@/lib/api/contract";
import type { GeoRenderDescriptor } from "@/lib/api";
import { onUnauthorized } from "@/lib/api/client";
import { TiffTextArtifact } from "./artifact-renderers/tiff-text-renderer";
import type { EditableTextRegion } from "./editors/tiff-text-regions/types";
import {
  ViewSessionPaneProvider,
  type ViewSessionPane,
} from "./presentation/view-session-context";
import { TiffWindowContext } from "../authoring/tiff-window-context";
import { TIFF_ENTRY } from "./presentation/entries/tiff-entry";
import { PaneShell } from "./presentation/PaneShell";
import { VirtualRasterCard } from "./VirtualRasterCard";
import { createTiffOverlay, TiffArtifactView } from "./TiffArtifactView";
import type { TiffRegionChanges } from "./tiff-region-diff";

type OsdHandlerEvent = { tileRequest?: { status?: number } };

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({ workspace: { id: "test-space" } }),
}));

vi.mock("./geo-map/GeoMapPreview", () => ({
  GeoMapPreview: ({ descriptor }: { descriptor: GeoRenderDescriptor }) => (
    <div aria-label="Interactive map">{descriptor.artifact_id}</div>
  ),
}));

vi.mock("@/components/ui/button", () => ({
  IconButton: ({
    label,
    pressed,
    ...props
  }: React.ComponentProps<"button"> & {
    label: string;
    pressed?: boolean;
  }) => <button aria-label={label} aria-pressed={pressed} {...props} />,
  Button: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));

const open = vi.hoisted(() => ({
  handlers: new Map<string, (event?: OsdHandlerEvent) => void>(),
  imageRectangle: vi.fn((x: number, y: number, w: number, h: number) => ({
    x: x / 800,
    y: y / 800,
    width: w / 800,
    height: h / 800,
  })),
  overlay: vi.fn((element: Element, _placement: unknown) => {
    document.body.append(element);
  }),
  fitBounds: vi.fn(),
  goHome: vi.fn(),
  setClip: vi.fn(),
  viewerStart: vi.fn(),
  swap: vi.fn(
    (_options: {
      tileSource: { getTileUrl: (z: number, x: number, y: number) => string };
    }) => undefined,
  ),
  viewerDestroy: vi.fn(() => open.handlers.clear()),
  options: [] as Record<string, unknown>[],
  viewers: [] as {
    viewport: {
      state: { width: number; height: number; zoom: number };
      bounds: () => { x: number; y: number; width: number; height: number };
      applyConstraints: ReturnType<typeof vi.fn>;
    };
  }[],
  observers: [] as { trigger: () => void; disconnected: boolean }[],
  Point: class OsdPoint {
    readonly x: number;
    readonly y: number;

    constructor(x: number, y: number) {
      this.x = x;
      this.y = y;
    }

    equals(other: { x?: number; y?: number } | null) {
      return other !== null && this.x === other?.x && this.y === other?.y;
    }
  },
  /**
   * The geometry OpenSeadragon keeps, in its own units: the visible width is
   * `1 / zoom`, so a viewport unit costs `container width x zoom` screen pixels.
   * `resize` re-fits the bounds it was given into the new frame, which is the
   * magnification the card has to undo. The page is one unit wide.
   */
  viewport: () => {
    const state = { width: 240, height: 180, zoom: 2, cx: 0.3, cy: 0.3 };
    const bounds = () => {
      const width = 1 / state.zoom;
      const height = width / (state.width / state.height);
      return {
        x: state.cx - width / 2,
        y: state.cy - height / 2,
        width,
        height,
      };
    };
    const fit = (rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) => {
      state.zoom = 1 / rect.width;
      state.cx = rect.x + rect.width / 2;
      state.cy = rect.y + rect.height / 2;
    };
    const viewport = {
      state,
      bounds,
      applyConstraints: vi.fn(),
      getContainerSize: () => new open.Point(state.width, state.height),
      getBounds: () => bounds(),
      getZoom: () => state.zoom,
      goHome: open.goHome,
      fitBounds: (
        rect: { x: number; y: number; width: number; height: number },
        immediately?: boolean,
      ) => {
        open.fitBounds(rect, immediately);
        fit(rect);
        return viewport;
      },
      resize: (size: { x: number; y: number }) => {
        const current = bounds();
        state.width = size.x;
        state.height = size.y;
        fit(current);
        return viewport;
      },
      zoomTo: (zoom: number) => {
        state.zoom = zoom;
        return viewport;
      },
      panBy: (delta: { x: number; y: number }) => {
        state.cx += delta.x;
        state.cy += delta.y;
        return viewport;
      },
    };
    return viewport;
  },
}));

vi.mock("openseadragon", () => ({
  default: Object.assign(
    (options: Record<string, unknown>) => {
      open.viewerStart();
      open.options.push(options);
      const viewport = open.viewport();
      const viewer = {
        element: options.element,
        canvas: options.element,
        addHandler: (
          name: string,
          handler: (event?: OsdHandlerEvent) => void,
        ) => open.handlers.set(name, handler),
        removeHandler: (name: string) => open.handlers.delete(name),
        viewport,
        world: {
          getItemAt: () => ({
            imageToViewerElementCoordinates: (p: unknown) => p,
            setClip: open.setClip,
            imageToViewportRectangle: open.imageRectangle,
            viewportToImageRectangle: () => ({
              x: 300,
              y: 175,
              width: 100,
              height: 75,
            }),
            viewerElementToImageCoordinates: (point: {
              x: number;
              y: number;
            }) => point,
          }),
        },
        addOverlay: open.overlay,
        removeOverlay: (element: Element) => element.remove(),
        open: open.swap,
        destroy: open.viewerDestroy,
      };
      open.viewers.push(viewer);
      return viewer;
    },
    {
      Point: open.Point,
      Rect: class {
        constructor(x: number, y: number, width: number, height: number) {
          Object.assign(this, { x, y, width, height });
        }
      },
    },
  ),
}));

const host = document.createElement("div");
afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  open.options.length = 0;
  open.viewers.length = 0;
  open.observers.length = 0;
});

type StubObserver = {
  trigger: () => void;
  disconnected: boolean;
};

class StubResizeObserver implements StubObserver {
  disconnected = false;
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    open.observers.push(this);
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }

  observe(): void {}

  disconnect(): void {
    this.disconnected = true;
  }
}

// jsdom lays nothing out, so a surface's size is whatever a test says it is.
function sizeTo(element: HTMLElement, width: number, height: number): void {
  Object.defineProperties(element, {
    clientWidth: { configurable: true, writable: true, value: width },
    clientHeight: { configurable: true, writable: true, value: height },
  });
}

async function openedTiffView(
  georeferenced?: boolean,
  extra?: {
    area?: React.ComponentProps<typeof TiffArtifactView>["area"];
    frame?: { col: number; row: number; width: number; height: number };
    onRequestOpenInStage?: () => void;
    previewRegions?: readonly EditableTextRegion[];
    overlay?: React.ComponentProps<typeof TiffArtifactView>["overlay"];
    diffControl?: React.ComponentProps<typeof TiffArtifactView>["diffControl"];
  },
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const geoRenderUrl =
    "/api/v1/workspaces/test-space/artifacts/resized-tiff/geo/render";
  const fetchMock = vi.fn(async (url: string) => {
    if (url === geoRenderUrl) {
      return Response.json({
        artifact_id: "resized-tiff",
        kind: "raster_scan",
        basemap: "none",
        initial_bounds: null,
        layers: [],
      } satisfies GeoRenderDescriptor);
    }
    return Response.json({
      width: 800,
      height: 600,
      page_count: 1,
      tile_size: 256,
      min_level: 8,
      max_level: 10,
      tile_format: "png",
      georeferenced,
      frame: extra?.frame,
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  document.body.append(host);
  const sizes: [number, number][] = [];
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <TiffArtifactView
        workspaceId="test-space"
        artifactId="resized-tiff"
        area={extra?.area}
        name="Scan"
        onSize={(width, height) => sizes.push([width, height])}
        onRequestOpenInStage={extra?.onRequestOpenInStage}
        previewRegions={extra?.previewRegions}
        overlay={extra?.overlay}
        diffControl={extra?.diffControl}
      />,
    ),
  );
  await act(async () =>
    host.querySelector("img")?.dispatchEvent(new Event("load")),
  );
  await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
  await act(async () => {
    open.handlers.get("open")?.();
    open.handlers.get("tile-loaded")?.();
  });
  const surface = host.querySelector<HTMLElement>("[data-tiff-viewport]");
  if (!surface) throw new Error("Tile surface missing");
  sizeTo(surface, 240, 180);
  return { root, surface, sizes, fetchMock, geoRenderUrl };
}

it("frames a standalone masked raster on its visible pixels without clipping the page", async () => {
  const { root } = await openedTiffView(false, {
    frame: { col: 300, row: 100, width: 200, height: 300 },
  });
  try {
    expect(open.imageRectangle).toHaveBeenCalledWith(300, 100, 200, 300);
    expect(open.setClip).toHaveBeenCalledWith(null);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

describe("loading shine", () => {
  it("crosses the scan until its first tile draws, then stops", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const fetchMock = vi.fn(async () =>
      Response.json({
        width: 800,
        height: 600,
        page_count: 1,
        tile_size: 256,
        min_level: 8,
        max_level: 10,
        tile_format: "png",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          <TiffArtifactView
            workspaceId="test-space"
            artifactId="shiny-tiff"
            name="Scan"
          />,
        );
      });
      expect(host.querySelector("[data-plate-shine]")).not.toBeNull();

      await act(async () => {
        host.querySelector("img")?.dispatchEvent(new Event("load"));
      });
      await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
      expect(host.querySelector("[data-plate-shine]")).not.toBeNull();

      await act(async () => {
        open.handlers.get("open")?.();
        open.handlers.get("tile-loaded")?.();
      });
      expect(host.querySelector("[data-plate-shine]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
});

describe("live tool preview", () => {
  const region = (
    polygon: readonly (readonly [number, number])[],
  ): EditableTextRegion => ({
    polygon,
    reading: null,
    readingField: "text",
    extra: {},
    readingExtra: {},
  });

  it("draws the regions a live call found, dashed and past the pointer", async () => {
    const found = [
      region([
        [10, 10],
        [60, 10],
        [60, 40],
      ]),
      region([
        [10, 60],
        [80, 60],
        [80, 90],
      ]),
    ];
    const { root } = await openedTiffView(false, { previewRegions: found });
    try {
      const layer = document.querySelector("[data-live-tool-preview-regions]");
      expect(layer?.getAttribute("data-live-tool-preview-regions")).toBe("2");
      const polygons = [...(layer?.querySelectorAll("polygon") ?? [])];
      expect(polygons).toHaveLength(2);
      expect(polygons[0]?.getAttribute("points")).toBe("10,10 60,10 60,40");
      expect(polygons[0]?.getAttribute("stroke-dasharray")).toBe("6 4");
      // The preview is not a control: the scan under it still takes the pointer.
      expect(
        (layer?.parentElement as HTMLElement | null)?.style.pointerEvents,
      ).toBe("none");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("draws no preview layer while nothing was found", async () => {
    const { root } = await openedTiffView(false, { previewRegions: [] });
    try {
      expect(
        document.querySelector("[data-live-tool-preview-regions]"),
      ).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
});

describe("TIFF map mode", () => {
  it.each([false, undefined])(
    "only offers image controls when georeferenced is %s",
    async (georeferenced) => {
      const { root, fetchMock } = await openedTiffView(georeferenced);
      try {
        expect(host.querySelector('[aria-label="Show map"]')).toBeNull();
        expect(host.querySelector('[aria-label="Zoom in"]')).not.toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        await act(async () => root.unmount());
      }
    },
  );

  it("loads the map immediately and reopens the image when switched back", async () => {
    const { root, fetchMock, geoRenderUrl } = await openedTiffView(true);
    const map = () => host.querySelector('[aria-label="Interactive map"]');
    const toggle = (label: string) => {
      const button = host.querySelector<HTMLButtonElement>(
        `button[aria-label="${label}"]`,
      );
      if (!button) throw new Error(`Missing ${label} button`);
      return button;
    };

    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const mapButton = toggle("Show map");
      expect(mapButton.classList.contains("nodrag")).toBe(true);
      expect(mapButton.classList.contains("nopan")).toBe(true);
      await act(async () => mapButton.click());

      expect(open.viewerDestroy).toHaveBeenCalledTimes(1);
      expect(open.observers[0]?.disconnected).toBe(true);
      expect(host.querySelector("[data-tiff-viewport]")).toBeNull();
      expect(host.querySelector('[aria-label="Zoom in"]')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[0]).toBe(geoRenderUrl);
      await vi.waitFor(() => expect(map()?.textContent).toBe("resized-tiff"));
      expect(map()?.closest(".nodrag.nowheel.nopan")).not.toBeNull();
      expect(toggle("Show image")).toBe(mapButton);

      await act(async () => toggle("Show image").click());
      expect(map()).toBeNull();
      expect(host.querySelector("[data-tiff-viewport]")).not.toBeNull();
      expect(toggle("Show map")).toBe(mapButton);
      await vi.waitFor(() => expect(open.viewerStart).toHaveBeenCalledTimes(2));
      await act(async () => {
        open.handlers.get("open")?.();
        open.handlers.get("tile-loaded")?.();
      });
      expect(host.textContent).not.toContain("Loading image");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

describe("open in view", () => {
  const openButton = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Open in view"]');

  it("offers Open in view on the card and in map mode", async () => {
    const onRequestOpenInStage = vi.fn();
    const { root } = await openedTiffView(true, { onRequestOpenInStage });
    try {
      const button = openButton();
      expect(button).not.toBeNull();
      expect(button?.classList.contains("nodrag")).toBe(true);
      expect(button?.classList.contains("nopan")).toBe(true);
      await act(async () => button?.click());
      expect(onRequestOpenInStage).toHaveBeenCalledOnce();
      expect(document.querySelector('[role="dialog"]')).toBeNull();

      await act(async () =>
        host
          .querySelector<HTMLButtonElement>('[aria-label="Show map"]')!
          .click(),
      );
      // Map mode hides the zoom controls but keeps the view button.
      expect(host.querySelector('[aria-label="Zoom in"]')).toBeNull();
      expect(openButton()).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("hides the button when the card is not asked to open in the view", async () => {
    const { root } = await openedTiffView();
    try {
      expect(openButton()).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
});

describe("tile load failures", () => {
  function failTile(event: OsdHandlerEvent = {}) {
    const handler = open.handlers.get("tile-load-failed");
    if (!handler) throw new Error("tile-load-failed handler missing");
    handler(event);
  }

  it("opens OpenSeadragon with the 2D canvas drawer", async () => {
    const { root } = await openedTiffView();
    try {
      expect(open.options[0]?.drawer).toBe("canvas");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("forwards a 401 tile failure to the session boundary and ignores other statuses", async () => {
    const { root } = await openedTiffView();
    const unauthorized = vi.fn();
    const stop = onUnauthorized(unauthorized);
    try {
      await act(async () => failTile({ tileRequest: { status: 503 } }));
      expect(unauthorized).not.toHaveBeenCalled();
      expect(host.textContent).toContain(
        "Image service unavailable. Try again shortly.",
      );

      await act(async () => failTile({ tileRequest: { status: 0 } }));
      expect(unauthorized).not.toHaveBeenCalled();
      expect(host.textContent).toContain(
        "Could not load this image. Try again.",
      );

      await act(async () => failTile());
      expect(unauthorized).not.toHaveBeenCalled();

      await act(async () => failTile({ tileRequest: { status: 401 } }));
      expect(unauthorized).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain(
        "This image is no longer available to you.",
      );
    } finally {
      stop();
      await act(async () => root.unmount());
    }
  });
});

describe("resizing the card", () => {
  it("grows the view rather than the page, and holds it under the top-left", async () => {
    const { root, surface } = await openedTiffView();
    const viewport = open.viewers[0]?.viewport;
    if (!viewport) throw new Error("Viewer never opened");
    // The page is one viewport unit wide, so it costs surface width x zoom
    // screen pixels, and its top-left is where the view starts on it.
    const pagePixels = () => viewport.state.width * viewport.state.zoom;
    const left = () => viewport.bounds().x;
    const top = () => viewport.bounds().y;
    const observer = open.observers[0];
    if (!observer) throw new Error("Surface never watched for resize");
    // Somewhere in the middle of the page, so holding the corner is a claim the
    // test can actually falsify rather than a coincidence of the page's corner.
    const scale = pagePixels();
    const col = left();
    const row = top();
    expect(scale).toBe(480);
    expect(col).toBeCloseTo(0.05, 6);
    expect(row).toBeCloseTo(0.1125, 6);

    sizeTo(surface, 480, 360);
    act(() => observer.trigger());
    expect(pagePixels()).toBeCloseTo(scale, 6);
    expect(left()).toBeCloseTo(col, 6);
    expect(top()).toBeCloseTo(row, 6);
    expect(viewport.applyConstraints).toHaveBeenCalled();

    sizeTo(surface, 120, 90);
    act(() => observer.trigger());
    expect(pagePixels()).toBeCloseTo(scale, 6);
    expect(left()).toBeCloseTo(col, 6);
    expect(top()).toBeCloseTo(row, 6);

    await act(async () => root.unmount());
    expect(observer.disconnected).toBe(true);
  });

  it("says nothing to the viewer when the surface kept its size", async () => {
    const { root } = await openedTiffView();
    const viewport = open.viewers[0]?.viewport;
    const observer = open.observers[0];
    if (!viewport || !observer) throw new Error("Viewer never opened");

    // An observer reports once as soon as it starts watching.
    act(() => observer.trigger());
    expect(viewport.state.zoom).toBe(2);
    expect(viewport.applyConstraints).not.toHaveBeenCalled();

    await act(async () => root.unmount());
  });

  it("sizes itself by the page and leaves OpenSeadragon no magnifying of its own", async () => {
    const { root, sizes } = await openedTiffView();
    expect(sizes).toEqual([[800, 600]]);
    expect(open.options[0]).toMatchObject({
      autoResize: false,
      drawer: "canvas",
      minZoomImageRatio: 0.25,
      visibilityRatio: 1,
    });
    await act(async () => root.unmount());
  });
});

it("opens the source TIFF page and draws offset polygons in full-image pixels", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const response = vi.fn(async (url: string) => {
    if (url === "/text-regions") {
      return Response.json({
        source: { artifact_id: "source-tiff" },
        window: { page: 1, col: 300, row: 175, width: 100, height: 50 },
        regions: [
          {
            polygon: [
              [301, 186],
              [320, 179],
              [325, 190],
              [305, 197],
            ],
          },
        ],
      });
    }
    expect(url).toContain("/artifacts/source-tiff/image/info?page=1");
    return Response.json({
      width: 800,
      height: 600,
      page_count: 3,
      tile_size: 256,
      min_level: 8,
      max_level: 10,
      tile_format: "png",
    });
  });
  vi.stubGlobal("fetch", response);
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <TiffTextArtifact
          workspaceId="test-space"
          url="/text-regions"
          height={300}
        />,
      );
    });
    await vi.waitFor(() => expect(response).toHaveBeenCalledTimes(2));
    const thumbnail = host.querySelector("img");
    expect(thumbnail?.getAttribute("src")).toContain(
      "/artifacts/source-tiff/image/thumbnail",
    );
    await act(async () => thumbnail?.dispatchEvent(new Event("load")));
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });

    expect(open.overlay).toHaveBeenCalledWith(expect.any(HTMLDivElement), {
      x: 0,
      y: 0,
      width: 1,
      height: 0.75,
    });
    expect(open.setClip).toHaveBeenCalledWith({
      x: 300,
      y: 175,
      width: 100,
      height: 50,
    });
    expect(open.fitBounds).toHaveBeenCalledWith(
      { x: 0.375, y: 0.21875, width: 0.125, height: 0.0625 },
      true,
    );
    const svg = document.querySelector(
      'svg[aria-label="1 detected text regions"]',
    );
    expect(svg?.getAttribute("viewBox")).toBe("0 0 800 600");
    expect(svg?.querySelector("polygon")?.getAttribute("points")).toBe(
      "301,186 320,179 325,190 305,197",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("paints thousands of idle regions once and restores inspection without reopening the scan", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ctx = {
    resetTransform: vi.fn(),
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  };
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      lineTo() {}
      closePath() {}
    },
  );
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url === "/dense"
        ? {
            source: { artifact_id: "dense-scan" },
            window: { page: 0, col: 300, row: 175, width: 100, height: 75 },
            regions: Array.from({ length: 2000 }, () => ({
              polygon: [
                [301, 186],
                [320, 179],
                [325, 190],
              ],
              reading: { text: "test" },
            })),
          }
        : {
            width: 800,
            height: 600,
            page_count: 1,
            tile_size: 256,
            min_level: 8,
            max_level: 10,
            tile_format: "png",
          },
    ),
  );
  document.body.append(host);
  const root = createRoot(host);
  const render = (overview: boolean) =>
    root.render(
      <TiffTextArtifact
        workspaceId="test-space"
        url="/dense"
        overview={overview}
        recognized
        height={300}
      />,
    );
  try {
    await act(async () => render(true));
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
    expect(
      host.querySelector('canvas[aria-label="2000 recognized text regions"]'),
    ).not.toBeNull();
    expect(open.overlay).not.toHaveBeenCalled();
    expect(ctx.setTransform).toHaveBeenCalledWith(2.4, 0, 0, 2.4, -720, -420);
    const strokes = ctx.stroke.mock.calls.length;
    await act(async () => render(true));
    expect(ctx.stroke).toHaveBeenCalledTimes(strokes);
    expect(strokes).toBeGreaterThan(0);
    open.handlers.get("viewport-change")?.();
    expect(ctx.stroke).toHaveBeenCalledTimes(strokes * 2);
    await act(async () => render(false));
    expect(host.querySelector("canvas")).toBeNull();
    expect(document.querySelectorAll('polygon[role="button"]')).toHaveLength(
      2000,
    );
    expect(open.viewerStart).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    getContext.mockRestore();
  }
});

it("keeps the scan open and hides old regions until the next result arrives", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const triangle = [
    [10, 10],
    [20, 10],
    [15, 20],
  ];
  const regionCounts: Record<string, number> = {
    "/first-result": 1,
    "/second-result": 2,
  };
  const response = vi.fn(async (url: string) => {
    const count = regionCounts[url];
    if (count) {
      return Response.json({
        source: { artifact_id: "kept-tiff" },
        window: { page: 1, col: 0, row: 0, width: 100, height: 50 },
        regions: Array.from({ length: count }, () => ({ polygon: triangle })),
      });
    }
    return Response.json({
      width: 800,
      height: 600,
      page_count: 3,
      tile_size: 256,
      min_level: 8,
      max_level: 10,
      tile_format: "png",
    });
  });
  vi.stubGlobal("fetch", response);
  document.body.append(host);
  const root = createRoot(host);
  const render = (url: string | null) =>
    root.render(
      <TiffTextArtifact
        workspaceId="test-space"
        url={url}
        height={300}
        placeholder={<p>No result yet</p>}
      />,
    );
  const regions = (count: number) =>
    document.querySelector(`svg[aria-label="${count} detected text regions"]`);
  try {
    await act(async () => render(null));
    expect(host.textContent).toBe("No result yet");

    await act(async () => render("/first-result"));
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
    expect(regions(1)).not.toBeNull();

    await act(async () => render(null));
    expect(regions(1)).toBeNull();
    expect(host.textContent).toContain("Regions hidden until the next run.");
    // Still page 2 of the same viewer, not the placeholder or a fresh one.
    expect(
      host.querySelector("[data-tiff-viewport]")?.getAttribute("data-page"),
    ).toBe("1");

    await act(async () => render("/second-result"));
    await vi.waitFor(() => expect(regions(2)).not.toBeNull());
    expect(host.textContent).not.toContain("Regions hidden");
    expect(open.viewerStart).toHaveBeenCalledTimes(1);
    expect(open.viewerDestroy).not.toHaveBeenCalled();
    // The view was framed once, so a person's zoom and pan are left alone.
    expect(open.fitBounds).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("says why the regions it draws are its producer's input", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url === "/input-regions"
        ? {
            source: { artifact_id: "input-tiff" },
            window: { page: 0, col: 0, row: 0, width: 100, height: 50 },
            regions: [
              {
                polygon: [
                  [10, 10],
                  [20, 10],
                  [15, 20],
                ],
              },
            ],
          }
        : {
            width: 800,
            height: 600,
            page_count: 1,
            tile_size: 256,
            min_level: 8,
            max_level: 10,
            tile_format: "png",
          },
    ),
  );
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <TiffTextArtifact
          workspaceId="test-space"
          url="/input-regions"
          recognized
          inputNotice="Showing input regions: the last run failed"
          height={300}
        />,
      ),
    );
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
    expect(host.textContent).toContain(
      "Showing input regions: the last run failed",
    );
    expect(host.textContent).not.toContain("Waiting");
    // Input regions are detections, not this card's recognized text.
    expect(
      document.querySelector('svg[aria-label="1 detected text regions"]'),
    ).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("uses the supplied axis for vertical readings in the non-editing overlay", () => {
  const layer = createTiffOverlay(
    150,
    300,
    [
      [
        [30, 10],
        [70, 10],
        [70, 250],
        [30, 250],
      ],
    ],
    {
      readings: ["Река"],
      centerlines: [
        [
          [50, 10],
          [51, 100],
          [49, 160],
          [49, 250],
        ],
      ],
      onSelect: vi.fn(),
    },
  );
  const label = layer.querySelector("text");
  expect(label?.getAttribute("text-anchor")).toBe("middle");
  expect(label?.getAttribute("transform")).toMatch(/^rotate\(91/);
});

it("inspects OCR text on the source polygon by pointer or keyboard", () => {
  const select = vi.fn();
  const layer = createTiffOverlay(
    120,
    90,
    [
      [
        [12, 15],
        [56, 15],
        [50, 25],
      ],
      [
        [62, 15],
        [96, 15],
        [85, 25],
      ],
    ],
    { readings: ["Бѣлыничи", null], onSelect: select },
  );
  const polygon = layer.querySelector('[role="button"][aria-label="Бѣлыничи"]');
  expect(polygon?.getAttribute("points")).toBe("12,15 56,15 50,25");
  const label = layer.querySelector("text");
  expect(label?.textContent).toBe("Бѣлыничи");
  expect(label?.getAttribute("x")).toBe("12");
  expect(label?.getAttribute("y")).toBe("15");
  expect(label?.getAttribute("fill")).toBe("darkorange");
  expect(label?.getAttribute("dominant-baseline")).toBe("auto");
  // Half the region's 10-pixel depth, and no turn: its longest edge is level.
  expect(Number(label?.getAttribute("font-size"))).toBeCloseTo(4, 5);
  expect(label?.getAttribute("transform")).toBeNull();
  expect(layer.querySelectorAll("text")).toHaveLength(1);
  polygon?.dispatchEvent(new MouseEvent("click"));
  expect(select).toHaveBeenCalledWith("Бѣлыничи");
  layer
    .querySelector('[role="button"][aria-label="No text recognized"]')
    ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(select).toHaveBeenLastCalledWith("No text recognized");
});

it("writes a reading along the tilt of the region it was recognized in", () => {
  const layer = createTiffOverlay(
    400,
    300,
    [
      [
        [301, 186],
        [320, 179],
        [325, 190],
        [305, 197],
      ],
    ],
    { readings: ["Глаголем"], onSelect: () => undefined },
  );
  const label = layer.querySelector("text");
  // The box runs up to the right, so the word does too, from the corner it
  // starts at rather than from a level line across the box.
  expect(label?.getAttribute("x")).toBe("301");
  expect(label?.getAttribute("y")).toBe("186");
  expect(label?.getAttribute("transform")).toBe("rotate(-20.22 301 186)");
  expect(Number(label?.getAttribute("font-size"))).toBeCloseTo(4.82, 2);
});

it("turns a reading right side up when its region was found backwards", () => {
  const layer = createTiffOverlay(
    400,
    300,
    [
      [
        [325, 190],
        [305, 197],
        [301, 186],
        [320, 179],
      ],
    ],
    { readings: ["Глаголем"], onSelect: () => undefined },
  );
  const label = layer.querySelector("text");
  // The same quadrangle entered from another corner: the word still starts at
  // the left end of the top edge and tilts up to the right, not down.
  expect(label?.getAttribute("x")).toBe("301");
  expect(label?.getAttribute("y")).toBe("186");
  expect(label?.getAttribute("transform")).toBe("rotate(-20.22 301 186)");
});

it("shares one edit session across the card and fullscreen and saves a derived artifact", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const url = "/editable-regions";
  const artifact = {
    artifact_id: "original-regions",
    artifact_type: "ocr.tiff_recognized_text",
    schema_version: 1,
  };
  const nextRef = {
    ...artifact,
    artifact_id: "updated-regions",
    content_hash: null,
  };
  const polygon = [
    [10, 10],
    [50, 10],
    [50, 30],
    [10, 30],
  ];
  const payload = {
    source: {
      artifact_id: "source-tiff",
      artifact_type: "file.tiff",
      schema_version: 1,
    },
    window: { page: 0, col: 10, row: 10, width: 100, height: 50 },
    regions: [
      {
        polygon,
        reading: { text: "Original", confidence: null, model: "ocr" },
      },
    ],
  };
  const save = vi
    .fn()
    .mockReturnValueOnce(
      Response.json({ detail: "Save failed" }, { status: 400 }),
    )
    .mockReturnValueOnce(Response.json(nextRef));
  const respond = vi.fn(async (request: string, init?: RequestInit) => {
    if (request === url) return Response.json(payload);
    if (init?.method === "POST") {
      expect(request).toBe("/api/v1/workspaces/test-space/artifacts");
      return save(JSON.parse(String(init.body)));
    }
    return Response.json({
      width: 800,
      height: 600,
      page_count: 1,
      tile_size: 256,
      min_level: 8,
      max_level: 10,
      tile_format: "png",
    });
  });
  vi.stubGlobal("fetch", respond);
  document.body.append(host);
  const root = createRoot(host);
  const saved = vi.fn();
  const onRequestOpenInStage = vi.fn();

  function Harness() {
    const [editing, setEditing] = useState(false);
    return (
      <TiffTextArtifact
        url={url}
        workspaceId="test-space"
        height={300}
        artifactRef={artifact}
        canEdit
        recognized
        editing={editing}
        onEditingChange={setEditing}
        onSaveArtifact={saved}
        onRequestOpenInStage={onRequestOpenInStage}
        EditControls={({
          state,
          dispatch,
          shortcutsActive,
          saving,
          error,
          onSave,
        }) => (
          <div data-test-controls="inline" data-shortcuts={shortcutsActive}>
            <span>{state.payload.regions[0]?.reading?.text}</span>
            <button
              onClick={() =>
                dispatch({
                  type: "set_reading_text",
                  index: 0,
                  text: "Corrected",
                })
              }
            >
              Correct reading
            </button>
            <button disabled={!state.isDirty || saving} onClick={onSave}>
              Save
            </button>
            {error && <span role="alert">{error}</span>}
          </div>
        )}
      />
    );
  }

  function button(scope: ParentNode, label: string) {
    const found = Array.from(scope.querySelectorAll("button")).find(
      (item) =>
        item.getAttribute("aria-label") === label || item.textContent === label,
    );
    if (!found) throw new Error(`Missing ${label} button`);
    return found;
  }

  async function openViewer(scope: ParentNode, count: number) {
    await act(() => {
      scope.querySelector("img")?.dispatchEvent(new Event("load"));
    });
    await vi.waitFor(() =>
      expect(open.viewerStart).toHaveBeenCalledTimes(count),
    );
    await act(() => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
  }

  try {
    await act(() => root.render(<Harness />));
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    await openViewer(host, 1);
    expect(
      document.querySelector('svg[aria-label="1 recognized text regions"]'),
    ).not.toBeNull();

    await act(() => button(host, "Edit regions").click());
    expect(open.viewerStart).toHaveBeenCalledTimes(1);
    expect(open.fitBounds).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('svg[aria-label="1 recognized text regions"]'),
    ).toBeNull();
    expect(document.querySelectorAll("[data-region-index]")).toHaveLength(1);
    const inline = host.querySelector('[data-test-controls="inline"]');
    expect(inline?.getAttribute("data-shortcuts")).toBe("true");

    await act(() => button(host, "Correct reading").click());
    expect(inline?.textContent).toContain("Corrected");
    await act(() => button(host, "Open in view").click());
    expect(onRequestOpenInStage).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(open.viewerStart).toHaveBeenCalledTimes(1);
    expect(button(host, "Save").disabled).toBe(false);
    await act(() => button(host, "Save").click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Save failed",
    );
    expect(button(host, "Save").disabled).toBe(false);
    expect(saved).not.toHaveBeenCalled();

    await act(() => button(host, "Save").click());
    expect(save).toHaveBeenLastCalledWith({
      artifact_type: artifact.artifact_type,
      schema_version: 1,
      derived_from_artifact_id: artifact.artifact_id,
      payload: {
        ...payload,
        regions: [
          {
            polygon,
            reading: { text: "Corrected", confidence: null, model: "ocr" },
          },
        ],
      },
    });
    expect(saved).toHaveBeenCalledExactlyOnceWith(nextRef);
    expect(button(host, "Save").disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(
      respond.mock.calls.filter(([request]) => request === url),
    ).toHaveLength(1);
  } finally {
    await act(() => root.unmount());
  }
});

describe("View Session follow", () => {
  type ImageViewport = Omit<ViewSessionImageViewport, "kind">;

  function sessionPane(
    revision: number,
    viewport: Partial<ImageViewport> = {},
  ): ViewSessionPane {
    return {
      session_id: "session-1",
      revision,
      pane_id: "pane-1",
      selection: null,
      filters: [],
      candidates: null,
      viewport: {
        kind: "image",
        x: 0.25,
        y: 0.25,
        width: 0.5,
        height: 0.5,
        page: 0,
        ...viewport,
      },
    };
  }

  async function mountSessionView(pane: ViewSessionPane) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const response = vi.fn(async () =>
      Response.json({
        width: 800,
        height: 600,
        page_count: 3,
        tile_size: 256,
        min_level: 8,
        max_level: 10,
        tile_format: "png",
      }),
    );
    vi.stubGlobal("fetch", response);
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    document.body.append(host);
    const root = createRoot(host);
    const render = async (next: ViewSessionPane) => {
      await act(async () => {
        root.render(
          <ViewSessionPaneProvider value={next}>
            <TiffArtifactView
              workspaceId="test-space"
              artifactId="resized-tiff"
              name="Scan"
            />
          </ViewSessionPaneProvider>,
        );
      });
    };
    await render(pane);
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
    return { root, render };
  }

  it("frames each revision's region once and never after the person pans", async () => {
    const { root, render } = await mountSessionView(sessionPane(1));
    try {
      // The image-rectangle double divides by the page's 800-pixel width.
      expect(open.fitBounds).toHaveBeenCalledTimes(1);
      expect(open.fitBounds).toHaveBeenCalledWith(
        { x: 0.25, y: 0.1875, width: 0.5, height: 0.375 },
        true,
      );

      // A re-render of the same revision — a fresh pane object naming another
      // region — must not pull the camera back.
      await render(sessionPane(1, { x: 0, y: 0, width: 0.25, height: 0.25 }));
      expect(open.fitBounds).toHaveBeenCalledTimes(1);

      // A new revision is a new instruction.
      await render(sessionPane(2, { x: 0, y: 0, width: 0.5, height: 0.5 }));
      expect(open.fitBounds).toHaveBeenCalledTimes(2);
      expect(open.fitBounds).toHaveBeenLastCalledWith(
        { x: 0, y: 0, width: 0.5, height: 0.375 },
        true,
      );
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("turns to the page a session revision names before framing its region", async () => {
    const { root, render } = await mountSessionView(sessionPane(1));
    try {
      await act(() =>
        render(
          sessionPane(2, { page: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.2 }),
        ),
      );
      await vi.waitFor(() =>
        expect(
          host.querySelector("[data-tiff-viewport]")?.getAttribute("data-page"),
        ).toBe("1"),
      );
      await act(() =>
        host.querySelector("img")?.dispatchEvent(new Event("load")),
      );
      await vi.waitFor(() => expect(open.viewerStart).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
      await act(async () => {
        open.handlers.get("open")?.();
        open.handlers.get("tile-loaded")?.();
      });
      // The revision's region lands on the page it names: 80/60 px at 160x120
      // over the 800-wide double.
      expect(open.fitBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({
          x: expect.closeTo(0.1, 6),
          y: expect.closeTo(0.075, 6),
          width: expect.closeTo(0.2, 6),
          height: expect.closeTo(0.15, 6),
        }),
        true,
      );
      // And not again while the same revision holds.
      const framed = open.fitBounds.mock.calls.length;
      await act(() =>
        render(
          sessionPane(2, { page: 1, x: 0.4, y: 0.4, width: 0.2, height: 0.2 }),
        ),
      );
      expect(open.fitBounds).toHaveBeenCalledTimes(framed);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("leaves the viewer alone for a session viewport without a region", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const response = vi.fn(async () =>
      Response.json({
        width: 800,
        height: 600,
        page_count: 1,
        tile_size: 256,
        min_level: 8,
        max_level: 10,
        tile_format: "png",
      }),
    );
    vi.stubGlobal("fetch", response);
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          <ViewSessionPaneProvider
            value={{
              session_id: "session-1",
              revision: 4,
              pane_id: "pane-1",
              selection: null,
              filters: [],
              candidates: null,
              viewport: { kind: "map", center: [1, 2], zoom: 3, bearing: 0 },
            }}
          >
            <TiffArtifactView
              workspaceId="test-space"
              artifactId="resized-tiff"
              name="Scan"
            />
          </ViewSessionPaneProvider>,
        );
      });
      await act(async () =>
        host.querySelector("img")?.dispatchEvent(new Event("load")),
      );
      await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
      await act(async () => {
        open.handlers.get("open")?.();
        open.handlers.get("tile-loaded")?.();
      });
      expect(open.fitBounds).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});

function stubMaskedScan(
  frame?: {
    col: number;
    row: number;
    width: number;
    height: number;
  },
  rasterStatus = 200,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = Promise.withResolvers<Response>();
  const info = {
    width: 800,
    height: 600,
    page_count: 1,
    tile_size: 256,
    min_level: 8,
    max_level: 10,
    tile_format: "png",
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/card-regions")
      return Response.json({
        source: {
          artifact_id: "original",
          artifact_type: "file.tiff",
          schema_version: 1,
        },
        raster: {
          artifact_id: "masked",
          artifact_type: "image.virtual_raster",
          schema_version: 1,
        },
        window: { page: 0, col: 0, row: 0, width: 800, height: 600 },
        regions: [],
      });
    if (url.includes("/content"))
      return Response.json({
        source: {
          artifact_id: "original",
          artifact_type: "file.tiff",
          schema_version: 1,
        },
        masks: [
          {
            page: 0,
            features: {
              artifact_id: "outline",
              artifact_type: "geo.feature_collection",
              schema_version: 1,
            },
          },
        ],
      });
    if (url.includes("/original/image/info")) return original.promise;
    return Response.json({ ...info, frame }, { status: rasterStatus });
  });
  return { original, info };
}

async function mountMaskedScan() {
  const { original, info } = stubMaskedScan();
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <TiffArtifactView
        workspaceId="ws"
        artifactId="masked"
        preview={{ virtual: true }}
        name="Masked scan"
      />,
    ),
  );
  return { root, original, info };
}

it.each([
  { mode: "plain pane", editor: false },
  { mode: "area editor", editor: true },
])(
  "shows a raster failure on Original only when editing ($mode)",
  async ({ editor }) => {
    const { original, info } = stubMaskedScan(undefined, 415);
    document.body.append(host);
    const root = createRoot(host);
    const retry = () => host.querySelector('[aria-label="Retry image"]');
    const message = "This file cannot be displayed.";
    try {
      await act(async () =>
        root.render(
          <PaneShell headerLeading="Scan" ariaLabel="Scan">
            <TiffArtifactView
              workspaceId="ws"
              artifactId="masked"
              preview={{ virtual: true }}
              name="Masked scan"
              onInfo={vi.fn()}
              areaSession={
                editor
                  ? {
                      draft: { phase: "loading", page: 0, seed: null },
                      dispatch: vi.fn(),
                      look: "solid",
                      tool: "area",
                      fieldsSlot: <span />,
                      onCancel: vi.fn(),
                    }
                  : undefined
              }
            />
          </PaneShell>,
        ),
      );
      expect(host.textContent).toContain(message);
      expect(retry()).not.toBeNull();

      await act(async () =>
        host.querySelector<HTMLElement>('[role="radio"]')!.click(),
      );
      await act(async () => original.resolve(Response.json(info)));
      await act(async () =>
        host.querySelector("img")!.dispatchEvent(new Event("load")),
      );
      await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
      await act(async () => {
        open.handlers.get("open")!();
        open.handlers.get("tile-loaded")!();
      });

      expect(host.textContent?.includes(message)).toBe(editor);
      expect(retry() !== null).toBe(editor);
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it("fits the raster frame in Original and keeps Fit page separate", async () => {
  const frame = { col: 150, row: 175, width: 200, height: 100 };
  const area = { page: 0, col: 100, row: 150, width: 400, height: 250 };
  const { original, info } = stubMaskedScan(frame);
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
  try {
    await act(async () =>
      root.render(
        <TiffArtifactView
          workspaceId="ws"
          artifactId="masked"
          preview={{ virtual: true, area }}
          area={area}
          name="Window"
        />,
      ),
    );
    await act(async () =>
      host.querySelector("img")!.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    // Save the viewer's open handler before the overlay replaces it in this mock.
    const openSource = open.handlers.get("open")!;
    await act(async () => {
      openSource();
      open.handlers.get("tile-loaded")!();
    });
    await act(async () =>
      host.querySelector<HTMLElement>('[role="radio"]')!.click(),
    );
    await act(async () =>
      original.resolve(
        Response.json({
          ...info,
          frame: { col: 0, row: 0, width: 800, height: 600 },
          tile_format: "jpg",
        }),
      ),
    );
    await act(async () => {
      openSource();
      open.handlers.get("tile-loaded")!();
    });
    expect(open.fitBounds).toHaveBeenCalledOnce();

    await act(async () => button("Fit area").click());

    expect(open.imageRectangle).toHaveBeenLastCalledWith(150, 175, 200, 100);
    expect(open.fitBounds).toHaveBeenCalledTimes(2);
    expect(open.goHome).not.toHaveBeenCalled();

    await act(async () => button("Fit page").click());

    expect(open.goHome).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it("frames the first detection on a live scan once across layer switches", async () => {
  const { original, info } = stubMaskedScan();
  document.body.append(host);
  const root = createRoot(host);
  const bounds = { col: 300, row: 175, width: 100, height: 50 };
  const render = (detected: boolean) =>
    root.render(
      <TiffArtifactView
        workspaceId="ws"
        artifactId="masked"
        name="Detected text"
        preview={{ virtual: true }}
        overlay={detected ? { page: 0, bounds, polygons: [] } : undefined}
      />,
    );
  try {
    await act(async () => render(false));
    await act(async () =>
      host.querySelector("img")!.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")!();
      open.handlers.get("tile-loaded")!();
    });
    expect(open.fitBounds).not.toHaveBeenCalled();

    await act(async () => render(true));

    expect(open.imageRectangle).toHaveBeenCalledWith(300, 175, 100, 50);
    expect(open.fitBounds).toHaveBeenCalledOnce();
    const [plain, layers] =
      host.querySelectorAll<HTMLElement>('[role="radio"]');

    await act(async () => plain!.click());
    await act(async () =>
      original.resolve(Response.json({ ...info, tile_format: "jpg" })),
    );
    await act(async () => open.handlers.get("open")!());
    await act(async () => layers!.click());
    await act(async () => open.handlers.get("open")!());

    expect(open.swap).toHaveBeenCalledTimes(2);
    expect(open.fitBounds).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  { windowed: true, thumbnailPage: 0 },
  { windowed: false, thumbnailPage: 2 },
])(
  "waits for the raster descriptor before loading text thumbnail page $thumbnailPage",
  async ({ windowed, thumbnailPage }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const descriptor = Promise.withResolvers<Response>();
    const source = {
      artifact_id: "source",
      artifact_type: "file.tiff",
      schema_version: 1,
    };
    const window = { page: 2, col: 100, row: 100, width: 200, height: 100 };
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/later-result")
        return Response.json({
          source,
          raster: { artifact_id: "later-raster" },
          window,
          regions: [],
        });
      if (url.includes("/content")) return descriptor.promise;
      return Response.json({ width: 800, height: 600, page_count: 3 });
    });
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <SWRConfig value={{ provider: () => new Map() }}>
            <TiffTextArtifact workspaceId="ws" url="/later-result" />
          </SWRConfig>,
        ),
      );
      expect(
        host.querySelector("[data-tiff-viewport]")?.getAttribute("data-page"),
      ).toBe("2");
      expect(host.querySelector('img[src*="page=2"]')).toBeNull();

      await act(async () =>
        descriptor.resolve(
          Response.json({ source, window: windowed ? window : null }),
        ),
      );

      expect(host.querySelector("img")?.src).toContain(
        `/later-raster/thumbnail?edge=1024&page=${thumbnailPage}`,
      );
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it("waits for Original metadata when the background changes before the first thumbnail loads", async () => {
  const { root, original, info } = await mountMaskedScan();
  try {
    await act(async () =>
      host.querySelector<HTMLElement>('[role="radio"]')!.click(),
    );
    const thumbnail = host.querySelector("img")!;
    expect(thumbnail.src).toContain("/masked/thumbnail?edge=1024&page=0");

    await act(async () => {
      thumbnail.dispatchEvent(new Event("load"));
      await vi.dynamicImportSettled();
    });

    expect(open.viewerStart).not.toHaveBeenCalled();
    expect(open.swap).not.toHaveBeenCalled();

    await act(async () =>
      original.resolve(Response.json({ ...info, tile_format: "jpg" })),
    );

    await vi.waitFor(() => expect(open.viewerStart).toHaveBeenCalledOnce());
    const tiles = open.options[0]?.tileSources as {
      getTileUrl: (z: number, x: number, y: number) => string;
    };
    expect(tiles.getTileUrl(8, 0, 0)).toContain(
      "/original/image/tiles/8/0/0.jpg",
    );
    expect(open.swap).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  ["card", "Edit regions", "Text region tools", "Close editor"],
  ["Stage", "Edit regions", "Done", "Cancel"],
])(
  "hides %s comparison controls during %s and restores them on close",
  async (surface, edit, active, close) => {
    stubMaskedScan();
    document.body.append(host);
    const root = createRoot(host);
    function Card() {
      const [editing, setEditing] = useState(false);
      return (
        <TiffTextArtifact
          url="/card-regions"
          workspaceId="ws"
          artifactRef={{
            artifact_id: "regions-card",
            artifact_type: "ocr.tiff_text_regions",
            schema_version: 1,
          }}
          canEdit
          editing={editing}
          onEditingChange={setEditing}
          onSaveArtifact={vi.fn()}
        />
      );
    }
    const control = (label: string) =>
      host.querySelector<HTMLElement>(`[aria-label="${label}"]:not(svg)`) ??
      [...host.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      ) ??
      null;
    try {
      await act(async () =>
        root.render(
          surface === "Stage" ? (
            <PaneShell headerLeading="Scan" ariaLabel="Scan">
              <Card />
            </PaneShell>
          ) : (
            <Card />
          ),
        ),
      );
      await act(async () =>
        host.querySelector("img")?.dispatchEvent(new Event("load")),
      );
      await vi.waitFor(() => expect(open.viewerStart).toHaveBeenCalledOnce());
      await act(async () => {
        open.handlers.get("open")?.();
        open.handlers.get("tile-loaded")?.();
      });
      expect(control("Scan source")).not.toBeNull();
      if (surface === "Stage") {
        expect(control(edit)?.textContent).toBe("Edit regions");
        expect(control(edit)?.closest("header")).not.toBeNull();
      }

      await act(async () => control(edit)!.click());

      expect(control(active)).not.toBeNull();
      if (surface === "Stage") {
        expect(control("Done")?.closest("header")).not.toBeNull();
        expect(control("Cancel")?.closest("header")).not.toBeNull();
        const toolbar = host.querySelector('header [role="toolbar"]');
        expect(toolbar?.contains(control("Polygon"))).toBe(true);
        expect(toolbar?.contains(control("Merge selected regions"))).toBe(true);
        expect(toolbar?.contains(control("Delete selected region"))).toBe(true);
        expect(toolbar?.contains(control("Undo"))).toBe(true);
      }
      expect(control("Scan source")).toBeNull();
      expect(control("Layer details")).toBeNull();

      await act(async () => control(close)!.click());

      expect(control(active)).toBeNull();
      expect(control("Scan source")).not.toBeNull();
      expect(control("Layer details")).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it("waits for the target metadata before swapping PNG and JPEG tiles on the same camera", async () => {
  const { root, original, info } = await mountMaskedScan();
  try {
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.viewerStart).toHaveBeenCalledOnce());
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
    const camera = open.viewers[0]!.viewport.bounds();
    const [plain, layers] =
      host.querySelectorAll<HTMLElement>('[role="radio"]');

    await act(async () => plain!.click());

    expect(open.swap).not.toHaveBeenCalled();

    await act(async () =>
      original.resolve(Response.json({ ...info, tile_format: "jpg" })),
    );

    expect(
      open.swap.mock.calls[0]?.[0].tileSource.getTileUrl(8, 0, 0),
    ).toContain("/original/image/tiles/8/0/0.jpg");

    await act(async () => layers!.click());

    expect(
      open.swap.mock.calls[1]?.[0].tileSource.getTileUrl(8, 0, 0),
    ).toContain("/masked/image/tiles/8/0/0.png");
    expect(open.options[0]?.preserveViewport).toBe(true);
    expect(open.viewers[0]!.viewport.bounds()).toEqual(camera);
    expect(open.viewerStart).toHaveBeenCalledOnce();
    expect(open.viewerDestroy).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("retains the thumbnail until retry resolves the saved page and rectangle", async () => {
  const request = Promise.withResolvers<Response>();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  const artifact = {
    artifact_id: "area",
    artifact_type: "image.virtual_raster",
    schema_version: 1,
  };
  const fetchPage = vi
    .fn(async (url: string) =>
      Response.json(
        url.includes("/content")
          ? {
              source: {
                artifact_id: "scan",
                artifact_type: "file.tiff",
                schema_version: 1,
              },
              window: { page: 2, col: 81, row: 22, width: 350, height: 30 },
            }
          : {
              width: 800,
              height: 600,
              page_count: 3,
              tile_size: 256,
              min_level: 8,
              max_level: 10,
              tile_format: "png",
            },
      ),
    )
    .mockReturnValueOnce(request.promise);
  vi.stubGlobal("fetch", fetchPage);
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <VirtualRasterCard
            workspaceId="ws"
            artifact={artifact}
            title="Area"
            live
            selected
          />
        </SWRConfig>,
      ),
    );

    const thumbnail = host.querySelector("img");
    expect(thumbnail?.src).toContain("/area/thumbnail");
    expect(host.querySelector("[data-tiff-viewport]")).toBeNull();

    await act(async () => request.resolve(new Response(null, { status: 503 })));

    expect(host.querySelector("img")).toBe(thumbnail);
    expect(host.querySelector("[data-tiff-viewport]")).toBeNull();
    expect(open.viewerStart).not.toHaveBeenCalled();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Layer details unavailable");
    const retry = host.querySelector("button");
    expect(retry?.textContent).toBe("Retry");

    await act(async () => retry!.click());

    expect(
      host.querySelector("[data-tiff-viewport]")?.getAttribute("data-page"),
    ).toBe("2");
    expect(host.textContent).not.toContain("Layer details unavailable");
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });

    expect(open.viewerStart).toHaveBeenCalledOnce();
    const rect = document.querySelector(
      'svg[aria-label^="Selected area,"] rect',
    );
    expect(rect?.getAttribute("x")).toBe("81");
    expect(rect?.getAttribute("y")).toBe("22");
    expect(rect?.getAttribute("width")).toBe("350");
    expect(rect?.getAttribute("height")).toBe("30");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a tiny read-only window visible and fits the stored page coordinates", async () => {
  const window = { page: 0, col: 200, row: 300, width: 1, height: 1 };
  const { root } = await openedTiffView(false, {
    area: window,
  });
  try {
    const locator = document.querySelector(
      'svg[aria-label^="Selected area,"] circle',
    );
    expect(locator?.getAttribute("r")).toBe("3.5");

    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "Fit area")!
        .click(),
    );

    expect(open.imageRectangle).toHaveBeenLastCalledWith(200, 300, 1, 1);
    expect(open.fitBounds).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

function stageDraftFixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pending = Promise.withResolvers<Response>();
  const info = {
    width: 800,
    height: 600,
    page_count: 2,
    tile_size: 256,
    min_level: 8,
    max_level: 10,
    tile_format: "png",
  };
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes("replacement/image/info?page=0")) return pending.promise;
    return Response.json(
      url.endsWith("page=1") ? { ...info, width: 444 } : info,
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  document.body.append(host);
  const root = createRoot(host);
  const apply = vi.fn();
  const cancel = vi.fn();
  const source = {
    artifact_id: "scan",
    artifact_type: "file.tiff",
    schema_version: 1,
  };
  const Pane = TIFF_ENTRY.PaneRenderer;
  const render = (id: string | null) =>
    root.render(
      <TiffWindowContext.Provider
        value={{
          edit: new Map(),
          editor:
            id === null
              ? null
              : {
                  source: { kind: "artifact", ref: source },
                  input: { ...source, artifact_id: id },
                  page: 0,
                  seed: null,
                  apply,
                  cancel,
                },
        }}
      >
        <PaneShell headerLeading="Scan" ariaLabel="Scan">
          <Pane
            workspaceId="ws"
            artifact={source}
            title="Scan"
            previewKind="tiff"
            editing={false}
            canEdit
          />
        </PaneShell>
      </TiffWindowContext.Provider>,
    );
  const button = () =>
    host.querySelector<HTMLButtonElement>('[aria-label^="Use "]');
  const width = () => host.querySelectorAll("input")[2]?.value;
  async function load() {
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });
  }
  return { root, render, load, apply, width, button, pending, info, fetchMock };
}

it("keeps focus on Next page when paging before the first overlay mounts", async () => {
  const { root, render, load, apply, width } = stageDraftFixture();
  try {
    await act(async () => render("scan"));
    const next = host.querySelector<HTMLButtonElement>(
      '[aria-label="Next page"]',
    )!;
    next.focus();
    expect(host.querySelector('[role="application"]')).toBeNull();

    await act(async () => next.click());
    await load();

    expect(width()).toBe("444");
    expect(host.querySelector('[role="application"]')).not.toBeNull();
    expect(document.activeElement).toBe(next);

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect(apply).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("waits for new dimensions after a Stage draft loses its fresh input or changes page", async () => {
  const { root, render, load, apply, width, button, pending, info, fetchMock } =
    stageDraftFixture();
  try {
    await act(async () => render("scan"));
    await load();
    expect(width()).toBe("800");
    expect(button()?.disabled).toBe(false);

    // A retained scan remains visible while its producer runs, without an editor.
    await act(async () => render(null));
    expect(button()).toBeNull();
    expect(width()).not.toBe("800");

    await act(async () => render("replacement"));
    expect(width()).not.toBe("800");
    expect(button()?.disabled ?? true).toBe(true);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        url.includes("replacement/image/info?page=0"),
      ),
    ).toBe(true);

    await act(async () =>
      pending.resolve(Response.json({ ...info, width: 200 })),
    );
    await load();
    expect(width()).toBe("200");
    expect(button()?.disabled).toBe(false);

    expect(document.activeElement).toBe(
      host.querySelector('[role="application"]'),
    );
    const next = host.querySelector<HTMLButtonElement>(
      '[aria-label="Next page"]',
    )!;
    next.focus();

    await act(async () => next.click());
    await load();
    expect(width()).toBe("444");
    expect(document.activeElement).not.toBe(
      host.querySelector('[role="application"]'),
    );

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(apply).not.toHaveBeenCalled();

    await act(async () => button()!.click());
    expect(apply).toHaveBeenCalledExactlyOnceWith(
      { page: 1, col: 0, row: 0, width: 444, height: 600 },
      true,
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("locks a nested Stage draft to its parent page, frames the area and resets only to that area", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = {
    artifact_id: "00000000-0000-4000-8000-000000000001",
    artifact_type: "file.tiff",
    schema_version: 1,
  };
  const ref = {
    ...source,
    artifact_id: "parent",
    artifact_type: "image.virtual_raster",
  };
  const parent = { page: 2, col: 100, row: 200, width: 600, height: 350 };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/parent/content"))
      return Response.json({
        source,
        steps: [{ transform_id: "image.median_denoise" }],
        window: parent,
      });
    if (url.includes("/content"))
      return Response.json({
        source,
        steps: [{ transform_id: "image.median_denoise" }],
      });
    return Response.json({
      width: 36000,
      height: 36000,
      page_count: 5,
      tile_size: 256,
      min_level: 8,
      max_level: 16,
      tile_format: "png",
    });
  });
  document.body.append(host);
  const root = createRoot(host);
  const apply = vi.fn();
  const select = vi.fn();
  const Pane = TIFF_ENTRY.PaneRenderer;
  const editor = {
    source: { kind: "artifact" as const, ref },
    input: ref,
    page: 0,
    seed: { ...parent, page: 0, col: 125, width: 100 },
    apply,
    cancel: vi.fn(),
  };
  const render = (editing: boolean) =>
    root.render(
      <TiffWindowContext.Provider
        value={{ edit: new Map(), select, editor: editing ? editor : null }}
      >
        <PaneShell headerLeading="Area" ariaLabel="Area">
          <Pane
            workspaceId="ws"
            artifact={ref}
            title="Area"
            previewKind="tiff"
            editing={false}
            canEdit
          />
        </PaneShell>
      </TiffWindowContext.Provider>,
    );
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
  try {
    await act(async () => render(false));
    await act(async () => button("Select area").click());
    expect(select).toHaveBeenCalledWith(ref, undefined, undefined, 2);

    await act(async () => render(true));
    await act(async () =>
      host.querySelector("img")?.dispatchEvent(new Event("load")),
    );
    await vi.waitFor(() => expect(open.handlers.has("open")).toBe(true));
    await act(async () => {
      open.handlers.get("open")?.();
      open.handlers.get("tile-loaded")?.();
    });

    expect(host.textContent).toContain("Page 3 of 5");
    expect(host.textContent).toContain("Original");
    expect(host.querySelector('[aria-label="Layer details"]')).not.toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[aria-label="Next page"]')
        ?.disabled,
    ).toBe(true);
    expect(open.imageRectangle).toHaveBeenCalledWith(25, 125, 750, 500);
    expect(open.fitBounds).toHaveBeenCalledOnce();
    expect(
      host.querySelector('rect[stroke-dasharray="5 4"]')?.getAttribute("width"),
    ).toBe("600");
    expect(
      host.querySelector('[role="application"]')?.getAttribute("aria-label"),
    ).toBe("Selected area, page 3. Left 125, top 200, width 100, height 350.");

    await act(async () => button("Whole area").click());
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="Use whole area"]')!
        .click(),
    );

    expect(apply).toHaveBeenCalledExactlyOnceWith(parent, true);
  } finally {
    await act(async () => root.unmount());
  }
});

describe("TIFF region changes", () => {
  const polygons = [
    [
      [10, 10],
      [60, 10],
      [60, 40],
    ],
    [
      [10, 60],
      [80, 60],
      [80, 90],
    ],
    [
      [100, 10],
      [160, 10],
      [160, 40],
    ],
  ] as const;

  /** Region 0 kept, 1 reworded, 2 new, and one of the origin's removed. */
  const changes: TiffRegionChanges = {
    method: "patch_metadata",
    summary: {
      added: 1,
      modified: 1,
      deleted: 1,
      unchanged: 1,
      base_total: 3,
      target_total: 3,
    },
    added: new Set([2]),
    modified: new Map([
      [
        1,
        {
          baseIndex: 1,
          geometryChanged: true,
          textChanged: true,
          previousText: "Mahilow",
          currentText: "Mahiloŭ",
          basePolygon: polygons[1],
        },
      ],
    ]),
    deleted: [
      {
        baseIndex: 2,
        polygon: [
          [200, 10],
          [260, 10],
          [260, 40],
        ],
        text: "Orsha",
        reason: "noise",
        mergedInto: null,
      },
    ],
  };

  const drawn = (layer: ParentNode) => [
    ...layer.querySelectorAll<SVGPolygonElement>("polygon"),
  ];

  it("marks each region by what happened to it, removed ones last", () => {
    const layer = createTiffOverlay(800, 600, polygons, undefined, {
      changes,
      onSelect: vi.fn(),
    });

    expect(drawn(layer).map((p) => p.getAttribute("data-diff"))).toEqual([
      "unchanged",
      "modified",
      "added",
      "deleted",
    ]);
    // The diff look comes from a StyleX class; selectable regions carry a
    // second class for pointer and keyboard interaction, applied by StyleX
    // rather than as inline styles.
    const classOf = (p: SVGPolygonElement) => p.getAttribute("class") ?? "";
    expect(classOf(drawn(layer)[0]!)).toContain("unchangedRegion");
    expect(classOf(drawn(layer)[1]!)).toContain("modifiedRegion");
    expect(classOf(drawn(layer)[2]!)).toContain("addedRegion");
    expect(classOf(drawn(layer)[3]!)).toContain("deletedRegion");
    expect(drawn(layer).some((p) => p.hasAttribute("fill"))).toBe(false);
    expect(drawn(layer).map((p) => p.getAttribute("vector-effect"))).toEqual(
      Array(4).fill("non-scaling-stroke"),
    );
    expect(
      drawn(layer).map((p) => p.querySelector("title")?.textContent),
    ).toEqual([
      undefined,
      "Was: Mahilow\nNow: Mahiloŭ\nShape changed",
      "Added",
      "Removed: Orsha (noise)",
    ]);
    const ghost = drawn(layer)[3];
    expect(ghost?.getAttribute("stroke-dasharray")).toBe("6 4");
    expect(ghost?.getAttribute("tabindex")).toBe("0");
    expect(ghost?.getAttribute("aria-label")).toBe("Removed: Orsha (noise)");
    // Interaction styling is a StyleX class now, not an inline style.
    expect(ghost?.style.pointerEvents).toBe("");
    expect(classOf(ghost!)).toContain("selectableRegion");
  });

  it("keeps the reading click on a region that did not change", () => {
    const onReading = vi.fn();
    const layer = createTiffOverlay(
      800,
      600,
      polygons,
      { readings: ["Minsk", "Mahiloŭ", null], onSelect: onReading },
      { changes, onSelect: vi.fn() },
    );

    drawn(layer)[0]?.dispatchEvent(new MouseEvent("click"));

    expect(onReading).toHaveBeenCalledExactlyOnceWith("Minsk");
  });

  it("opens a change from the keyboard and covers the legend with it", async () => {
    const { root } = await openedTiffView(false, {
      overlay: {
        page: 0,
        polygons,
        bounds: { col: 0, row: 0, width: 800, height: 600 },
        diff: changes,
      },
      diffControl: {
        pressed: true,
        onToggle: vi.fn(),
        status: "ready",
        summary: changes.summary,
      },
    });
    try {
      const legend = host.querySelector("[data-tiff-diff-legend]");
      expect(legend?.textContent).toBe("+1 added~1 changed−1 removed");

      await act(async () => {
        document
          .querySelector('polygon[data-diff="modified"]')
          ?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
      });

      expect(host.querySelector('[role="status"]')?.textContent).toBe(
        "Was: Mahilow\nNow: Mahiloŭ\nShape changed",
      );
      expect(host.querySelector("[data-tiff-diff-legend]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("toggles from the card's own controls", async () => {
    const onToggle = vi.fn();
    const { root } = await openedTiffView(false, {
      diffControl: { pressed: false, onToggle, status: "idle" },
    });
    try {
      const button = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Show changes"]',
      );

      await act(async () => button?.click());

      expect(button?.getAttribute("aria-pressed")).toBe("false");
      expect(onToggle).toHaveBeenCalledOnce();
      expect(host.querySelector("[data-tiff-diff-legend]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("clears the open detail panel when the diff is turned off", async () => {
    // The same object reused across renders, so a stale selectedReading would
    // match it again by reference if the state were not cleared.
    const overlayWithDiff = {
      page: 0,
      polygons,
      bounds: { col: 0, row: 0, width: 800, height: 600 },
      diff: changes,
    };
    const overlayWithoutDiff = {
      page: 0,
      polygons,
      bounds: { col: 0, row: 0, width: 800, height: 600 },
    };
    const { root } = await openedTiffView(false, {
      overlay: overlayWithDiff,
      diffControl: {
        pressed: true,
        onToggle: vi.fn(),
        status: "ready",
        summary: changes.summary,
      },
    });
    const render = (
      overlay: typeof overlayWithDiff | typeof overlayWithoutDiff,
      pressed: boolean,
    ) =>
      root.render(
        <TiffArtifactView
          workspaceId="test-space"
          artifactId="resized-tiff"
          name="Scan"
          overlay={overlay}
          diffControl={{
            pressed,
            onToggle: vi.fn(),
            status: "ready",
            summary: changes.summary,
          }}
        />,
      );
    const panelText = () =>
      host.querySelector('[role="status"]')?.textContent ?? null;
    try {
      // Open the detail panel for the modified region.
      await act(async () => {
        document
          .querySelector('polygon[data-diff="modified"]')
          ?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
      });
      expect(panelText()).toBe("Was: Mahilow\nNow: Mahiloŭ\nShape changed");

      // Turn the diff off: the overlay changes and the panel closes.
      await act(async () => render(overlayWithoutDiff, false));
      expect(panelText()).not.toBe("Was: Mahilow\nNow: Mahiloŭ\nShape changed");

      // Turn the diff back on with the same overlay object: the panel must
      // stay closed, because turning the diff off cleared the selection.
      await act(async () => render(overlayWithDiff, true));
      expect(panelText()).not.toBe("Was: Mahilow\nNow: Mahiloŭ\nShape changed");
    } finally {
      await act(async () => root.unmount());
    }
  });
});
