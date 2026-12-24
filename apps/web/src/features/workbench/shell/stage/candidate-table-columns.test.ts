import { describe, expect, it } from "vitest";

import { parseLosslessJson } from "@/lib/lossless-json";
import {
  numberPlaceCandidateRows,
  parseTablePlaceCandidates,
  type PlaceCandidateRow,
  type TablePageLike,
} from "../../artifacts/presentation/place-candidates-model";

import {
  candidateCellText,
  planCandidateTableColumns,
  type CandidateTableColumn,
} from "./candidate-table-columns";

/** The 18 columns `gis.sgkp.lookup@1` answers with, in its order. */
const SGKP_COLUMNS = [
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
];

function sgkpRow(
  id: string,
  label: string,
  cells: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    label,
    powiat: "sanocki",
    rodzaj: "wieś",
    lon: 22.4,
    lat: 49.7,
    distance_km: null,
    komentarz: null,
    niepewnosc: null,
    nazwa_wig: null,
    inne_nazwy: null,
    transliteracja: null,
    prng: "12345",
    osm_id: "node/1",
    wig_id: "w-1",
    map_label: "[Bircza]",
    scan_url: `https://atlas.example/scan/${id}`,
    source: "SGKP",
    ...cells,
  };
}

/** The 13 columns `gis.geonames.lookup@1` answers with. */
const GEONAMES_COLUMNS = [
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
];

function plan(page: TablePageLike) {
  const parsed = parseTablePlaceCandidates(page);
  const rows = numberPlaceCandidateRows(parsed.rows);
  const columns = planCandidateTableColumns({
    columns: parsed.columns,
    detectedColumns: parsed.detectedColumns,
    rows,
  });
  return { rows, columns };
}

const titles = (columns: readonly CandidateTableColumn[]) =>
  columns.map((column) => column.title);

function cells(
  columns: readonly CandidateTableColumn[],
  row: PlaceCandidateRow | undefined,
): string[] {
  if (!row) throw new Error("no row");
  return columns.map((column) => candidateCellText(column, row));
}

