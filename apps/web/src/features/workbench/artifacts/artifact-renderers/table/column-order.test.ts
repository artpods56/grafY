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
  showAllColumns,
  toggleColumnVisibility,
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
  it("keeps a hidden column in its slot while two visible ones pass", () => {
    const { order, visibleIds } = moveVisibleColumn(
      ["a", "h", "b", "c"],
      ["a", "b", "c"],
      "b",
      "a",
    );
    expect(visibleIds).toEqual(["b", "a", "c"]);
    expect(order).toEqual(["b", "h", "a", "c"]);
  });

  it("moves a hidden column inside the popover list without touching visibility", () => {
    const { order, visibleIds } = moveVisibleColumn(
      ["a", "h", "b", "c"],
      ["a", "b", "c"],
      "h",
      "a",
    );
    expect(order).toEqual(["h", "a", "b", "c"]);
    expect(visibleIds).toEqual(["a", "b", "c"]);
  });

  it("puts a visible column at a hidden one's slot when it is dropped on it", () => {
    const { order, visibleIds } = moveVisibleColumn(
      ["a", "b", "h", "c"],
      ["a", "b", "c"],
      "b",
      "h",
    );
    expect(order).toEqual(["a", "h", "b", "c"]);
    expect(visibleIds).toEqual(["a", "b", "c"]);
  });

  it("puts the visible ids in display order on the way out", () => {
    const { order, visibleIds } = moveVisibleColumn(
      ["a", "b", "c"],
      ["c", "a", "b"],
      "a",
      "b",
    );
    expect(visibleIds).toEqual(["b", "a", "c"]);
    expect(order).toEqual(["b", "a", "c"]);
  });

  it("keeps every column of the order after a drag, the hidden ones included", () => {
    const { order } = moveVisibleColumn(
      ["a", "h1", "b", "h2", "c"],
      ["a", "b", "c"],
      "c",
      "a",
    );
    expect(order).toEqual(["c", "h1", "a", "h2", "b"]);
  });

  it("keeps a visible id the order had lost at the tail of both lists", () => {
    const { order, visibleIds } = moveVisibleColumn(
      ["a", "b", "c"],
      ["c", "extra", "a"],
      "a",
      "c",
    );
    expect(visibleIds).toEqual(["c", "a", "extra"]);
    expect(order).toEqual(["c", "b", "a", "extra"]);
  });

  it("changes nothing when the drag goes nowhere", () => {
    const order = ["a", "b"];
    const visibleIds = ["a", "b"];
    const ontoItself = moveVisibleColumn(order, visibleIds, "a", "a");
    expect(ontoItself.order).toBe(order);
    expect(ontoItself.visibleIds).toBe(visibleIds);
    const nowhere = moveVisibleColumn(order, visibleIds, "a", "gone");
    expect(nowhere.order).toBe(order);
    expect(nowhere.visibleIds).toBe(visibleIds);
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
    const { order, visibleIds } = defaultReviewVisibleColumns(identyfikacja(), {
      ...coordinatesNamed,
      hasLinkedMap: true,
    });
    expect(order).toContain("longitude");
    expect(order).toContain("latitude");
    expect(visibleIds).toEqual([
      "ocr_text",
      "settlement",
      "status",
      "score",
      "match_id",
    ]);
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
  });

  it("keeps the coordinates when there is no map they repeat", () => {
    const { visibleIds } = defaultReviewVisibleColumns(identyfikacja(), {
      ...coordinatesNamed,
      hasLinkedMap: false,
    });
    expect(visibleIds).toEqual([
      "ocr_text",
      "settlement",
      "status",
      "score",
      "longitude",
      "latitude",
    ]);
    // An identifier that fell past the default count starts out hidden too.
    expect(visibleIds).not.toContain("match_id");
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

  it("reads a column that does not say what it holds as text, not as a technical one", () => {
    const schema = [{ id: "record_key" }, { id: "value_a" }, { id: "score" }];
    const { order } = defaultReviewVisibleColumns(schema);
    expect(order).toEqual(["value_a", "score", "record_key"]);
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
