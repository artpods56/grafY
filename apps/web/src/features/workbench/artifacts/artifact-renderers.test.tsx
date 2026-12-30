// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pickSelectOption } from "@/components/ui/select.test-helpers";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const maplibreMock = vi.hoisted(() => {
  const instances: Array<Record<string, unknown>> = [];

  class MapMock {
    options: Record<string, unknown>;
    addControl = vi.fn();
    canvas = document.createElement("canvas");
    canvasContainer = document.createElement("div");
    eventListeners: Record<
      string,
      Array<(event: Record<string, unknown>) => void>
    > = {};
    fitBounds = vi.fn();
    getCanvas = vi.fn(() => this.canvas);
    getCanvasContainer = vi.fn(() => this.canvasContainer);
    getZoom = vi.fn(() => 12);
    getMinZoom = vi.fn(() => 0);
    getMaxZoom = vi.fn(() => 22);
    getLayer: ReturnType<typeof vi.fn>;
    getSource = vi.fn(() => ({}));
    isStyleLoaded = vi.fn(() => true);
    moveLayer = vi.fn();
    queryRenderedFeatures = vi.fn((): Array<Record<string, unknown>> => []);
    querySourceFeatures = vi.fn((): Array<Record<string, unknown>> => []);
    remove = vi.fn();
    resize = vi.fn();
    setLayerZoomRange = vi.fn();
    setLayoutProperty = vi.fn();
    setPaintProperty = vi.fn();
    setFilter = vi.fn();
    unproject = vi.fn(() => ({ lng: 19.93821, lat: 50.06143 }));

    constructor(options: Record<string, unknown>) {
      this.options = options;
      const style = options.style as { layers?: Array<{ id: string }> };
      const layerIds = new Set((style.layers ?? []).map((layer) => layer.id));
      this.getLayer = vi.fn((id: string) =>
        layerIds.has(id) ? { id } : undefined,
      );
      instances.push(this as unknown as Record<string, unknown>);
    }

    emit(event: string, payload: Record<string, unknown>) {
      for (const callback of this.eventListeners[event] ?? []) {
        callback(payload);
      }
    }

    on(event: string, callback: (event: Record<string, unknown>) => void) {
      this.eventListeners[event] ??= [];
      this.eventListeners[event].push(callback);
      if (event === "load") callback({});
      return this;
    }
  }

  return { instances, MapMock };
});

vi.mock("maplibre-gl", () => ({
  default: {
    Map: maplibreMock.MapMock,
    AttributionControl: class AttributionControl {},
    workerUrl: "",
  },
}));

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({
    workspace: {
      id: "workspace-1",
      slug: "team",
      name: "Local",
      kind: "personal",
      role: "owner",
      capabilities: [],
    },
    workspaces: [],
    refreshWorkspaces: async () => undefined,
  }),
}));

import type {
  ArtifactSummary,
  GeoRenderDescriptor,
  TablePage,
} from "@/lib/api";
import {
  TableFiltersContext,
  usePaneFilters,
} from "./artifact-renderers/table/pane-filters";
import { ViewSessionPaneProvider } from "./presentation/view-session-context";
import { TableArtifactRenderer } from "./artifact-renderers/table-renderer";
import { TableColumnPicker } from "./artifact-renderers/table/column-picker";
import type { PaneChromeSlots } from "./presentation/chrome-types";
import { PaneChromeProvider } from "./presentation/pane-chrome-context";
import { GeoMapArtifactRenderer } from "./geo-map-artifact-renderer";
import type { ArtifactCardInteractionContext } from "./artifact-interactions";

const MAP_ARTIFACT: ArtifactSummary = {
  artifact_id: "map-artifact",
  artifact_type: "geo.map_document",
  schema_version: 1,
  content_type: "application/json",
  content_url: "./artifacts/map-artifact/content",
};

