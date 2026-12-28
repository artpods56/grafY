// @vitest-environment jsdom

import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MapOptions } from "maplibre-gl";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GeoRenderDescriptor } from "@/lib/api";
import type {
  ViewSessionMapViewport,
  ViewSessionSelection,
} from "@/lib/api/contract";

import type {
  ArtifactLineageIncoming,
  ArtifactCardInteractionContext,
} from "../artifact-interactions";
import {
  ViewSessionPaneProvider,
  type ViewSessionPane,
} from "../presentation/view-session-context";

import { GeoMapArtifactRenderer } from "../geo-map-artifact-renderer";
import { PaneShell } from "../presentation/PaneShell";
import {
  EDIT_OVERLAY_LAYER_IDS,
  EDIT_OVERLAY_SOURCE_ID,
  type GeoMapEditOverlay,
} from "./edit-overlay";
import { GeoMapPreview, viewSessionMapCamera } from "./GeoMapPreview";
import { DEFAULT_LABEL_STYLE as DEFAULT_LABEL } from "./style-constants";

const map = vi.hoisted(() => {
  const canvas = document.createElement("canvas");
  canvas.className = "maplibregl-canvas";
  return {
    canvas,
    construct: vi.fn<(options: MapOptions) => void>(),
    addControl: vi.fn(),
    fitBounds: vi.fn(),
    easeTo: vi.fn(),
    jumpTo: vi.fn(),
    getZoom: vi.fn(() => 14),
    remove: vi.fn(),
    resize: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    resetNorthPitch: vi.fn(),
    getCanvas: () => canvas,
    on: vi.fn(),
    getLayer: vi.fn((_id: string): unknown => undefined),
    isStyleLoaded: vi.fn(() => false),
    addSource: vi.fn(),
    addLayer: vi.fn(),
    getSource: vi.fn(() => undefined),
    removeLayer: vi.fn(),
    removeSource: vi.fn(),
    moveLayer: vi.fn(),
    setFilter: vi.fn(),
    setLayerZoomRange: vi.fn(),
    setLayoutProperty: vi.fn(),
    setPaintProperty: vi.fn(),
    queryRenderedFeatures: vi.fn(
      (): Array<{
        properties: Record<string, unknown>;
        layer: { id: string };
        geometry: { type: string };
      }> => [],
    ),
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
      easeTo = map.easeTo;
      jumpTo = map.jumpTo;
      getZoom = map.getZoom;
      remove = map.remove;
      resize = map.resize;
      zoomIn = map.zoomIn;
      zoomOut = map.zoomOut;
      resetNorthPitch = map.resetNorthPitch;
      getCanvas = map.getCanvas;
      on = map.on;
      getLayer = map.getLayer;
      isStyleLoaded = map.isStyleLoaded;
      addSource = map.addSource;
      addLayer = map.addLayer;
      getSource = map.getSource;
      removeLayer = map.removeLayer;
      removeSource = map.removeSource;
      moveLayer = map.moveLayer;
      setFilter = map.setFilter;
      setLayerZoomRange = map.setLayerZoomRange;
      setLayoutProperty = map.setLayoutProperty;
      setPaintProperty = map.setPaintProperty;
      queryRenderedFeatures = map.queryRenderedFeatures;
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

const api = vi.hoisted(() => ({
  getArtifactGeoExactFeature: vi.fn(),
  queryArtifactGeoFeatures: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/artifacts")>();
  return {
    ...actual,
    getArtifactGeoExactFeature: api.getArtifactGeoExactFeature,
    queryArtifactGeoFeatures: api.queryArtifactGeoFeatures,
  };
});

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
  // `clearAllMocks` keeps implementations, so the camera starts every test at a
  // zoom of its own, and one test's override cannot leak into the next.
  map.getZoom.mockImplementation(() => 14);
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

function isVoidFunction(value: unknown): value is () => void {
  return typeof value === "function";
}

async function fireMapLoad() {
  const handler = map.on.mock.calls.find((call) => call[0] === "load")?.[1];
  if (!isVoidFunction(handler)) throw new Error('Missing "load" handler');
  await act(async () => {
    handler();
  });
}

function featureKinds(source: unknown): string[] {
  if (typeof source !== "object" || source === null || !("data" in source)) {
    throw new Error("Missing overlay source");
  }
  const data = source.data;
  if (
    typeof data !== "object" ||
    data === null ||
    !("features" in data) ||
    !Array.isArray(data.features)
  ) {
    throw new Error("Missing overlay features");
  }
  return data.features.map((feature: unknown) => {
    if (
      typeof feature !== "object" ||
      feature === null ||
      !("properties" in feature)
    ) {
      return "";
    }
    const properties = feature.properties;
    if (
      typeof properties !== "object" ||
      properties === null ||
      !("kind" in properties)
    ) {
      return "";
    }
    return typeof properties.kind === "string" ? properties.kind : "";
  });
}

type PinPointerEvent = {
  preventDefault: () => void;
  lngLat: { lng: number; lat: number };
};

function isPinPointerHandler(
  value: unknown,
): value is (event: PinPointerEvent) => void {
  return typeof value === "function";
}

type MapClickEvent = {
  point: { x: number; y: number };
  lngLat: { lng: number; lat: number };
};

function isMapClickHandler(
  value: unknown,
): value is (event: MapClickEvent) => void {
  return typeof value === "function";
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
    expect(button("1. Survey scan")?.draggable).toBe(false);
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
    ).toEqual({
      type: "geojson",
      data: `/api${pointsSource.data_url}?include_indices=1`,
    });
  });

  it("keeps the card controls and skips the edit source when no overlay is set", async () => {
    await mount(<GeoMapPreview descriptor={DESCRIPTOR} />);
    await fireMapLoad();
    expect(map.addSource).not.toHaveBeenCalled();
    expect(button("Zoom in")).toBeDefined();
    expect(button("Select")).toBeUndefined();
  });

  it("fills a pane's slot with square corners and keeps rounding on a card", async () => {
    function shellOf(scope: Element): HTMLElement {
      const shell = scope.querySelector("[data-grafy-geo-map]");
      if (!(shell instanceof HTMLElement)) {
        throw new Error("Missing map shell");
      }
      return shell;
    }

    await mount(<GeoMapPreview descriptor={DESCRIPTOR} />);
    const cardShell = shellOf(container);
    expect(cardShell.className).toContain("shell");
    expect(cardShell.className).not.toContain("paneShell");

    await mount(
      <PaneShell headerLeading="Map" ariaLabel="Map pane">
        <GeoMapPreview descriptor={DESCRIPTOR} />
      </PaneShell>,
    );
    const paneShell = shellOf(container);
    expect(paneShell.className).toContain("paneShell");
  });

  it("publishes pin tools and the edit source in a pane, with no radius switch", async () => {
    const onToolModeChange = vi.fn();
    const onMoveOrDropPin = vi.fn();
    const onPickCandidate = vi.fn();
    const editOverlay: GeoMapEditOverlay = {
      activeKey: "12",
      toolMode: "select",
      onToolModeChange,
      activePin: { lon: 30.6262, lat: 53.9507 },
      originalPin: { lon: 30.5, lat: 53.9 },
      candidates: [
        {
          id: "geonames",
          label: "Mahilyow",
          source: "geonames",
          lon: 30.35,
          lat: 53.92,
          selected: true,
        },
      ],
      // A spatial search that filters by distance opts in to the ring.
      radiusKm: 15,
      onMoveOrDropPin,
      onPickCandidate,
    };
    await mount(
      <PaneShell headerLeading="Map" ariaLabel="Map pane">
        <GeoMapPreview descriptor={DESCRIPTOR} editOverlay={editOverlay} />
      </PaneShell>,
    );
    await fireMapLoad();

    expect(container.querySelector('[aria-label="Map controls"]')).toBeNull();
    expect(button("Select")?.getAttribute("aria-keyshortcuts")).toBe("V");
    expect(button("Move pin")?.getAttribute("aria-keyshortcuts")).toBe("M");
    expect(button("Drop pin")?.getAttribute("aria-keyshortcuts")).toBe("P");
    await click("Move pin");
    expect(onToolModeChange).toHaveBeenCalledWith("move-pin");

    // The header carries no unlabeled radius pills, even while a ring shows.
    expect(container.querySelector('[aria-label="Radius circle"]')).toBeNull();
    const headerTools = container.querySelector(
      "[data-pane-slot='header-tools']",
    );
    expect(headerTools?.textContent).toContain("Layers");
    expect(headerTools?.textContent).not.toContain("km");

    expect(
      container.querySelector("[data-pane-slot='viewport-bar']")?.textContent,
    ).toContain("Moved");
    expect(
      container.querySelector("[data-pane-slot='viewport-bar']")?.textContent,
    ).toContain("30.62620, 53.95070");

    expect(map.addSource).toHaveBeenCalledWith(
      EDIT_OVERLAY_SOURCE_ID,
      expect.objectContaining({ type: "geojson" }),
    );
    expect(map.addLayer.mock.calls.map((call) => call[0]?.id)).toEqual([
      ...EDIT_OVERLAY_LAYER_IDS,
    ]);
    expect(featureKinds(map.addSource.mock.calls[0]?.[1])).toEqual([
      "radius-circle",
      "displacement-line",
      "candidate",
      "active-pin",
    ]);

    const preventDefault = vi.fn();
    const down = map.on.mock.calls.find(
      (call) => call[0] === "mousedown" && call[1] === "grafy-edit-active-pin",
    )?.[2];
    if (!isPinPointerHandler(down)) throw new Error("Missing pin drag handler");
    down({ preventDefault, lngLat: { lng: 30.1, lat: 54.2 } });
    expect(preventDefault).not.toHaveBeenCalled();

    await act(async () => {
      root.render(
        <SWRConfig
          value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
          <PaneShell headerLeading="Map" ariaLabel="Map pane">
            <GeoMapPreview
              descriptor={DESCRIPTOR}
              editOverlay={{ ...editOverlay, toolMode: "move-pin" }}
            />
          </PaneShell>
        </SWRConfig>,
      );
    });
    down({ preventDefault, lngLat: { lng: 30.1, lat: 54.2 } });
    expect(preventDefault).toHaveBeenCalledTimes(1);

    map.queryRenderedFeatures.mockReturnValueOnce([
      {
        properties: { candidateId: "geonames" },
        layer: { id: "grafy-edit-candidates" },
        geometry: { type: "Point" },
      },
    ]);
    const clickMap = map.on.mock.calls.find((call) => call[0] === "click")?.[1];
    if (!isMapClickHandler(clickMap)) {
      throw new Error("Missing map click handler");
    }
    await act(async () => {
      root.render(
        <SWRConfig
          value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
          <PaneShell headerLeading="Map" ariaLabel="Map pane">
            <GeoMapPreview
              descriptor={DESCRIPTOR}
              editOverlay={{ ...editOverlay, toolMode: "select" }}
            />
          </PaneShell>
        </SWRConfig>,
      );
    });
    await act(async () =>
      clickMap({ point: { x: 4, y: 5 }, lngLat: { lng: 31, lat: 55 } }),
    );
    expect(onPickCandidate).toHaveBeenCalledWith("geonames");

    await act(async () => {
      root.render(
        <SWRConfig
          value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
          <PaneShell headerLeading="Map" ariaLabel="Map pane">
            <GeoMapPreview
              descriptor={DESCRIPTOR}
              editOverlay={{ ...editOverlay, toolMode: "drop-pin" }}
            />
          </PaneShell>
        </SWRConfig>,
      );
    });
    await act(async () =>
      clickMap({ point: { x: 4, y: 5 }, lngLat: { lng: 31.5, lat: 55.5 } }),
    );
    expect(onMoveOrDropPin).toHaveBeenCalledWith(31.5, 55.5);
  });

  it("survives a map double that throws while installing the edit source", async () => {
    map.addSource.mockImplementationOnce(() => {
      throw new Error("style not ready");
    });
    await mount(
      <GeoMapPreview
        descriptor={DESCRIPTOR}
        editOverlay={{
          activeKey: null,
          toolMode: "select",
          onToolModeChange: () => {},
          activePin: null,
          originalPin: null,
          candidates: [],
          radiusKm: null,
          onMoveOrDropPin: () => {},
        }}
      />,
    );
    await fireMapLoad();
    expect(container.querySelector("[data-grafy-geo-map]")).not.toBeNull();
  });
});

