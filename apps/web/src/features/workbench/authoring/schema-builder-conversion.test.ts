import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SCHEMA_STARTERS } from "../artifacts/editors/schema-starters";
import { parseAnswerFormatPayload } from "../config-ui/schema-fields";
import { planSchemaBuilderConversion } from "./schema-builder-conversion";
import {
  editSchemaBuilderFields,
  readSchemaBuilderRows,
  schemaFieldConsumesInput,
} from "./schema-builder";

const plan = (value: object) =>
  planSchemaBuilderConversion(JSON.stringify(value), (path) => path);

describe("planSchemaBuilderConversion", () => {
  it("imports the exact single-node config compiled and run by the Chwalewik pipeline", () => {
    const directory = "../../tests/e2e/fixtures/chwalewik";
    const text = readFileSync(directory + "/schema.json", "utf8");
    const expected = JSON.parse(
      readFileSync(directory + "/builder.json", "utf8"),
    );
    let counter = 0;

    const result = planSchemaBuilderConversion(text, () => "f" + ++counter);

    expect(result.blockers).toEqual([]);
    expect(result.config).toEqual(expected);
    expect(result.config.fields.some(schemaFieldConsumesInput)).toBe(false);
    expect(
      readSchemaBuilderRows(expected.definitions).every(
        (row) => !row.problem && !row.needsSave,
      ),
    ).toBe(true);
    expect(parseAnswerFormatPayload({ value: text })).toEqual({
      arrays: ["records"],
      repeatables: ["page", "context"],
    });
  });

  it("keeps the dialect, optional non-null values, required nulls, and nested constraints", () => {
    const result = plan({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        score: { type: "number", title: "Score", minimum: -0.5, maximum: 1 },
        child: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            records: {
              type: "array",
              minItems: 1,
              maxItems: 2,
              items: {
                type: "object",
                title: "Line",
                properties: {
                  id: { type: "string", minLength: 2, maxLength: 5 },
                  tags: {
                    type: "array",
                    items: { type: "string", enum: ["a", "b"] },
                  },
                },
              },
            },
          },
        },
      },
      required: ["child"],
    });
    expect(result.blockers).toEqual([]);
    expect(result.config).toMatchObject({
      declare_dialect: true,
      additional_properties: true,
      fields: [
        {
          name: "score",
          title: "Score",
          minimum: -0.5,
          maximum: 1,
          required: false,
          nullable: false,
        },
        {
          kind: "object",
          name: "child",
          required: true,
          nullable: true,
          additional_properties: false,
          fields: [
            {
              kind: "sequence",
              item_kind: "object",
              item_options: { title: "Line" },
              min_items: 1,
              max_items: 2,
              fields: [
                { kind: "string", min_length: 2, max_length: 5 },
                {
                  kind: "sequence",
                  item_kind: "enum",
                  enum_values: ["a", "b"],
                },
              ],
            },
          ],
        },
      ],
    });
    const renamed = editSchemaBuilderFields(result.config.fields, {
      type: "rename",
      id: "/properties/score",
      name: "rank",
    });
    expect(renamed).toEqual([
      { ...result.config.fields[0], name: "rank" },
      result.config.fields[1],
    ]);
  });

  it("separates item nullability and bounds from list constraints", () => {
    const result = plan({
      type: "object",
      properties: {
        scores: {
          type: "array",
          minItems: 1,
          items: {
            anyOf: [{ type: "number", maximum: 3.5 }, { type: "null" }],
          },
        },
      },
    });
    expect(result.blockers).toEqual([]);
    expect(result.config.fields[0]).toMatchObject({
      kind: "sequence",
      item_kind: "number",
      min_items: 1,
      nullable: false,
      item_options: { nullable: true, maximum: 3.5 },
    });
  });

  it("keeps local references, including escaped definition names and recursive objects", () => {
    const result = plan({
      type: "object",
      $defs: {
        "a/~ b": {
          type: "object",
          properties: {
            next: { anyOf: [{ type: "null" }, { $ref: "#/$defs/a~1~0%20b" }] },
          },
        },
      },
      properties: { root: { $ref: "#/$defs/a~1~0%20b" } },
    });
    expect(result.blockers).toEqual([]);
    expect(result.config.fields[0]).toMatchObject({
      kind: "ref",
      ref: "a/~ b",
    });
    expect(result.config.definitions[0]?.fields?.[0]).toMatchObject({
      kind: "ref",
      ref: "a/~ b",
      nullable: true,
    });
  });

  it("preserves the intersection of nullable type declarations and string enums", () => {
    const result = plan({
      type: "object",
      properties: {
        kind: { type: ["string", "null"], enum: ["person", "place"] },
        tag: { type: ["string", "null"], enum: ["x", null] },
      },
    });
    expect(result.blockers).toEqual([]);
    expect(result.config.fields).toMatchObject([
      { kind: "enum", enum_values: ["person", "place"], nullable: false },
      { kind: "enum", enum_values: ["x"], nullable: true },
    ]);
  });

  it("imports the nested choices in the Named entities starter", () => {
    const starter = SCHEMA_STARTERS.find(
      (starter) => starter.id === "named-entities",
    )!;
    const result = planSchemaBuilderConversion(
      starter.schemaText,
      (path) => path,
    );
    expect(result.blockers).toEqual([]);
    const nested = result.config.fields.find(
      (field) => field.name === "entities",
    );
    expect(nested?.fields?.find((field) => field.name === "kind")?.kind).toBe(
      "enum",
    );
  });

  it.each([
    [{ type: "string", pattern: "a" }, "pattern"],
    [{ type: "boolean", minimum: 1 }, "minimum"],
    [{ type: "array", items: { type: "string" }, maxItems: 1.2 }, "maxItems"],
    [{ type: "string", minLength: -1 }, "minLength"],
    [{ type: "number", minimum: 4, maximum: 3 }, "minimum exceeds maximum"],
    [{ type: "string", enum: ["a", "a"] }, "enum"],
    [{ type: "string", enum: [] }, "enum"],
    [{ $ref: "#/$defs/Absent" }, "Unresolved local $ref"],
    [{ $ref: "https://example.test/other" }, "Unresolved local $ref"],
    [{ anyOf: [{ type: "integer" }, { type: "number" }] }, "anyOf"],
  ] as const)(
    "blocks lossy conversion of %j at the offending path",
    (bad, keyword) => {
      const result = plan({
        type: "object",
        properties: {
          items: {
            type: "array",
            items: { type: "object", properties: { "bad/name": bad } },
          },
        },
      });
      expect(result.blockers).toContainEqual({
        path: "/properties/items/items/properties/bad~1name",
        keyword,
      });
    },
  );
});