describe("planCandidateTableColumns", () => {
  it("keeps the fixed columns for shared rows that carry no columns", () => {
    expect(titles(planCandidateTableColumns({ rows: [] }))).toEqual([
      "#",
      "Place",
      "Detail",
      "Distance",
      "Matched by",
    ]);
    expect(
      titles(planCandidateTableColumns({ columns: [], rows: [] })),
    ).toEqual(["#", "Place", "Detail", "Distance", "Matched by"]);
  });

  it("reads an SGKP answer searched by name alone as a historian's table", () => {
    const { rows, columns } = plan({
      columns: SGKP_COLUMNS,
      rows: [
        sgkpRow("1", "Bircza", { komentarz: "Siedziba gminy" }),
        sgkpRow("2", "Bóbrka", { scan_url: null }),
      ],
    });
    expect(titles(columns)).toEqual([
      "#",
      "Place",
      "Powiat",
      "Type",
      "Note",
      "Scan",
    ]);
    expect(columns.map((column) => column.kind)).toEqual([
      "number",
      "label",
      "text",
      "text",
      "text",
      "scan",
    ]);
    expect(cells(columns, rows[0])).toEqual([
      "1",
      "Bircza",
      "sanocki",
      "wieś",
      "Siedziba gminy",
      "Scan",
    ]);
    expect(cells(columns, rows[1])).toEqual([
      "2",
      "Bóbrka",
      "sanocki",
      "wieś",
      "",
      "",
    ]);
  });

  it("adds Distance and every SGKP field that has something in it", () => {
    const { rows, columns } = plan({
      columns: SGKP_COLUMNS,
      rows: [
        sgkpRow("1", "Bircza", {
          distance_km: 3.42,
          niepewnosc: "położenie przybliżone",
          nazwa_wig: "Bircza",
          inne_nazwy: ["Bircza Stara", "Bircza Nowa"],
          transliteracja: "Birča",
        }),
        sgkpRow("2", "Lipa", {
          lon: null,
          lat: null,
          distance_km: null,
        }),
      ],
    });
    expect(titles(columns)).toEqual([
      "#",
      "Place",
      "Powiat",
      "Type",
      "Distance",
      "Uncertainty",
      "WIG name",
      "Other names",
      "Transliteration",
      "Scan",
    ]);
    expect(cells(columns, rows[0])).toEqual([
      "1",
      "Bircza",
      "sanocki",
      "wieś",
      "3.4 km",
      "położenie przybliżone",
      "Bircza",
      "Bircza Stara, Bircza Nowa",
      "Birča",
      "Scan",
    ]);
    // The unlocalized entry has no number, but keeps its scan.
    expect(rows[1]?.pinIndex).toBeNull();
    expect(cells(columns, rows[1])).toEqual([
      "—",
      "Lipa",
      "sanocki",
      "wieś",
      "",
      "",
      "",
      "",
      "",
      "Scan",
    ]);
  });

  it("never shows an SGKP row's id, point or cross-references", () => {
    const { columns } = plan({
      columns: SGKP_COLUMNS,
      rows: [sgkpRow("1", "Bircza")],
    });
    const keys = columns.map((column) => column.key);
    for (const hidden of [
      "id",
      "lon",
      "lat",
      "source",
      "map_label",
      "prng",
      "osm_id",
      "wig_id",
    ])
      expect(keys).not.toContain(hidden);
  });

  it("reads a GeoNames answer as Place, Detail, Distance and Matched by", () => {
    const { rows, columns } = plan({
      columns: GEONAMES_COLUMNS,
      rows: [
        {
          id: "geonames:770000",
          label: "Bircza",
          lon: 22.47,
          lat: 49.69,
          distance_km: 1.25,
          matched_by: "both",
          detail: "PL, Subcarpathia, populated place",
          source: "GeoNames",
          country_code: "PL",
          admin1: "Subcarpathia",
          feature_class: "P",
          feature_code: "PPL",
          population: 2000,
        },
      ],
    });
    expect(titles(columns)).toEqual([
      "#",
      "Place",
      "Detail",
      "Distance",
      "Matched by",
    ]);
    expect(cells(columns, rows[0])).toEqual([
      "1",
      "Bircza",
      "PL, Subcarpathia, populated place",
      "1.3 km",
      "Name and near",
    ]);
  });

  it("shows a custom Polish table's own columns in its own order", () => {
    const { rows, columns } = plan({
      columns: [
        { id: "ID", title: "ID", value_type: "text" },
        { id: "parafia", title: "Parafia", value_type: "text" },
        { id: "nazwa", title: "Nazwa", value_type: "text" },
        { id: "dlugosc", title: "Długość", value_type: "number" },
        { id: "szerokosc", title: "Szerokość", value_type: "number" },
        { id: "uwagi", title: "Uwagi", value_type: "text" },
        { id: "pusta", title: "Pusta", value_type: "text" },
        { id: "url", title: "Skan", value_type: "text" },
      ],
      rows: [
        {
          ID: "p-1",
          parafia: "Bircza",
          nazwa: "Bircza",
          dlugosc: "22.47",
          szerokosc: "49.69",
          uwagi: "",
          pusta: null,
          url: "https://skany.example/1",
        },
        {
          ID: "p-2",
          parafia: "Lipa",
          nazwa: "Lipa",
          dlugosc: null,
          szerokosc: null,
          uwagi: "brak na mapie",
          pusta: "  ",
          url: "javascript:alert(1)",
        },
      ],
    });
    expect(titles(columns)).toEqual(["#", "Nazwa", "Parafia", "Uwagi", "Scan"]);
    expect(cells(columns, rows[0])).toEqual([
      "1",
      "Bircza",
      "Bircza",
      "",
      "Scan",
    ]);
    // A link that is not http(s) is no link at all.
    expect(cells(columns, rows[1])).toEqual([
      "—",
      "Lipa",
      "Lipa",
      "brak na mapie",
      "",
    ]);
  });

  it("formats an English table's distance and match columns", () => {
    const { rows, columns } = plan({
      columns: [
        { id: "key", title: "Key", value_type: "text" },
        { id: "place", title: "Place", value_type: "text" },
        { id: "longitude", title: "Longitude", value_type: "number" },
        { id: "latitude", title: "Latitude", value_type: "number" },
        { id: "distance", title: "Distance", value_type: "number" },
        { id: "matched_by", title: "Match", value_type: "text" },
        { id: "population", title: "Population", value_type: "integer" },
      ],
      rows: [
        {
          key: "k1",
          place: "Sanok",
          longitude: 22.2,
          latitude: 49.55,
          distance: 123.6,
          matched_by: "near",
          population: 38000,
        },
      ],
    });
    // With no `detail` column, population is the table's own say.
    expect(titles(columns)).toEqual([
      "#",
      "Place",
      "Distance",
      "Matched by",
      "Population",
    ]);
    expect(cells(columns, rows[0])).toEqual([
      "1",
      "Sanok",
      "124 km",
      "Near",
      "38000",
    ]);
  });

  it("leaves out a column empty on every row of the page", () => {
    const { columns } = plan({
      columns: [
        { id: "label", title: "Place", value_type: "text" },
        { id: "note", title: "Note", value_type: "text" },
        { id: "tags", title: "Tags", value_type: "text" },
      ],
      rows: [
        { label: "A", note: null, tags: [] },
        { label: "B", note: "", tags: [] },
      ],
    });
    expect(titles(columns)).toEqual(["#", "Place"]);
  });

  it("draws the columns a person chose, in their order, hidden ones included", () => {
    const parsed = parseTablePlaceCandidates({
      columns: SGKP_COLUMNS,
      rows: [sgkpRow("1", "Bircza")],
    });
    const rows = numberPlaceCandidateRows(parsed.rows);
    const columns = planCandidateTableColumns({
      columns: parsed.columns,
      detectedColumns: parsed.detectedColumns,
      rows,
      visibleColumnIds: ["scan_url", "label", "lon", "gone"],
    });
    expect(titles(columns)).toEqual(["#", "Scan", "Place", "Longitude"]);
    expect(columns.map((column) => column.kind)).toEqual([
      "number",
      "scan",
      "label",
      "text",
    ]);
    expect(cells(columns, rows[0])).toEqual(["1", "Scan", "Bircza", "22.4"]);
  });
});

describe("candidateCellText", () => {
  it("shows the exact source of an integer too large for a number", () => {
    const cells = parseLosslessJson(
      '{"sheet_id": 10000000000000001}',
    ) as Record<string, unknown>;
    const row = { label: "Gniezno", cells } as unknown as PlaceCandidateRow;
    const column = {
      kind: "text",
      columnId: "sheet_id",
    } as unknown as CandidateTableColumn;

    const text = candidateCellText(column, row);

    expect(text).toBe("10000000000000001");
  });
});
