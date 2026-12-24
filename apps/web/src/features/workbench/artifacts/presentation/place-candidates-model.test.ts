import { describe, expect, it } from "vitest";

import {
  detectTablePlaceColumns,
  findPlaceCandidateRow,
  isRateLimitError,
  numberPlaceCandidateRows,
  parseTablePlaceCandidates,
  placeCandidateRowsToPins,
  type PlaceTableColumn,
  type TablePageLike,
} from "./place-candidates-model";

describe("isRateLimitError", () => {
  it("reads a GeoNames credit limit from the sentence the node raises", () => {
    expect(
      isRateLimitError(
        "step_reported",
        "GeoNames hourly credit limit reached for this account. Try again later.",
      ),
    ).toBe(true);
    expect(
      isRateLimitError(
        "step_reported",
        "GeoNames daily credit limit reached for this account. Try again later.",
      ),
    ).toBe(true);
    expect(
      isRateLimitError(
        null,
        "GeoNames weekly credit limit reached for this account. Try again later.",
      ),
    ).toBe(true);
  });

  it("reads a limit from a structured code with no sentence to parse", () => {
    for (const code of [
      "rate_limit",
      "RATE-LIMIT",
      " too_many_requests ",
      "credit_limit",
      "quota_exceeded",
      "429",
    ]) {
      expect(isRateLimitError(code, null), code).toBe(true);
    }
  });

  it("reads an HTTP refusal by its status", () => {
    expect(isRateLimitError(null, "GeoNames returned HTTP 429")).toBe(true);
    expect(isRateLimitError(null, "Too Many Requests")).toBe(true);
  });

  it("keeps every other failure a plain failure", () => {
    expect(
      isRateLimitError("key_rejected", "GeoNames rejected the account."),
    ).toBe(false);
    expect(
      isRateLimitError("provider_unavailable", "Could not reach GeoNames"),
    ).toBe(false);
    expect(
      isRateLimitError("step_reported", "Give a place name to look up."),
    ).toBe(false);
    expect(isRateLimitError(null, "The tool call failed (HTTP 500).")).toBe(
      false,
    );
    expect(isRateLimitError(null, null)).toBe(false);
    expect(isRateLimitError("   ", null)).toBe(false);
    expect(isRateLimitError("internal", "")).toBe(false);
  });
});

/** A column as the module reports it. Pages spell the type `value_type`. */
function column(
  id: string,
  overrides: Partial<Omit<PlaceTableColumn, "id">> = {},
): PlaceTableColumn {
  return {
    id,
    title: overrides.title ?? id,
    ...(overrides.valueType === undefined
      ? {}
      : { valueType: overrides.valueType }),
  };
}

/** The columns a `gis.geonames.lookup@1` answer carries. */
const PLACE_COLUMNS = [
  column("id"),
  column("label"),
  column("lon", { valueType: "number" }),
  column("lat", { valueType: "number" }),
  column("distance_km", { valueType: "number" }),
  column("matched_by"),
  column("detail"),
  column("source"),
];

function pageColumn(item: PlaceTableColumn): {
  id: string;
  title: string;
  value_type: string;
} {
  return {
    id: item.id,
    title: item.title,
    value_type: item.valueType ?? "unknown",
  };
}

function page(
  rows: readonly Record<string, unknown>[],
  columns: readonly PlaceTableColumn[] = PLACE_COLUMNS,
): TablePageLike {
  return { columns: columns.map(pageColumn), rows };
}

