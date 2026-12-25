import { describe, expect, it } from "vitest";

import type { TablePayload } from "./decision-queue-model";
import {
  choosableRelatedIndices,
  defaultRelatedColumns,
  indexRelatedCandidates as indexFromQueue,
  type RelatedCandidatesConfig,
  isStaleRelatedPick,
  parseRelatedCandidatesConfig,
  pickedRelatedRow,
  reflectedColumnIds,
  reflectedValues,
  relatedCoordinateCells,
  relatedReflector,
  staleOverrideColumns,
  relatedCandidateRows,
  relatedCandidatesPhase,
  relatedPickCandidateId,
} from "./related-candidates-model";

function indexRelatedCandidates(
  table: TablePayload,
  config: RelatedCandidatesConfig,
) {
  return indexFromQueue(
    table,
    config,
    table.rows.map((row) => [
      String(row[config.keyColumn]),
      String(row[config.idColumn] ?? "").trim()
        ? String(row[config.idColumn])
        : null,
    ]),
  );
}

const column = (id: string, value_type = "text") => ({
  id,
  title: id,
  value_type,
});

/** What the matcher writes on both ports: one schema, keyed by reference. */
const MATCHER_COLUMNS = [
  column("reference_id"),
  column("candidate_id"),
  column("candidate_rank", "integer"),
  column("match_score", "number"),
  column("match_status"),
  column("in_expected_scope", "boolean"),
  column("match_margin", "number"),
  column("shared_match_count", "integer"),
  column("ocr_text"),
  column("sheet"),
  column("longitude", "number"),
  column("latitude", "number"),
];

function candidate(
  reference: string | number,
  id: string | null,
  rank: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    reference_id: reference,
    candidate_id: id,
    candidate_rank: rank,
    match_score: 1 - rank / 10,
    match_status: "ambiguous",
    in_expected_scope: true,
    match_margin: 0.1,
    shared_match_count: 2,
    ocr_text: `Reading ${id ?? "?"}`,
    sheet: "27",
    longitude: 19 + rank / 10,
    latitude: 50,
    ...extra,
  };
}

const CANDIDATES: TablePayload = {
  columns: MATCHER_COLUMNS,
  rows: [
    candidate("r1", "c1", 1),
    candidate("r1", "c2", 2, { longitude: null, latitude: null }),
    candidate(2, "c1", 1),
    candidate(2, " ", 2),
    candidate(2, "dup", 3),
    candidate(2, "dup", 4),
  ],
};

const MATCHER_CONFIG = parseRelatedCandidatesConfig({
  key_column: "reference_id",
  mode: "single_row",
})!;

describe("parseRelatedCandidatesConfig", () => {
  it("falls back to the items' key and the matcher's id column", () => {
    expect(MATCHER_CONFIG).toEqual({
      keyColumn: "reference_id",
      idColumn: "candidate_id",
      labelColumn: null,
      lonColumn: null,
      latColumn: null,
    });
  });

  it("defaults the foreign key to the resolved item ID when the item uses a title", () => {
    const config = parseRelatedCandidatesConfig(
      { key_column: "Seat" },
      "reference_id",
    );
    expect(config?.keyColumn).toBe("reference_id");
  });

  it("takes every candidate setting the step names", () => {
    expect(
      parseRelatedCandidatesConfig({
        key_column: "seat",
        candidate_key_column: "seat_ref",
        candidate_id_column: "gid",
        candidate_label_column: "name",
        candidate_lon_column: "x",
        candidate_lat_column: "y",
      }),
    ).toEqual({
      keyColumn: "seat_ref",
      idColumn: "gid",
      labelColumn: "name",
      lonColumn: "x",
      latColumn: "y",
    });
  });

  it("has nothing to match on without any key", () => {
    expect(parseRelatedCandidatesConfig({ mode: "single_row" })).toBeNull();
    expect(parseRelatedCandidatesConfig(null)).toBeNull();
  });
});

describe("relatedCandidateRows", () => {
  const index = indexRelatedCandidates(CANDIDATES, MATCHER_CONFIG);

  it("groups by the foreign key whatever its cell type", () => {
    expect(relatedCandidateRows(index, "r1").rows.map((row) => row.id)).toEqual(
      ["c1", "c2"],
    );
    expect(relatedCandidateRows(index, "2").rows).toHaveLength(4);
    expect(relatedCandidateRows(index, "missing").rows).toEqual([]);
    expect(relatedCandidateRows(index, null).rows).toEqual([]);
  });

  it("names a candidate by its OCR text, not by its status", () => {
    const parsed = relatedCandidateRows(index, "r1");
    expect(parsed.detectedColumns?.labelColumn).toBe("ocr_text");
    expect(parsed.rows[0]?.label).toBe("Reading c1");
  });

  it("keeps a row without a point, unpinned", () => {
    const [first, second] = relatedCandidateRows(index, "r1").rows;
    expect(first).toMatchObject({ lon: 19.1, lat: 50, pinIndex: 1 });
    expect(second).toMatchObject({ lon: null, lat: null, pinIndex: null });
  });

  it("reads any pair of tables, with no point at all", () => {
    const plain = indexRelatedCandidates(
      {
        columns: [column("seat"), column("gid"), column("name")],
        rows: [{ seat: "a", gid: "g1", name: "Alpha" }],
      },
      parseRelatedCandidatesConfig({
        key_column: "seat",
        candidate_id_column: "gid",
      })!,
    );
    const [row] = relatedCandidateRows(plain, "a").rows;
    expect(row).toMatchObject({ id: "g1", label: "Alpha", lon: null });
    expect([...choosableRelatedIndices(plain, "a")]).toEqual([1]);
  });
});

