import { describe, expect, it } from "vitest";

import { planSchemaBuilderConversion } from "./schema-builder-conversion";

const plan = (value: object) =>
  planSchemaBuilderConversion(JSON.stringify(value), (path) => path);

describe("planSchemaBuilderConversion", () => {
  it("reports optional primitives gaining null and explicit additional properties", () => {
    const result = plan({
      type: "object",
      $schema: "draft",
      title: "Answer",
      description: "A reply",
      properties: {
        number: { type: "number", title: "Score" },
        noted: { type: ["string", "null"] },
        approved: { type: "boolean", description: "Approved by reviewer" },
      },
      required: ["approved"],
    });
    expect(result.blockers).toEqual([]);
    expect(result.config).toEqual({
      title: "Answer",
      description: "A reply",
      additional_properties: true,
      fields: [
        {
          id: "/properties/number",
          name: "number",
          kind: "number",
          description: "",
          required: false,
        },
        {
          id: "/properties/noted",
          name: "noted",
          kind: "string",
          description: "",
          required: false,
        },
        {
          id: "/properties/approved",
          name: "approved",
          kind: "boolean",
          description: "Approved by reviewer",
          required: true,
        },
      ],
    });
    expect(result.changes).toEqual({
      optionalNullableFields: ["number"],
      defaultedAdditionalProperties: true,
      droppedSchemaDialect: true,
      droppedFieldTitles: ["number"],
    });
  });

  it("retains object schemas verbatim and gives each a matching field ID", () => {
    const child = {
      type: "object",
      title: "Child",
      additionalProperties: false,
      properties: { status: { type: "string", enum: ["ok", "fail"] } },
      required: ["status"],
    };
    const result = plan({
      type: "object",
      additionalProperties: false,
      properties: {
        single: child,
        list: { type: "array", items: child },
        labels: { type: "array", items: { type: "string" } },
      },
    });
    expect(result.blockers).toEqual([]);
    expect(result.config.fields).toMatchObject([
      { id: "/properties/single", kind: "schema" },
      { id: "/properties/list", kind: "sequence", item_kind: "schema" },
      { id: "/properties/labels", kind: "sequence", item_kind: "string" },
    ]);
    expect(result.children).toEqual([
      {
        fieldId: "/properties/single",
        fieldName: "single",
        schemaText: JSON.stringify(child),
      },
      {
        fieldId: "/properties/list",
        fieldName: "list",
        schemaText: JSON.stringify(child),
      },
    ]);
    expect(result.changes.droppedFieldTitles).toEqual([]);
  });

  it("blocks constraints on top-level primitive fields, arrays, or the root", () => {
    const result = plan({
      type: "object",
      $defs: {},
      properties: {
        enum: { type: "string", enum: ["A"] },
        array: { type: "array", items: { type: "array" } },
        nullable: { type: ["integer", "null"] },
      },
      required: ["nullable"],
    });
    expect(result.blockers).toEqual([
      { path: "/", keyword: "$defs" },
      { path: "/properties/enum", keyword: "enum" },
      { path: "/properties/array/items", keyword: "type" },
      { path: "/properties/nullable", keyword: "nullable type" },
    ]);
  });

  it("blocks a choice and a list of choices at their own paths", () => {
    const result = plan({
      type: "object",
      properties: {
        kind: { type: "string", enum: ["person", "place"] },
        tags: { type: "array", items: { type: "string", enum: ["x"] } },
      },
      required: ["kind", "tags"],
    });
    expect(result.blockers).toEqual([
      { path: "/properties/kind", keyword: "enum" },
      { path: "/properties/tags/items", keyword: "enum" },
    ]);
  });
});