describe("detectTablePlaceColumns", () => {
  it("reads a lookup's own table by its column ids", () => {
    expect(detectTablePlaceColumns(PLACE_COLUMNS)).toMatchObject({
      idColumn: "id",
      labelColumn: "label",
      lonColumn: "lon",
      latColumn: "lat",
      distanceColumn: "distance_km",
      matchedByColumn: "matched_by",
      detailColumn: "detail",
      sourceColumn: "source",
    });
  });

  it("reads a table whose columns are only named in their titles", () => {
    const columns = [
      column("c0", { title: "Hasło" }),
      column("c1", { title: "szerokość" }),
      column("c2", { title: "DŁUGOŚĆ" }),
      column("c3", { title: "Odległość" }),
    ];
    expect(detectTablePlaceColumns(columns)).toMatchObject({
      labelColumn: "c0",
      latColumn: "c1",
      lonColumn: "c2",
    });
  });

  it("takes a second-hand name for each role", () => {
    const columns = [
      column("geoname_id"),
      column("nazwa"),
      column("lng", { valueType: "number" }),
      column("latitude", { valueType: "number" }),
      column("distance"),
      column("scan_url"),
    ];
    expect(detectTablePlaceColumns(columns)).toMatchObject({
      idColumn: "geoname_id",
      labelColumn: "nazwa",
      lonColumn: "lng",
      latColumn: "latitude",
      distanceColumn: "distance",
      scanUrlColumn: "scan_url",
    });
  });

  it("lets an explicit column win, and ignores one the table does not have", () => {
    const columns = [
      column("id"),
      column("label"),
      column("lon", { valueType: "number" }),
      column("lat", { valueType: "number" }),
      column("wsp_x", { valueType: "number" }),
      column("wsp_y", { valueType: "number" }),
    ];
    expect(
      detectTablePlaceColumns(columns, {
        lonColumn: "wsp_x",
        latColumn: "wsp_y",
      }),
    ).toMatchObject({ lonColumn: "wsp_x", latColumn: "wsp_y" });
    // A saved View naming a column the table no longer has still reads a table.
    expect(
      detectTablePlaceColumns(columns, {
        lonColumn: "gone",
        latColumn: "gone_too",
      }),
    ).toMatchObject({ lonColumn: "lon", latColumn: "lat" });
  });

  it("falls back to the first text column for the label", () => {
    const columns = [
      column("fid", { valueType: "integer" }),
      column("mystery", { valueType: "text" }),
      column("count", { valueType: "integer" }),
    ];
    expect(detectTablePlaceColumns(columns)).toMatchObject({
      idColumn: "fid",
      labelColumn: "mystery",
      lonColumn: null,
      latColumn: null,
    });
  });

  it("says it found nothing rather than guessing a coordinate", () => {
    const empty = [column("anything"), column("other")];
    expect(detectTablePlaceColumns(empty)).toMatchObject({
      idColumn: null,
      lonColumn: null,
      latColumn: null,
      distanceColumn: null,
      matchedByColumn: null,
      detailColumn: null,
      sourceColumn: null,
      scanUrlColumn: null,
    });
    // The first text column is a name, never a longitude.
    expect(detectTablePlaceColumns(empty).labelColumn).toBe("anything");
  });
});