describe("choosableRelatedIndices", () => {
  it("uses exact server keys even when numeric values round in JSON", () => {
    const id = "9007199254740993";
    const original = candidate(1e-7, null, 1, { candidate_id: Number(id) });
    const exact = indexFromQueue(
      { columns: MATCHER_COLUMNS, rows: [original] },
      MATCHER_CONFIG,
      [["1e-07", id]],
    );
    expect(relatedCandidateRows(exact, "1e-07").rows[0]?.id).toBe(id);
    expect(
      pickedRelatedRow(exact, "1e-07", {
        pickedCandidate: id,
        pickedCandidateSource: "related",
      }),
    ).toBe(original);
  });

  const index = indexRelatedCandidates(CANDIDATES, MATCHER_CONFIG);

  it("refuses a blank id and an id two rows share", () => {
    expect([...choosableRelatedIndices(index, "2")]).toEqual([1]);
    expect([...choosableRelatedIndices(index, "r1")]).toEqual([1, 2]);
  });

  it("refuses every row when the id column is missing", () => {
    const noIds = indexRelatedCandidates(
      CANDIDATES,
      parseRelatedCandidatesConfig({
        key_column: "reference_id",
        candidate_id_column: "gone",
      })!,
    );
    expect(choosableRelatedIndices(noIds, "r1").size).toBe(0);
  });
});

describe("related picks", () => {
  const index = indexRelatedCandidates(CANDIDATES, MATCHER_CONFIG);

  const related = (pickedCandidate: string) => ({
    pickedCandidate,
    pickedCandidateSource: "related" as const,
  });
  const group = (pickedCandidate: string) => ({
    pickedCandidate,
    pickedCandidateSource: "group" as const,
  });
  it("distinguishes candidate sources even for IDs starting with related:", () => {
    expect(relatedPickCandidateId(related("related:atlas"))).toBe(
      "related:atlas",
    );
    expect(relatedPickCandidateId(group("related:atlas"))).toBeNull();
    expect(relatedPickCandidateId(null)).toBeNull();
  });

  it("preserves significant whitespace in otherwise identical raw IDs", () => {
    const exact = indexRelatedCandidates(
      {
        columns: MATCHER_COLUMNS,
        rows: [candidate("r", " c1 ", 1), candidate("r", "c1", 2)],
      },
      MATCHER_CONFIG,
    );
    expect(relatedCandidateRows(exact, "r").rows.map((row) => row.id)).toEqual([
      " c1 ",
      "c1",
    ]);
    expect(choosableRelatedIndices(exact, "r").size).toBe(2);
    expect(pickedRelatedRow(exact, "r", related(" c1 "))?.candidate_rank).toBe(
      1,
    );
  });

  it("finds the picked row, and calls a gone or ambiguous pick stale", () => {
    expect(pickedRelatedRow(index, "r1", related("c2"))).toMatchObject({
      candidate_id: "c2",
    });
    expect(pickedRelatedRow(index, "r1", group("c2"))).toBeNull();
    expect(isStaleRelatedPick(index, "r1", related("c2"))).toBe(false);
    expect(isStaleRelatedPick(index, "r1", related("c9"))).toBe(true);
    expect(isStaleRelatedPick(index, "2", related("dup"))).toBe(true);
    // A lookup's pick is not this table's to judge.
    expect(isStaleRelatedPick(index, "r1", group("geonames:1"))).toBe(false);
  });

  it("stands in for shared columns but the item key and the foreign key", () => {
    const items = [
      column("seat_key"),
      column("reference_id"),
      column("ocr_text"),
      column("longitude", "number"),
      column("own_note"),
    ];
    const ids = reflectedColumnIds(items, index, "seat_key");
    expect(ids).toEqual(["ocr_text", "longitude"]);
    const picked = pickedRelatedRow(index, "r1", related("c2"))!;
    expect(reflectedValues(picked, ids)).toEqual({
      ocr_text: "Reading c2",
      longitude: null,
    });
  });
});

