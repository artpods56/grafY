import { describe, expect, it } from "vitest";
import type { ArtifactValueFilter } from "@/lib/api/contract";
import { parseLosslessJson } from "@/lib/lossless-json";
import { makeFilter, matchesFilters, matchesValue } from "./value-filters";

describe("typed column conditions", () => {
  it.each<
    [unknown, ArtifactValueFilter["op"], ArtifactValueFilter["value"], boolean]
  >([
    [null, "ne", "a", true],
    [null, "not_in", ["a"], true],
    [null, "in", [1], false],
    [false, "eq", 0, false],
    [0, "in", [false], false],
    [1, "in", [1, "1"], true],
    ["abc", "contains", "B", false],
    ["abc", "contains", "b", true],
    ["4", "gt", 3, false],
    [true, "lte", 1, false],
    [3, "gte", 3, true],
    [3, "lt", 3, false],
    [parseLosslessJson("9007199254740993"), "gt", 10, true],
    ["😀", "gt", "\uE000", true],
    [null, "lte", 0, false],
  ])("matches %j %s %j", (actual, op, value, expected) => {
    const filter = { column: "x", op, value };

    const result = matchesValue(actual, filter);

    expect(result).toBe(expected);
  });

  it.each([
    [null, true],
    ["", true],
    [" \t\n", true],
    ["\u0085", true],
    ["\ufeff", false],
    [false, false],
    [0, false],
    ["abc", false],
  ] as const)("has complementary emptiness checks for %j", (value, empty) => {
    const row = { x: value };

    const blank = matchesFilters(row, [{ column: "x", op: "is_empty" }]);
    const present = matchesFilters(row, [{ column: "x", op: "is_not_empty" }]);

    expect(blank).toBe(empty);
    expect(present).toBe(!empty);
  });

  it("accepts a pasted JSON list without splitting a place name", () => {
    const column = { id: "x", title: "X", value_type: "text" } as const;

    const list = makeFilter(column, "in", '["a, b", "c"]');

    expect(list?.value).toEqual(["a, b", "c"]);
  });

  it("uses the column type for lists and drops obsolete operands", () => {
    const column = { id: "x", title: "X", value_type: "integer" } as const;

    const list = makeFilter(column, "in", "1, 2, 3");
    const blank = makeFilter(column, "is_empty", "1");

    expect(list?.value).toEqual([1, 2, 3]);
    expect(blank).toEqual({ column: "x", op: "is_empty" });
  });
});