describe.each(["card", "pane"])("GeoMapPreview layer order in a %s", (host) => {
  const [scan] = DESCRIPTOR.layers;
  if (!scan) throw new Error("fixture has a scan layer");
  const descriptor = {
    ...DESCRIPTOR,
    layers: [
      { ...scan, id: "terrain", title: "Terrain" },
      { ...scan, id: "roads", title: "Roads" },
      { ...scan, id: "labels", title: "Labels" },
    ],
  };

  beforeEach(async () => {
    const preview = <GeoMapPreview descriptor={descriptor} />;
    await mount(
      host === "pane" ? (
        <PaneShell headerLeading="Map" ariaLabel="Map pane">
          {preview}
        </PaneShell>
      ) : (
        preview
      ),
    );
    const style = map.construct.mock.calls[0]?.[0].style;
    if (!style || typeof style === "string")
      throw new Error("Missing map style");
    map.getLayer.mockImplementation((id) =>
      style.layers.find((layer) => layer.id === id),
    );
    map.isStyleLoaded.mockReturnValue(true);
    await fireMapLoad();
    await click(host === "pane" ? "Layers (3)" : "3 layers");
    map.moveLayer.mockClear();
  });

  afterEach(() => {
    map.getLayer.mockReset();
    map.isStyleLoaded.mockReset();
  });

  function inspectorRows() {
    return [
      ...container.querySelectorAll("section button[aria-expanded][title]"),
    ].map((row) => row.textContent);
  }

  it.each([
    ["Terrain", true, false],
    ["Roads", false, false],
    ["Labels", false, true],
  ] as const)(
    "only offers valid moves for %s",
    (title, downDisabled, upDisabled) => {
      const down = button(`Move ${title} down in the map stack`);
      const up = button(`Move ${title} up in the map stack`);

      expect(down?.title).toBe(`Move ${title} down in the map stack`);
      expect(down?.disabled).toBe(downDisabled);
      expect(up?.title).toBe(`Move ${title} up in the map stack`);
      expect(up?.disabled).toBe(upDisabled);
    },
  );

  it.each([
    ["Terrain", "up", ["Roads", "Terrain", "Labels"]],
    ["Roads", "down", ["Roads", "Terrain", "Labels"]],
    ["Roads", "up", ["Terrain", "Labels", "Roads"]],
    ["Labels", "down", ["Terrain", "Labels", "Roads"]],
  ] as const)(
    "moves %s %s one row and one level on the map",
    async (title, direction, drawOrder) => {
      expect(inspectorRows()).toEqual(["3. Labels", "2. Roads", "1. Terrain"]);

      await click(`Move ${title} ${direction} in the map stack`);

      expect(inspectorRows()).toEqual([
        `3. ${drawOrder[2]}`,
        `2. ${drawOrder[1]}`,
        `1. ${drawOrder[0]}`,
      ]);
      expect(map.moveLayer.mock.calls).toEqual(
        drawOrder.map((name) => [`grafy-geo-${name.toLowerCase()}-raster`]),
      );
    },
  );

  function dragEvent(type: string, clientY = 0) {
    // jsdom has no DragEvent. Give the mouse event the transfer fields used by the inspector.
    return Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientY }),
      {
        dataTransfer: { setData: vi.fn() },
      },
    );
  }

  it.each([
    ["1. Terrain", "3. Labels", "above", ["Roads", "Labels", "Terrain"]],
    ["3. Labels", "1. Terrain", "below", ["Labels", "Terrain", "Roads"]],
    ["1. Terrain", "3. Labels", "below", ["Roads", "Terrain", "Labels"]],
    ["3. Labels", "1. Terrain", "above", ["Terrain", "Labels", "Roads"]],
  ] as const)(
    "drags %s to %s and inserts it %s the target",
    (from, target, side, drawOrder) => {
      const handle = button(from);
      const row = button(target)?.closest("section");
      if (!handle || !row) throw new Error("Missing layer row");
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 100, 240, 40),
      );
      const clientY = side === "above" ? 110 : 130;
      const start = dragEvent("dragstart");
      const over = dragEvent("dragover", clientY);

      act(() => {
        handle.dispatchEvent(start);
      });
      act(() => {
        row.dispatchEvent(over);
      });

      expect(handle.draggable).toBe(true);
      expect(start.defaultPrevented).toBe(false);
      expect(over.defaultPrevented).toBe(true);
      expect(row.classList.contains(side)).toBe(true);
      expect(map.moveLayer).not.toHaveBeenCalled();

      act(() => {
        row.dispatchEvent(dragEvent("drop", clientY));
      });

      expect(row.classList.contains(side)).toBe(false);
      expect(inspectorRows()).toEqual([
        `3. ${drawOrder[2]}`,
        `2. ${drawOrder[1]}`,
        `1. ${drawOrder[0]}`,
      ]);
      expect(map.moveLayer.mock.calls).toEqual(
        drawOrder.map((name) => [`grafy-geo-${name.toLowerCase()}-raster`]),
      );
    },
  );

  it("cancels the drag without accepting a later external drop", () => {
    const handle = button("3. Labels");
    const row = button("1. Terrain")?.closest("section");
    if (!handle || !row) throw new Error("Missing layer row");
    act(() => {
      handle.dispatchEvent(dragEvent("dragstart"));
    });
    act(() => {
      row.dispatchEvent(dragEvent("dragover"));
    });

    act(() => {
      handle.dispatchEvent(dragEvent("dragend"));
    });
    const drop = dragEvent("drop");
    act(() => {
      row.dispatchEvent(drop);
    });

    expect(row.classList.contains("below")).toBe(false);
    expect(drop.defaultPrevented).toBe(false);
    expect(inspectorRows()).toEqual(["3. Labels", "2. Roads", "1. Terrain"]);
    expect(map.moveLayer).not.toHaveBeenCalled();
  });

  it("restores the original stack on Reset all", async () => {
    await click("Move Roads up in the map stack");
    map.moveLayer.mockClear();

    await click("Reset all");

    expect(inspectorRows()).toEqual(["3. Labels", "2. Roads", "1. Terrain"]);
    expect(map.moveLayer.mock.calls).toEqual([
      ["grafy-geo-terrain-raster"],
      ["grafy-geo-roads-raster"],
      ["grafy-geo-labels-raster"],
    ]);
  });
});

