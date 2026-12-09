// @vitest-environment jsdom

import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MapOptions } from "maplibre-gl";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GeoRenderDescriptor } from "@/lib/api";

import { GeoMapArtifactRenderer } from "../geo-map-artifact-renderer";
import { GeoMapPreview } from "./GeoMapPreview";

const map = vi.hoisted(() => {
  const canvas = document.createElement("canvas");
  canvas.className = "maplibregl-canvas";
  return {
    canvas,
    construct: vi.fn<(options: MapOptions) => void>(),
    addControl: vi.fn(),
    fitBounds: vi.fn(),
    remove: vi.fn(),
    resize: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    resetNorthPitch: vi.fn(),
    getCanvas: () => canvas,
    on: vi.fn(),
    getLayer: vi.fn(() => undefined),
    isStyleLoaded: vi.fn(() => false),
  };
});

vi.mock("maplibre-gl", () => ({
  default: {
    Map: class {
      constructor(options: MapOptions) {
        map.construct(options);
      }
      addControl = map.addControl;
      fitBounds = map.fitBounds;
      remove = map.remove;
      resize = map.resize;
      zoomIn = map.zoomIn;
      zoomOut = map.zoomOut;
      resetNorthPitch = map.resetNorthPitch;
      getCanvas = map.getCanvas;
      on = map.on;
      getLayer = map.getLayer;
      isStyleLoaded = map.isStyleLoaded;
      getCanvasContainer = () => document.createElement("div");
    },
    AttributionControl: class {
      readonly options: { compact: boolean };
      constructor(options: { compact: boolean }) {
        this.options = options;
      }
    },
  },
}));

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({ workspace: { id: "workspace-1" } }),
}));