describe("parseTablePlaceCandidates", () => {
  it("reads a localized table and numbers its rows and pins together", () => {
    const parsed = parseTablePlaceCandidates(
      page([
        {
          id: "706486",
          label: "Городище",
          lon: 24.9375,
          lat: 50.5142,
          distance_km: 0.4,
          matched_by: "both",
          detail: "Ukraine",
          source: "GeoNames",
        },
        {
          id: "691543",
          label: "Городище",
          lon: 25.0036,
          lat: 50.55,
          distance_km: 7.9,
          matched_by: "name",
        },
      ]),
      { sourceFallback: "GeoNames", query: "Городище" },
    );
    expect(parsed.rows.map((row) => row.index)).toEqual([1, 2]);
    expect(parsed.rows.map((row) => row.pinIndex)).toEqual([1, 2]);
    expect(parsed.rows[0]).toMatchObject({
      id: "706486",
      label: "Городище",
      source: "GeoNames",
      lon: 24.9375,
      lat: 50.5142,
      distanceKm: 0.4,
      matchedBy: "both",
      detail: "Ukraine",
    });
    expect(parsed.source).toBe("GeoNames");
    expect(parsed.query).toBe("Городище");
    expect(parsed.columns?.map((item) => item.id)).toEqual(
      PLACE_COLUMNS.map((item) => item.id),
    );
    expect(parsed.detectedColumns).toMatchObject({
      idColumn: "id",
      labelColumn: "label",
      lonColumn: "lon",
      latColumn: "lat",
    });
  });

  it("keeps an entry with no coordinates and gives it no pin number", () => {
    const columns = [
      column("sgkp_id"),
      column("haslo"),
      column("lon"),
      column("lat"),
      column("scan_url"),
    ];
    const parsed = parseTablePlaceCandidates(
      page(
        [
          { sgkp_id: "100", haslo: "Bełżec", lon: 24.1, lat: 50.4 },
          { sgkp_id: "101", haslo: "Bircza", lon: null, lat: null },
          { sgkp_id: "102", haslo: "Bóbrka", lon: 24.2, lat: 49.7 },
        ],
        columns,
      ),
      { sourceFallback: "SGKP" },
    );
    expect(parsed.rows.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(parsed.rows.map((row) => row.pinIndex)).toEqual([1, null, 2]);
    expect(parsed.rows.map((row) => row.lon)).toEqual([24.1, null, 24.2]);
    expect(parsed.rows.map((row) => row.lat)).toEqual([50.4, null, 49.7]);
    expect(parsed.rows[1]?.label).toBe("Bircza");
    expect(parsed.rows[1]?.id).toBe("101");
  });

  it("reads a coordinate a table holds as text, and refuses one it does not", () => {
    const coordinates = (lon: unknown, lat: unknown) => {
      const row = parseTablePlaceCandidates(
        page([{ id: "1", label: "X", lon, lat }]),
      ).rows[0];
      return [row?.lon, row?.lat, row?.pinIndex];
    };
    expect(coordinates("24.9375", "50.5142")).toEqual([24.9375, 50.5142, 1]);
    expect(coordinates("24.9375 ", " 50.5142")).toEqual([24.9375, 50.5142, 1]);
    expect(coordinates("24.9 m", 50.5)).toEqual([null, 50.5, null]);
    expect(coordinates("", "")).toEqual([null, null, null]);
    expect(coordinates(181, 50)).toEqual([null, 50, null]);
    expect(coordinates(24, 91)).toEqual([24, null, null]);
    expect(coordinates(Number.NaN, 50)).toEqual([null, 50, null]);
  });

  it("numbers an id-less row into an id of its own", () => {
    const columns = [column("name"), column("lon"), column("lat")];
    const rows = parseTablePlaceCandidates(
      page(
        [
          { name: "A", lon: 1, lat: 1 },
          { name: "B", lon: "", lat: "" },
          { name: "C" },
        ],
        columns,
      ),
    ).rows;
    expect(rows.map((row) => row.id)).toEqual(["row-1", "row-2", "row-3"]);
    expect(rows.map((row) => row.pinIndex)).toEqual([1, null, null]);
  });

  it("reads matched_by as one word or as a list", () => {
    const matched = (value: unknown) =>
      parseTablePlaceCandidates(
        page([{ id: "1", label: "X", matched_by: value }]),
      ).rows[0]?.matchedBy;
    expect(matched("both")).toBe("both");
    expect(matched("name")).toBe("name");
    expect(matched("near")).toBe("near");
    expect(matched(["name", "near"])).toBe("both");
    expect(matched(["near"])).toBe("near");
    expect(matched("fuzzy")).toBeNull();
    expect(matched(null)).toBeNull();
  });

  it("keeps a scan link only when it is a web address", () => {
    const scan = (scan_url: unknown) =>
      parseTablePlaceCandidates(
        page(
          [{ id: "1", label: "X", scan_url }],
          [column("id"), column("label"), column("scan_url")],
        ),
      ).rows[0]?.scanUrl;
    expect(scan("https://sgkp.example/1234")).toBe("https://sgkp.example/1234");
    expect(scan(" http://sgkp.example/a/b ")).toBe("http://sgkp.example/a/b");
    expect(scan("javascript:alert(1)")).toBeNull();
    expect(scan("sgkp.example/1234")).toBeNull();
    expect(scan(7)).toBeNull();
    expect(scan(null)).toBeNull();
  });

  it("keeps the row's own cells beside the fields it read", () => {
    const row = parseTablePlaceCandidates(
      page([
        {
          id: "706486",
          label: "Городище",
          lon: 24.9,
          lat: 50.5,
          population: 1200,
          country_code: "UA",
        },
      ]),
    ).rows[0];
    expect(row?.cells).toEqual({
      id: "706486",
      label: "Городище",
      lon: 24.9,
      lat: 50.5,
      population: 1200,
      country_code: "UA",
    });
  });

  it("reads the cells a table page from the server carries as previews", () => {
    const row = parseTablePlaceCandidates(
      page([
        {
          id: { value: "706486", row_index: 0, encoding: "native" },
          label: { value: "Городище", row_index: 0, encoding: "native" },
          lon: { value: 24.9, row_index: 0, encoding: "native" },
          lat: { value: 50.5, row_index: 0, encoding: "native" },
        },
      ]),
    ).rows[0];
    expect(row).toMatchObject({
      id: "706486",
      label: "Городище",
      lon: 24.9,
      lat: 50.5,
      pinIndex: 1,
    });
  });

  it("takes the source per row when the table carries one", () => {
    const rows = parseTablePlaceCandidates(
      page([
        { id: "1", label: "A", source: "SGKP" },
        { id: "2", label: "B" },
      ]),
      { sourceFallback: "GeoNames" },
    ).rows;
    expect(rows.map((row) => row.source)).toEqual(["SGKP", "GeoNames"]);
  });

  it("keeps a near point that is a WGS84 point and drops one that is not", () => {
    const near = (value: unknown) =>
      parseTablePlaceCandidates(page([]), {
        near: value as { lon: number; lat: number } | null,
      }).near;
    expect(near({ lon: 24.9, lat: 50.5 })).toEqual({ lon: 24.9, lat: 50.5 });
    expect(near({ lon: 200, lat: 50.5 })).toBeNull();
    expect(near(null)).toBeNull();
  });

  it("answers with no rows for a page that has none", () => {
    const parsed = parseTablePlaceCandidates(page([], []));
    expect(parsed.rows).toEqual([]);
    expect(parsed.source).toBe("");
    expect(parsed.query).toBeNull();
    expect(parsed.columns).toEqual([]);
  });
});

describe("parseTablePlaceCandidates with the table a lookup really answers with", () => {
  /** `gis.sgkp.lookup@1`'s columns, as the gis plugin writes them. */
  const sgkpPage = (
    rows: readonly Record<string, unknown>[],
  ): TablePageLike => ({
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
    rows,
  });

  it("reads the roles out of eighteen historian's columns", () => {
    const parsed = parseTablePlaceCandidates(
      sgkpPage([
        {
          id: "sgkp:1482",
          label: "Bircza",
          powiat: "Przemysl",
          rodzaj: "wieś",
          lon: 22.53,
          lat: 49.56,
          distance_km: 12.4,
          scan_url: "https://atlas.example/scan/1482",
          source: "SGKP",
        },
        {
          id: "sgkp:2210",
          label: "Bóbrka",
          powiat: "Dobromyl",
          lon: null,
          lat: null,
          scan_url: "https://atlas.example/scan/2210",
          source: "SGKP",
        },
      ]),
    );
    expect(parsed.detectedColumns).toMatchObject({
      idColumn: "id",
      labelColumn: "label",
      lonColumn: "lon",
      latColumn: "lat",
      distanceColumn: "distance_km",
      detailColumn: "powiat",
      sourceColumn: "source",
      scanUrlColumn: "scan_url",
      matchedByColumn: null,
    });
    expect(parsed.rows.map((row) => row.pinIndex)).toEqual([1, null]);
    expect(parsed.rows.map((row) => row.detail)).toEqual([
      "Przemysl",
      "Dobromyl",
    ]);
    expect(parsed.rows.map((row) => row.scanUrl)).toEqual([
      "https://atlas.example/scan/1482",
      "https://atlas.example/scan/2210",
    ]);
    expect(parsed.rows.map((row) => row.source)).toEqual(["SGKP", "SGKP"]);
    // Every column stays on the row, including the ones with no role at all.
    expect(parsed.rows[0]?.cells).toMatchObject({
      powiat: "Przemysl",
      rodzaj: "wieś",
    });
    expect(parsed.rows[0]?.attributes).toEqual({});
    expect(
      placeCandidateRowsToPins(parsed.rows).map((pin) => pin.number),
    ).toEqual(["1"]);
  });

  it("unwraps TableCellPreviewResponse ({display, truncated}) cells returned by GET /table/page", () => {
    const cell = (display: string | number | boolean | null) => ({
      display,
      truncated: false,
      original_length: null,
    });
    const parsed = parseTablePlaceCandidates(
      sgkpPage([
        {
          id: cell("sgkp:1482"),
          label: cell("Bircza"),
          powiat: cell("Przemysl"),
          rodzaj: cell("wieś"),
          lon: cell(22.53),
          lat: cell(49.56),
          distance_km: cell(12.4),
          scan_url: cell("https://atlas.example/scan/1482"),
          source: cell("SGKP"),
        },
        {
          id: cell("sgkp:2210"),
          label: cell("Bóbrka"),
          powiat: cell("Dobromyl"),
          rodzaj: cell("wieś"),
          lon: cell(null),
          lat: cell(null),
          distance_km: cell(null),
          scan_url: cell("https://atlas.example/scan/2210"),
          source: cell("SGKP"),
        },
      ]),
    );
    expect(parsed.source).toBe("SGKP");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      index: 1,
      pinIndex: 1,
      id: "sgkp:1482",
      label: "Bircza",
      lon: 22.53,
      lat: 49.56,
      distanceKm: 12.4,
      detail: "Przemysl",
      scanUrl: "https://atlas.example/scan/1482",
      source: "SGKP",
    });
    expect(parsed.rows[0]?.cells).toMatchObject({
      label: "Bircza",
      powiat: "Przemysl",
      rodzaj: "wieś",
      lon: 22.53,
      lat: 49.56,
    });
    expect(parsed.rows[1]).toMatchObject({
      index: 2,
      pinIndex: null,
      id: "sgkp:2210",
      label: "Bóbrka",
      lon: null,
      lat: null,
      distanceKm: null,
      detail: "Dobromyl",
      scanUrl: "https://atlas.example/scan/2210",
      source: "SGKP",
    });
    expect(parsed.rows[1]?.cells?.lon).toBeNull();
  });
});

