import { describe, expect, it, vi } from "vitest";
import {
  classifySchemaText,
  initialSchemaEditorState,
  isSchemaEditorDirty,
  reduceSchemaEditor,
  schemaEditorValue,
  schemaSummaryRows,
  serializeSchemaDraft,
  validateSchemaDraft,
} from "./schema-editor-reducer";

const baseline = JSON.stringify({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Invoice",
  description: "Extract an invoice",
  type: "object",
  properties: {
    reference: {
      type: ["string", "null"],
      title: "Invoice #",
      $comment: "Keep me",
      deprecated: false,
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          quantity: { type: "integer" },
          price: { type: "number", description: "Unit price" },
        },
        required: ["quantity"],
        additionalProperties: false,
      },
    },
    approved: { type: "boolean" },
  },
  required: ["reference", "items"],
  additionalProperties: false,
});

describe("schema fields", () => {
  it("round-trips nested fields, nullability, annotations, and the dialect", () => {
    const result = classifySchemaText(baseline, (path) => path);
    expect(result.kind).toBe("structured");
    if (result.kind !== "structured") throw new Error("Expected fields");
    expect(serializeSchemaDraft(result.draft)).toBe(baseline);
    expect(result.draft.fields[1]?.children.map(({ id }) => id)).toEqual([
      "/properties/items/items/properties/quantity",
      "/properties/items/items/properties/price",
    ]);
  });

  it("reports all unsupported keywords with JSON pointer paths", () => {
    const result = classifySchemaText(
      JSON.stringify({
        type: "object",
        $defs: {},
        patternProperties: {},
        properties: {
          "a/b~": {
            type: "string",
            enum: ["A"],
            minLength: 1,
            format: "email",
            default: "A",
            $ref: "#/A",
          },
          nest: {
            type: "object",
            additionalProperties: { type: "string" },
            properties: {
              array: {
                type: "array",
                items: { type: "array", prefixItems: [] },
              },
              missing: { type: "array" },
            },
          },
        },
      }),
    );
    expect(result.kind === "advanced" && result.reasons).toEqual([
      { path: "/", keyword: "$defs" },
      { path: "/", keyword: "patternProperties" },
      ...["enum", "minLength", "format", "default", "$ref"].map((keyword) => ({
        path: "/properties/a~1b~0",
        keyword,
      })),
      { path: "/properties/nest", keyword: "additionalProperties" },
      {
        path: "/properties/nest/properties/array/items",
        keyword: "prefixItems",
      },
      { path: "/properties/nest/properties/array/items", keyword: "type" },
      { path: "/properties/nest/properties/missing", keyword: "items" },
    ]);
  });

  it("counts both object and list-of-object nesting against the depth limit", () => {
    const object = (definition: object) => ({
      type: "object",
      properties: { x: definition },
    });
    const nested = object(
      object({ type: "array", items: object(object({ type: "string" })) }),
    );
    expect(classifySchemaText(JSON.stringify(nested)).kind).toBe("structured");
    expect(classifySchemaText(JSON.stringify(object(nested)))).toMatchObject({
      kind: "advanced",
      reasons: [
        {
          path: "/properties/x/properties/x/properties/x/items/properties/x",
          keyword: "depth",
        },
      ],
    });
  });

  it("keeps advanced JSON in JSON mode until it can be represented as fields", () => {
    const advanced = initialSchemaEditorState('{"type":"object","oneOf":[]}');
    expect(advanced.mode).toBe("json");
    expect(
      reduceSchemaEditor(advanced, { type: "set-mode", mode: "fields" }),
    ).toBe(advanced);
    const simple = reduceSchemaEditor(advanced, {
      type: "json-change",
      text: baseline,
    });
    expect(
      reduceSchemaEditor(simple, { type: "set-mode", mode: "fields" }).mode,
    ).toBe("fields");
  });

  it("ignores JSON whitespace and root key order when checking for changes", () => {
    const initial = initialSchemaEditorState(
      '{"type":"object","properties":{}}',
    );
    const json = reduceSchemaEditor(initial, {
      type: "set-mode",
      mode: "json",
    });
    const reindented = reduceSchemaEditor(json, {
      type: "json-change",
      text: '{\n  "properties": {},\n  "type":"object"\n}',
    });
    expect(isSchemaEditorDirty(reindented)).toBe(false);
    const changes = vi.fn();
    const invalid = reduceSchemaEditor(
      reindented,
      { type: "json-change", text: "[]" },
      changes,
    );
    expect(isSchemaEditorDirty(invalid)).toBe(true);
    expect(schemaEditorValue(invalid)).toBeNull();
    expect(changes).toHaveBeenCalledExactlyOnceWith({ type: "draft-invalid" });
  });

  it("restores children by field ID when switching back to a nested type", () => {
    const initial = initialSchemaEditorState(baseline);
    const scalar = reduceSchemaEditor(initial, {
      type: "field-type",
      id: "/properties/items",
      choice: "number",
    });
    const renamed = reduceSchemaEditor(scalar, {
      type: "field-rename",
      id: "/properties/items",
      name: "lineItems",
    });
    const object = reduceSchemaEditor(renamed, {
      type: "field-type",
      id: "/properties/items",
      choice: "object",
    });
    expect(
      schemaEditorValue(object) && JSON.parse(object.json).properties.lineItems,
    ).toEqual({
      type: "object",
      properties: {
        quantity: { type: "integer" },
        price: { type: "number", description: "Unit price" },
      },
      required: ["quantity"],
      additionalProperties: false,
    });
  });

  it("moves optional fields and inherits the root setting for new objects", () => {
    let state = initialSchemaEditorState(
      '{"type":"object","properties":{"a":{"type":"number"},"b":{"type":"string"}},"additionalProperties":false}',
    );
    state = reduceSchemaEditor(state, {
      type: "field-move",
      id: "/properties/b",
      direction: -1,
    });
    expect(schemaEditorValue(state)).toContain(
      '"properties":{"b":{"type":"string"},"a"',
    );
    expect(isSchemaEditorDirty(state)).toBe(true);
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/b",
      choice: "object",
    });
    expect(JSON.parse(state.json).properties.b).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });

  it("validates names recursively and allows the same name under another object", () => {
    const emit = vi.fn();
    let state = initialSchemaEditorState(baseline);
    state = reduceSchemaEditor(state, { type: "field-add", id: "blank" }, emit);
    state = reduceSchemaEditor(state, { type: "field-add", id: "spaced" });
    state = reduceSchemaEditor(state, {
      type: "field-rename",
      id: "spaced",
      name: " extra ",
    });
    state = reduceSchemaEditor(state, { type: "field-add", id: "twice" });
    state = reduceSchemaEditor(state, {
      type: "field-rename",
      id: "twice",
      name: "reference",
    });
    state = reduceSchemaEditor(state, {
      type: "field-add",
      id: "nested",
      parentId: "/properties/items",
    });
    state = reduceSchemaEditor(state, {
      type: "field-rename",
      id: "nested",
      name: "reference",
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(Object.fromEntries(validateSchemaDraft(state.draft))).toEqual({
      "/properties/reference": "Name used twice",
      blank: "Name needed",
      spaced: "Remove spaces at the ends",
      twice: "Name used twice",
    });
    expect(emit).toHaveBeenCalledExactlyOnceWith({ type: "draft-invalid" });
    expect(schemaEditorValue(state)).toBeNull();
  });

  it("summarizes advanced and nested types without requiring Fields mode", () => {
    const rows = schemaSummaryRows(
      JSON.stringify({
        type: "object",
        additionalProperties: true,
        properties: {
          reference: { $ref: "#/$defs/Thing" },
          status: { enum: ["new", "old"] },
          customers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                email: { type: ["string", "null"], format: "email" },
              },
            },
          },
        },
      }),
    );
    expect(
      rows.map((row) =>
        row.kind === "field" ? [row.name, row.type, row.depth] : row.text,
      ),
    ).toEqual([
      ["reference", "Thing", 0],
      ["status", "2 choices", 0],
      ["customers", "list of object", 0],
      ["email", "email or null", 1],
      "Extra fields allowed",
    ]);
  });
});