const DESCRIPTOR: GeoRenderDescriptor = {
  artifact_id: "map-artifact",
  kind: "map_document",
  basemap: "openstreetmap",
  initial_bounds: [30, 54, 31, 55],
  layers: [
    {
      id: "scan",
      title: "Survey scan",
      visible: true,
      opacity: 1,
      min_zoom: 0,
      max_zoom: 22,
      source: {
        kind: "raster",
        artifact_id: "scan-artifact",
        tilejson_url: "/tiles.json",
        bounds: [30, 54, 31, 55],
        attribution: "Survey office",
      },
      style: {
        kind: "raster",
        opacity: 1,
        brightness_min: 0,
        brightness_max: 1,
        contrast: 0,
        saturation: 0,
        hue: 0,
        resampling: "linear",
      },
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(view: ReactNode) {
  await act(async () => {
    root.render(
      <SWRConfig
        value={{ provider: () => new Map(), shouldRetryOnError: false }}
      >
        {view}
      </SWRConfig>,
    );
  });
}

function button(name: string, scope: Element = container) {
  return [...scope.querySelectorAll("button")].find(
    (candidate) =>
      (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
  );
}

async function click(name: string, scope?: Element) {
  const control = button(name, scope);
  if (!control) throw new Error(`Missing button "${name}"`);
  await act(async () => control.click());
}

function mockDescriptorFetch() {
  const fetchMock = vi.fn(async () => Response.json(DESCRIPTOR));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("GeoMapPreview", () => {
  it("offers camera and layer controls in a single canvas-safe strip", async () => {
    await mount(<GeoMapPreview descriptor={DESCRIPTOR} />);

    const controls = container.querySelector('[aria-label="Map controls"]');
    if (!controls) throw new Error("Missing map controls");
    expect([...controls.classList]).toEqual(
      expect.arrayContaining(["nodrag", "nowheel", "nopan"]),
    );
    expect(map.construct).toHaveBeenCalledWith(
      expect.objectContaining({ attributionControl: false }),
    );
    expect(map.addControl).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ options: { compact: true } }),
      "bottom-right",
    );

    await click("Zoom out", controls);
    await click("Zoom in", controls);
    await click("Fit descriptor bounds", controls);
    await click("Reset orientation", controls);
    expect(map.zoomOut).toHaveBeenCalledExactlyOnceWith({ duration: 200 });
    expect(map.zoomIn).toHaveBeenCalledExactlyOnceWith({ duration: 200 });
    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [30, 54],
        [31, 55],
      ],
      { padding: 28, maxZoom: 14, duration: 450 },
    );
    expect(map.resetNorthPitch).toHaveBeenCalledExactlyOnceWith({
      duration: 200,
    });

    const zoomOut = button("Zoom out", controls);
    if (!zoomOut) throw new Error("Missing zoom out");
    const forwarded = vi.fn();
    map.canvas.addEventListener("wheel", forwarded);
    const zoomWheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -48,
      clientX: 12,
      clientY: 24,
    });
    zoomOut.dispatchEvent(zoomWheel);
    expect(zoomWheel.defaultPrevented).toBe(true);
    expect(forwarded).toHaveBeenCalledTimes(1);
    const retargeted = forwarded.mock.calls[0]?.[0];
    if (!(retargeted instanceof WheelEvent)) {
      throw new Error("Map canvas did not receive the wheel");
    }
    expect(retargeted.deltaY).toBe(-48);
    expect(retargeted.clientX).toBe(12);
    expect(retargeted.clientY).toBe(24);
    map.canvas.removeEventListener("wheel", forwarded);

    const layers = button("1 layer", controls);
    const inspector = () =>
      container.querySelector('[aria-label="Map layer inspector"]');
    expect(layers?.getAttribute("aria-expanded")).toBe("false");
    expect(inspector()).toBeNull();
    await click("1 layer", controls);
    expect(layers?.getAttribute("aria-expanded")).toBe("true");
    expect(inspector()?.textContent).toContain("Survey scan");
    await click("1 layer", controls);
    expect(inspector()).toBeNull();
    expect(button("Unload interactive map", controls)).toBeUndefined();

    const shell = container.querySelector<HTMLElement>("[data-grafy-geo-map]");
    if (!shell) throw new Error("Missing map shell");
    expect(shell.draggable).toBe(false);
    const dragStart = new Event("dragstart", {
      bubbles: true,
      cancelable: true,
    });
    shell.dispatchEvent(dragStart);
    expect(dragStart.defaultPrevented).toBe(true);
  });

  it("scrolls the layer inspector and stops at the end", async () => {
    await mount(<GeoMapPreview descriptor={DESCRIPTOR} />);
    await click("1 layer");
    const inspector = container.querySelector<HTMLElement>(
      '[aria-label="Map layer inspector"]',
    );
    if (!inspector) throw new Error("Missing layer inspector");
    inspector.style.overflowY = "auto";
    let top = 20;
    Object.defineProperties(inspector, {
      scrollHeight: { value: 300 },
      clientHeight: { value: 80 },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = value;
        },
      },
    });
    const forwarded = vi.fn();
    map.canvas.addEventListener("wheel", forwarded);
    const scrolling = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 16,
    });
    inspector.dispatchEvent(scrolling);
    expect(scrolling.defaultPrevented).toBe(false);
    expect(forwarded).not.toHaveBeenCalled();

    top = 220;
    const atEnd = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 16,
    });
    inspector.dispatchEvent(atEnd);
    expect(atEnd.defaultPrevented).toBe(true);
    expect(forwarded).not.toHaveBeenCalled();
    map.canvas.removeEventListener("wheel", forwarded);
  });

  it("fills its host and resizes MapLibre when the container changes size", async () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    let notifyResize: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );

    await mount(<GeoMapPreview descriptor={DESCRIPTOR} />);

    expect(
      container.querySelector<HTMLElement>("[data-grafy-geo-map]")?.style
        .height,
    ).toBe("100%");
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      map.construct.mock.calls[0]?.[0].container,
    );
    act(() => notifyResize?.());
    expect(map.resize).toHaveBeenCalledTimes(1);

    act(() => root.render(null));
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(map.remove).toHaveBeenCalledTimes(1);
  });

  it("offers a linked card the property columns of its feature layers", async () => {
    const [scan] = DESCRIPTOR.layers;
    if (!scan) throw new Error("fixture has a scan layer");
    const pointsSource = {
      kind: "geojson" as const,
      artifact_id: "points-artifact",
      data_url:
        "/v1/workspaces/workspace-1/artifacts/points/geo/features.geojson",
      bounds: [30, 54, 31, 55] as [number, number, number, number],
      feature_count: 2,
      fields: [
        { id: "name", title: "Name", value_type: "text" as const },
        { id: "souls", title: "Souls", value_type: "integer" as const },
      ],
    };
    const descriptor: GeoRenderDescriptor = {
      ...DESCRIPTOR,
      layers: [
        scan,
        {
          ...scan,
          id: "points",
          title: "Volost centres",
          source: pointsSource,
          style: {
            kind: "vector",
            fill: { enabled: true, color: "#2563eb", opacity: 0.4 },
            line: { enabled: true, color: "#2563eb", opacity: 1, width: 2 },
            outline: { enabled: true, color: "#111827", opacity: 1, width: 1 },
            point: {
              enabled: true,
              color: "#dc2626",
              opacity: 1,
              radius: 6,
              stroke_color: "#ffffff",
              stroke_width: 1,
            },
            label: null,
          },
        },
      ],
    };
    const onFieldsChange = vi.fn();

    await mount(
      <GeoMapPreview
        descriptor={descriptor}
        interaction={{
          outgoingFields: [],
          selection: { kind: "key-selection", items: [] },
          incoming: [],
          onFieldsChange,
          onSelectionChange: vi.fn(),
          onActivityChange: vi.fn(),
        }}
      />,
    );

    expect(onFieldsChange).toHaveBeenLastCalledWith([
      { id: "name", title: "Name", valueType: "text" },
      { id: "souls", title: "Souls", valueType: "integer" },
    ]);
    const style = map.construct.mock.calls[0]?.[0].style;
    expect(
      typeof style === "object" && style?.sources["grafy-geo-source-points"],
    ).toEqual({ type: "geojson", data: `/api${pointsSource.data_url}` });
  });
});

