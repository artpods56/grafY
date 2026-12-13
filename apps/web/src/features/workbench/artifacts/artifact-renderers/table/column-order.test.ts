import { describe, expect, it } from "vitest";

import type { TableSchema } from "@/lib/api";

import {
  defaultReviewVisibleColumns,
  moveColumn,
  moveColumnByStep,
  moveVisibleColumn,
  orderedColumnsForPicker,
  orderedTableColumns,
  reconcileColumnOrder,
  resetColumns,
  restoreColumnPlacement,
  showAllColumns,
  toggleColumnVisibility,
  type ColumnPlacement,
  type TableColumnMeta,
} from "./column-order";
import {
  DEFAULT_VISIBLE_COLUMN_COUNT,
  MAX_VISIBLE_COLUMN_COUNT,
} from "./constants";

function col(
  id: string,
  overrides: Partial<TableColumnMeta> = {},
): TableColumnMeta {
  return { id, title: id, value_type: "text", ...overrides };
}

function tableColumns(...ids: string[]): TableColumnMeta[] {
  return ids.map((id) => col(id));
}

function idsOf(columns: readonly TableColumnMeta[]): string[] {
  return columns.map((column) => column.id);
}

function numberedColumns(count: number): TableColumnMeta[] {
  return tableColumns(
    ...Array.from({ length: count }, (_, index) => `c${index}`),
  );
}

/** What `table.match_places` hands a decision review, the shape #459 is about. */
function identyfikacja(): TableColumnMeta[] {
  return [
    col("match_id", { title: "Match ID", value_type: "integer" }),
    col("status", { title: "Status" }),
    col("score", { title: "Score", value_type: "number" }),
    col("ocr_text", { title: "OCR text" }),
    col("settlement", { title: "Settlement" }),
    col("longitude", { title: "Longitude", value_type: "number" }),
    col("latitude", { title: "Latitude", value_type: "number" }),
  ];
}

/** The same review as the node writes it, ids and headers and all. */
function matchPlaces(): TableColumnMeta[] {
  return [
    col("match_id", { title: "Match ID", value_type: "integer" }),
    col("match_status", { title: "Status" }),
    col("match_score", { title: "Score", value_type: "number" }),
    col("in_expected_scope", {
      title: "In expected sheet",
      value_type: "boolean",
    }),
    col("ocr_text", { title: "OCR text" }),
    col("seat_name", { title: "Seat name" }),
    col("decided_lon", { title: "Decided lon", value_type: "number" }),
    col("decided_lat", { title: "Decided lat", value_type: "number" }),
  ];
}

/**
 * The one invariant the whole model rests on, checked beside the expected lists:
 * the order holds every column of the schema exactly once, and what is shown is a
 * subsequence of it. A placement that keeps this cannot lose a column or ask the
 * query for one the artifact does not have, whatever else moved.
 */
function expectPlacementHolds(
  schema: readonly TableColumnMeta[],
  placement: ColumnPlacement,
): void {
  const schemaIds = new Set(schema.map((column) => column.id));
  expect(placement.order).toEqual([...new Set(placement.order)]);
  expect(new Set(placement.order)).toEqual(schemaIds);

  const position = new Map<string, number>();
  for (const [index, id] of placement.order.entries()) position.set(id, index);
  for (const id of placement.visibleIds) {
    expect(position.has(id), `${id} is a column of the order`).toBe(true);
  }
  const slots = placement.visibleIds.map((id) => position.get(id) ?? -1);
  expect(slots).toEqual([...slots].sort((a, b) => a - b));
}