describe("GeoMapPreview edit camera", () => {
  const ACTIVE_PIN = { lon: 30.6262, lat: 53.9507 };
  const CANDIDATE = {
    id: "geonames",
    label: "Mahilyow",
    source: "geonames",
    lon: 30.35,
    lat: 53.92,
  };

  function editOverlayFixture(
    overrides: Partial<GeoMapEditOverlay> = {},
  ): GeoMapEditOverlay {
    return {
      activeKey: "12",
      toolMode: "select",
      onToolModeChange: () => {},
      activePin: ACTIVE_PIN,
      originalPin: { lon: 30.5, lat: 53.9 },
      candidates: [],
      radiusKm: null,
      onMoveOrDropPin: () => {},
      ...overrides,
    };
  }

  function renderEdit(editOverlay: GeoMapEditOverlay) {
    return act(async () => {
      root.render(
        <SWRConfig
          value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
          <PaneShell headerLeading="Map" ariaLabel="Map pane">
            <GeoMapPreview descriptor={DESCRIPTOR} editOverlay={editOverlay} />
          </PaneShell>
        </SWRConfig>,
      );
    });
  }

  async function mountEdit(editOverlay: GeoMapEditOverlay) {
    await renderEdit(editOverlay);
    await fireMapLoad();
  }

  function mapClickHandler() {
    const handler = map.on.mock.calls.find((call) => call[0] === "click")?.[1];
    if (!isMapClickHandler(handler)) {
      throw new Error("Missing map click handler");
    }
    return handler;
  }

  function addedLayer(id: string): Record<string, unknown> | undefined {
    const call = map.addLayer.mock.calls.find((entry) => {
      const layer = entry[0] as { id?: string } | undefined;
      return layer?.id === id;
    })?.[0];
    return typeof call === "object" && call !== null
      ? (call as Record<string, unknown>)
      : undefined;
  }

  it("pans to the active pin when the review item changes and keeps the zoom", async () => {
    await mountEdit(editOverlayFixture());
    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({
      center: [30.6262, 53.9507],
      zoom: 14,
      duration: 350,
    });
    expect(map.fitBounds).not.toHaveBeenCalled();

    await renderEdit(
      editOverlayFixture({
        activeKey: "13",
        activePin: { lon: 31.5, lat: 54.5 },
      }),
    );
    expect(map.easeTo).toHaveBeenCalledTimes(2);
    expect(map.easeTo).toHaveBeenLastCalledWith({
      center: [31.5, 54.5],
      zoom: 14,
      duration: 350,
    });
  });

  it("does not zoom in when the map already sits closer than the floor", async () => {
    map.getZoom.mockImplementation(() => 9);
    await mountEdit(editOverlayFixture());
    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({
      center: [30.6262, 53.9507],
      zoom: 11.5,
      duration: 350,
    });
  });

  it("frames the candidates instead of centering on the pin", async () => {
    await mountEdit(editOverlayFixture({ candidates: [CANDIDATE] }));
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [30.35, 53.92],
        [30.6262, 53.9507],
      ],
      { padding: 48, maxZoom: 12.5, duration: 350 },
    );
  });

  it("keeps a nearby working frame and offers an explicit frame for all candidates", async () => {
    const far = { ...CANDIDATE, id: "far", lon: 32, lat: 52.5 };
    await mountEdit(
      editOverlayFixture({
        originalPin: ACTIVE_PIN,
        candidates: [far],
        preferNearbyCandidates: true,
      }),
    );
    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.fitBounds).not.toHaveBeenCalled();

    const showAll = button("Show all candidate pins");
    if (!showAll) throw new Error("Missing show-all-candidates control");
    expect(showAll.getAttribute("data-map-show-all-candidates")).toBe("");
    await act(async () => showAll.click());
    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [ACTIVE_PIN.lon, 52.5],
        [32, ACTIVE_PIN.lat],
      ],
      { padding: 48, maxZoom: 12.5, duration: 350 },
    );

    const center = button("Center on active pin");
    if (!center) throw new Error("Missing center-active-pin control");
    await act(async () => center.click());
    expect(map.easeTo).toHaveBeenCalledTimes(2);
    expect(map.easeTo).toHaveBeenLastCalledWith({
      center: [ACTIVE_PIN.lon, ACTIVE_PIN.lat],
      zoom: 14,
      duration: 350,
    });
  });

  it("automatically frames every candidate after an explicit show-all request", async () => {
    await mountEdit(
      editOverlayFixture({
        originalPin: ACTIVE_PIN,
        candidates: [{ ...CANDIDATE, lon: 32, lat: 52.5 }],
        preferNearbyCandidates: true,
        showAllCandidates: true,
      }),
    );

    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [ACTIVE_PIN.lon, 52.5],
        [32, ACTIVE_PIN.lat],
      ],
      { padding: 48, maxZoom: 12.5, duration: 350 },
    );
  });

  it("frames the radius ring when the pin stands alone", async () => {
    await mountEdit(editOverlayFixture({ radiusKm: 15 }));
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    const bounds = map.fitBounds.mock.calls[0]?.[0] as [
      [number, number],
      [number, number],
    ];
    expect(bounds[0][0]).toBeLessThan(ACTIVE_PIN.lon);
    expect(bounds[0][1]).toBeLessThan(ACTIVE_PIN.lat);
    expect(bounds[1][0]).toBeGreaterThan(ACTIVE_PIN.lon);
    expect(bounds[1][1]).toBeGreaterThan(ACTIVE_PIN.lat);
    expect(map.fitBounds.mock.calls[0]?.[1]).toEqual({
      padding: 48,
      maxZoom: 12.5,
      duration: 350,
    });
  });

  it("leaves the camera alone when the same item's pin moves", async () => {
    await mountEdit(editOverlayFixture());
    expect(map.easeTo).toHaveBeenCalledTimes(1);

    // A drag drop writes a new pin for the same review item.
    await renderEdit(
      editOverlayFixture({ activePin: { lon: 30.9, lat: 54.1 }, radiusKm: 30 }),
    );
    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.fitBounds).not.toHaveBeenCalled();
  });

  it("draws decided pins as their own quiet layer", async () => {
    await mountEdit(
      editOverlayFixture({
        decidedPins: [
          {
            key: "9",
            lon: 30.1,
            lat: 53.8,
            status: "approved",
            label: "Minsk",
          },
          { key: "12", lon: 30.2, lat: 53.85, status: "edited" },
        ],
      }),
    );

    expect(featureKinds(map.addSource.mock.calls[0]?.[1])).toEqual([
      "displacement-line",
      "decided-pin",
      "active-pin",
    ]);
    const layer = addedLayer("grafy-edit-decided-pins");
    if (!layer) throw new Error("Missing decided pin layer");
    expect(layer["filter"]).toEqual(["==", ["get", "kind"], "decided-pin"]);
    expect(layer["paint"]).toMatchObject({
      "circle-radius": 5,
      "circle-color": [
        "match",
        ["get", "status"],
        "manual_pin",
        "#0f766e",
        "edited",
        "#0f766e",
        "#16a34a",
      ],
      "circle-opacity": 0.78,
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    });
    expect(
      map.addLayer.mock.calls
        .map((call) => (call[0] as { id?: string } | undefined)?.id)
        .indexOf("grafy-edit-decided-pins"),
    ).toBeLessThan(
      map.addLayer.mock.calls
        .map((call) => (call[0] as { id?: string } | undefined)?.id)
        .indexOf("grafy-edit-candidates"),
    );
  });

  const LOOKUP_PINS = [
    {
      id: "g1",
      label: "Gorodishche",
      source: "GeoNames",
      lon: 30.1,
      lat: 53.7,
      number: "1",
    },
    {
      id: "g2",
      label: "Gorodok",
      source: "GeoNames",
      lon: 30.9,
      lat: 54.2,
      number: "2",
      selected: true,
    },
  ];

  it("draws numbered lookup pins in their own layer, with a legend", async () => {
    await mountEdit(
      editOverlayFixture({
        lookupPins: LOOKUP_PINS,
        lookupSourceLabel: "GeoNames",
      }),
    );
    expect(featureKinds(map.addSource.mock.calls[0]?.[1])).toEqual([
      "displacement-line",
      "lookup-candidate",
      "lookup-candidate",
      "active-pin",
    ]);
    const pins = addedLayer("grafy-edit-lookup-pins");
    expect(pins?.["filter"]).toEqual([
      "==",
      ["get", "kind"],
      "lookup-candidate",
    ]);
    expect(pins?.["paint"]).toMatchObject({
      "circle-color": [
        "case",
        ["==", ["get", "selected"], true],
        "#4F46E5",
        "#ffffff",
      ],
    });
    const numbers = addedLayer("grafy-edit-lookup-pins-number");
    expect(numbers?.["layout"]).toMatchObject({
      "text-field": ["coalesce", ["to-string", ["get", "number"]], ""],
    });
    const legend = document.querySelector("[data-map-lookup-legend]");
    expect(legend?.textContent).toContain("Record");
    expect(legend?.textContent).toContain("GeoNames candidates");
  });

  it("shows no legend without lookup pins", async () => {
    await mountEdit(editOverlayFixture({ candidates: [CANDIDATE] }));
    expect(document.querySelector("[data-map-lookup-legend]")).toBeNull();
  });

  it("chooses a clicked lookup pin before a table candidate", async () => {
    const onPickLookupPin = vi.fn();
    const onPickCandidate = vi.fn();
    await mountEdit(
      editOverlayFixture({
        lookupPins: LOOKUP_PINS,
        onPickLookupPin,
        onPickCandidate,
      }),
    );
    map.queryRenderedFeatures.mockReturnValue([
      {
        properties: { kind: "lookup-candidate", candidateId: "g1" },
        layer: { id: "grafy-edit-lookup-pins" },
        geometry: { type: "Point" },
      },
    ]);
    await act(async () =>
      mapClickHandler()({
        point: { x: 4, y: 5 },
        lngLat: { lng: 31, lat: 55 },
      }),
    );
    expect(onPickLookupPin).toHaveBeenCalledWith("g1");
    expect(onPickCandidate).not.toHaveBeenCalled();
  });

  it("reports the lookup pin under the pointer, once per change", async () => {
    const onHoverLookupPin = vi.fn();
    await mountEdit(
      editOverlayFixture({ lookupPins: LOOKUP_PINS, onHoverLookupPin }),
    );
    const layerHandler = (type: string) => {
      const handler = map.on.mock.calls.find(
        (call) => call[0] === type && call[1] === "grafy-edit-lookup-pins",
      )?.[2];
      if (typeof handler !== "function") throw new Error(`no ${type} handler`);
      return handler as (event: unknown) => void;
    };
    const move = layerHandler("mousemove");
    move({ features: [{ properties: { candidateId: "g2" } }] });
    move({ features: [{ properties: { candidateId: "g2" } }] });
    expect(onHoverLookupPin).toHaveBeenCalledExactlyOnceWith("g2");
    layerHandler("mouseleave")({});
    expect(onHoverLookupPin).toHaveBeenLastCalledWith(null);
  });

  it("frames the lookup pins when the answer arrives after the record", async () => {
    await mountEdit(editOverlayFixture());
    expect(map.fitBounds).not.toHaveBeenCalled();
    await renderEdit(editOverlayFixture({ lookupPins: LOOKUP_PINS }));
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    // A hover changes no pin, so the camera stays put.
    await renderEdit(
      editOverlayFixture({
        lookupPins: LOOKUP_PINS.map((pin) => ({ ...pin, hovered: true })),
      }),
    );
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  describe("over the map's own layers", () => {
    const drawn = new Set<string>([
      ...EDIT_OVERLAY_LAYER_IDS,
      "grafy-geo-scan-raster",
    ]);

    beforeEach(() => {
      map.getLayer.mockImplementation((id: string) =>
        drawn.has(id) ? {} : undefined,
      );
      map.isStyleLoaded.mockImplementation(() => true);
    });

    afterEach(() => {
      map.getLayer.mockImplementation(() => undefined);
      map.isStyleLoaded.mockImplementation(() => false);
    });

    function movedLayerIds(): string[] {
      return map.moveLayer.mock.calls.map((call) => String(call[0]));
    }

    function expectOverlayOnTop() {
      const moved = movedLayerIds();
      expect(moved.slice(-EDIT_OVERLAY_LAYER_IDS.length)).toEqual([
        ...EDIT_OVERLAY_LAYER_IDS,
      ]);
      expect(moved.lastIndexOf("grafy-geo-scan-raster")).toBeLessThan(
        moved.length - EDIT_OVERLAY_LAYER_IDS.length,
      );
    }

    it("keeps lookup pins above a historical raster through a restack", async () => {
      await mountEdit(editOverlayFixture({ lookupPins: LOOKUP_PINS }));
      expectOverlayOnTop();

      map.moveLayer.mockClear();
      await click("Layers (2)");
      await click("Hide Survey scan");
      await click("Show Survey scan");
      expect(movedLayerIds()).toContain("grafy-geo-scan-raster");
      expectOverlayOnTop();
    });

    it("keeps a late manual focus result from replacing the active review frame", async () => {
      api.queryArtifactGeoFeatures.mockResolvedValue({
        artifact_id: "map-artifact",
        bounds: [20, 40, 35, 60],
        matched_feature_count: 1,
        source_artifact_ids: ["points-artifact"],
      });
      const incoming = [
        {
          bindingId: "binding-1",
          effects: ["focus" as const],
          sourceSelectionCount: 1,
          rows: [{ nr: "12" }],
        },
      ];
      await mount(
        <PaneShell headerLeading="Map" ariaLabel="Map pane">
          <GeoMapPreview
            descriptor={DESCRIPTOR}
            editOverlay={editOverlayFixture()}
            interaction={{
              outgoingFields: [],
              selection: { kind: "key-selection", items: [] },
              incoming,
              onFieldsChange: vi.fn(),
              onSelectionChange: vi.fn(),
              onActivityChange: vi.fn(),
            }}
          />
        </PaneShell>,
      );
      await fireMapLoad();
      await act(async () => {
        await Promise.resolve();
      });

      expect(api.queryArtifactGeoFeatures).toHaveBeenCalledTimes(1);
      expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({
        center: [ACTIVE_PIN.lon, ACTIVE_PIN.lat],
        zoom: 14,
        duration: 350,
      });
      expect(map.fitBounds).not.toHaveBeenCalled();
    });

    it("lists lookup pins by source and hides one source until Reset all", async () => {
      await mountEdit(
        editOverlayFixture({
          lookupPins: [
            ...LOOKUP_PINS,
            {
              id: "s1",
              label: "Grodzisko",
              source: "SGKP",
              lon: 30.4,
              lat: 53.9,
              number: "1",
            },
          ],
        }),
      );
      expect(
        container.querySelector("[data-lookup-overlay-inspector]"),
      ).toBeNull();
      await click("Layers (3)");
      const section = container.querySelector(
        "[data-lookup-overlay-inspector]",
      );
      expect(section?.textContent).toContain("Above all layers");
      const rows = [
        ...(section?.querySelectorAll("[data-lookup-overlay-group]") ?? []),
      ].map((row) => row.textContent);
      expect(rows).toEqual(["GeoNames2 pins", "SGKP1 pin"]);
      // Lookup pins stay above every movable layer in the inspector and on the map.
      const text = container.textContent ?? "";
      expect(text.indexOf("Lookup results")).toBeLessThan(
        text.indexOf("Survey scan"),
      );

      await click("Hide SGKP lookup pins");
      expect(button("Show SGKP lookup pins")).toBeDefined();
      expect(map.fitBounds).toHaveBeenCalledTimes(2);

      // A new answer for the record keeps the source hidden.
      map.fitBounds.mockClear();
      await renderEdit(
        editOverlayFixture({
          lookupPins: [
            {
              id: "s2",
              label: "Grodziec",
              source: "SGKP",
              lon: 30.2,
              lat: 53.8,
              number: "1",
            },
          ],
        }),
      );
      expect(map.fitBounds).not.toHaveBeenCalled();
      expect(button("Show SGKP lookup pins")).toBeDefined();
      await click("Reset all");
      expect(map.fitBounds).toHaveBeenCalledOnce();
      expect(button("Hide SGKP lookup pins")).toBeDefined();
    });
  });

  it("opens the review item behind a clicked decided pin", async () => {
    const onSelectDecidedPin = vi.fn();
    const onPickCandidate = vi.fn();
    await mountEdit(
      editOverlayFixture({ onSelectDecidedPin, onPickCandidate }),
    );
    map.queryRenderedFeatures.mockReturnValue([
      {
        properties: {
          kind: "decided-pin",
          recordKey: "77",
          status: "approved",
        },
        layer: { id: "grafy-edit-decided-pins" },
        geometry: { type: "Point" },
      },
    ]);

    await act(async () =>
      mapClickHandler()({
        point: { x: 4, y: 5 },
        lngLat: { lng: 31, lat: 55 },
      }),
    );
    expect(onSelectDecidedPin).toHaveBeenCalledWith("77");
    expect(onPickCandidate).not.toHaveBeenCalled();
  });

  it("prefers a candidate when a click lands on both markers", async () => {
    const onSelectDecidedPin = vi.fn();
    const onPickCandidate = vi.fn();
    await mountEdit(
      editOverlayFixture({ onSelectDecidedPin, onPickCandidate }),
    );
    map.queryRenderedFeatures.mockReturnValue([
      {
        properties: {
          kind: "candidate",
          candidateId: "geonames",
          recordKey: "77",
        },
        layer: { id: "grafy-edit-candidates" },
        geometry: { type: "Point" },
      },
    ]);

    await act(async () =>
      mapClickHandler()({
        point: { x: 4, y: 5 },
        lngLat: { lng: 31, lat: 55 },
      }),
    );
    expect(onPickCandidate).toHaveBeenCalledWith("geonames");
    expect(onSelectDecidedPin).not.toHaveBeenCalled();
  });

  it("ignores a decided pin click when a pin tool is armed", async () => {
    const onSelectDecidedPin = vi.fn();
    await mountEdit(
      editOverlayFixture({
        toolMode: "drop-pin",
        onMoveOrDropPin: vi.fn(),
        onSelectDecidedPin,
      }),
    );
    map.queryRenderedFeatures.mockReturnValue([
      {
        properties: {
          kind: "decided-pin",
          recordKey: "77",
          status: "approved",
        },
        layer: { id: "grafy-edit-decided-pins" },
        geometry: { type: "Point" },
      },
    ]);

    await act(async () =>
      mapClickHandler()({
        point: { x: 4, y: 5 },
        lngLat: { lng: 31, lat: 55 },
      }),
    );
    expect(onSelectDecidedPin).not.toHaveBeenCalled();
  });

  it("re-centers on the same item from the header control", async () => {
    await mountEdit(editOverlayFixture());
    expect(map.easeTo).toHaveBeenCalledTimes(1);

    const center = button("Center on active pin");
    if (!center) throw new Error("Missing center on active pin");
    expect(center.getAttribute("data-map-center-pin")).toBe("");
    await act(async () => center.click());
    expect(map.easeTo).toHaveBeenCalledTimes(2);
    expect(map.easeTo).toHaveBeenLastCalledWith({
      center: [30.6262, 53.9507],
      zoom: 14,
      duration: 350,
    });

    await renderEdit(editOverlayFixture({ activeKey: null, activePin: null }));
    expect(button("Center on active pin")).toBeUndefined();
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

describe("GeoMapPreview record lineage", () => {
  const [scan] = DESCRIPTOR.layers;
  if (!scan) throw new Error("fixture has a scan layer");
  const POINTS_URL =
    "/v1/workspaces/workspace-1/artifacts/points-artifact/geo/features.geojson";
  const LINEAGE_DESCRIPTOR: GeoRenderDescriptor = {
    ...DESCRIPTOR,
    layers: [
      scan,
      {
        ...scan,
        id: "points",
        title: "Volost centres",
        source: {
          kind: "geojson",
          artifact_id: "points-artifact",
          data_url: POINTS_URL,
          bounds: [30, 54, 31, 55],
          feature_count: 3,
          fields: [{ id: "name", title: "Name", value_type: "text" }],
        },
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
          label: { ...DEFAULT_LABEL, property: "name" },
        },
      },
    ],
  };

  function interaction(
    overrides: Partial<ArtifactCardInteractionContext> = {},
  ): ArtifactCardInteractionContext {
    return {
      outgoingFields: [],
      selection: { kind: "key-selection", items: [] },
      incoming: [],
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange: vi.fn(),
      ...overrides,
    };
  }

  function pointHit(name: string, index: number | null) {
    return {
      properties:
        index === null ? { name } : { name, __grafy_feature_index: index },
      layer: { id: "grafy-geo-points-point" },
      geometry: { type: "Point" },
    };
  }

  async function clickMap(features: ReturnType<typeof pointHit>[]) {
    map.getLayer.mockImplementation((id: string) =>
      id.startsWith("grafy-geo-points-") ? {} : undefined,
    );
    map.queryRenderedFeatures.mockReturnValueOnce(features);
    const handler = map.on.mock.calls.find((call) => call[0] === "click")?.[1];
    if (!isMapClickHandler(handler)) throw new Error("Missing click handler");
    await act(async () =>
      handler({ point: { x: 4, y: 5 }, lngLat: { lng: 30.5, lat: 54.5 } }),
    );
  }

  afterEach(() => {
    map.getLayer.mockImplementation(() => undefined);
  });

  it("publishes the clicked feature by its stored index and hides that index", async () => {
    const onLineageSelectionChange = vi.fn();
    await mount(
      <GeoMapPreview
        descriptor={LINEAGE_DESCRIPTOR}
        interaction={interaction({ onLineageSelectionChange })}
      />,
    );
    await clickMap([pointHit("Gorodishche", 2)]);

    expect(onLineageSelectionChange).toHaveBeenLastCalledWith({
      artifactId: "points-artifact",
      items: [{ kind: "feature", index: 2 }],
    });
    const panel = container.querySelector(
      '[aria-label="Selected feature details"]',
    );
    expect(panel?.textContent).toContain("Gorodishche");
    expect(panel?.textContent).not.toContain("__grafy_feature_index");
    expect(container.querySelector("[data-feature-hits]")).toBeNull();

    await clickMap([]);
    expect(onLineageSelectionChange).toHaveBeenLastCalledWith(null);
  });

  it("offers a switcher for coincident features and publishes the one chosen", async () => {
    const onLineageSelectionChange = vi.fn();
    const onSelectionChange = vi.fn();
    await mount(
      <GeoMapPreview
        descriptor={LINEAGE_DESCRIPTOR}
        interaction={interaction({
          onLineageSelectionChange,
          onSelectionChange,
        })}
      />,
    );
    await clickMap([
      pointHit("Gorodishche", 2),
      pointHit("Gorodishche", 2),
      pointHit("Gorodishche", 7),
    ]);

    const chooser = container.querySelector("[data-feature-hits]");
    expect(chooser?.textContent).toContain("Multiple features here");
    expect(chooser?.textContent).toContain("1 of 2 at this point");
    expect(onLineageSelectionChange).toHaveBeenLastCalledWith({
      artifactId: "points-artifact",
      items: [{ kind: "feature", index: 2 }],
    });

    const second = chooser?.querySelectorAll("button")[1];
    if (!second) throw new Error("Missing second feature");
    await act(async () => second.click());
    expect(onLineageSelectionChange).toHaveBeenLastCalledWith({
      artifactId: "points-artifact",
      items: [{ kind: "feature", index: 7 }],
    });
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      kind: "key-selection",
      items: [{ values: { name: "Gorodishche" } }],
    });
    expect(
      container.querySelector("[data-feature-hits]")?.textContent,
    ).toContain("2 of 2 at this point");
  });

  it("rings a followed match and eases to it once, never zooming out", async () => {
    api.getArtifactGeoExactFeature.mockResolvedValue({
      feature: {
        type: "Feature",
        geometry: { type: "Point", coordinates: [30.25, 54.75] },
        properties: {},
      },
      feature_index: 2,
      source_artifact_id: "points-artifact",
    });
    const lineageIncoming: ArtifactLineageIncoming = {
      syncMode: "follow",
      sourcePaneId: "pane-table",
      status: "resolved",
      relationship: "downstream",
      rowIndices: [],
      featureMatches: [
        {
          artifactId: "points-artifact",
          layerId: null,
          featureIndex: 2,
          roles: [],
        },
        // Another map's feature is not this map's to fetch.
        {
          artifactId: "elsewhere",
          layerId: "other-layer",
          featureIndex: 9,
          roles: [],
        },
      ],
      regionIndices: [],
    };
    const linked = interaction({ lineageIncoming });
    await mount(
      <GeoMapPreview descriptor={LINEAGE_DESCRIPTOR} interaction={linked} />,
    );
    await fireMapLoad();
    await act(async () => {
      await Promise.resolve();
    });

    expect(api.getArtifactGeoExactFeature).toHaveBeenCalledTimes(1);
    expect(api.getArtifactGeoExactFeature).toHaveBeenCalledWith(
      "workspace-1",
      "points-artifact",
      2,
      expect.any(AbortSignal),
    );
    expect(map.addSource).toHaveBeenCalledWith(
      "grafy-lineage-highlight",
      expect.objectContaining({ type: "geojson" }),
    );
    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenCalledWith({
      center: [30.25, 54.75],
      zoom: 14,
      duration: 350,
    });

    await mount(
      <GeoMapPreview
        descriptor={LINEAGE_DESCRIPTOR}
        interaction={interaction({ lineageIncoming })}
      />,
    );
    expect(map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("keeps the active review frame when its own late lineage polygon arrives", async () => {
    api.getArtifactGeoExactFeature.mockResolvedValue({
      feature: {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [29, 52],
              [33, 52],
              [33, 56],
              [29, 56],
              [29, 52],
            ],
          ],
        },
        properties: {},
      },
      feature_index: 2,
      source_artifact_id: "points-artifact",
    });
    const lineageIncoming: ArtifactLineageIncoming = {
      syncMode: "follow",
      sourcePaneId: "pane-table",
      status: "resolved",
      relationship: "downstream",
      rowIndices: [],
      featureMatches: [
        {
          artifactId: "points-artifact",
          layerId: null,
          featureIndex: 2,
          roles: [],
        },
      ],
      regionIndices: [],
    };
    const activeReview: GeoMapEditOverlay = {
      reviewPaneId: "pane-table",
      activeKey: "12",
      toolMode: "select",
      onToolModeChange: () => {},
      activePin: { lon: 30.6262, lat: 53.9507 },
      originalPin: { lon: 30.6262, lat: 53.9507 },
      candidates: [],
      radiusKm: null,
      onMoveOrDropPin: () => {},
    };
    await mount(
      <GeoMapPreview
        descriptor={LINEAGE_DESCRIPTOR}
        editOverlay={activeReview}
        interaction={interaction({ lineageIncoming })}
      />,
    );
    await fireMapLoad();
    await act(async () => {
      await Promise.resolve();
    });

    expect(map.addSource).toHaveBeenCalledWith(
      "grafy-lineage-highlight",
      expect.objectContaining({ type: "geojson" }),
    );
    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({
      center: [30.6262, 53.9507],
      zoom: 14,
      duration: 350,
    });
    expect(map.fitBounds).not.toHaveBeenCalled();
  });

  it("lets a followed lineage move a stationary reference map", async () => {
    api.getArtifactGeoExactFeature.mockResolvedValue({
      feature: {
        type: "Feature",
        geometry: { type: "Point", coordinates: [30.25, 54.75] },
        properties: {},
      },
      feature_index: 2,
      source_artifact_id: "points-artifact",
    });
    const lineageIncoming: ArtifactLineageIncoming = {
      syncMode: "follow",
      sourcePaneId: "pane-table",
      status: "resolved",
      relationship: "downstream",
      rowIndices: [],
      featureMatches: [
        {
          artifactId: "points-artifact",
          layerId: null,
          featureIndex: 2,
          roles: [],
        },
      ],
      regionIndices: [],
    };
    const stationaryReview: GeoMapEditOverlay = {
      stationary: true,
      reviewPaneId: "pane-table",
      activeKey: "12",
      toolMode: "select",
      onToolModeChange: () => {},
      activePin: { lon: 30.6262, lat: 53.9507 },
      originalPin: { lon: 30.6262, lat: 53.9507 },
      candidates: [],
      radiusKm: null,
      onMoveOrDropPin: () => {},
    };
    await mount(
      <GeoMapPreview
        descriptor={LINEAGE_DESCRIPTOR}
        editOverlay={stationaryReview}
        interaction={interaction({ lineageIncoming })}
      />,
    );
    await fireMapLoad();
    await act(async () => {
      await Promise.resolve();
    });

    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({
      center: [30.25, 54.75],
      zoom: 14,
      duration: 350,
    });
  });

  it("rings a pinned match without moving the camera", async () => {
    api.getArtifactGeoExactFeature.mockResolvedValue({
      feature: {
        type: "Feature",
        geometry: { type: "Point", coordinates: [30.25, 54.75] },
        properties: {},
      },
      feature_index: 2,
      source_artifact_id: "points-artifact",
    });
    await mount(
      <GeoMapPreview
        descriptor={LINEAGE_DESCRIPTOR}
        interaction={interaction({
          lineageIncoming: {
            syncMode: "pinned",
            sourcePaneId: "pane-table",
            status: "resolved",
            relationship: "downstream",
            rowIndices: [],
            featureMatches: [
              {
                artifactId: "points-artifact",
                layerId: null,
                featureIndex: 2,
                roles: [],
              },
            ],
            regionIndices: [],
          },
        })}
      />,
    );
    await fireMapLoad();
    await act(async () => {
      await Promise.resolve();
    });
    expect(map.addSource).toHaveBeenCalledWith(
      "grafy-lineage-highlight",
      expect.anything(),
    );
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.fitBounds).not.toHaveBeenCalled();
  });
});