describe("GeoMapArtifactRenderer", () => {
  type LoadProps = Pick<
    ComponentProps<typeof GeoMapArtifactRenderer>,
    "presentation" | "autoLoad"
  >;

  it.each([
    { presentation: "canvas" },
    { autoLoad: true },
  ] satisfies LoadProps[])(
    "loads immediately for %j without an unload control",
    async (props) => {
      const fetchMock = mockDescriptorFetch();
      await mount(
        <GeoMapArtifactRenderer artifact={DESCRIPTOR} mode="map" {...props} />,
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(map.construct).toHaveBeenCalledTimes(1);
      expect(button("Load interactive map")).toBeUndefined();
      expect(button("Unload interactive map")).toBeUndefined();
    },
  );

  it("loads an inspector map on demand and returns to the gate on unload", async () => {
    const fetchMock = mockDescriptorFetch();
    await mount(<GeoMapArtifactRenderer artifact={DESCRIPTOR} mode="map" />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(map.construct).not.toHaveBeenCalled();
    await click("Load interactive map");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(map.construct).toHaveBeenCalledTimes(1);
    await click("Unload interactive map");
    expect(map.remove).toHaveBeenCalledTimes(1);
    expect(button("Load interactive map")).toBeDefined();
  });

  it("holds the wheel on the gate so the page does not scroll", async () => {
    await mount(<GeoMapArtifactRenderer artifact={DESCRIPTOR} mode="map" />);
    const gate = button("Load interactive map");
    if (!gate) throw new Error("Missing load button");
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 80,
    });
    gate.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
  });

  it("crosses its blank body with the loading shine until the first render", async () => {
    await mount(<GeoMapPreview descriptor={DESCRIPTOR} />);

    expect(container.querySelector("[data-plate-shine]")).not.toBeNull();
    const onLoad = map.on.mock.calls.find(
      (call) => call[0] === "load",
    )?.[1] as unknown as (() => void) | undefined;
    if (!onLoad) throw new Error('Missing "load" handler');

    await act(async () => onLoad());
    expect(container.querySelector("[data-plate-shine]")).toBeNull();
  });

  it("shows the loading shine while the render descriptor is on its way", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    await mount(
      <GeoMapArtifactRenderer artifact={DESCRIPTOR} mode="map" autoLoad />,
    );

    expect(container.textContent).toContain("Loading GIS render descriptor");
    expect(container.querySelector("[data-plate-shine]")).not.toBeNull();
  });
});