describe("reconcileColumnOrder", () => {
  it("keeps the saved order and drops a column the schema no longer has", () => {
    expect(
      reconcileColumnOrder(tableColumns("a", "b", "c"), ["c", "gone", "a"]),
    ).toEqual(["c", "a", "b"]);
  });

  it("appends a column the schema has gained, in schema order", () => {
    expect(
      reconcileColumnOrder(tableColumns("a", "b", "c", "d"), ["c", "a"]),
    ).toEqual(["c", "a", "b", "d"]);
  });

  it("keeps a hidden column, which is still a column of the schema", () => {
    expect(reconcileColumnOrder(tableColumns("a", "b", "c"), ["b"])).toEqual([
      "b",
      "a",
      "c",
    ]);
  });

  it("starts from the schema order when nothing was saved", () => {
    const schema = tableColumns("a", "b", "c");
    expect(reconcileColumnOrder(schema)).toEqual(["a", "b", "c"]);
    expect(reconcileColumnOrder(schema, null)).toEqual(["a", "b", "c"]);
    expect(reconcileColumnOrder(schema, [])).toEqual(["a", "b", "c"]);
  });

  it("keeps one copy of an id saved twice", () => {
    expect(
      reconcileColumnOrder(tableColumns("a", "b", "c"), ["b", "b", "a", "a"]),
    ).toEqual(["b", "a", "c"]);
  });

  it("leaves the saved list it was given alone", () => {
    const saved = ["b", "a"];
    reconcileColumnOrder(tableColumns("a", "b"), saved);
    expect(saved).toEqual(["b", "a"]);
  });
});