describe("defaultRelatedColumns", () => {
  it("leads with the label, then rank, score and sheet", () => {
    const index = indexRelatedCandidates(CANDIDATES, MATCHER_CONFIG);
    expect(defaultRelatedColumns(index)).toEqual([
      "ocr_text",
      "candidate_rank",
      "match_score",
      "sheet",
    ]);
  });

  it("shows a plain table's own columns, less key, id and point", () => {
    const index = indexRelatedCandidates(
      {
        columns: [
          column("seat"),
          column("gid"),
          column("name"),
          column("parish"),
          column("lon", "number"),
          column("lat", "number"),
        ],
        rows: [],
      },
      parseRelatedCandidatesConfig({
        key_column: "seat",
        candidate_id_column: "gid",
        candidate_lon_column: "lon",
        candidate_lat_column: "lat",
      })!,
    );
    expect(defaultRelatedColumns(index)).toEqual(["name", "parish"]);
  });
});

describe("relatedCandidatesPhase", () => {
  const item = { key: "r1", title: "Seat 1" };
  const index = indexRelatedCandidates(CANDIDATES, MATCHER_CONFIG);

  it("says what the table holds for the record in hand", () => {
    const ready = relatedCandidatesPhase({
      loading: false,
      error: null,
      item,
      candidates: relatedCandidateRows(index, "r1"),
    });
    expect(ready.phase.kind).toBe("ready");
    expect(ready.statusLine).toBe("2 candidates for Seat 1.");
    expect(
      relatedCandidatesPhase({
        loading: false,
        error: null,
        item,
        candidates: relatedCandidateRows(index, "none"),
      }).phase.kind,
    ).toBe("empty");
  });

  it("puts a failed load before a stale answer and idles with no record", () => {
    const candidates = relatedCandidateRows(index, "r1");
    expect(
      relatedCandidatesPhase({ loading: true, error: "Nope", item, candidates })
        .phase,
    ).toMatchObject({ kind: "error", reason: "failed", message: "Nope" });
    expect(
      relatedCandidatesPhase({ loading: true, error: null, item, candidates })
        .phase.kind,
    ).toBe("loading");
    expect(
      relatedCandidatesPhase({
        loading: false,
        error: null,
        item: null,
        candidates,
      }).phase.kind,
    ).toBe("idle");
  });
});

describe("staleOverrideColumns", () => {
  it("keeps edits to what every candidate copies through, drops the rest", () => {
    const index = indexRelatedCandidates(
      {
        columns: [
          column("reference_id"),
          column("candidate_id"),
          column("seat_raw"),
          column("ocr_text"),
          column("longitude", "number"),
          column("latitude", "number"),
        ],
        rows: [
          {
            reference_id: "r1",
            candidate_id: "c1",
            seat_raw: "Krakow 3",
            ocr_text: "Krakow",
            longitude: 19.9,
            latitude: 50,
          },
          {
            reference_id: "r1",
            candidate_id: "c2",
            seat_raw: "Krakow 3",
            ocr_text: "Kraków",
            longitude: null,
            latitude: 50,
          },
        ],
      },
      MATCHER_CONFIG,
    );
    expect(
      staleOverrideColumns(
        index,
        "r1",
        ["seat_raw", "ocr_text", "longitude", "latitude"],
        ["longitude", "latitude"],
      ),
    ).toEqual(["ocr_text", "longitude"]);
    // The item's own point is the pick's to set when it is not reflected.
    expect(
      staleOverrideColumns(index, "r1", ["seat_raw"], ["x", null]),
    ).toEqual(["x"]);
  });
});

describe("relatedCoordinateCells", () => {
  const row = { reference_id: "r1", candidate_id: "c1", lon: 5, longitude: 9 };
  const table: TablePayload = {
    columns: [
      column("reference_id"),
      column("candidate_id"),
      column("lon", "number"),
      column("longitude", "number"),
    ],
    rows: [row],
  };

  it("reads the configured candidate column before the item's column id", () => {
    const index = indexRelatedCandidates(table, {
      ...MATCHER_CONFIG,
      lonColumn: "lon",
    });

    const cells = relatedCoordinateCells(index, row, "longitude", "latitude");

    expect(cells).toEqual({ longitude: 5, latitude: null });
  });

  it("writes empty cells when the candidates have no coordinates", () => {
    const index = indexRelatedCandidates(table, MATCHER_CONFIG);

    const cells = relatedCoordinateCells(index, row, "x", "y");

    expect(cells).toEqual({ x: null, y: null });
  });

  it("puts the empty coordinate over the shared columns of a pick", () => {
    const index = indexRelatedCandidates(table, MATCHER_CONFIG);
    const reflect = relatedReflector(
      index,
      [
        column("reference_id"),
        column("longitude", "number"),
        column("latitude", "number"),
      ],
      {
        keyColumn: "reference_id",
        lonColumn: "longitude",
        latColumn: "latitude",
      },
    );

    const cells = reflect("r1", {
      pickedCandidate: "c1",
      pickedCandidateSource: "related",
    });

    expect(cells).toEqual({ longitude: 9, latitude: null });
  });
});
