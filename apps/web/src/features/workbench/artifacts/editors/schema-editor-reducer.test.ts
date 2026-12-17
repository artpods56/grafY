import { describe, expect, it, vi } from "vitest";
import {
  choicesFromText,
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
            enum: ["A", "A"],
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
      ["customers", "list of records", 0],
      ["email", "email or empty", 1],
      "Extra fields allowed",
    ]);
  });
});

describe("schema choices", () => {
  it("reads a string enum as a choice and an items enum as list:choice, in order", () => {
    const result = classifySchemaText(
      JSON.stringify({
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: ["Příliš žluťoučký", "place", "οργάνωση"],
          },
          tags: { type: "array", items: { type: "string", enum: ["α", "β"] } },
          plain: { type: "string" },
        },
      }),
    );
    expect(result.kind).toBe("structured");
    if (result.kind !== "structured") throw new Error("Expected fields");
    expect(
      result.draft.fields.map((field) => [
        field.name,
        field.type,
        field.choices,
      ]),
    ).toEqual([
      ["kind", "choice", ["Příliš žluťoučký", "place", "οργάνωση"]],
      ["tags", "list:choice", ["α", "β"]],
      ["plain", "string", []],
    ]);
  });

  it("round-trips choice and list:choice with Unicode values in order", () => {
    const text = JSON.stringify({
      type: "object",
      properties: {
        kind: {
          type: "string",
          description: "Kind of thing",
          title: "Kind",
          enum: ["osoba", "místo", "οργάνωση"],
        },
        tags: { type: "array", items: { type: "string", enum: ["ano", "ne"] } },
      },
      required: ["kind"],
      additionalProperties: false,
    });
    const result = classifySchemaText(text);
    if (result.kind !== "structured") throw new Error("Expected fields");
    expect(serializeSchemaDraft(result.draft)).toBe(text);
  });

  it("writes a choice with key order type, description, annotations, enum", () => {
    const text = JSON.stringify({
      type: "object",
      properties: {
        kind: {
          type: "string",
          description: "Pick one",
          title: "Kind",
          $comment: "note",
          deprecated: true,
          enum: ["a", "b"],
        },
      },
    });
    const result = classifySchemaText(text);
    if (result.kind !== "structured") throw new Error("Expected fields");
    const serialized = serializeSchemaDraft(result.draft);
    expect(serialized).toBe(text);
    expect(Object.keys(JSON.parse(serialized).properties.kind)).toEqual([
      "type",
      "description",
      "title",
      "$comment",
      "deprecated",
      "enum",
    ]);
  });

  it("keeps choices through type changes but never writes them for a non-choice", () => {
    let state = initialSchemaEditorState(
      JSON.stringify({
        type: "object",
        properties: { kind: { type: "string", enum: ["a", "b"] } },
      }),
    );
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/kind",
      choice: "string",
    });
    expect(JSON.parse(state.json).properties.kind).toEqual({ type: "string" });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(state.draft.fields[0]?.choices).toEqual(["a", "b"]);
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/kind",
      choice: "choice",
    });
    expect(JSON.parse(state.json).properties.kind).toEqual({
      type: "string",
      enum: ["a", "b"],
    });
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/kind",
      choice: "list:choice",
    });
    expect(JSON.parse(state.json).properties.kind).toEqual({
      type: "array",
      items: { type: "string", enum: ["a", "b"] },
    });
  });

  it("replaces choice values with field-choices and emits a draft", () => {
    const emit = vi.fn();
    const initial = initialSchemaEditorState(
      JSON.stringify({
        type: "object",
        properties: { kind: { type: "string", enum: ["a", "b"] } },
      }),
    );
    const state = reduceSchemaEditor(
      initial,
      {
        type: "field-choices",
        id: "/properties/kind",
        choices: ["x", "y", "z"],
      },
      emit,
    );
    expect(JSON.parse(state.json).properties.kind).toEqual({
      type: "string",
      enum: ["x", "y", "z"],
    });
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      type: "draft",
      value: state.json,
    });
  });

  it("rejects invalid string enums at the field path and stays in JSON mode untouched", () => {
    for (const enumValue of [
      [],
      ["a", "a"],
      ["a", " A"],
      [""],
      ["a\nb"],
      ["a\rb"],
      [1],
      ["a", 2],
      "a",
    ]) {
      const text = JSON.stringify({
        type: "object",
        properties: { kind: { type: "string", enum: enumValue } },
      });
      const result = classifySchemaText(text);
      expect(result).toMatchObject({
        kind: "advanced",
        reasons: [{ path: "/properties/kind", keyword: "enum" }],
      });
      const state = initialSchemaEditorState(text);
      expect(state.mode).toBe("json");
      if (state.mode === "json")
        expect(JSON.parse(state.json)).toEqual(JSON.parse(text));
    }
  });

  it("flags an enum on a nullable, non-string, object, or array field at the field path", () => {
    const result = classifySchemaText(
      JSON.stringify({
        type: "object",
        properties: {
          nullable: { type: ["string", "null"], enum: ["a"] },
          count: { type: "integer", enum: [1, 2] },
          record: { type: "object", enum: ["a"], properties: {} },
          list: { type: "array", enum: ["a"], items: { type: "string" } },
        },
      }),
    );
    expect(result).toMatchObject({
      kind: "advanced",
      reasons: [
        { path: "/properties/nullable", keyword: "enum" },
        { path: "/properties/count", keyword: "enum" },
        { path: "/properties/record", keyword: "enum" },
        { path: "/properties/list", keyword: "enum" },
      ],
    });
  });

  it("flags an invalid items enum at the items path", () => {
    const result = classifySchemaText(
      JSON.stringify({
        type: "object",
        properties: {
          tags: { type: "array", items: { type: "string", enum: ["a", "a"] } },
          nullableItems: {
            type: "array",
            items: { type: ["string", "null"], enum: ["a"] },
          },
          objectItems: {
            type: "array",
            items: { type: "object", enum: ["a"], properties: {} },
          },
        },
      }),
    );
    expect(result).toMatchObject({
      kind: "advanced",
      reasons: [
        { path: "/properties/tags/items", keyword: "enum" },
        { path: "/properties/nullableItems/items", keyword: "enum" },
        { path: "/properties/nullableItems/items", keyword: "type" },
        { path: "/properties/objectItems/items", keyword: "enum" },
      ],
    });
  });

  it("still reports unsupported keys next to a valid enum", () => {
    const result = classifySchemaText(
      JSON.stringify({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["a", "b"], minLength: 1 },
        },
      }),
    );
    expect(result).toMatchObject({
      kind: "advanced",
      reasons: [{ path: "/properties/kind", keyword: "minLength" }],
    });
  });

  it("turns pasted spreadsheet lines into trimmed, ordered, unique choices", () => {
    expect(choicesFromText(" Alpha \n\nbeta\nAlpha\n\ngamma\n")).toEqual([
      "Alpha",
      "beta",
      "gamma",
    ]);
    expect(choicesFromText("b\r\na\nc\r\n\ra\n  \nb")).toEqual(["b", "a", "c"]);
  });

  it("does not split choices on commas", () => {
    expect(choicesFromText("a, b\nc,d")).toEqual(["a, b", "c,d"]);
  });

  it("requires values on a choice and on a list of choices", () => {
    let state = initialSchemaEditorState(
      JSON.stringify({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["a"] },
          tags: { type: "array", items: { type: "string", enum: ["x"] } },
        },
      }),
    );
    state = reduceSchemaEditor(state, {
      type: "field-choices",
      id: "/properties/kind",
      choices: [],
    });
    state = reduceSchemaEditor(state, {
      type: "field-choices",
      id: "/properties/tags",
      choices: [],
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(Object.fromEntries(validateSchemaDraft(state.draft))).toEqual({
      "/properties/kind": "Add at least one choice",
      "/properties/tags": "Add at least one choice",
    });
    expect(schemaEditorValue(state)).toBeNull();
  });

  it("lets a name error win over a missing choice value", () => {
    let state = initialSchemaEditorState(
      JSON.stringify({
        type: "object",
        properties: { kind: { type: "string", enum: ["a"] } },
      }),
    );
    state = reduceSchemaEditor(state, {
      type: "field-choices",
      id: "/properties/kind",
      choices: [],
    });
    state = reduceSchemaEditor(state, {
      type: "field-rename",
      id: "/properties/kind",
      name: " ",
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(Object.fromEntries(validateSchemaDraft(state.draft))).toEqual({
      "/properties/kind": "Name needed",
    });
  });

  it("describes one choice and lists of choices in the summary", () => {
    const rows = schemaSummaryRows(
      JSON.stringify({
        type: "object",
        properties: {
          status: { type: "string", enum: ["new"] },
          kinds: {
            type: "array",
            items: { type: "string", enum: ["a", "b", "c"] },
          },
          single: { type: "array", items: { type: "string", enum: ["only"] } },
        },
      }),
    );
    expect(
      rows.map((row) =>
        row.kind === "field" ? [row.name, row.type] : row.text,
      ),
    ).toEqual([
      ["status", "1 choice"],
      ["kinds", "list of 3 choices"],
      ["single", "list of 1 choice"],
    ]);
  });
});

