// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";
import path from "node:path";

import type { PaneChromeSlots } from "../../artifacts/presentation/chrome-types";
import { PaneChromeProvider } from "../../artifacts/presentation/pane-chrome-context";
import type { PinnedLiveToolPhase } from "../../artifacts/presentation/pinned-live-tool-reducer";
import {
  numberPlaceCandidateRows,
  parseTablePlaceCandidates,
  type PlaceCandidateRow,
  type TablePageLike,
} from "../../artifacts/presentation/place-candidates-model";

import {
  formatCandidateDistance,
  LiveToolCandidatesPane,
  type LiveToolPaneModel,
} from "./LiveToolCandidatesPane";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function mount(model: LiveToolPaneModel): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(<LiveToolCandidatesPane model={model} />));
  return container;
}

const settled = {
  recordKey: "r7",
  recordLabel: "Городище",
  toolNodeId: "lookup",
  toolTitle: "GeoNames",
} as const;

function row(index: number, overrides: Partial<PlaceCandidateRow> = {}) {
  return {
    index,
    pinIndex: index,
    id: `geonames:${index}`,
    label: `Place ${index}`,
    source: "GeoNames",
    lon: 30 + index / 10,
    lat: 53,
    distanceKm: index * 1.25,
    matchedBy: "name",
    detail: `Detail ${index}`,
    attributes: {},
    ...overrides,
  } satisfies PlaceCandidateRow;
}

const ROWS = [row(1, { matchedBy: "both" }), row(2, { matchedBy: "near" })];