/** Three places as a lookup's table ranks them. */
function lookupRows() {
  return parseTablePlaceCandidates(
    page([
      {
        id: "geonames:706486",
        label: "Городище",
        lon: 24.9375,
        lat: 50.5142,
        distance_km: 0.4,
        matched_by: "both",
        detail: "Ukraine, Ivano-Frankivs'k",
        source: "GeoNames",
      },
      {
        id: "geonames:691543",
        label: "Городище",
        lon: 25.0036,
        lat: 50.55,
        distance_km: 7.9,
        matched_by: "name",
        source: "GeoNames",
      },
      {
        id: "geonames:466617",
        label: "Hrobyshche",
        lon: 25.4,
        lat: 50.9,
        matched_by: "near",
        source: "GeoNames",
      },
    ]),
  ).rows;
}

describe("placeCandidateRowsToPins", () => {
  it("numbers one pin per row, in row order", () => {
    const rows = lookupRows();

    const pins = placeCandidateRowsToPins(rows);

    expect(pins.map((pin) => pin.index)).toEqual([1, 2, 3]);
    expect(pins.map((pin) => pin.number)).toEqual(["1", "2", "3"]);
    expect(pins.map((pin) => pin.id)).toEqual(rows.map((row) => row.id));
    expect(pins.map((pin) => pin.lon)).toEqual(rows.map((row) => row.lon));
    expect(pins[0]).toMatchObject({
      source: "GeoNames",
      distanceKm: 0.4,
      label: "Городище",
    });
  });

  it("keeps a row and its pin the same number after a filtered subset", () => {
    const named = lookupRows().filter((row) => row.matchedBy !== "near");

    const pins = placeCandidateRowsToPins(named);

    expect(pins.map((pin) => pin.index)).toEqual([1, 2]);
  });

  it("makes no pin from no rows", () => {
    expect(placeCandidateRowsToPins([])).toEqual([]);
  });
});

