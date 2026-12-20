import { describe, expect, it } from "vitest";
import type { TablePage } from "@/lib/api/contract";
import { sampleSummary, tableSample, textSample } from "./output-preview";

function sample(value: unknown) {
  return textSample({ text: JSON.stringify(value), truncated: false });
}

function page(
  columns: string[],
  rows: (string | number | boolean | null)[][],
): TablePage {
  return {
    columns: columns.map((id) => ({ id, title: id, value_type: "text" })),
    rows: rows.map((row) =>
      Object.fromEntries(
        columns.map((key, i) => [
          key,
          { display: row[i] ?? null, truncated: false },
        ]),
      ),
    ),
    total_rows: rows.length,
    total_columns: columns.length,
    limit: 2,
    offset: 0,
    column_offset: 0,
    column_limit: 25,
  };
}

describe("small static output samples", () => {
  it("extracts the actual field names from a schema builder result", () => {
    const text = JSON.stringify({
      value: JSON.stringify({
        type: "object",
        properties: { city: {}, country: {} },
      }),
    });
    expect(textSample({ text, truncated: false }, "json.schema")).toEqual({
      kind: "text",
      text: "city · country",
    });
    expect(textSample({ text, truncated: true }, "json.schema")).toBeNull();
  });
  it("shows actual OCR readings, including when a long JSON response ends mid-string", () => {
    expect(
      sample({
        regions: [
          { text: "draft", reading: { text: "Revised" } },
          { reading: { text: "Second" } },
        ],
      }),
    ).toEqual({ kind: "collection", text: "Revised · Second" });
    expect(sample({ regions: [{ polygon: [[1, 2]] }] })).toEqual({
      kind: "text",
      text: "1 region",
    });
    expect(
      textSample({
        truncated: true,
        text: '{"text":null, "reading":{"text":"A\\nquote: \\"Here\\"',
      }),
    ).toEqual({ kind: "text", text: 'A quote: "Here"' });
    expect(sample({ markdown: { markdown: "First\nparagraph" } })).toEqual({
      kind: "text",
      text: "First paragraph",
    });
    expect(sample({ value: "X".repeat(200) })).toEqual({
      kind: "text",
      text: "X".repeat(180) + "…",
    });
    expect(textSample(null)).toBeNull();
    expect(
      textSample({
        truncated: true,
        text: '{"artifact_id":"hidden","payload": [',
      }),
    ).toBeNull();
  });

  it("preserves false, zero, units and the primary evaluation metric", () => {
    expect(sample({ value: false })).toEqual({ kind: "value", text: "false" });
    expect(sample({ value: 0, unit: "km" })).toEqual({
      kind: "value",
      text: "0 km",
    });
    expect(
      sample({
        evaluator: "distance",
        scorer: "proximity",
        item_key: "example",
        primary_metric: "distance",
        metrics: {
          distance: { title: "Distance", value: 7.42, unit: "distance_km" },
        },
      }),
    ).toEqual({ kind: "value", text: "Distance · 7.42 km" });
    expect(
      sample({
        artifact_id: "hidden",
        content_hash: "hidden",
        schema_version: 1,
      }),
    ).toBeNull();
  });

  it("renders a fixed sample of two table rows and keeps null distinct from zero", () => {
    const table = page(
      ["name", "count", "ready", "other"],
      [
        ["One", 0, false, 2],
        ["Two", null, true, 7],
        ["Three", 1, true, 2],
      ],
    );
    expect(tableSample(table)).toEqual({
      kind: "table",
      titles: ["name", "count", "ready"],
      rows: [
        ["One", "0", "false"],
        ["Two", "—", "true"],
      ],
    });
    expect(tableSample(page(["id"], []))).toEqual({
      kind: "text",
      text: "Empty table",
    });
  });

  it("selects the semantic pair when extra table columns surround it", () => {
    const columns = [
      "match_id",
      "match_status",
      "match_score",
      "left_name",
      "right_name",
      "location",
    ];
    const match = tableSample(
      page(columns, [[1, "exact", 1, "Long reference", "A", "Other"]]),
    );
    expect(match).toEqual({
      kind: "pairs",
      titles: ["left_name", "right_name"],
      rows: [["Long reference", "A"]],
    });
    expect(sampleSummary(match!)).toBe("Long reference → A");
    const table = page(
      ["id", "original", "converted", "other"],
      [[1, "А", "A", "else"]],
    );
    expect(tableSample(table, ["original", "converted"])).toMatchObject({
      kind: "pairs",
      rows: [["А", "A"]],
    });
    expect(
      tableSample(page(["name", "name_latin"], [["Я", "Ya"]])),
    ).toMatchObject({ kind: "pairs", rows: [["Я", "Ya"]] });
    expect(sample({ pairs: [{ source: "abc", target: "xyz" }] })).toMatchObject(
      { kind: "pairs", rows: [["abc", "xyz"]] },
    );
  });
});