describe("schema summary", () => {
  it("carries the note and the choices of a field", () => {
    const rows = schemaSummaryRows(
      JSON.stringify({
        type: "object",
        properties: {
          kind: {
            type: "string",
            description: "What the entry names",
            enum: ["person", "place"],
          },
          tags: {
            type: "array",
            items: { type: "string", enum: ["old", "new"] },
          },
          page: { type: "integer" },
        },
      }),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        name: "kind",
        note: "What the entry names",
        choices: ["person", "place"],
      }),
      expect.objectContaining({ name: "tags", choices: ["old", "new"] }),
      expect.objectContaining({
        name: "page",
        note: undefined,
        choices: undefined,
      }),
    ]);
  });
});

describe("schema disclosure", () => {
  const withDescription = JSON.stringify({
    type: "object",
    properties: {
      note: { type: "string", description: "A note" },
      box: {
        type: "object",
        properties: { inner: { type: "string" } },
        additionalProperties: false,
      },
    },
  });

  it("reads fields with the description closed, also with text, and children open", () => {
    const result = classifySchemaText(withDescription);
    if (result.kind !== "structured") throw new Error("Expected fields");
    const [note, box] = result.draft.fields;
    expect(note?.description).toBe("A note");
    expect(note?.descriptionOpen).toBe(false);
    expect(note?.childrenOpen).toBe(true);
    expect(box?.childrenOpen).toBe(true);
  });

  it("starts added fields closed for notes and open for children", () => {
    let state = initialSchemaEditorState(withDescription);
    state = reduceSchemaEditor(state, { type: "field-add", id: "extra" });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(
      state.draft.fields.find((field) => field.id === "extra"),
    ).toMatchObject({
      descriptionOpen: false,
      childrenOpen: true,
    });
  });

  it("opens the parent when a field is added under it", () => {
    let state = initialSchemaEditorState(withDescription);
    state = reduceSchemaEditor(state, {
      type: "field-disclosure",
      id: "/properties/box",
      part: "children",
      open: false,
    });
    state = reduceSchemaEditor(state, {
      type: "field-add",
      parentId: "/properties/box",
      id: "added",
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    const box = state.draft.fields[1];
    expect(box?.childrenOpen).toBe(true);
    expect(box?.children.map((field) => field.id)).toContain("added");
  });

  it("opens children when the type becomes a record or a list of records", () => {
    let state = initialSchemaEditorState(withDescription);
    state = reduceSchemaEditor(state, {
      type: "field-disclosure",
      id: "/properties/box",
      part: "children",
      open: false,
    });
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/box",
      choice: "string",
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(state.draft.fields[1]?.childrenOpen).toBe(false);
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/box",
      choice: "object",
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(state.draft.fields[1]?.childrenOpen).toBe(true);
    expect(state.draft.fields[1]?.children.map((field) => field.name)).toEqual([
      "inner",
    ]);
    state = reduceSchemaEditor(state, {
      type: "field-disclosure",
      id: "/properties/box",
      part: "children",
      open: false,
    });
    state = reduceSchemaEditor(state, {
      type: "field-type",
      id: "/properties/box",
      choice: "list:object",
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(state.draft.fields[1]?.childrenOpen).toBe(true);
  });

  it("changes only the disclosure flag, emits no effect, and stays clean", () => {
    const emit = vi.fn();
    const initial = initialSchemaEditorState(withDescription);
    const opened = reduceSchemaEditor(
      initial,
      {
        type: "field-disclosure",
        id: "/properties/note",
        part: "description",
        open: true,
      },
      emit,
    );
    expect(emit).not.toHaveBeenCalled();
    expect(opened).not.toBe(initial);
    expect(opened.json).toBe(initial.json);
    expect(opened.baselineText).toBe(initial.baselineText);
    expect(opened.invalidFieldEdits).toBe(false);
    expect(opened.childStash).toBe(initial.childStash);
    if (opened.mode !== "fields") throw new Error("Expected fields");
    expect(opened.draft.fields[0]?.descriptionOpen).toBe(true);
    expect(opened.draft.fields[0]?.description).toBe("A note");
    expect(isSchemaEditorDirty(opened)).toBe(false);
    const closed = reduceSchemaEditor(
      opened,
      {
        type: "field-disclosure",
        id: "/properties/note",
        part: "description",
        open: false,
      },
      emit,
    );
    if (closed.mode !== "fields") throw new Error("Expected fields");
    expect(closed.draft.fields[0]?.descriptionOpen).toBe(false);
    expect(closed.draft.fields[0]?.description).toBe("A note");
    expect(isSchemaEditorDirty(closed)).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it("returns the same state object when the flag does not change", () => {
    const state = initialSchemaEditorState(withDescription);
    expect(
      reduceSchemaEditor(state, {
        type: "field-disclosure",
        id: "/properties/note",
        part: "description",
        open: false,
      }),
    ).toBe(state);
    expect(
      reduceSchemaEditor(state, {
        type: "field-disclosure",
        id: "/properties/missing",
        part: "children",
        open: true,
      }),
    ).toBe(state);
  });

  it("is clean after a save and keeps the opened note open", () => {
    let state = initialSchemaEditorState(
      JSON.stringify({ type: "object", properties: { a: { type: "string" } } }),
    );
    if (state.mode !== "fields") throw new Error("Expected Fields mode");
    const id = state.draft.fields[0]!.id;
    for (const action of [
      { type: "field-disclosure", id, part: "description", open: true },
      { type: "field-rename", id, name: "b" },
    ] as const)
      state = reduceSchemaEditor(state, action);
    expect(isSchemaEditorDirty(state)).toBe(true);

    state = reduceSchemaEditor(state, { type: "saved" });
    expect(isSchemaEditorDirty(state)).toBe(false);
    if (state.mode !== "fields") throw new Error("Expected Fields mode");
    expect(state.draft.fields[0]).toMatchObject({
      name: "b",
      descriptionOpen: true,
    });

    state = reduceSchemaEditor(state, { type: "field-rename", id, name: "a" });
    expect(isSchemaEditorDirty(state)).toBe(true);
  });

  it("applies a disclosure while another field is invalid", () => {
    let state = initialSchemaEditorState(withDescription);
    state = reduceSchemaEditor(state, { type: "field-add", id: "blank" });
    expect(state.invalidFieldEdits).toBe(true);
    const emit = vi.fn();
    const next = reduceSchemaEditor(
      state,
      {
        type: "field-disclosure",
        id: "/properties/note",
        part: "description",
        open: true,
      },
      emit,
    );
    expect(emit).not.toHaveBeenCalled();
    expect(next.invalidFieldEdits).toBe(true);
    expect(next.json).toBe(state.json);
    if (next.mode !== "fields") throw new Error("Expected fields");
    expect(next.draft.fields[0]?.descriptionOpen).toBe(true);
  });

  it("keeps disclosure flags across a JSON round trip when the JSON is unchanged", () => {
    let state = initialSchemaEditorState(withDescription);
    state = reduceSchemaEditor(state, {
      type: "field-disclosure",
      id: "/properties/note",
      part: "description",
      open: true,
    });
    state = reduceSchemaEditor(state, {
      type: "field-disclosure",
      id: "/properties/box",
      part: "children",
      open: false,
    });
    const json = reduceSchemaEditor(state, { type: "set-mode", mode: "json" });
    expect(json.mode).toBe("json");
    const back = reduceSchemaEditor(json, { type: "set-mode", mode: "fields" });
    if (back.mode !== "fields") throw new Error("Expected fields");
    expect(back.draft.fields[0]?.descriptionOpen).toBe(true);
    expect(back.draft.fields[1]?.childrenOpen).toBe(false);
  });

  it("edits a description without touching the flags and still emits a draft", () => {
    const emit = vi.fn();
    const initial = initialSchemaEditorState(withDescription);
    const state = reduceSchemaEditor(
      initial,
      {
        type: "field-description",
        id: "/properties/note",
        description: "Rewritten",
      },
      emit,
    );
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      type: "draft",
      value: state.json,
    });
    if (state.mode !== "fields") throw new Error("Expected fields");
    expect(state.draft.fields[0]?.description).toBe("Rewritten");
    expect(state.draft.fields[0]?.descriptionOpen).toBe(false);
    expect(JSON.parse(state.json).properties.note).toEqual({
      type: "string",
      description: "Rewritten",
    });
    expect(isSchemaEditorDirty(state)).toBe(true);
  });

  it("preserves scalar nullability when switching through Choice and back", () => {
    const source = JSON.stringify({
      type: "object",
      properties: {
        label: { type: ["string", "null"] },
      },
      required: ["label"],
    });
    const initial = initialSchemaEditorState(source);
    const asChoice = reduceSchemaEditor(initial, {
      type: "field-type",
      id: "/properties/label",
      choice: "choice",
    });
    const withChoices = reduceSchemaEditor(asChoice, {
      type: "field-choices",
      id: "/properties/label",
      choices: ["a", "b"],
    });
    expect(JSON.parse(withChoices.json).properties.label).toEqual({
      type: "string",
      enum: ["a", "b"],
    });
    const backToText = reduceSchemaEditor(withChoices, {
      type: "field-type",
      id: "/properties/label",
      choice: "string",
    });
    expect(JSON.parse(backToText.json).properties.label).toEqual({
      type: ["string", "null"],
    });
    expect(isSchemaEditorDirty(backToText)).toBe(false);
  });

  it("keeps advanced JSON text verbatim for mixed enums with integers past MAX_SAFE_INTEGER", () => {
    const raw =
      '{"type":"object","properties":{"code":{"enum":[9007199254740993,"foo"]}}}';
    const initial = initialSchemaEditorState(raw);
    expect(initial.mode).toBe("json");
    expect(initial.json).toBe(raw);
    expect(isSchemaEditorDirty(initial)).toBe(false);
    expect(schemaEditorValue(initial)).toBe(raw);

    const editedOther = reduceSchemaEditor(initial, {
      type: "json-change",
      text: '{"type":"object","properties":{"code":{"enum":[9007199254740993,"bar"]}}}',
    });
    expect(isSchemaEditorDirty(editedOther)).toBe(true);
    expect(schemaEditorValue(editedOther)).toContain("9007199254740993");

    const rounded = reduceSchemaEditor(initial, {
      type: "json-change",
      text: '{"type":"object","properties":{"code":{"enum":[9007199254740992,"foo"]}}}',
    });
    expect(isSchemaEditorDirty(rounded)).toBe(true);
  });
});