describe("numberPlaceCandidateRows", () => {
  it("renumbers a filtered or re-sorted subset from 1", () => {
    const rows = lookupRows();

    const reversed = numberPlaceCandidateRows([...rows].reverse());

    expect(reversed.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(reversed[0]?.id).toBe("geonames:466617");
    // Renumbering keeps every other field.
    expect(reversed[2]).toMatchObject({
      id: "geonames:706486",
      matchedBy: "both",
      detail: "Ukraine, Ivano-Frankivs'k",
    });
  });
});

describe("findPlaceCandidateRow", () => {
  it("finds the row a pin click names", () => {
    const rows = lookupRows();

    const found = findPlaceCandidateRow(rows, "geonames:691543");
    const missing = findPlaceCandidateRow(rows, "geonames:000000");

    expect(found?.index).toBe(2);
    expect(missing).toBeNull();
  });
});

describe("numberPlaceCandidateRows with unlocalized rows", () => {
  const unlocalized = parseTablePlaceCandidates(
    page(
      [
        { id: "1", label: "A", lon: 24, lat: 50 },
        { id: "2", label: "B", lon: null, lat: null },
        { id: "3", label: "C", lon: 25, lat: 51 },
        { id: "4", label: "D", lon: 26, lat: 52 },
      ],
      [column("id"), column("label"), column("lon"), column("lat")],
    ),
  ).rows;

  it("renumbers rows from 1 and pins only over the ones with a point", () => {
    const reversed = numberPlaceCandidateRows([...unlocalized].reverse());
    expect(reversed.map((row) => row.index)).toEqual([1, 2, 3, 4]);
    expect(reversed.map((row) => row.pinIndex)).toEqual([1, 2, null, 3]);
    expect(reversed.map((row) => row.id)).toEqual(["4", "3", "2", "1"]);
  });

  it("hands back rows that are already numbered untouched", () => {
    const again = numberPlaceCandidateRows(unlocalized);
    expect(again[0]).toBe(unlocalized[0]);
    expect(again[1]).toBe(unlocalized[1]);
  });
});

describe("placeCandidateRowsToPins with unlocalized rows", () => {
  const rows = parseTablePlaceCandidates(
    page(
      [
        { id: "1", label: "A", lon: 24, lat: 50 },
        { id: "2", label: "B", lon: null, lat: null },
        { id: "3", label: "C", lon: 25, lat: 51 },
      ],
      [column("id"), column("label"), column("lon"), column("lat")],
    ),
  ).rows;

  it("draws no pin for a row with no point, and keeps the numbers", () => {
    const pins = placeCandidateRowsToPins(rows);
    expect(pins.map((pin) => pin.id)).toEqual(["1", "3"]);
    expect(pins.map((pin) => pin.number)).toEqual(["1", "2"]);
    expect(pins.every((pin) => Number.isFinite(pin.lon))).toBe(true);
  });

  it("numbers a pin by its row when the caller renumbered the rows", () => {
    const pins = placeCandidateRowsToPins(
      numberPlaceCandidateRows([...rows].reverse()),
    );
    expect(pins.map((pin) => [pin.id, pin.number])).toEqual([
      ["3", "1"],
      ["1", "2"],
    ]);
  });

  it("never draws a pin at a coordinate it does not have", () => {
    const lonely = [{ ...rows[1]! }];
    expect(placeCandidateRowsToPins(lonely)).toEqual([]);
  });
});