describe("orderedColumnsForPicker", () => {
  it("lists every column in display order, the hidden ones included", () => {
    const schema = tableColumns("a", "b", "c");
    expect(idsOf(orderedColumnsForPicker(schema, ["c", "a"]))).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("hands back the schema's own column objects", () => {
    const schema = tableColumns("a", "b");
    const [first] = orderedColumnsForPicker(schema, ["b"]);
    expect(first).toBe(schema[1]);
  });

  it("keeps a column the saved order forgot", () => {
    const schema = tableColumns("a", "b");
    expect(idsOf(orderedColumnsForPicker(schema, ["gone", "b"]))).toEqual([
      "b",
      "a",
    ]);
  });

  it("takes the columns as the API returns them", () => {
    const schema: TableSchema = {
      columns: [
        { id: "ocr_text", title: "OCR text", value_type: "text" },
        { id: "score", title: "Score", value_type: "number" },
      ],
      total_rows: 2,
    };
    expect(idsOf(orderedColumnsForPicker(schema.columns, ["score"]))).toEqual([
      "score",
      "ocr_text",
    ]);
  });
});

describe("orderedTableColumns", () => {
  it("returns the columns in exactly the order the visible ids name", () => {
    const schema = tableColumns("a", "b", "c", "d", "e", "f");
    expect(idsOf(orderedTableColumns(schema, ["f", "e", "d"]))).toEqual([
      "f",
      "e",
      "d",
    ]);
  });

  it("leaves out a column the schema has none of", () => {
    expect(
      idsOf(orderedTableColumns(tableColumns("a", "b"), ["b", "gone", "a"])),
    ).toEqual(["b", "a"]);
  });

  it("lists one column once when it is named twice", () => {
    expect(
      idsOf(orderedTableColumns(tableColumns("a", "b"), ["a", "b", "a"])),
    ).toEqual(["a", "b"]);
  });

  it("returns no columns when nothing is visible", () => {
    expect(orderedTableColumns(tableColumns("a"), [])).toEqual([]);
  });

  it("hands back the schema's own column objects", () => {
    const schema = tableColumns("a", "b");
    const [first] = orderedTableColumns(schema, ["b", "a"]);
    expect(first).toBe(schema[1]);
  });
});

describe("moveColumn", () => {
  it("moves a column on to the slot it was dropped on", () => {
    expect(moveColumn(["a", "b", "c", "d"], "a", "c")).toEqual([
      "b",
      "c",
      "a",
      "d",
    ]);
  });

  it("moves a column back to the slot it was dropped on", () => {
    expect(moveColumn(["a", "b", "c", "d"], "d", "b")).toEqual([
      "a",
      "d",
      "b",
      "c",
    ]);
  });

  it("swaps two neighbours", () => {
    expect(moveColumn(["a", "b", "c"], "b", "a")).toEqual(["b", "a", "c"]);
  });

  it("changes nothing when a column is moved onto itself", () => {
    const order = ["a", "b"];
    expect(moveColumn(order, "a", "a")).toBe(order);
  });

  it("changes nothing when either column is missing from the order", () => {
    const order = ["a", "b"];
    expect(moveColumn(order, "gone", "a")).toBe(order);
    expect(moveColumn(order, "a", "gone")).toBe(order);
  });

  it("returns a new array and leaves the one it was given", () => {
    const order = ["a", "b", "c"];
    expect(moveColumn(order, "c", "a")).toEqual(["c", "a", "b"]);
    expect(order).toEqual(["a", "b", "c"]);
  });
});

describe("moveColumnByStep", () => {
  it("moves a column one slot back", () => {
    expect(moveColumnByStep(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
  });

  it("moves a column one slot on", () => {
    expect(moveColumnByStep(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
  });

  it("leaves the first column first", () => {
    const order = ["a", "b"];
    expect(moveColumnByStep(order, "a", -1)).toBe(order);
  });

  it("leaves the last column last", () => {
    const order = ["a", "b"];
    expect(moveColumnByStep(order, "b", 1)).toBe(order);
  });

  it("changes nothing for a column that is not in the order", () => {
    const order = ["a", "b"];
    expect(moveColumnByStep(order, "gone", 1)).toBe(order);
  });
});

describe("moveVisibleColumn", () => {
  // The orders these cases start from are the whole schema of that table, so the
  // invariant is checked after every drag.
  const schemaOf = (order: readonly string[]) => tableColumns(...order);

  it("keeps a hidden column in its slot while two visible ones pass", () => {
    const order = ["a", "h", "b", "c"];
    const placement = moveVisibleColumn(order, ["a", "b", "c"], "b", "a");
    expect(placement.visibleIds).toEqual(["b", "a", "c"]);
    expect(placement.order).toEqual(["b", "h", "a", "c"]);
    expectPlacementHolds(schemaOf(order), placement);
  });

  it("moves a hidden column inside the popover list without touching visibility", () => {
    const order = ["a", "h", "b", "c"];
    const placement = moveVisibleColumn(order, ["a", "b", "c"], "h", "a");
    expect(placement.order).toEqual(["h", "a", "b", "c"]);
    expect(placement.visibleIds).toEqual(["a", "b", "c"]);
    expectPlacementHolds(schemaOf(order), placement);
  });

  it("puts a visible column at a hidden one's slot when it is dropped on it", () => {
    const order = ["a", "b", "h", "c"];
    const placement = moveVisibleColumn(order, ["a", "b", "c"], "b", "h");
    expect(placement.order).toEqual(["a", "h", "b", "c"]);
    expect(placement.visibleIds).toEqual(["a", "b", "c"]);
    expectPlacementHolds(schemaOf(order), placement);
  });

  it("follows the visible list when it arrives out of display order", () => {
    // The two lists are the host's, and a drag works on them as they stand: the
    // order follows where the reader moved the column, instead of the move being
    // rewritten back to the order some earlier save left.
    const order = ["a", "b", "c"];
    const placement = moveVisibleColumn(order, ["c", "a", "b"], "a", "b");
    expect(placement.visibleIds).toEqual(["c", "b", "a"]);
    expect(placement.order).toEqual(["c", "b", "a"]);
    expectPlacementHolds(schemaOf(order), placement);
  });

  it("keeps every column of the order after a drag, the hidden ones included", () => {
    const order = ["a", "h1", "b", "h2", "c"];
    const placement = moveVisibleColumn(order, ["a", "b", "c"], "c", "a");
    expect(placement.order).toEqual(["c", "h1", "a", "h2", "b"]);
    expect(placement.visibleIds).toEqual(["c", "a", "b"]);
    expectPlacementHolds(schemaOf(order), placement);
  });

  it("keeps a stale id in the visible list from cancelling a drag of a real column", () => {
    // The drag is worked out first and the lists projected afterwards, so the
    // reader's move lands and the column the last run left behind simply goes.
    const order = ["a", "h", "b"];
    const placement = moveVisibleColumn(order, ["a", "gone", "b"], "b", "a");
    expect(placement.visibleIds).toEqual(["b", "a"]);
    expect(placement.order).toEqual(["b", "h", "a"]);
    expectPlacementHolds(schemaOf(order), placement);
  });

  it("answers an order that named one column twice with no column named twice", () => {
    // Only a host could hand over such an order, and a drag must not trade its
    // duplicate for a different column's.
    const placement = moveVisibleColumn(["a", "a", "b"], ["a", "b"], "a", "b");
    expect(placement.order).toEqual(["b", "a"]);
    expect(placement.visibleIds).toEqual(["b", "a"]);
  });

  it("changes nothing when the drag goes nowhere", () => {
    const order = ["a", "b"];
    const ontoItself = moveVisibleColumn(order, ["a", "b"], "a", "a");
    expect(ontoItself.order).toEqual(["a", "b"]);
    expect(ontoItself.visibleIds).toEqual(["a", "b"]);
    const nowhere = moveVisibleColumn(order, ["a", "b"], "a", "gone");
    expect(nowhere.order).toEqual(["a", "b"]);
    expect(nowhere.visibleIds).toEqual(["a", "b"]);
    expectPlacementHolds(schemaOf(order), nowhere);
  });
});

describe("toggleColumnVisibility", () => {
  it("hides a column and keeps its slot in the order", () => {
    const schema = tableColumns("a", "b", "c");
    const hidden = toggleColumnVisibility(
      schema,
      ["a", "b", "c"],
      ["a", "b", "c"],
      "b",
    );
    expect(hidden.visibleIds).toEqual(["a", "c"]);
    expect(hidden.order).toEqual(["a", "b", "c"]);
  });

  it("shows a column again at the slot it kept, not at the end of the row", () => {
    const schema = tableColumns("a", "b", "c", "d", "e");
    const hidden = toggleColumnVisibility(
      schema,
      ["a", "b", "c", "d", "e"],
      ["a", "b", "c", "d", "e"],
      "b",
    );
    const shown = toggleColumnVisibility(
      schema,
      hidden.order,
      hidden.visibleIds,
      "b",
    );
    expect(shown.visibleIds).toEqual(["a", "b", "c", "d", "e"]);
    expect(shown.order).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("never drops a hidden column from the order across a hide and a show", () => {
    const schema = tableColumns("a", "b", "c", "d", "e");
    const hidden = toggleColumnVisibility(
      schema,
      ["a", "b", "c", "d", "e"],
      ["a", "c", "e"],
      "c",
    );
    expect(hidden.order).toEqual(["a", "b", "c", "d", "e"]);
    expect(hidden.visibleIds).toEqual(["a", "e"]);
    const shown = toggleColumnVisibility(
      schema,
      hidden.order,
      hidden.visibleIds,
      "b",
    );
    expect(shown.order).toEqual(["a", "b", "c", "d", "e"]);
    expect(shown.visibleIds).toEqual(["a", "b", "e"]);
  });

  it("refuses to hide the last visible column", () => {
    const schema = tableColumns("a", "b", "c");
    const only = toggleColumnVisibility(schema, ["a", "b", "c"], ["b"], "b");
    expect(only.visibleIds).toEqual(["b"]);
  });

  it("refuses to show past the visible limit", () => {
    const schema = tableColumns("a", "b", "c", "d");
    const full = toggleColumnVisibility(
      schema,
      ["a", "b", "c", "d"],
      ["a", "b", "c"],
      "d",
      { maxVisible: 3 },
    );
    expect(full.visibleIds).toEqual(["a", "b", "c"]);
  });

  it("shows another column while there is room under the limit", () => {
    const schema = tableColumns("a", "b", "c", "d");
    const shown = toggleColumnVisibility(
      schema,
      ["a", "b", "c", "d"],
      ["a", "b", "c"],
      "d",
      { maxVisible: 4 },
    );
    expect(shown.visibleIds).toEqual(["a", "b", "c", "d"]);
  });

  it("holds the hard cap without being told a limit", () => {
    const schema = numberedColumns(MAX_VISIBLE_COLUMN_COUNT + 2);
    const order = idsOf(schema);
    const visible = order.slice(0, MAX_VISIBLE_COLUMN_COUNT);
    const refused = toggleColumnVisibility(
      schema,
      order,
      visible,
      order[MAX_VISIBLE_COLUMN_COUNT] ?? "",
    );
    expect(refused.visibleIds).toHaveLength(MAX_VISIBLE_COLUMN_COUNT);
    expect(refused.visibleIds).not.toContain(order[MAX_VISIBLE_COLUMN_COUNT]);
  });

  it("does nothing for a column the schema has none of", () => {
    const schema = tableColumns("a", "b");
    const same = toggleColumnVisibility(schema, ["a", "b"], ["a"], "gone");
    expect(same.visibleIds).toEqual(["a"]);
    expect(same.order).toEqual(["a", "b"]);
  });

  it("drops ids the schema no longer has from both lists", () => {
    const schema = tableColumns("a", "b");
    const hidden = toggleColumnVisibility(
      schema,
      ["a", "gone", "b"],
      ["a", "gone", "b"],
      "b",
    );
    expect(hidden.order).toEqual(["a", "b"]);
    expect(hidden.visibleIds).toEqual(["a"]);
  });
});

describe("showAllColumns", () => {
  it("shows every column in the current order", () => {
    const all = showAllColumns(tableColumns("a", "b", "c"), ["c", "a", "b"]);
    expect(all.visibleIds).toEqual(["c", "a", "b"]);
    expect(all.order).toEqual(["c", "a", "b"]);
  });

  it("shows no more than the limit asks for and keeps the order whole", () => {
    const all = showAllColumns(
      tableColumns("a", "b", "c", "d"),
      ["d", "c", "b", "a"],
      2,
    );
    expect(all.visibleIds).toEqual(["d", "c"]);
    expect(all.order).toEqual(["d", "c", "b", "a"]);
  });

  it("holds the hard cap when asked for more columns than the table may show", () => {
    const all = showAllColumns(
      numberedColumns(MAX_VISIBLE_COLUMN_COUNT + 5),
      null,
      500,
    );
    expect(all.visibleIds).toHaveLength(MAX_VISIBLE_COLUMN_COUNT);
  });

  it("falls back to the schema order when nothing was reordered", () => {
    const schema = tableColumns("a", "b", "c");
    expect(showAllColumns(schema).visibleIds).toEqual(["a", "b", "c"]);
  });
});

describe("restoreColumnPlacement", () => {
  it("brings back a saved order and a saved selection together", () => {
    const schema = tableColumns("a", "b", "c", "d");
    const restored = restoreColumnPlacement(schema, ["c", "a"], ["c", "a"]);
    expect(restored.order).toEqual(["c", "a", "b", "d"]);
    expect(restored.visibleIds).toEqual(["c", "a"]);
    expectPlacementHolds(schema, restored);
  });

  it("drops a saved selection for a column the schema no longer has", () => {
    const schema = tableColumns("a", "b");
    const restored = restoreColumnPlacement(schema, null, ["gone", "b"]);
    expect(restored.visibleIds).toEqual(["b"]);
    expectPlacementHolds(schema, restored);
  });

  it("falls back to the default columns when nothing of the selection survived", () => {
    const schema = numberedColumns(DEFAULT_VISIBLE_COLUMN_COUNT + 2);
    const restored = restoreColumnPlacement(schema, null, [
      "gone",
      "also-gone",
    ]);
    expect(restored.visibleIds).toEqual(
      idsOf(schema).slice(0, DEFAULT_VISIBLE_COLUMN_COUNT),
    );
    expectPlacementHolds(schema, restored);
  });

  it("puts a saved selection back in the display order it belongs to", () => {
    const schema = tableColumns("a", "b", "c");
    const restored = restoreColumnPlacement(
      schema,
      ["c", "b", "a"],
      ["a", "c"],
    );
    expect(restored.visibleIds).toEqual(["c", "a"]);
    expectPlacementHolds(schema, restored);
  });

  it("keeps a restored selection inside the visible limit", () => {
    const schema = tableColumns("a", "b", "c", "d");
    const restored = restoreColumnPlacement(
      schema,
      ["d", "c", "b", "a"],
      ["d", "c", "b", "a"],
      { maxVisible: 2 },
    );
    expect(restored.visibleIds).toEqual(["d", "c"]);
    expectPlacementHolds(schema, restored);
  });

  it("counts a limit that is not a number as no limit at all", () => {
    const schema = tableColumns("a", "b", "c");
    const restored = restoreColumnPlacement(schema, null, null, {
      maxVisible: Number.NaN,
    });
    expect(restored.visibleIds).toEqual(["a", "b", "c"]);
  });
});

describe("resetColumns", () => {
  it("goes back to the schema order and the default columns", () => {
    const schema = numberedColumns(DEFAULT_VISIBLE_COLUMN_COUNT + 2);
    const reset = resetColumns(schema);
    expect(reset.order).toEqual(idsOf(schema));
    expect(reset.visibleIds).toEqual(
      idsOf(schema).slice(0, DEFAULT_VISIBLE_COLUMN_COUNT),
    );
  });

  it("puts a compare-first default at the head of the order and shows it", () => {
    const schema = tableColumns(
      "match_id",
      "status",
      "score",
      "ocr_text",
      "settlement",
    );
    const reset = resetColumns(schema, ["ocr_text", "settlement"]);
    expect(reset.order).toEqual([
      "ocr_text",
      "settlement",
      "match_id",
      "status",
      "score",
    ]);
    expect(reset.visibleIds).toEqual(["ocr_text", "settlement"]);
  });

  it("keeps the schema default when the review names no column this table has", () => {
    const schema = tableColumns("a", "b", "c");
    expect(resetColumns(schema, ["gone"]).visibleIds).toEqual(["a", "b", "c"]);
    expect(resetColumns(schema, []).visibleIds).toEqual(["a", "b", "c"]);
  });
});

describe("defaultReviewVisibleColumns", () => {
  const coordinatesNamed = {
    lonColumn: "longitude",
    latColumn: "latitude",
  };
  const configured = {
    ...coordinatesNamed,
    keyColumn: "match_id",
    labelColumn: "settlement",
  };

  it("reads the compared pair first and puts the identifier last", () => {
    const { order } = defaultReviewVisibleColumns(identyfikacja(), {
      ...configured,
      hasLinkedMap: true,
    });
    expect(order).toEqual([
      "settlement",
      "ocr_text",
      "status",
      "score",
      "longitude",
      "latitude",
      "match_id",
    ]);
  });

  it("never puts the verdict ahead of the fields it judged", () => {
    const { order } = defaultReviewVisibleColumns(identyfikacja(), {
      hasLinkedMap: true,
    });
    expect(order.indexOf("ocr_text")).toBeLessThan(order.indexOf("score"));
    expect(order.indexOf("settlement")).toBeLessThan(order.indexOf("score"));
    expect(order.indexOf("ocr_text")).toBeLessThan(order.indexOf("status"));
    expect(order[order.length - 1]).toBe("match_id");
  });

  it("hides the coordinates next to a linked map without dropping them", () => {
    const schema = identyfikacja();
    const placement = defaultReviewVisibleColumns(schema, {
      ...coordinatesNamed,
      hasLinkedMap: true,
    });
    expect(placement.order).toContain("longitude");
    expect(placement.order).toContain("latitude");
    expect(placement.visibleIds).toEqual([
      "ocr_text",
      "settlement",
      "status",
      "score",
      "match_id",
    ]);
    expectPlacementHolds(schema, placement);
  });

  it("brings a coordinate back at its slot through the same toggle as any column", () => {
    const schema = identyfikacja();
    const placement = defaultReviewVisibleColumns(schema, {
      ...coordinatesNamed,
      hasLinkedMap: true,
    });
    const shown = toggleColumnVisibility(
      schema,
      placement.order,
      placement.visibleIds,
      "latitude",
    );
    expect(shown.visibleIds).toEqual([
      "ocr_text",
      "settlement",
      "status",
      "score",
      "latitude",
      "match_id",
    ]);
    expectPlacementHolds(schema, shown);
  });

  it("keeps the coordinates when there is no map they repeat", () => {
    const schema = identyfikacja();
    const placement = defaultReviewVisibleColumns(schema, {
      ...coordinatesNamed,
      hasLinkedMap: false,
    });
    expect(placement.visibleIds).toEqual([
      "ocr_text",
      "settlement",
      "status",
      "score",
      "longitude",
      "latitude",
    ]);
    // An identifier that fell past the default count starts out hidden too.
    expect(placement.visibleIds).not.toContain("match_id");
    expectPlacementHolds(schema, placement);
  });

  it("reads a coordinate from its name when the review named none", () => {
    const { visibleIds } = defaultReviewVisibleColumns(identyfikacja(), {
      hasLinkedMap: true,
    });
    expect(visibleIds).not.toContain("longitude");
    expect(visibleIds).not.toContain("latitude");
  });

  it("moves the column the review called its verdict in beside the score", () => {
    const schema = [
      col("ref_key", { title: "Record key" }),
      col("algo_result", { title: "GeoNames rank" }),
      col("note", { title: "Note" }),
      col("score", { title: "Score", value_type: "number" }),
    ];
    const withoutContext = defaultReviewVisibleColumns(schema);
    expect(idsOf(orderOf(schema, withoutContext.order))).toEqual([
      "algo_result",
      "note",
      "score",
      "ref_key",
    ]);
    const withContext = defaultReviewVisibleColumns(schema, {
      autoStatusColumn: "algo_result",
    });
    expect(idsOf(orderOf(schema, withContext.order))).toEqual([
      "note",
      "algo_result",
      "score",
      "ref_key",
    ]);
  });

  it("keeps a technical identifier out of the way in an ordinary table", () => {
    const schema = [
      col("id", { value_type: "integer" }),
      col("name"),
      col("population", { value_type: "number" }),
    ];
    const { order, visibleIds } = defaultReviewVisibleColumns(schema);
    expect(order).toEqual(["name", "population", "id"]);
    expect(visibleIds).toEqual(["name", "population", "id"]);
  });

  it("does not read `population` as a coordinate", () => {
    const schema = [
      col("settlement"),
      col("population", { value_type: "number" }),
    ];
    const { order } = defaultReviewVisibleColumns(schema, {
      hasLinkedMap: true,
    });
    expect(order).toEqual(["settlement", "population"]);
  });

  it("reads a Polish header as the text it is", () => {
    const schema = [
      col("podzial", { title: "Podział administracyjny" }),
      col("miejscowosc", { title: "Miejscowość" }),
    ];
    const { order } = defaultReviewVisibleColumns(schema);
    expect(order).toEqual(["miejscowosc", "podzial"]);
  });

  it("keeps a column whose type the extractor could not settle ahead of the verdict", () => {
    // `mixed` and `unknown` are what the extract and concat nodes leave behind,
    // and they say nothing about a column, so neither demotes it below `score`.
    const schema = [
      col("match_score", { value_type: "number" }),
      col("match_status", { value_type: "text" }),
      col("toponim", { title: "Toponim", value_type: "mixed" }),
      col("nazwa", { title: "Nazwa", value_type: "unknown" }),
    ];
    const { order } = defaultReviewVisibleColumns(schema);
    expect(order).toEqual(["toponim", "nazwa", "match_score", "match_status"]);
  });

  it("keeps a geometry payload out of the compared text", () => {
    const schema = [
      col("settlement"),
      col("geom", { title: "WKT" }),
      col("geometry", { value_type: "text" }),
    ];
    const { order } = defaultReviewVisibleColumns(schema, {
      hasLinkedMap: true,
    });
    expect(order).toEqual(["settlement", "geom", "geometry"]);
  });

  it("does not let a stem run past the word it stands for", () => {
    const schema = [
      col("state"),
      col("latvia"),
      col("idol"),
      col("population", { value_type: "number" }),
    ];
    const { order } = defaultReviewVisibleColumns(schema, {
      hasLinkedMap: true,
    });
    expect(order).toEqual(["state", "latvia", "idol", "population"]);
  });

  it("places the columns the review named by what it named them for", () => {
    // Nothing in these names the word lists could have read.
    const schema = tableColumns("alpha", "beta", "gamma", "delta", "epsilon");
    const { order, visibleIds } = defaultReviewVisibleColumns(schema, {
      keyColumn: "alpha",
      labelColumn: "epsilon",
      lonColumn: "beta",
      latColumn: "gamma",
      candidateSourceColumn: "delta",
      hasLinkedMap: true,
    });
    expect(order).toEqual(["epsilon", "delta", "beta", "gamma", "alpha"]);
    expect(visibleIds).toEqual(["epsilon", "delta", "alpha"]);
  });

  it("takes a configured column reference written as its header title", () => {
    // A decision config keeps what its picker wrote, often a title, which is how
    // `resolveColumnId` and the server's `resolve_table_column` read it too.
    const schema = identyfikacja();
    const placement = defaultReviewVisibleColumns(schema, {
      labelColumn: "OCR text",
      lonColumn: "Longitude",
      latColumn: "Latitude",
      hasLinkedMap: true,
    });
    expect(placement.order[0]).toBe("ocr_text");
    expect(placement.visibleIds).not.toContain("longitude");
    expect(placement.order).toContain("latitude");
    expectPlacementHolds(schema, placement);
  });

  it("ignores a configured title two columns share", () => {
    // The two share a header but not a place in the review, so guessing one of
    // them would move an identifier to the head of the table.
    const schema = [
      col("record_id", { title: "Name", value_type: "integer" }),
      col("settlement", { title: "Name" }),
      col("score", { value_type: "number" }),
    ];
    const { order } = defaultReviewVisibleColumns(schema, {
      labelColumn: "Name",
    });
    expect(order).toEqual(["settlement", "score", "record_id"]);
  });

  it("opens the review the matching node writes", () => {
    const schema = matchPlaces();
    const placement = defaultReviewVisibleColumns(schema, {
      lonColumn: "decided_lon",
      latColumn: "decided_lat",
      hasLinkedMap: true,
    });
    expect(placement.order).toEqual([
      "ocr_text",
      "seat_name",
      "match_status",
      "match_score",
      "in_expected_scope",
      "decided_lon",
      "decided_lat",
      "match_id",
    ]);
    expect(placement.visibleIds).toEqual([
      "ocr_text",
      "seat_name",
      "match_status",
      "match_score",
      "in_expected_scope",
      "match_id",
    ]);
    expectPlacementHolds(schema, placement);
  });

  it("degrades to the first columns of a table it does not recognise", () => {
    const schema = numberedColumns(DEFAULT_VISIBLE_COLUMN_COUNT + 2);
    const { order, visibleIds } = defaultReviewVisibleColumns(schema);
    expect(order).toEqual(idsOf(schema));
    expect(visibleIds).toEqual(
      idsOf(schema).slice(0, DEFAULT_VISIBLE_COLUMN_COUNT),
    );
  });

  it("still shows one column when all the table holds are coordinates", () => {
    const schema = [
      col("longitude", { value_type: "number" }),
      col("latitude", { value_type: "number" }),
    ];
    const { order, visibleIds } = defaultReviewVisibleColumns(schema, {
      hasLinkedMap: true,
    });
    expect(order).toEqual(["longitude", "latitude"]);
    expect(visibleIds).toEqual(["longitude"]);
  });

  it("opens with no more columns than the default count", () => {
    const schema = numberedColumns(DEFAULT_VISIBLE_COLUMN_COUNT + 4);
    const { visibleIds } = defaultReviewVisibleColumns(schema, {
      labelColumn: `c${DEFAULT_VISIBLE_COLUMN_COUNT + 3}`,
    });
    expect(visibleIds).toHaveLength(DEFAULT_VISIBLE_COLUMN_COUNT);
    expect(visibleIds[0]).toBe(`c${DEFAULT_VISIBLE_COLUMN_COUNT + 3}`);
  });

  it("feeds the renderer the visible columns in the order it decided", () => {
    const schema = identyfikacja();
    const { order, visibleIds } = defaultReviewVisibleColumns(schema, {
      ...coordinatesNamed,
      hasLinkedMap: true,
    });
    expect(idsOf(orderedTableColumns(schema, visibleIds))).toEqual(visibleIds);
    // The hidden coordinates stay in the popover list, where they can be turned back on.
    expect(idsOf(orderedColumnsForPicker(schema, order))).toEqual(order);
  });

  it("leaves the schema it was given alone and answers the same twice", () => {
    const schema = identyfikacja();
    const asGiven = structuredClone(schema);
    const first = defaultReviewVisibleColumns(schema, { hasLinkedMap: true });
    const second = defaultReviewVisibleColumns(schema, { hasLinkedMap: true });
    expect(schema).toEqual(asGiven);
    expect(first).toEqual(second);
  });
});

/** The columns of `schema` in `order`, so a test can name the order it expects. */
function orderOf(
  schema: readonly TableColumnMeta[],
  order: readonly string[],
): TableColumnMeta[] {
  return orderedTableColumns(schema, order);
}