describe("GeoMapPreview View Session follow", () => {
  const [scan] = DESCRIPTOR.layers;
  if (!scan) throw new Error("fixture has a scan layer");
  const SESSION_DESCRIPTOR: GeoRenderDescriptor = {
    ...DESCRIPTOR,
    layers: [
      {
        ...scan,
        id: "points",
        title: "Volost centres",
        source: {
          kind: "geojson",
          artifact_id: "points-artifact",
          data_url:
            "/v1/workspaces/workspace-1/artifacts/points-artifact/geo/features.geojson",
          bounds: [30, 54, 31, 55],
          feature_count: 3,
          fields: [{ id: "name", title: "Name", value_type: "text" }],
        },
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
          label: { ...DEFAULT_LABEL, property: "name" },
        },
      },
    ],
  };

  function pane(
    revision: number,
    viewport: ViewSessionMapViewport | null,
    selection?: ViewSessionSelection | null,
  ): ViewSessionPane {
    return {
      session_id: "session-1",
      revision,
      pane_id: "pane-map",
      selection: selection ?? null,
      filters: [],
      candidates: null,
      viewport,
    };
  }

  it("converts a session map viewport into camera parameters", () => {
    expect(
      viewSessionMapCamera({
        kind: "map",
        center: [30.5, 54.5],
        zoom: 12,
        bearing: 90,
      }),
    ).toEqual({ center: [30.5, 54.5], zoom: 12, bearing: 90 });
    expect(
      viewSessionMapCamera({
        kind: "map",
        center: [1, 2],
        zoom: 3,
      } as unknown as ViewSessionMapViewport),
    ).toEqual({ center: [1, 2], zoom: 3, bearing: 0 });
    expect(
      viewSessionMapCamera({
        kind: "map",
        center: [Number.NaN, 2],
        zoom: 3,
        bearing: 0,
      }),
    ).toBeNull();
    expect(
      viewSessionMapCamera({
        kind: "map",
        center: [1, 2],
        zoom: Number.POSITIVE_INFINITY,
        bearing: 0,
      }),
    ).toBeNull();
  });

  it("jumps to each new revision once and never after the person pans", async () => {
    const paneAt = (revision: number, viewport: ViewSessionMapViewport) => (
      <ViewSessionPaneProvider value={pane(revision, viewport)}>
        <GeoMapPreview descriptor={DESCRIPTOR} />
      </ViewSessionPaneProvider>
    );
    await mount(
      paneAt(1, { kind: "map", center: [10, 20], zoom: 5, bearing: 90 }),
    );
    await fireMapLoad();
    expect(map.jumpTo).toHaveBeenCalledTimes(1);
    expect(map.jumpTo).toHaveBeenCalledWith({
      center: [10, 20],
      zoom: 5,
      bearing: 90,
    });

    // The same revision re-rendered — the person has panned since — must not
    // pull the camera back.
    await mount(
      paneAt(1, { kind: "map", center: [-70, 0], zoom: 2, bearing: 0 }),
    );
    expect(map.jumpTo).toHaveBeenCalledTimes(1);

    // A new revision is a new instruction, applied immediately and whole.
    await mount(
      paneAt(2, { kind: "map", center: [-70, 0], zoom: 2, bearing: 0 }),
    );
    expect(map.jumpTo).toHaveBeenCalledTimes(2);
    expect(map.jumpTo).toHaveBeenLastCalledWith({
      center: [-70, 0],
      zoom: 2,
      bearing: 0,
    });
  });

  it("rings the session's selected features without moving the camera", async () => {
    api.getArtifactGeoExactFeature.mockResolvedValue({
      feature: {
        type: "Feature",
        geometry: { type: "Point", coordinates: [30.25, 54.75] },
        properties: {},
      },
      feature_index: 2,
      source_artifact_id: "points-artifact",
    });
    await mount(
      <ViewSessionPaneProvider
        value={pane(3, null, {
          artifact_id: "points-artifact",
          items: [{ kind: "feature", index: 2 }],
        })}
      >
        <GeoMapPreview descriptor={SESSION_DESCRIPTOR} />
      </ViewSessionPaneProvider>,
    );
    await fireMapLoad();
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.getArtifactGeoExactFeature).toHaveBeenCalledWith(
      "workspace-1",
      "points-artifact",
      2,
      expect.any(AbortSignal),
    );
    expect(map.addSource).toHaveBeenCalledWith(
      "grafy-lineage-highlight",
      expect.anything(),
    );
    // Ringing is read-only: no camera, and no other artifact's features.
    expect(map.jumpTo).not.toHaveBeenCalled();
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.fitBounds).not.toHaveBeenCalled();
  });

  it("ignores a session selection that names a different artifact", async () => {
    await mount(
      <ViewSessionPaneProvider
        value={pane(4, null, {
          artifact_id: "elsewhere-artifact",
          items: [{ kind: "feature", index: 2 }],
        })}
      >
        <GeoMapPreview descriptor={SESSION_DESCRIPTOR} />
      </ViewSessionPaneProvider>,
    );
    await fireMapLoad();
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.getArtifactGeoExactFeature).not.toHaveBeenCalled();
    expect(map.addSource).not.toHaveBeenCalledWith(
      "grafy-lineage-highlight",
      expect.anything(),
    );
  });
});