function model(
  phase: PinnedLiveToolPhase,
  overrides: Partial<LiveToolPaneModel> = {},
): LiveToolPaneModel {
  return {
    toolNodeId: "lookup",
    toolTitle: "GeoNames",
    phase,
    statusLine: "",
    rows: [],
    chosenCandidateId: null,
    hoveredCandidateId: null,
    canChoose: true,
    idleMessage: "Select a record to search GeoNames.",
    onChoose: vi.fn(),
    onHover: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

function status(container: HTMLElement): string {
  return (
    container.querySelector("[data-live-tool-status]")?.textContent ?? ""
  ).trim();
}

const READY: PinnedLiveToolPhase = {
  kind: "ready",
  ...settled,
  candidates: { source: "GeoNames", query: "Городище", near: null, rows: ROWS },
  artifactRef: null,
};

describe("LiveToolCandidatesPane", () => {
  it("asks for a record while idle", () => {
    const container = mount(model({ kind: "idle" }));
    expect(container.querySelector("[data-live-tool-pane='idle']")).not.toBe(
      null,
    );
    expect(status(container)).toBe("Select a record to search GeoNames.");
    expect(container.querySelector("table")).toBeNull();
  });

  it("names the tool and the record while searching", () => {
    const container = mount(
      model(
        { kind: "loading", requestId: 3, ...settled },
        { statusLine: "Searching GeoNames for Городище…" },
      ),
    );
    expect(status(container)).toBe("Searching GeoNames for Городище…");
    expect(
      container
        .querySelector("[data-live-tool-status]")
        ?.getAttribute("aria-live"),
    ).toBe("polite");
    expect(container.querySelector("table")).toBeNull();
  });

  it("says which record found nothing", () => {
    const container = mount(
      model(
        { kind: "empty", ...settled, query: "Городище" },
        { statusLine: "No matches in GeoNames for Городище" },
      ),
    );
    expect(status(container)).toBe("No matches in GeoNames for Городище");
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelector("[data-live-tool-retry]")).toBeNull();
  });

  it("offers Retry on a failure and calls it", () => {
    const onRetry = vi.fn();
    const container = mount(
      model(
        {
          kind: "error",
          ...settled,
          reason: "failed",
          message: "The tool call failed (HTTP 500).",
        },
        {
          statusLine: "GeoNames could not finish the search for Городище",
          onRetry,
        },
      ),
    );
    expect(status(container)).toBe(
      "GeoNames could not finish the search for Городище",
    );
    expect(
      container.querySelector("[data-live-tool-detail]")?.textContent,
    ).toBe("The tool call failed (HTTP 500).");
    const retry = container.querySelector<HTMLButtonElement>(
      "[data-live-tool-retry]",
    );
    expect(retry).not.toBeNull();
    React.act(() => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("waits out a request limit instead of offering Retry", () => {
    const container = mount(
      model(
        {
          kind: "error",
          ...settled,
          reason: "rate_limit",
          message: "GeoNames hourly credit limit reached.",
        },
        {
          statusLine: "GeoNames limit reached while searching for Городище",
        },
      ),
    );
    expect(status(container)).toBe(
      "GeoNames limit reached while searching for Городище",
    );
    expect(container.querySelector("[data-live-tool-retry]")).toBeNull();
    expect(
      container.querySelector("[data-live-tool-detail]")?.textContent,
    ).toContain("once the limit resets");
  });

  it("lists numbered rows with their place, detail, distance and match", () => {
    const container = mount(
      model(READY, {
        rows: ROWS,
        statusLine: "GeoNames found 2 candidates for Городище",
      }),
    );
    expect(status(container)).toBe("GeoNames found 2 candidates for Городище");
    const rows = [...container.querySelectorAll("[data-candidate-row]")];
    expect(
      rows.map((item) => item.getAttribute("data-candidate-number")),
    ).toEqual(["1", "2"]);
    const cells = [...(rows[0]?.querySelectorAll("td") ?? [])].map(
      (cell) => cell.textContent,
    );
    expect(cells).toEqual([
      "1",
      "Place 1",
      "Detail 1",
      "1.3\u00a0km",
      "Name and near",
      "Choose",
    ]);
    // No middle-dot separators anywhere in the pane's text.
    expect(container.textContent).not.toContain("·");
  });

  it("numbers only places with coordinates, as their pins are numbered", () => {
    const rows = [
      row(1, { pinIndex: null, lon: null, lat: null }),
      row(2, { pinIndex: 1 }),
    ];
    const onChoose = vi.fn();
    const container = mount(model(READY, { rows, onChoose }));
    expect(
      [...container.querySelectorAll("[data-candidate-row]")].map(
        (item) => item.querySelector("td")?.textContent,
      ),
    ).toEqual(["—", "1"]);
    expect(
      container.querySelector("[data-candidate-choose='geonames:1']"),
    ).toBeNull();
    const unplaced = container.querySelector(
      "[data-candidate-unlocalized='geonames:1']",
    );
    expect(unplaced?.textContent).toBe("No coords");
    expect(unplaced?.getAttribute("title")).toBe(
      "This place has no coordinates",
    );
    React.act(() => (unplaced as HTMLElement | null)?.click());
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("chooses the row's candidate", () => {
    const onChoose = vi.fn();
    const container = mount(model(READY, { rows: ROWS, onChoose }));
    const choose = container.querySelector<HTMLButtonElement>(
      "[data-candidate-choose='geonames:2']",
    );
    expect(choose?.getAttribute("aria-label")).toBe("Choose Place 2");
    React.act(() => choose?.click());
    expect(onChoose).toHaveBeenCalledWith(ROWS[1]);
  });

  it("marks the chosen row and its pressed button", () => {
    const container = mount(
      model(READY, { rows: ROWS, chosenCandidateId: "geonames:1" }),
    );
    const chosen = container.querySelector("[data-candidate-row='geonames:1']");
    expect(chosen?.getAttribute("data-chosen")).toBe("true");
    const button = chosen?.querySelector("[data-candidate-choose]");
    expect(button?.getAttribute("aria-pressed")).toBe("true");
    expect(button?.textContent).toBe("Chosen");
    expect(
      container
        .querySelector("[data-candidate-row='geonames:2']")
        ?.getAttribute("data-chosen"),
    ).toBeNull();
  });

  it("reports the hovered row and marks the one the map points at", () => {
    const onHover = vi.fn();
    const container = mount(
      model(READY, {
        rows: ROWS,
        onHover,
        hoveredCandidateId: "geonames:2",
      }),
    );
    expect(
      container
        .querySelector("[data-candidate-row='geonames:2']")
        ?.getAttribute("data-hovered"),
    ).toBe("true");
    const first = container.querySelector("[data-candidate-row='geonames:1']");
    // React derives enter and leave from `pointerover` and `pointerout`.
    React.act(() => {
      first?.dispatchEvent(
        new PointerEvent("pointerover", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(onHover).toHaveBeenLastCalledWith("geonames:1");
    React.act(() => {
      first?.dispatchEvent(
        new PointerEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("shows a reader the candidates without Choose", () => {
    const container = mount(model(READY, { rows: ROWS, canChoose: false }));
    expect(container.querySelectorAll("[data-candidate-row]")).toHaveLength(2);
    expect(container.querySelector("[data-candidate-choose]")).toBeNull();
  });
});

describe("LiveToolCandidatesPane on a table answer", () => {
  const SGKP_PAGE: TablePageLike = {
    columns: [
      { id: "id", title: "ID", value_type: "text" },
      { id: "label", title: "Place", value_type: "text" },
      { id: "powiat", title: "Powiat", value_type: "text" },
      { id: "rodzaj", title: "Type", value_type: "text" },
      { id: "lon", title: "Longitude", value_type: "number" },
      { id: "lat", title: "Latitude", value_type: "number" },
      { id: "distance_km", title: "Distance (km)", value_type: "number" },
      { id: "komentarz", title: "Note", value_type: "text" },
      { id: "niepewnosc", title: "Uncertainty", value_type: "text" },
      { id: "nazwa_wig", title: "WIG name", value_type: "text" },
      { id: "inne_nazwy", title: "Other names", value_type: "text" },
      { id: "transliteracja", title: "Transliteration", value_type: "text" },
      { id: "prng", title: "PRNG", value_type: "text" },
      { id: "osm_id", title: "OSM ID", value_type: "text" },
      { id: "wig_id", title: "WIG ID", value_type: "text" },
      { id: "map_label", title: "Map label", value_type: "text" },
      { id: "scan_url", title: "Scan", value_type: "text" },
      { id: "source", title: "Source", value_type: "text" },
    ],
    rows: [
      {
        id: "sgkp:1",
        label: "Bircza",
        powiat: "dobromilski",
        rodzaj: "miasteczko",
        lon: 22.47,
        lat: 49.69,
        distance_km: 2.04,
        komentarz: "Siedziba parafii",
        niepewnosc: null,
        nazwa_wig: null,
        inne_nazwy: null,
        transliteracja: null,
        prng: "1",
        osm_id: null,
        wig_id: null,
        map_label: "[Bircza]",
        scan_url: "https://atlas.example/scan/1",
        source: "SGKP",
      },
      {
        id: "sgkp:2",
        label: "Lipa",
        powiat: "dobromilski",
        rodzaj: "wieś",
        lon: null,
        lat: null,
        distance_km: null,
        komentarz: null,
        niepewnosc: null,
        nazwa_wig: null,
        inne_nazwy: null,
        transliteracja: null,
        prng: null,
        osm_id: null,
        wig_id: null,
        map_label: null,
        scan_url: "https://atlas.example/scan/2",
        source: "SGKP",
      },
    ],
  };

  function tableModel(
    page: TablePageLike,
    overrides: Partial<LiveToolPaneModel> = {},
  ): LiveToolPaneModel {
    const parsed = parseTablePlaceCandidates(page);
    return model(
      { kind: "ready", ...settled, candidates: parsed, artifactRef: null },
      {
        rows: numberPlaceCandidateRows(parsed.rows),
        columns: parsed.columns,
        detectedColumns: parsed.detectedColumns,
        ...overrides,
      },
    );
  }

  function headings(container: HTMLElement): string[] {
    return [...container.querySelectorAll("thead th")].map(
      (cell) => cell.textContent ?? "",
    );
  }

  function rowCells(container: HTMLElement, id: string): string[] {
    return [
      ...(container
        .querySelector(`[data-candidate-row='${id}']`)
        ?.querySelectorAll("td") ?? []),
    ].map((cell) => cell.textContent ?? "");
  }

  it("shows an SGKP answer's place, powiat, type, distance, note and scan", () => {
    const container = mount(tableModel(SGKP_PAGE));
    expect(headings(container)).toEqual([
      "#",
      "Place",
      "Powiat",
      "Type",
      "Distance",
      "Note",
      "Scan",
      "Choose",
    ]);
    expect(rowCells(container, "sgkp:1")).toEqual([
      "1",
      "Bircza",
      "dobromilski",
      "miasteczko",
      "2.0\u00a0km",
      "Siedziba parafii",
      "Scan",
      "Choose",
    ]);
    expect(container.textContent).not.toContain("·");
  });

  it("draws the columns picked with the table's own column picker", () => {
    expect(
      mount(tableModel(SGKP_PAGE)).querySelector("[data-live-tool-columns]"),
    ).toBeNull();
    const container = mount(
      tableModel(SGKP_PAGE, {
        visibleColumns: ["label", "lon", "lat"],
        onVisibleColumnsChange: vi.fn(),
      }),
    );
    expect(container.querySelector("[data-live-tool-columns]")).not.toBe(null);
    expect(headings(container)).toEqual([
      "#",
      "Place",
      "Longitude",
      "Latitude",
      "Choose",
    ]);
  });

  it("opens a scan in a new tab without choosing the row", () => {
    const onChoose = vi.fn();
    const outerClick = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() =>
      root.render(
        <div onClick={outerClick}>
          <LiveToolCandidatesPane model={tableModel(SGKP_PAGE, { onChoose })} />
        </div>,
      ),
    );
    const link = container.querySelector<HTMLAnchorElement>(
      "[data-candidate-scan='sgkp:1']",
    );
    expect(link?.getAttribute("href")).toBe("https://atlas.example/scan/1");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.textContent).toBe("Scan");
    expect(link?.querySelector("svg")).not.toBeNull();
    React.act(() => {
      link?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(outerClick).not.toHaveBeenCalled();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("keeps an entry with no coordinates readable, scannable, not choosable", () => {
    const container = mount(tableModel(SGKP_PAGE));
    expect(rowCells(container, "sgkp:2")).toEqual([
      "—",
      "Lipa",
      "dobromilski",
      "wieś",
      "",
      "",
      "Scan",
      "No coords",
    ]);
    expect(
      container
        .querySelector("[data-candidate-scan='sgkp:2']")
        ?.getAttribute("href"),
    ).toBe("https://atlas.example/scan/2");
    expect(
      container.querySelector("[data-candidate-choose='sgkp:2']"),
    ).toBeNull();
    expect(
      container.querySelector("[data-candidate-unlocalized='sgkp:2']"),
    ).not.toBeNull();
    // A reader sees the same row, still with its scan, and nothing to choose.
    const reader = mount(tableModel(SGKP_PAGE, { canChoose: false }));
    expect(rowCells(reader, "sgkp:2").at(-1)).toBe("Scan");
    expect(reader.querySelector("[data-candidate-unlocalized]")).toBeNull();
  });

  it("drops Distance and Scan when no row has one", () => {
    const container = mount(
      tableModel({
        columns: SGKP_PAGE.columns,
        rows: SGKP_PAGE.rows.map((entry) => ({
          ...entry,
          distance_km: null,
          scan_url: null,
        })),
      }),
    );
    expect(headings(container)).toEqual([
      "#",
      "Place",
      "Powiat",
      "Type",
      "Note",
      "Choose",
    ]);
    expect(container.querySelector("[data-candidate-scan]")).toBeNull();
  });

  it("shows a GeoNames answer as Place, Detail, Distance and Matched by", () => {
    const container = mount(
      tableModel({
        columns: [
          { id: "id", title: "ID", value_type: "text" },
          { id: "label", title: "Place", value_type: "text" },
          { id: "lon", title: "Longitude", value_type: "number" },
          { id: "lat", title: "Latitude", value_type: "number" },
          { id: "distance_km", title: "Distance (km)", value_type: "number" },
          { id: "matched_by", title: "Matched by", value_type: "text" },
          { id: "detail", title: "Detail", value_type: "text" },
          { id: "source", title: "Source", value_type: "text" },
          { id: "country_code", title: "Country", value_type: "text" },
          { id: "admin1", title: "Region", value_type: "text" },
          { id: "feature_class", title: "Feature class", value_type: "text" },
          { id: "feature_code", title: "Feature code", value_type: "text" },
          { id: "population", title: "Population", value_type: "integer" },
        ],
        rows: [
          {
            id: "geonames:1",
            label: "Bircza",
            lon: 22.47,
            lat: 49.69,
            distance_km: 0.4,
            matched_by: "both",
            detail: "PL, Subcarpathia",
            source: "GeoNames",
            country_code: "PL",
            admin1: "Subcarpathia",
            feature_class: "P",
            feature_code: "PPL",
            population: 2000,
          },
        ],
      }),
    );
    expect(headings(container)).toEqual([
      "#",
      "Place",
      "Detail",
      "Distance",
      "Matched by",
      "Choose",
    ]);
    expect(rowCells(container, "geonames:1")).toEqual([
      "1",
      "Bircza",
      "PL, Subcarpathia",
      "0.4\u00a0km",
      "Name and near",
      "Choose",
    ]);
  });

  it("shows a person's own table by its own columns", () => {
    const container = mount(
      tableModel({
        columns: [
          { id: "fid", title: "FID", value_type: "integer" },
          { id: "nazwa", title: "Nazwa", value_type: "text" },
          { id: "parafia", title: "Parafia", value_type: "text" },
          { id: "dlugosc", title: "Długość", value_type: "number" },
          { id: "szerokosc", title: "Szerokość", value_type: "number" },
          { id: "uwagi", title: "Uwagi", value_type: "text" },
        ],
        rows: [
          {
            fid: 7,
            nazwa: "Bircza",
            parafia: "Bircza",
            dlugosc: 22.47,
            szerokosc: 49.69,
            uwagi: null,
          },
        ],
      }),
    );
    expect(headings(container)).toEqual(["#", "Nazwa", "Parafia", "Choose"]);
    expect(rowCells(container, "7")).toEqual([
      "1",
      "Bircza",
      "Bircza",
      "Choose",
    ]);
  });

  it("keeps the older candidates answer's fixed columns", () => {
    const container = mount(model(READY, { rows: ROWS }));
    expect(headings(container)).toEqual([
      "#",
      "Place",
      "Detail",
      "Distance",
      "Matched by",
      "Choose",
    ]);
  });
});

describe("LiveToolCandidatesPane controls", () => {
  const idle: PinnedLiveToolPhase = { kind: "idle" };
  const ready = READY;

  function control(container: ParentNode, selector: string) {
    return container.querySelector<HTMLButtonElement>(selector);
  }

  function press(element: Element | null) {
    if (!element) throw new Error("nothing to press");
    React.act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  it("offers Search while waiting for a request", () => {
    const onSearchNow = vi.fn();
    const container = mount(
      model(idle, { idleMessage: "Automatic search paused.", onSearchNow }),
    );
    press(control(container, "[data-live-tool-search]"));
    expect(onSearchNow).toHaveBeenCalledOnce();
    expect(
      control(mount(model(ready, { onSearchNow })), "[data-live-tool-search]"),
    ).toBeNull();
  });

  function modeRadio(container: ParentNode, label: string) {
    return (
      [
        ...container.querySelectorAll<HTMLElement>(
          "[data-live-tool-mode] [role='radio']",
        ),
      ].find((radio) => radio.textContent === label) ?? null
    );
  }

  it("names both modes and switches between them in one click", () => {
    const onToggleFollow = vi.fn();
    const following = mount(model(ready, { following: true, onToggleFollow }));
    expect(
      following
        .querySelector("[data-live-tool-mode]")
        ?.getAttribute("data-live-tool-mode"),
    ).toBe("follow");
    expect(
      modeRadio(following, "Follow records")?.getAttribute("aria-checked"),
    ).toBe("true");
    press(modeRadio(following, "Follow records"));
    expect(onToggleFollow).not.toHaveBeenCalled();
    press(modeRadio(following, "On request"));
    const paused = mount(model(idle, { following: false, onToggleFollow }));
    expect(modeRadio(paused, "On request")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    press(modeRadio(paused, "Follow records"));
    expect(onToggleFollow).toHaveBeenCalledTimes(2);
    expect(control(mount(model(idle)), "[data-live-tool-mode]")).toBeNull();
  });

  it("names the maps that carry the pins and lets each show or drop them", async () => {
    const onSetTargetMaps = vi.fn();
    const maps = [
      { id: "companion", title: "Seats map" },
      { id: "reference", title: "1795 survey" },
    ];
    expect(
      control(
        mount(
          model(ready, {
            availableMaps: maps.slice(0, 1),
            targetMapPaneIds: ["companion"],
            onSetTargetMaps,
          }),
        ),
        "[data-live-tool-maps]",
      )?.textContent,
    ).toBe("Pins on Seats map");
    expect(
      control(
        mount(model(ready, { availableMaps: [], onSetTargetMaps })),
        "[data-live-tool-maps]",
      ),
    ).toBeNull();
    const container = mount(
      model(ready, {
        availableMaps: maps,
        targetMapPaneIds: ["companion"],
        onSetTargetMaps,
      }),
    );
    const trigger = control(container, "[data-live-tool-maps]");
    expect(trigger?.textContent).toBe("Pins on Seats map");
    await React.act(async () => {
      trigger?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const survey = [...document.querySelectorAll("[role='checkbox']")].find(
      (box) =>
        document.getElementById(box.getAttribute("aria-labelledby") ?? "")
          ?.textContent === "1795 survey",
    );
    press(survey ?? null);
    expect(onSetTargetMaps).toHaveBeenCalledWith(["companion", "reference"]);
  });

  it("offers to add a missing account next to the status", () => {
    const onRepairCredential = vi.fn();
    const container = mount(
      model(idle, {
        credentialStatus: "missing",
        idleMessage: "GeoNames needs an API key.",
        onRepairCredential,
      }),
    );
    const repair = control(container, "[data-live-tool-repair]");
    expect(repair?.textContent).toBe("Add key");
    press(repair);
    expect(onRepairCredential).toHaveBeenCalledOnce();
    expect(
      control(
        mount(model(idle, { credentialStatus: "ready", onRepairCredential })),
        "[data-live-tool-repair]",
      ),
    ).toBeNull();
  });

  function mountInPane(paneModel: LiveToolPaneModel) {
    let slots: PaneChromeSlots = {};
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const render = (next: LiveToolPaneModel) =>
      React.act(() =>
        root.render(
          <PaneChromeProvider setSlots={(published) => (slots = published)}>
            <LiveToolCandidatesPane model={next} />
          </PaneChromeProvider>,
        ),
      );
    render(paneModel);
    return { container, slots: () => slots, render };
  }

  it("hands its controls to the pane chrome and keeps the body for candidates", () => {
    const onOpenToolInCanvas = vi.fn();
    const pane = mountInPane(
      model(ready, {
        statusLine: "GeoNames found 2 candidates for Городище",
        rows: ROWS,
        following: true,
        onToggleFollow: vi.fn(),
        onOpenToolInCanvas,
      }),
    );
    // One header and one strip: nothing of the toolbar is left in the body.
    expect(pane.container.querySelector("[data-live-tool-strip]")).toBeNull();
    expect(pane.container.querySelector("[data-live-tool-mode]")).toBeNull();
    expect(pane.slots().subHeader).toBeTruthy();
    expect(pane.slots().subHeaderFoldWidth).toBeGreaterThan(0);
    expect(pane.slots().headerTools).toBeTruthy();
    expect(pane.slots().menuItems?.map((item) => item.label)).toEqual([
      "Open tool in Canvas",
    ]);
    pane.slots().menuItems?.forEach((item) => item.onSelect());
    expect(onOpenToolInCanvas).toHaveBeenCalledOnce();
  });

  it("opens its settings as the pane's own inspector", () => {
    const onOpenChange = vi.fn();
    const form = <form data-test-settings="" />;
    const closed = mount(
      model(idle, { settings: { open: false, onOpenChange, body: form } }),
    );
    press(control(closed, "[data-live-tool-settings]"));
    expect(onOpenChange).toHaveBeenCalledWith(true);

    const pane = mountInPane(
      model(idle, { settings: { open: false, onOpenChange, body: form } }),
    );
    expect(pane.slots().inspector ?? null).toBeNull();
    pane.render(
      model(idle, { settings: { open: true, onOpenChange, body: form } }),
    );
    expect(pane.slots().inspector?.title).toBe("Lookup settings");
    expect(pane.slots().inspector?.body).toBe(form);
    pane.slots().inspector?.onClose();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps to the Stage chrome: no amber controls, no middle dots", () => {
    const container = mount(
      model(ready, {
        statusLine: "GeoNames found 2 candidates for Городище",
        rows: ROWS,
        following: true,
        onToggleFollow: vi.fn(),
        availableMaps: [
          { id: "a", title: "A" },
          { id: "b", title: "B" },
        ],
        targetMapPaneIds: ["a"],
        onSetTargetMaps: vi.fn(),
      }),
    );
    expect(container.textContent).not.toContain("\u00b7");
    expect(container.textContent).not.toMatch(/\bresults?\b/i);
    const source = readFileSync(
      path.resolve(__dirname, "LiveToolCandidatesPane.tsx"),
      "utf8",
    );
    // Amber stays on the request-limit message alone.
    expect(source.match(/colorWarning/g)).toHaveLength(1);
    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});

describe("LiveToolCandidatesPane query strip", () => {
  it("says what it searched, from which column and near what", () => {
    const container = mount(
      model(READY, {
        statusLine: "GeoNames found 2 candidates for Городище",
        rows: ROWS,
        query: {
          text: "Городище",
          column: "Settlement",
          near: "the record's pin",
        },
      }),
    );
    const text = (selector: string) =>
      container.querySelector(selector)?.textContent ?? "";
    expect(text("[data-live-tool-query-text]")).toBe("Городище");
    expect(text("[data-live-tool-query-column]")).toBe("from Settlement");
    expect(text("[data-live-tool-query-near]")).toBe("near the record's pin");
    expect(text("[data-live-tool-phase]")).toBe("2 candidates");
    // The live region keeps the whole sentence.
    expect(text("[data-live-tool-status]")).toBe(
      "GeoNames found 2 candidates for Городище",
    );
  });

  it("drops Near when the search reads a name alone", () => {
    const container = mount(
      model(READY, {
        rows: ROWS,
        query: { text: "Городище", column: "Record name", near: null },
      }),
    );
    expect(container.querySelector("[data-live-tool-query-near]")).toBeNull();
  });
});

describe("formatCandidateDistance", () => {
  it("rounds to one decimal, whole kilometres from 100", () => {
    expect(formatCandidateDistance(1.25)).toBe("1.3\u00a0km");
    expect(formatCandidateDistance(0)).toBe("0.0\u00a0km");
    expect(formatCandidateDistance(123.6)).toBe("124\u00a0km");
    expect(formatCandidateDistance(null)).toBe("");
    expect(formatCandidateDistance(Number.NaN)).toBe("");
  });
});