const GEO_RENDER_DESCRIPTOR: GeoRenderDescriptor = {
  artifact_id: "map-artifact",
  kind: "map_document",
  basemap: "openstreetmap",
  initial_bounds: [-12, 35, 22, 61],
  layers: [
    {
      id: "orthophoto",
      title: "Orthophoto",
      visible: true,
      opacity: 1,
      min_zoom: 2,
      max_zoom: 18,
      source: {
        kind: "raster",
        artifact_id: "orthophoto-artifact",
        tilejson_url:
          "/v1/artifacts/orthophoto-artifact/geo/raster/tilejson.json",
        bounds: [100, 10, 110, 20],
        attribution: "City survey",
      },
      style: {
        kind: "raster",
        opacity: 0.8,
        brightness_min: 0,
        brightness_max: 1,
        contrast: 0,
        saturation: 0,
        hue: 0,
        resampling: "linear",
      },
    },
    {
      id: "elevation",
      title: "Elevation",
      visible: true,
      opacity: 0.8,
      min_zoom: 0,
      max_zoom: 16,
      source: {
        kind: "raster",
        artifact_id: "raster-artifact",
        tilejson_url: "/v1/artifacts/raster-artifact/geo/raster/tilejson.json",
        bounds: [-5, 40, 10, 55],
        attribution: "Survey office",
      },
      style: {
        kind: "raster",
        opacity: 0.9,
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

const TABLE_ARTIFACT: ArtifactSummary = {
  artifact_id: "table-artifact",
  artifact_type: "table.data",
  schema_version: 1,
  content_type: "application/json",
  content_url: "./artifacts/table-artifact/content",
};

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  maplibreMock.instances.length = 0;
});

describe("Table artifact rendering", () => {
  async function renderTablePage(page: TablePage, mode = "table") {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(page))),
    );
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(TableArtifactRenderer, {
            artifact: TABLE_ARTIFACT,
            mode,
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const markup = container.innerHTML;
    await act(async () => root.unmount());
    return markup;
  }

  /** Renders the table inside a pane and returns its body and its chrome. */
  async function renderTableInPane(page: TablePage) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(page))),
    );
    let slots: PaneChromeSlots = {};
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <SWRConfig
          value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
          <PaneChromeProvider
            setSlots={(next) => {
              slots = next;
            }}
          >
            <TableArtifactRenderer artifact={TABLE_ARTIFACT} mode="table" />
          </PaneChromeProvider>
        </SWRConfig>,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // Unmounting clears the pane's chrome, so read it first.
    const markup = container.innerHTML;
    const published = slots;
    await act(async () => root.unmount());
    return { markup, slots: published };
  }

  function rowsPage(totalRows: number, shownRows: number): TablePage {
    return {
      columns: [
        { id: "name", title: "Name", value_type: "text" },
        { id: "count", title: "Count", value_type: "integer" },
      ],
      rows: Array.from({ length: shownRows }, (_, index) => ({
        name: {
          display: `Row ${index}`,
          truncated: false,
          original_length: null,
        },
        count: { display: index, truncated: false, original_length: null },
      })),
      offset: 0,
      limit: 50,
      total_rows: totalRows,
      column_offset: 0,
      column_limit: 25,
      total_columns: 2,
    };
  }

  it("in a pane, draws no footer and no column types for a one-page table", async () => {
    const { markup, slots } = await renderTableInPane(rowsPage(5, 5));

    expect(slots.headerTools).toBeTruthy();
    expect(slots.viewportBar ?? null).toBeNull();
    expect(markup).not.toContain(">integer</span>");
    expect(markup).toContain('title="Count (integer)"');
  });

  it("draws the column picker as an icon, with a count only when columns are hidden", () => {
    const columns = Array.from({ length: 8 }, (_, index) => ({
      id: `c${index}`,
      title: `Column ${index}`,
      value_type: "text" as const,
    }));
    const picker = (visible: number) =>
      renderToStaticMarkup(
        createElement(TableColumnPicker, {
          columns,
          visibleColumnIds: columns
            .slice(0, visible)
            .map((column) => column.id),
          onToggleColumn: () => {},
        }),
      );

    expect(picker(8)).not.toContain("8/8");
    expect(picker(8)).not.toContain("Columns<");
    expect(picker(6)).toContain("6/8");
    expect(picker(6)).toContain(
      'title="Choose visible columns: 6 of 8 columns shown"',
    );
  });

  it("in a pane, keeps the footer once the table has a second page", async () => {
    const { slots } = await renderTableInPane(rowsPage(102, 50));

    expect(slots.viewportBar?.pagination?.label).toBe("1–50 of 102");
    expect(slots.viewportBar?.statusText).toBeUndefined();
  });

  it("renders a loading state before the first page arrives", () => {
    const markup = renderToStaticMarkup(
      createElement(TableArtifactRenderer, {
        artifact: TABLE_ARTIFACT,
        mode: "table",
      }),
    );
    expect(markup).toContain("Loading table page");
  });

  it("renders one server page and preserves duplicate display titles", async () => {
    const page: TablePage = {
      columns: [
        { id: "column_1", title: "name", value_type: "text" },
        { id: "column_2", title: "name", value_type: "integer" },
      ],
      rows: [
        {
          column_1: {
            display: "Invoice",
            truncated: false,
            original_length: null,
          },
          column_2: { display: 42, truncated: false, original_length: null },
        },
        {
          column_1: { display: null, truncated: false, original_length: null },
          column_2: { display: 7, truncated: false, original_length: null },
        },
      ],
      offset: 0,
      limit: 50,
      total_rows: 102,
      column_offset: 0,
      column_limit: 25,
      total_columns: 2,
    };

    const markup = await renderTablePage(page);
    expect(markup).toContain('aria-label="Table preview"');
    expect(markup).toContain(">102</span>");
    expect(markup).toContain(">rows</span>");
    expect(markup.match(/>name<\/span>/g)).toHaveLength(2);
    expect(markup).toContain(">Invoice</td>");
    expect(markup).toContain(">—</td>");
    expect(markup).toContain("1–2 of 102");
    expect(markup).toContain("Page 1 of 3");
    expect(markup).toContain('aria-label="Choose visible table columns"');
    expect(markup).not.toContain("Next columns");
  });

  it("renders a useful empty state for zero-row tables", async () => {
    const page: TablePage = {
      columns: [{ id: "column_1", title: "id", value_type: "integer" }],
      rows: [],
      offset: 0,
      limit: 50,
      total_rows: 0,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    const markup = await renderTablePage(page);

    expect(markup).toContain("This table has no rows");
    expect(markup).toContain(">0</span>");
    expect(markup).toContain("No rows");
  });

  it("renders only bounded cell previews and makes full retrieval explicit", async () => {
    const page: TablePage = {
      columns: [{ id: "geometry", title: "Geometry", value_type: "text" }],
      rows: [
        {
          geometry: {
            display: "MULTIPOLYGON (((preview…",
            truncated: true,
            original_length: 125_000,
          },
        },
      ],
      offset: 0,
      limit: 50,
      total_rows: 1,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    const markup = await renderTablePage(page);

    expect(markup).toContain("MULTIPOLYGON (((preview…");
    expect(markup).toContain("Preview truncated; click to inspect");
    expect(markup).not.toContain("125000");
    expect(markup).toContain(">Download<");
    expect(markup).not.toContain("Download JSON");
  });

  it("downloads the complete table as CSV or JSON from one menu", async () => {
    const page: TablePage = {
      columns: [{ id: "column_1", title: "name", value_type: "text" }],
      rows: [
        {
          column_1: {
            display: "Invoice",
            truncated: false,
            original_length: null,
          },
        },
      ],
      offset: 0,
      limit: 50,
      total_rows: 1,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(page))),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            SWRConfig,
            { value: { provider: () => new Map(), shouldRetryOnError: false } },
            createElement(TableArtifactRenderer, {
              artifact: TABLE_ARTIFACT,
              mode: "table",
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const trigger = [...container.querySelectorAll("button")].find(
        (element) => element.textContent === "Download",
      );
      if (!trigger) throw new Error("No download trigger in the table toolbar");
      await act(async () => {
        trigger.click();
      });
      const items = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ];
      expect(items.map((item) => item.textContent)).toEqual([
        "Download CSV",
        "Download JSON",
      ]);
      const downloads: string[] = [];
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(function (this: HTMLAnchorElement) {
          expect(this.hasAttribute("download")).toBe(true);
          downloads.push(this.getAttribute("href") ?? "");
        });
      try {
        await act(async () => {
          items[0]!.click();
        });
        expect(downloads).toEqual([
          "/api/v1/workspaces/workspace-1/artifacts/table-artifact/download?format=csv",
        ]);
      } finally {
        click.mockRestore();
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("keeps row navigation and column visibility available in raw mode", async () => {
    const page: TablePage = {
      columns: [{ id: "value", title: "Value", value_type: "text" }],
      rows: [
        {
          value: { display: "first", truncated: false, original_length: null },
        },
      ],
      offset: 0,
      limit: 50,
      total_rows: 75,
      column_offset: 0,
      column_limit: 25,
      total_columns: 30,
    };
    const markup = await renderTablePage(page, "raw");

    expect(markup).toContain("total_rows");
    expect(markup).toContain('aria-label="Next page"');
    expect(markup).toContain('aria-label="Choose visible table columns"');
    expect(markup).not.toContain("Next columns");
  });

  it("keeps the previous page and recovery controls when the next page fails", async () => {
    const page: TablePage = {
      columns: [{ id: "value", title: "Value", value_type: "text" }],
      rows: Array.from({ length: 50 }, (_, index) => ({
        value: {
          display: index === 0 ? "still visible" : `row ${index + 1}`,
          truncated: false,
          original_length: null,
        },
      })),
      offset: 0,
      limit: 50,
      total_rows: 75,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(page))
      .mockResolvedValueOnce(jsonResponse(page))
      .mockRejectedValueOnce(new Error("page unavailable"));
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(TableArtifactRenderer, {
            artifact: TABLE_ARTIFACT,
            mode: "table",
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const nextButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Next page"]',
    );
    expect(nextButton).toBeDefined();
    await act(async () => {
      nextButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2]![0])).toContain("offset=50");
    expect(container.textContent).toContain("still visible");
    expect(container.textContent).toContain("previous page is still available");
    const previousButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Previous page"]',
    );
    expect(previousButton?.disabled).toBe(false);
    await act(async () => root.unmount());
  });

  it("retrieves a full cell only after the truncated preview is activated", async () => {
    const page: TablePage = {
      columns: [{ id: "geometry/wkt", title: "Geometry", value_type: "text" }],
      rows: [
        {
          "geometry/wkt": {
            display: "MULTIPOLYGON (((preview…",
            truncated: true,
            original_length: 125_000,
          },
        },
      ],
      offset: 0,
      limit: 50,
      total_rows: 1,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/table/cell?")
        ? {
            row_index: 0,
            column_id: "geometry/wkt",
            value: "MULTIPOLYGON (((complete geometry)))",
            encoding: "native",
          }
        : page;
      return Promise.resolve(jsonResponse(body));
    });
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(TableArtifactRenderer, {
            artifact: TABLE_ARTIFACT,
            mode: "table",
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const previewButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("MULTIPOLYGON"),
    );
    expect(previewButton).toBeDefined();
    await act(async () => {
      previewButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2]![0])).toContain(
      "/table/cell?row_index=0&column_id=geometry%2Fwkt",
    );
    expect(container.querySelector("textarea")?.value).toBe(
      "MULTIPOLYGON (((complete geometry)))",
    );
    await act(async () => root.unmount());
  });

  it("queries linked filters and emits mapped scalar values for a selected row", async () => {
    const page: TablePage = {
      columns: [
        { id: "place", title: "Place", value_type: "text" },
        { id: "district", title: "District", value_type: "text" },
      ],
      rows: [
        {
          place: {
            display: "Belynichi",
            truncated: false,
            original_length: null,
          },
          district: {
            display: "Mohilev",
            truncated: false,
            original_length: null,
          },
        },
      ],
      row_indices: [7],
      highlighted_row_indices: [7],
      offset: 0,
      limit: 50,
      total_rows: 1,
      column_offset: 0,
      column_limit: 25,
      total_columns: 2,
    };
    let releaseCells: (() => void) | undefined;
    const cellsReady = new Promise<void>((resolve) => {
      releaseCells = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/table/schema")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                columns: page.columns,
                total_rows: 1,
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        }
        if (url.includes("/table/cell?")) {
          const columnId = new URL(url, "http://test.local").searchParams.get(
            "column_id",
          );
          return cellsReady.then(
            () =>
              new Response(
                JSON.stringify({
                  row_index: 7,
                  column_id: columnId,
                  value: columnId === "place" ? "Belynichi" : "Mohilev",
                  encoding: "native",
                }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              ),
          );
        }
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toMatchObject({
          filter_groups: [
            {
              rows: [{ values: { status: "accepted" } }],
            },
          ],
        });
        return Promise.resolve(jsonResponse(page));
      });
    vi.stubGlobal("fetch", fetchMock);
    const onSelectionChange = vi.fn();
    const onFieldsChange = vi.fn();
    const onActivityChange = vi.fn();
    const interaction: ArtifactCardInteractionContext = {
      outgoingFields: ["place", "district"],
      selection: { kind: "key-selection", items: [] },
      incoming: [
        {
          bindingId: "binding-1",
          effects: ["filter", "highlight"],
          sourceSelectionCount: 1,
          rows: [{ status: "accepted" }],
        },
      ],
      onFieldsChange,
      onSelectionChange,
      onActivityChange,
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(TableArtifactRenderer, {
            artifact: TABLE_ARTIFACT,
            mode: "table",
            interaction,
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/table/query"),
      ),
    ).toBe(true);
    expect(onFieldsChange).toHaveBeenCalledWith([
      { id: "place", title: "Place", valueType: "text" },
      { id: "district", title: "District", valueType: "text" },
    ]);
    const row = container.querySelector("tbody tr");
    expect(row?.getAttribute("aria-selected")).toBe("false");
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 220));
    });
    expect(onActivityChange).toHaveBeenLastCalledWith({
      state: "working",
      title: "Reading selected row",
      message: "Loading mapped values from row 8.",
    });
    await act(async () => {
      releaseCells?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSelectionChange).toHaveBeenCalledWith({
      kind: "key-selection",
      items: [
        {
          sourceIndex: 7,
          values: { place: "Belynichi", district: "Mohilev" },
        },
      ],
    });
    expect(onActivityChange).toHaveBeenLastCalledWith(null);
    await act(async () => root.unmount());
  });

  it("lets the latest row click win when an earlier cell read is still pending", async () => {
    const page: TablePage = {
      columns: [{ id: "place", title: "Place", value_type: "text" }],
      rows: [
        {
          place: {
            display: "First place",
            truncated: false,
            original_length: null,
          },
        },
        {
          place: {
            display: "Second place",
            truncated: false,
            original_length: null,
          },
        },
      ],
      row_indices: [0, 1],
      highlighted_row_indices: [],
      offset: 0,
      limit: 50,
      total_rows: 2,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/table/schema")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                columns: page.columns,
                total_rows: 2,
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        }
        if (url.includes("/table/cell?")) {
          const rowIndex = Number(
            new URL(url, "http://test.local").searchParams.get("row_index"),
          );
          if (rowIndex === 0) {
            return new Promise<Response>((_, reject) => {
              const rejectAborted = () =>
                reject(new DOMException("Aborted", "AbortError"));
              if (init?.signal?.aborted) {
                rejectAborted();
              } else {
                init?.signal?.addEventListener("abort", rejectAborted, {
                  once: true,
                });
              }
            });
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                row_index: 1,
                column_id: "place",
                value: "Second place",
                encoding: "native",
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        }
        return Promise.resolve(jsonResponse(page));
      });
    vi.stubGlobal("fetch", fetchMock);
    const onSelectionChange = vi.fn();
    const interaction: ArtifactCardInteractionContext = {
      outgoingFields: ["place"],
      selection: { kind: "key-selection", items: [] },
      incoming: [],
      onFieldsChange: vi.fn(),
      onSelectionChange,
      onActivityChange: vi.fn(),
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(TableArtifactRenderer, {
            artifact: TABLE_ARTIFACT,
            mode: "table",
            interaction,
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const rows = container.querySelectorAll("tbody tr");
    await act(async () => {
      rows[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      rows[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({
      kind: "key-selection",
      items: [
        {
          sourceIndex: 1,
          values: { place: "Second place" },
        },
      ],
    });
    await act(async () => root.unmount());
  });

  it("emits integer-encoded cells as numbers so linked tables can match", async () => {
    const page: TablePage = {
      columns: [{ id: "parcel_id", title: "Parcel ID", value_type: "integer" }],
      rows: [
        {
          parcel_id: {
            display: "12",
            truncated: false,
            original_length: null,
          },
        },
      ],
      row_indices: [0],
      highlighted_row_indices: [],
      offset: 0,
      limit: 50,
      total_rows: 1,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/table/schema")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              columns: page.columns,
              total_rows: 1,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      if (url.includes("/table/cell?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              row_index: 0,
              column_id: "parcel_id",
              value: "12",
              encoding: "integer",
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(jsonResponse(page));
    });
    vi.stubGlobal("fetch", fetchMock);
    const onSelectionChange = vi.fn();
    const interaction: ArtifactCardInteractionContext = {
      outgoingFields: ["parcel_id"],
      selection: { kind: "key-selection", items: [] },
      incoming: [],
      onFieldsChange: vi.fn(),
      onSelectionChange,
      onActivityChange: vi.fn(),
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(TableArtifactRenderer, {
            artifact: TABLE_ARTIFACT,
            mode: "table",
            interaction,
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      container
        .querySelector("tbody tr")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(onSelectionChange).toHaveBeenCalledWith({
      kind: "key-selection",
      items: [
        {
          sourceIndex: 0,
          values: { parcel_id: 12 },
        },
      ],
    });
    await act(async () => root.unmount());
  });

  it("keeps the visible table mounted while a linked highlight query loads", async () => {
    const page: TablePage = {
      columns: [{ id: "place", title: "Place", value_type: "text" }],
      rows: [
        {
          place: {
            display: "Belynichi",
            truncated: false,
            original_length: null,
          },
        },
      ],
      row_indices: [0],
      highlighted_row_indices: [],
      offset: 0,
      limit: 50,
      total_rows: 1,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
    let releaseQuery: (() => void) | undefined;
    const queryReady = new Promise<void>((resolve) => {
      releaseQuery = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/table/schema")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                columns: page.columns,
                total_rows: 1,
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        }
        if (init?.method === "POST") {
          return queryReady.then(
            () =>
              new Response(
                JSON.stringify({
                  ...page,
                  highlighted_row_indices: [0],
                }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              ),
          );
        }
        return Promise.resolve(jsonResponse(page));
      });
    vi.stubGlobal("fetch", fetchMock);
    const cache = new Map();
    const container = document.createElement("div");
    const root = createRoot(container);
    const swrValue = {
      provider: () => cache,
      shouldRetryOnError: false,
    };
    const renderWithIncoming = async (
      incoming: ArtifactCardInteractionContext["incoming"],
    ) => {
      await act(async () => {
        root.render(
          createElement(
            SWRConfig,
            { value: swrValue },
            createElement(TableArtifactRenderer, {
              artifact: TABLE_ARTIFACT,
              mode: "table",
              interaction: {
                outgoingFields: [],
                selection: { kind: "key-selection", items: [] },
                incoming,
                onFieldsChange: vi.fn(),
                onSelectionChange: vi.fn(),
                onActivityChange: vi.fn(),
              },
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };

    await renderWithIncoming([]);
    expect(container.textContent).toContain("Belynichi");
    expect(container.textContent).not.toContain("Loading table page");

    await renderWithIncoming([
      {
        bindingId: "binding-1",
        effects: ["highlight"],
        sourceSelectionCount: 1,
        rows: [{ place: "Belynichi" }],
      },
    ]);
    expect(container.textContent).toContain("Belynichi");
    expect(container.textContent).not.toContain("Loading table page");
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(true);

    await act(async () => {
      releaseQuery?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.textContent).toContain("Belynichi");
    expect(container.textContent).not.toContain("Loading table page");
    await act(async () => root.unmount());
  });
});

describe("GIS map artifact rendering", () => {
  // The renderer loads GeoMapPreview through next/dynamic. Evaluating it once up
  // front lets the lazy import settle within the tests' single-tick waits.
  beforeAll(async () => {
    await import("./geo-map/GeoMapPreview");
  });

  async function renderGeo(
    mode: "map" | "raw" = "map",
    descriptor = GEO_RENDER_DESCRIPTOR,
    interaction?: ArtifactCardInteractionContext,
  ) {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(input).includes("/geo/query")
              ? {
                  artifact_id: descriptor.artifact_id,
                  bounds: [29, 53, 29, 53],
                  matched_feature_count: 1,
                  source_artifact_ids: ["raster-artifact"],
                }
              : descriptor,
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(GeoMapArtifactRenderer, {
            artifact: MAP_ARTIFACT,
            mode,
            availableHeight: 480,
            interaction,
          }),
        ),
      );
    });
    return { container, fetchMock, root };
  }

  async function clickButton(container: HTMLElement, name: string) {
    const button = [...container.querySelectorAll("button")].find(
      (candidate) =>
        candidate.textContent?.trim() === name ||
        candidate.getAttribute("aria-label") === name,
    );
    expect(button, `button ${name}`).toBeDefined();
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("fetches only the render descriptor after explicit load and unloads map resources", async () => {
    const { container, fetchMock, root } = await renderGeo();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("GIS preview ready");

    await clickButton(container, "Load interactive map");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "/api/v1/workspaces/workspace-1/artifacts/map-artifact/geo/render",
    );
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain("/content");
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain("/geo/page");
    expect(maplibreMock.instances).toHaveLength(1);

    const firstMap = maplibreMock.instances[0] as unknown as {
      remove: ReturnType<typeof vi.fn>;
    };
    await clickButton(container, "Unload interactive map");
    expect(firstMap.remove).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("GIS preview ready");

    await clickButton(container, "Load interactive map");
    expect(maplibreMock.instances).toHaveLength(2);
    await act(async () => root.unmount());
  });

  it("builds one raster layer per descriptor layer above the optional basemap", async () => {
    const { container, root } = await renderGeo();
    await clickButton(container, "Load interactive map");

    const map = maplibreMock.instances[0] as unknown as {
      options: {
        bounds?: [[number, number], [number, number]];
        fitBoundsOptions?: Record<string, unknown>;
        style: {
          sources: Record<string, Record<string, unknown>>;
          layers: Array<Record<string, unknown>>;
        };
      };
      fitBounds: ReturnType<typeof vi.fn>;
    };
    const { sources, layers } = map.options.style;
    expect(Object.keys(sources)).toEqual([
      "grafy-openstreetmap",
      "grafy-geo-source-orthophoto",
      "grafy-geo-source-elevation",
    ]);
    expect(sources["grafy-geo-source-orthophoto"]).toMatchObject({
      type: "raster",
      url: "/api/v1/artifacts/orthophoto-artifact/geo/raster/tilejson.json",
      attribution: "City survey",
    });
    expect(sources["grafy-geo-source-elevation"]).toMatchObject({
      type: "raster",
      url: "/api/v1/artifacts/raster-artifact/geo/raster/tilejson.json",
    });
    expect(layers.map((layer) => layer.id)).toEqual([
      "grafy-openstreetmap-raster",
      "grafy-geo-orthophoto-raster",
      "grafy-geo-elevation-raster",
    ]);
    expect(map.options.bounds).toEqual([
      [-12, 35],
      [22, 61],
    ]);
    expect(map.options.fitBoundsOptions).toEqual({
      padding: 28,
      maxZoom: 14,
      duration: 0,
    });
    expect(map.fitBounds).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("focuses exact features once per selection without filtering rasters", async () => {
    const onActivityChange = vi.fn();
    const interaction: ArtifactCardInteractionContext = {
      outgoingFields: [],
      selection: { kind: "key-selection", items: [] },
      incoming: [
        {
          bindingId: "binding-1",
          effects: ["filter", "highlight", "focus"],
          sourceSelectionCount: 1,
          rows: [{ name: "Control point 23", district: "Mohilev" }],
        },
      ],
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange,
    };
    const { container, fetchMock, root } = await renderGeo(
      "map",
      GEO_RENDER_DESCRIPTOR,
      interaction,
    );
    await clickButton(container, "Load interactive map");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]![0])).toContain("/geo/query");
    const map = maplibreMock.instances[0] as unknown as {
      fitBounds: ReturnType<typeof vi.fn>;
      setFilter: ReturnType<typeof vi.fn>;
      setPaintProperty: ReturnType<typeof vi.fn>;
    };
    // A raster layer is one image per tile, so a linked selection cannot filter
    // it or repaint it with a highlight expression. It moves the camera only.
    expect(map.setFilter).not.toHaveBeenCalled();
    expect(
      map.setPaintProperty.mock.calls.some(
        ([, , value]) => Array.isArray(value) && value[0] === "case",
      ),
    ).toBe(false);
    expect(map.fitBounds).toHaveBeenCalledWith(
      [
        [28.98, 52.98],
        [29.02, 53.02],
      ],
      expect.objectContaining({ duration: 450 }),
    );
    expect(onActivityChange).toHaveBeenLastCalledWith({
      state: "success",
      title: "Linked feature located",
      message: "Located 1 matching map feature.",
    });

    map.fitBounds.mockClear();
    await act(async () => {
      root.render(
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), shouldRetryOnError: false } },
          createElement(GeoMapArtifactRenderer, {
            artifact: MAP_ARTIFACT,
            mode: "map",
            availableHeight: 480,
            interaction: {
              ...interaction,
              selection: {
                kind: "key-selection",
                items: [{ values: { name: "A different map feature" } }],
              },
              incoming: interaction.incoming.map((binding) => ({
                ...binding,
                rows: binding.rows.map((values) => ({ ...values })),
              })),
            },
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(map.fitBounds).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("reports linked focus progress and a zero-match result", async () => {
    const onActivityChange = vi.fn();
    const interaction: ArtifactCardInteractionContext = {
      outgoingFields: [],
      selection: { kind: "key-selection", items: [] },
      incoming: [
        {
          bindingId: "binding-1",
          effects: ["focus"],
          sourceSelectionCount: 1,
          rows: [{ name: "Missing place" }],
        },
      ],
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange,
    };
    const { container, fetchMock, root } = await renderGeo(
      "map",
      GEO_RENDER_DESCRIPTOR,
      interaction,
    );
    let resolveQuery: ((response: Response) => void) | undefined;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).includes("/geo/query")) {
        return new Promise<Response>((resolve) => {
          resolveQuery = resolve;
        });
      }
      return Promise.resolve(jsonResponse(GEO_RENDER_DESCRIPTOR));
    });

    await clickButton(container, "Load interactive map");

    expect(resolveQuery).toBeDefined();
    expect(onActivityChange).toHaveBeenLastCalledWith({
      state: "working",
      title: "Locating linked selection",
      message: "Searching the map layers for matching features.",
    });
    await act(async () => {
      resolveQuery?.(
        new Response(
          JSON.stringify({
            artifact_id: GEO_RENDER_DESCRIPTOR.artifact_id,
            bounds: null,
            matched_feature_count: 0,
            source_artifact_ids: [],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onActivityChange).toHaveBeenLastCalledWith({
      state: "warning",
      title: "No linked feature found",
      message: "No map feature matched the linked selection.",
    });
    await act(async () => root.unmount());
  });

  it("explains when selected values cannot be mapped to map fields", async () => {
    const onActivityChange = vi.fn();
    const interaction: ArtifactCardInteractionContext = {
      outgoingFields: [],
      selection: { kind: "key-selection", items: [] },
      incoming: [
        {
          bindingId: "binding-1",
          effects: ["focus"],
          sourceSelectionCount: 1,
          rows: [],
        },
      ],
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange,
    };
    const { container, fetchMock, root } = await renderGeo(
      "map",
      GEO_RENDER_DESCRIPTOR,
      interaction,
    );
    await clickButton(container, "Load interactive map");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onActivityChange).toHaveBeenLastCalledWith({
      state: "warning",
      title: "Selection mapping failed",
      message:
        "The selected row does not provide all configured target fields.",
    });
    await act(async () => root.unmount());
  });

  it("previews raster inspector overrides locally", async () => {
    const { container, root } = await renderGeo();
    await clickButton(container, "Load interactive map");
    await clickButton(container, "2 layers");
    await clickButton(container, "1. Orthophoto");

    // The kit Slider is a labelled group, not a `<label>` element: Base UI
    // names its range input through `aria-labelledby`, so the honest lookup
    // follows that reference from the "Layer opacity" label to the input.
    const opacityLabel = [...container.querySelectorAll("div")].find(
      (element) => element.textContent?.trim() === "Layer opacity",
    );
    expect(opacityLabel?.id, "Layer opacity label").toBeTruthy();
    const layerOpacity = opacityLabel
      ? container.querySelector<HTMLInputElement>(
          `input[type="range"][aria-labelledby="${opacityLabel.id}"]`,
        )
      : null;
    expect(layerOpacity).not.toBeNull();
    await act(async () => {
      if (layerOpacity) {
        const valueSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        valueSetter?.call(layerOpacity, "0.5");
        layerOpacity.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const map = maplibreMock.instances[0] as unknown as {
      setLayoutProperty: ReturnType<typeof vi.fn>;
      setPaintProperty: ReturnType<typeof vi.fn>;
    };
    // Layer opacity 0.5 × the layer's own raster opacity 0.8.
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      "grafy-geo-orthophoto-raster",
      "raster-opacity",
      0.4,
    );
    // A raster layer is painted, not drawn from features, so its inspector
    // offers no feature paint or label switches.
    expect(container.textContent).not.toContain("Enable labels");
    expect(container.textContent).toContain("Resampling");
    await clickButton(container, "Hide Orthophoto");
    expect(map.setLayoutProperty).toHaveBeenCalledWith(
      "grafy-geo-orthophoto-raster",
      "visibility",
      "none",
    );

    await clickButton(container, "2. Elevation");
    // The kit Select is `Field`'s control: the `<label>` names it through
    // `htmlFor` instead of wrapping it, so the lookup resolves the id.
    const resamplingLabel = [...container.querySelectorAll("label")].find(
      (label) => label.textContent?.trim() === "Resampling",
    );
    expect(resamplingLabel?.htmlFor, "Resampling label").toBeTruthy();
    const resampling = resamplingLabel?.htmlFor
      ? container.querySelector<HTMLElement>(
          `button[id="${resamplingLabel.htmlFor}"]`,
        )
      : null;
    expect(resampling).not.toBeNull();
    await act(async () => {
      if (resampling) {
        await pickSelectOption(resampling, "nearest");
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      "grafy-geo-elevation-raster",
      "raster-resampling",
      "nearest",
    );
    expect(container.textContent).not.toContain("Features per page");
    await act(async () => root.unmount());
  });

  it("shows the immutable descriptor in raw mode without constructing a map", async () => {
    const { container, fetchMock, root } = await renderGeo("raw");
    expect(fetchMock).not.toHaveBeenCalled();
    await clickButton(container, "Load interactive map");

    expect(container.textContent).toContain('"kind": "map_document"');
    expect(container.textContent).toContain('"tilejson_url"');
    expect(container.textContent).toContain('"attribution"');
    expect(maplibreMock.instances).toHaveLength(0);
    await act(async () => root.unmount());
  });
});

describe("Table record lineage in a Stage pane", () => {
  const COLUMNS: TablePage["columns"] = [
    { id: "place", title: "Place", value_type: "text" },
  ];

  function pageAt(offset: number, limit: number, total = 120): TablePage {
    const count = Math.max(0, Math.min(limit, total - offset));
    return {
      columns: COLUMNS,
      rows: Array.from({ length: count }, (_, position) => ({
        place: {
          display: `Place ${offset + position}`,
          truncated: false,
          original_length: null,
        },
      })),
      offset,
      limit,
      total_rows: total,
      column_offset: 0,
      column_limit: 25,
      total_columns: 1,
    };
  }

  function stubTableFetch() {
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://test.local");
        if (url.pathname.endsWith("/table/schema")) {
          return Promise.resolve(
            jsonResponse({ columns: COLUMNS, total_rows: 120 }),
          );
        }
        if (url.pathname.endsWith("/table/query")) {
          const body = JSON.parse(String(init?.body)) as {
            filter_row_indices?: number[];
            offset: number;
            limit: number;
          };
          const indices = body.filter_row_indices ?? [];
          return Promise.resolve(
            jsonResponse({
              ...pageAt(0, body.limit, indices.length),
              rows: indices.map((index) => ({
                place: {
                  display: `Place ${index}`,
                  truncated: false,
                  original_length: null,
                },
              })),
              row_indices: indices,
              highlighted_row_indices: indices,
            }),
          );
        }
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 50);
        return Promise.resolve(jsonResponse(pageAt(offset, limit)));
      });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function stageInteraction(
    overrides: Partial<ArtifactCardInteractionContext> = {},
  ): ArtifactCardInteractionContext {
    return {
      outgoingFields: [],
      selection: { kind: "key-selection", items: [] },
      incoming: [],
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange: vi.fn(),
      onLineageSelectionChange: vi.fn(),
      lineageIncoming: null,
      ...overrides,
    };
  }

  function lineage(
    syncMode: "follow" | "filter" | "pinned",
    rowIndices: number[],
  ): ArtifactCardInteractionContext["lineageIncoming"] {
    return {
      syncMode,
      sourcePaneId: "pane-map",
      status: "resolved",
      relationship: "upstream",
      rowIndices,
      featureMatches: [],
      regionIndices: [],
    };
  }

  async function mountTable(interaction: ArtifactCardInteractionContext) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const render = async (next: ArtifactCardInteractionContext) => {
      await act(async () => {
        root.render(
          createElement(
            SWRConfig,
            {
              value: { provider: () => new Map(), shouldRetryOnError: false },
            },
            createElement(TableArtifactRenderer, {
              artifact: TABLE_ARTIFACT,
              mode: "table",
              interaction: next,
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await render(interaction);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
      container,
      render,
      async unmount() {
        await act(async () => root.unmount());
        container.remove();
      },
    };
  }

  async function settle() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  it("publishes a clicked row by index without reading its cells", async () => {
    const fetchMock = stubTableFetch();
    const onLineageSelectionChange = vi.fn();
    const onSelectionChange = vi.fn();
    const view = await mountTable(
      stageInteraction({ onLineageSelectionChange, onSelectionChange }),
    );
    const row = view.container.querySelector<HTMLElement>(
      'tr[data-row-index="4"]',
    );
    if (!row) throw new Error("Missing row 4");
    await act(async () => row.click());

    expect(onLineageSelectionChange).toHaveBeenCalledWith({
      artifactId: "table-artifact",
      items: [{ kind: "row", index: 4 }],
    });
    expect(onSelectionChange).toHaveBeenCalledWith({
      kind: "key-selection",
      items: [{ values: {}, sourceIndex: 4 }],
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/table/cell"),
      ),
    ).toBe(false);
    await view.unmount();
  });

  it("combines a saved condition with an observed session and linked selection", async () => {
    const fetchMock = stubTableFetch();
    const container = document.createElement("div");
    const root = createRoot(container);
    const pane = {
      id: "p",
      filters: [{ column: "place", op: "is_not_empty" }],
    } as const;
    const observed = [
      { column: "place", op: "contains", value: "Place" },
    ] as const;
    const interaction = stageInteraction({
      lineageIncoming: lineage("filter", [3, 81]),
    });
    const save = vi.fn();
    function Table() {
      const filters = usePaneFilters(pane, false, save);
      return (
        <TableFiltersContext value={filters}>
          <ViewSessionPaneProvider
            value={{
              pane_id: "p",
              session_id: "s",
              revision: 1,
              selection: null,
              viewport: null,
              candidates: null,
              filters: observed,
            }}
          >
            <TableArtifactRenderer
              artifact={TABLE_ARTIFACT}
              mode="table"
              interaction={interaction}
            />
          </ViewSessionPaneProvider>
        </TableFiltersContext>
      );
    }

    await act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <Table />
        </SWRConfig>,
      ),
    );
    await settle();

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/table/query"),
    );
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      value_filters: pane.filters,
      session_filters: observed,
      filter_row_indices: [3, 81],
    });
    expect(container.textContent).toContain("Linked selection");
    expect(container.textContent).toContain("Session · Place contains Place");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove filter Place is not empty"]',
        )!
        .click(),
    );

    expect(save).toHaveBeenCalledWith("p", []);
    await act(async () => root.unmount());
  });

  it("pages a filtered queue by matching position while keeping source indices", async () => {
    const fetchMock = stubTableFetch();
    const container = document.createElement("div");
    const root = createRoot(container);
    const indices = Array.from({ length: 60 }, (_, i) => 2 * i);

    await act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <TableArtifactRenderer
            artifact={TABLE_ARTIFACT}
            mode="table"
            review={{
              activeRowIndex: 110,
              visibleRowIndices: indices,
              canEdit: false,
              coordinateColumnIds: new Set(),
              editableColumnIds: new Set(),
              rowBySourceIndex: new Map(),
              subHeader: null,
              cellEdit: { kind: "idle" },
              dispatchCell: vi.fn(),
              onSelectRow: vi.fn(),
            }}
          />
        </SWRConfig>,
      ),
    );
    await settle();

    const call = fetchMock.mock.calls.findLast(([url]) =>
      String(url).includes("/table/query"),
    );
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      filter_row_indices: indices.slice(50),
      offset: 0,
    });
    expect(container.textContent).toContain("Place 110");
    expect(container.textContent).toContain("51–60 of 60");
    await act(async () => root.unmount());
  });

  it("asks only for the linked rows in Filter", async () => {
    const fetchMock = stubTableFetch();
    const view = await mountTable(
      stageInteraction({ lineageIncoming: lineage("filter", [3, 81]) }),
    );
    await settle();
    const queryCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/table/query"),
    );
    expect(JSON.parse(String(queryCall?.[1]?.body))).toMatchObject({
      filter_row_indices: [3, 81],
      highlight_row_indices: [3, 81],
      offset: 0,
    });
    expect(
      [...view.container.querySelectorAll("tbody tr[data-row-index]")].map(
        (row) => row.getAttribute("data-row-index"),
      ),
    ).toEqual(["3", "81"]);
    await view.unmount();
  });

  it("turns to a followed row's page once and marks it with no extra query", async () => {
    const fetchMock = stubTableFetch();
    const scrollIntoView = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const view = await mountTable(stageInteraction());
      await view.render(
        stageInteraction({ lineageIncoming: lineage("follow", [75]) }),
      );
      await settle();

      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/table/query"),
        ),
      ).toBe(false);
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("offset=50"),
        ),
      ).toBe(true);
      const row = view.container.querySelector('tr[data-row-index="75"]');
      expect(row).not.toBeNull();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      // The same match again leaves a person's own paging alone.
      const pageCalls = fetchMock.mock.calls.length;
      await view.render(
        stageInteraction({ lineageIncoming: lineage("follow", [75]) }),
      );
      await settle();
      expect(fetchMock.mock.calls.length).toBe(pageCalls);
      await view.unmount();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("marks a pinned row without turning the page", async () => {
    const fetchMock = stubTableFetch();
    const view = await mountTable(
      stageInteraction({ lineageIncoming: lineage("pinned", [2, 75]) }),
    );
    await settle();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("offset=50"),
      ),
    ).toBe(false);
    const marked = view.container.querySelector('tr[data-row-index="2"]');
    const plain = view.container.querySelector('tr[data-row-index="3"]');
    expect(marked?.className).not.toBe(plain?.className);
    await view.unmount();
  });

  it("reorders table columns via header drag with zero-flicker projection and preserves saved order", async () => {
    const schemaColumns = [
      { id: "match_id", title: "Match ID", value_type: "text" as const },
      { id: "ocr_text", title: "OCR text", value_type: "text" as const },
      { id: "settlement", title: "Settlement", value_type: "text" as const },
      { id: "score", title: "Score", value_type: "number" as const },
    ];
    const rowData: Record<string, string | number> = {
      match_id: "m-1",
      ocr_text: "Городище",
      settlement: "Horodyshche",
      score: 0.92,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/table/schema")) {
        return new Response(
          JSON.stringify({ columns: schemaColumns, total_rows: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const requested = url.searchParams.getAll("column_ids");
      const cols = requested.length
        ? requested
            .map((id) => schemaColumns.find((col) => col.id === id))
            .filter((col): col is (typeof schemaColumns)[number] =>
              Boolean(col),
            )
        : schemaColumns;
      return new Response(
        JSON.stringify({
          columns: cols,
          rows: [
            Object.fromEntries(
              cols.map((col) => [
                col.id,
                {
                  display: rowData[col.id],
                  truncated: false,
                  original_length: null,
                },
              ]),
            ),
          ],
          row_indices: [0],
          offset: 0,
          limit: 50,
          total_rows: 1,
          column_offset: 0,
          column_limit: cols.length,
          total_columns: schemaColumns.length,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const onVisibleColumnsChange = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const renderWith = async (visibleColumns?: readonly string[] | null) => {
      await act(async () => {
        root.render(
          createElement(
            SWRConfig,
            { value: { provider: () => new Map(), shouldRetryOnError: false } },
            createElement(TableArtifactRenderer, {
              artifact: TABLE_ARTIFACT,
              mode: "table",
              visibleColumns,
              onVisibleColumnsChange,
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };

    // Saved View order renders columns in the saved order immediately.
    await renderWith(["ocr_text", "settlement", "score"]);
    await settle();
    expect(
      [...container.querySelectorAll("thead th[data-column-id]")].map((th) =>
        th.getAttribute("data-column-id"),
      ),
    ).toEqual(["ocr_text", "settlement", "score"]);

    // Dragging `score` onto `ocr_text` moves it to the front.
    const scoreTh = container.querySelector<HTMLElement>(
      'th[data-column-id="score"]',
    );
    const ocrTh = container.querySelector<HTMLElement>(
      'th[data-column-id="ocr_text"]',
    );
    await act(async () => {
      scoreTh?.dispatchEvent(new Event("dragstart", { bubbles: true }));
      ocrTh?.dispatchEvent(
        new Event("dragover", { bubbles: true, cancelable: true }),
      );
      ocrTh?.dispatchEvent(
        new Event("drop", { bubbles: true, cancelable: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onVisibleColumnsChange).toHaveBeenCalledWith([
      "score",
      "ocr_text",
      "settlement",
    ]);

    // Switching controlled visibleColumns (e.g. another Saved View) updates order cleanly.
    await renderWith(["settlement", "match_id"]);
    await settle();
    expect(
      [...container.querySelectorAll("thead th[data-column-id]")].map((th) =>
        th.getAttribute("data-column-id"),
      ),
    ).toEqual(["settlement", "match_id"]);

    await act(async () => root.unmount());
    container.remove();
  });
});
