import { describe, expect, it } from "vitest";

import { SCHEMA_TYPE_LABELS } from "../artifacts/editors/schema-editor-reducer";
import {
  editSchemaBuilderFields,
  hasMalformedSchemaBuilderFieldType,
  isMalformedSchemaBuilderFieldsValue,
  readSchemaBuilderRows,
  schemaBuilderPlugsByField,
  schemaBuilderTypeChoice,
  schemaFieldConsumesInput,
  SCHEMA_BUILDER_FIELD_ID_MAX_LENGTH,
  SCHEMA_BUILDER_TYPE_LABELS,
  withSchemaBuilderTypeChoice,
  type SchemaBuilderEdit,
  type SchemaBuilderField,
} from "./schema-builder";

const field = (
  id: string,
  overrides: Partial<SchemaBuilderField> = {},
): SchemaBuilderField => ({
  id,
  name: id,
  kind: "string",
  required: false,
  description: "",
  ...overrides,
});

describe("type choices", () => {
  it("labels the choices in menu order, reusing the schema editor's words", () => {
    expect(Object.entries(SCHEMA_BUILDER_TYPE_LABELS)).toEqual([
      ["string", SCHEMA_TYPE_LABELS.string],
      ["integer", SCHEMA_TYPE_LABELS.integer],
      ["number", SCHEMA_TYPE_LABELS.number],
      ["boolean", SCHEMA_TYPE_LABELS.boolean],
      ["enum", "Choice"],
      ["object", "Object"],
      ["ref", "Definition"],
      ["schema", "Connected format"],
      ["list:string", SCHEMA_TYPE_LABELS["list:string"]],
      ["list:integer", SCHEMA_TYPE_LABELS["list:integer"]],
      ["list:number", SCHEMA_TYPE_LABELS["list:number"]],
      ["list:boolean", SCHEMA_TYPE_LABELS["list:boolean"]],
      ["list:enum", "List of choices"],
      ["list:object", "List of objects"],
      ["list:ref", "List of definitions"],
      ["list:schema", "List of connected formats"],
    ]);
  });

  it("reads a field back as its one choice", () => {
    expect(schemaBuilderTypeChoice(field("a"))).toBe("string");
    expect(schemaBuilderTypeChoice(field("a", { kind: "schema" }))).toBe(
      "schema",
    );
    expect(
      schemaBuilderTypeChoice(
        field("a", { kind: "sequence", item_kind: "integer" }),
      ),
    ).toBe("list:integer");
    expect(
      schemaBuilderTypeChoice(
        field("a", { kind: "sequence", item_kind: "schema" }),
      ),
    ).toBe("list:schema");
  });

  it("writes kind and item_kind together", () => {
    const list = field("a", { kind: "sequence", item_kind: "schema" });
    expect(withSchemaBuilderTypeChoice(list, "string")).toEqual({
      id: "a",
      name: "a",
      kind: "string",
      required: false,
      description: "",
    });
    expect(withSchemaBuilderTypeChoice(field("a"), "schema")).toEqual({
      id: "a",
      name: "a",
      kind: "schema",
      required: false,
      description: "",
    });
    expect(withSchemaBuilderTypeChoice(field("a"), "list:schema")).toEqual({
      id: "a",
      name: "a",
      kind: "sequence",
      required: false,
      description: "",
      item_kind: "schema",
    });
    expect(
      withSchemaBuilderTypeChoice(
        field("a", { kind: "schema" }),
        "list:number",
      ),
    ).toEqual({
      id: "a",
      name: "a",
      kind: "sequence",
      required: false,
      description: "",
      item_kind: "number",
    });
  });

  it("exposes an input only for the connected-format choices", () => {
    expect(schemaFieldConsumesInput(field("a"))).toBe(false);
    expect(schemaFieldConsumesInput(field("a", { kind: "schema" }))).toBe(true);
    expect(
      schemaFieldConsumesInput(
        field("a", { kind: "sequence", item_kind: "schema" }),
      ),
    ).toBe(true);
    expect(
      schemaFieldConsumesInput(
        field("a", { kind: "sequence", item_kind: "string" }),
      ),
    ).toBe(false);
  });
});

describe("readSchemaBuilderRows", () => {
  it("returns nothing for a non-list value and flags non-empty malformed containers", () => {
    expect(readSchemaBuilderRows(undefined)).toEqual([]);
    expect(readSchemaBuilderRows({ fields: [] })).toEqual([]);
    expect(readSchemaBuilderRows("nope")).toEqual([]);
    expect(isMalformedSchemaBuilderFieldsValue(undefined)).toBe(false);
    expect(isMalformedSchemaBuilderFieldsValue(null)).toBe(false);
    expect(isMalformedSchemaBuilderFieldsValue([])).toBe(false);
    expect(isMalformedSchemaBuilderFieldsValue({ fields: [] })).toBe(true);
    expect(isMalformedSchemaBuilderFieldsValue("nope")).toBe(true);
  });

  it("keeps valid entries whole, with no problem and no save needed", () => {
    const rows = readSchemaBuilderRows([
      {
        id: "customer",
        name: "customer",
        kind: "schema",
        required: true,
        description: "Nested customer",
      },
      {
        id: "lines",
        name: "lines",
        kind: "sequence",
        item_kind: "schema",
        required: false,
        description: "",
      },
    ]);
    expect(rows).toEqual([
      {
        field: {
          id: "customer",
          name: "customer",
          kind: "schema",
          required: true,
          description: "Nested customer",
        },
        problem: null,
        needsSave: false,
      },
      {
        field: {
          id: "lines",
          name: "lines",
          kind: "sequence",
          required: false,
          description: "",
          item_kind: "schema",
        },
        problem: null,
        needsSave: false,
      },
    ]);
  });

  it("turns an entry that is not an object into an empty text field", () => {
    expect(readSchemaBuilderRows([42, null, ["x"]])).toEqual([
      {
        field: {
          id: "field-1",
          name: "",
          kind: "string",
          required: false,
          description: "",
        },
        problem: "Choose a type.",
        needsSave: true,
      },
      {
        field: {
          id: "field-2",
          name: "",
          kind: "string",
          required: false,
          description: "",
        },
        problem: "Choose a type.",
        needsSave: true,
      },
      {
        field: {
          id: "field-3",
          name: "",
          kind: "string",
          required: false,
          description: "",
        },
        problem: "Choose a type.",
        needsSave: true,
      },
    ]);
  });

  it("repairs an unknown or missing type to text", () => {
    const rows = readSchemaBuilderRows([
      { id: "a", name: "a", kind: "blob", required: false, description: "" },
      { id: "b", name: "b", required: false, description: "" },
    ]);
    expect(rows.map((row) => row.field.kind)).toEqual(["string", "string"]);
    expect(rows.map((row) => row.problem)).toEqual([
      "Choose a type.",
      "Choose a type.",
    ]);
    expect(rows.every((row) => row.needsSave)).toBe(true);
  });

  it("repairs a list without an item kind, or with an unknown one, to a list of text", () => {
    const rows = readSchemaBuilderRows([
      {
        id: "a",
        name: "a",
        kind: "sequence",
        required: false,
        description: "",
      },
      {
        id: "b",
        name: "b",
        kind: "sequence",
        item_kind: "blob",
        required: false,
        description: "",
      },
    ]);
    expect(rows.map((row) => row.field)).toEqual([
      {
        id: "a",
        name: "a",
        kind: "sequence",
        required: false,
        description: "",
        item_kind: "string",
      },
      {
        id: "b",
        name: "b",
        kind: "sequence",
        required: false,
        description: "",
        item_kind: "string",
      },
    ]);
    expect(rows.map((row) => row.problem)).toEqual([
      "Choose what this list holds.",
      "Choose what this list holds.",
    ]);
  });

  it("drops an item kind saved on a non-list", () => {
    const rows = readSchemaBuilderRows([
      {
        id: "a",
        name: "a",
        kind: "integer",
        item_kind: "string",
        required: false,
        description: "",
      },
      {
        id: "b",
        name: "b",
        kind: "string",
        item_kind: null,
        required: false,
        description: "",
      },
    ]);
    expect(rows[0]?.field).toEqual({
      id: "a",
      name: "a",
      kind: "integer",
      required: false,
      description: "",
    });
    expect(rows[0]?.problem).toBe(
      "This field was saved with an extra setting. Any change here removes it.",
    );
    expect(rows[0]?.needsSave).toBe(true);
    expect(rows[1]?.problem).toBeNull();
  });

  it("keeps a missing or blank name empty and asks for one", () => {
    const rows = readSchemaBuilderRows([
      { id: "a", kind: "string", required: false, description: "" },
      {
        id: "b",
        name: "   ",
        kind: "string",
        required: false,
        description: "",
      },
    ]);
    expect(rows.map((row) => row.field.name)).toEqual(["", ""]);
    expect(rows.map((row) => row.problem)).toEqual([
      "Give this field a name.",
      "Give this field a name.",
    ]);
  });

  it("keeps a repeated name and says another field has it", () => {
    const rows = readSchemaBuilderRows([
      field("a", { name: "city" }),
      field("b", { name: "city" }),
    ]);
    expect(rows.map((row) => row.field.name)).toEqual(["city", "city"]);
    expect(rows.map((row) => row.problem)).toEqual([
      null,
      "Another field has this name.",
    ]);
  });

  it("gives a missing, blank, padded or repeated id a new stable id", () => {
    const stored = [
      { name: "a", kind: "string", required: false, description: "" },
      { id: "  ", name: "b", kind: "string", required: false, description: "" },
      {
        id: " padded ",
        name: "c",
        kind: "string",
        required: false,
        description: "",
      },
      {
        id: "dup",
        name: "d",
        kind: "string",
        required: false,
        description: "",
      },
      {
        id: "dup",
        name: "e",
        kind: "string",
        required: false,
        description: "",
      },
    ];
    const rows = readSchemaBuilderRows(stored);
    expect(rows.map((row) => row.field.id)).toEqual([
      "field-1",
      "field-2",
      "field-3",
      "dup",
      "field-5",
    ]);
    // A plain field whose id was lost has no visible problem but still needs a save.
    expect(rows.map((row) => row.problem)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(rows.map((row) => row.needsSave)).toEqual([
      true,
      true,
      true,
      false,
      true,
    ]);
  });

  it("derives ids from position and stored ids, avoiding taken ones", () => {
    const rows = readSchemaBuilderRows([
      {
        id: "field-2",
        name: "a",
        kind: "string",
        required: false,
        description: "",
      },
      { name: "b", kind: "string", required: false, description: "" },
    ]);
    expect(rows.map((row) => row.field.id)).toEqual(["field-2", "field-2-2"]);
  });

  it("reports internal id repair without falsely claiming a connection was lost", () => {
    const rows = readSchemaBuilderRows([
      { name: "a", kind: "schema", required: false, description: "" },
      {
        id: "dup",
        name: "b",
        kind: "sequence",
        item_kind: "schema",
        required: false,
        description: "",
      },
      {
        id: "dup",
        name: "c",
        kind: "sequence",
        item_kind: "schema",
        required: false,
        description: "",
      },
    ]);
    expect(rows.map((row) => row.problem)).toEqual([
      "This field's internal id needs repair. Any change here fixes it.",
      null,
      "This field's internal id needs repair. Any change here fixes it.",
    ]);
    expect(rows.map((row) => row.field.id)).toEqual([
      "field-1",
      "dup",
      "field-3",
    ]);
  });

  it("repairs an oversized id past the backend 255-character limit and warns", () => {
    const tooLong = "x".repeat(SCHEMA_BUILDER_FIELD_ID_MAX_LENGTH + 1);
    const rows = readSchemaBuilderRows([
      {
        id: tooLong,
        name: "title",
        kind: "string",
        required: false,
        description: "",
      },
    ]);
    expect(rows[0]?.field.id).toBe("field-1");
    expect(rows[0]?.needsSave).toBe(true);
    expect(rows[0]?.problem).toBe(
      "This field's internal id needs repair. Any change here fixes it.",
    );
  });

  it("flags unknown extra keys saved on a field entry", () => {
    const rows = readSchemaBuilderRows([
      {
        id: "a",
        name: "title",
        kind: "string",
        required: false,
        description: "",
        unexpected: "value",
      },
    ]);
    expect(rows[0]?.field).toEqual({
      id: "a",
      name: "title",
      kind: "string",
      required: false,
      description: "",
    });
    expect(rows[0]?.needsSave).toBe(true);
    expect(rows[0]?.problem).toBe(
      "This field was saved with an extra setting. Any change here removes it.",
    );
  });

  it("fills a missing required or description without a problem", () => {
    const rows = readSchemaBuilderRows([
      { id: "a", name: "a", kind: "boolean" },
    ]);
    expect(rows).toEqual([
      {
        field: {
          id: "a",
          name: "a",
          kind: "boolean",
          required: false,
          description: "",
        },
        problem: null,
        needsSave: true,
      },
    ]);
  });

  it("reads the same stored value twice into equal rows", () => {
    const stored = [
      { name: "a", kind: "sequence", required: true },
      { id: "x", name: "b", kind: "wat", item_kind: "nope" },
      "junk",
      { id: "x", name: "b", kind: "schema" },
    ];
    expect(readSchemaBuilderRows(stored)).toEqual(
      readSchemaBuilderRows(stored),
    );
  });
});

describe("schemaBuilderPlugsByField", () => {
  const fields = [
    field("customer", { kind: "schema" }),
    field("title"),
    field("lines", { kind: "sequence", item_kind: "schema" }),
  ];
  const pairs = (plugs: readonly string[], connected: readonly string[]) => [
    ...schemaBuilderPlugsByField(fields, plugs, (plug) =>
      connected.includes(plug),
    ),
  ];

  it("pairs the fields that take a format with the plugs, in order", () => {
    expect(pairs(["p1", "p2"], [])).toEqual([
      ["customer", "p1"],
      ["lines", "p2"],
    ]);
    expect(pairs(["p1"], ["p1"])).toEqual([["customer", "p1"]]);
    expect(pairs([], [])).toEqual([]);
  });

  it("reads past empty plugs when the connected ones fill every field", () => {
    expect(pairs(["empty", "p1", "p2"], ["p1", "p2"])).toEqual([
      ["customer", "p1"],
      ["lines", "p2"],
    ]);
  });

  it("matches exact field ids before positional reconciliation", () => {
    const matched = [
      ...schemaBuilderPlugsByField(
        fields,
        ["customer", "lines"],
        (plug) => plug === "lines",
        { plugId: (plug) => plug },
      ),
    ];
    expect(matched).toEqual([
      ["customer", "customer"],
      ["lines", "lines"],
    ]);
  });

  it("does not compress across empty plugs when stored field types are malformed", () => {
    expect(
      hasMalformedSchemaBuilderFieldType([
        { id: "customer", name: "customer", kind: "schema" },
        { id: "mystery", name: "mystery", kind: "unknown" },
      ]),
    ).toBe(true);
    const matched = [
      ...schemaBuilderPlugsByField(
        [field("customer", { kind: "schema" })],
        ["p1", "p2"],
        (plug) => plug === "p2",
        { plugId: (plug) => plug, hasMalformedTypes: true },
      ),
    ];
    expect(matched).toEqual([["customer", "p1"]]);
  });
});

describe("editSchemaBuilderFields", () => {
  const stored = [
    field("title", { name: "title" }),
    field("customer", { name: "customer", kind: "schema" }),
    field("lines", {
      name: "lines",
      kind: "sequence",
      item_kind: "schema",
    }),
  ];

  it("adds an empty-named text field with the caller's id", () => {
    expect(
      editSchemaBuilderFields(stored, { type: "add", id: "new-id" }),
    ).toEqual([
      ...stored,
      {
        id: "new-id",
        name: "",
        kind: "string",
        required: false,
        nullable: true,
        description: "",
      },
    ]);
  });

  it("removes a field and moves one by direction without changing identities", () => {
    expect(
      editSchemaBuilderFields(stored, { type: "remove", id: "title" }).map(
        (item) => item.id,
      ),
    ).toEqual(["customer", "lines"]);
    expect(
      editSchemaBuilderFields(stored, {
        type: "move",
        id: "lines",
        direction: -1,
      }).map((item) => item.id),
    ).toEqual(["title", "lines", "customer"]);
    expect(
      editSchemaBuilderFields(stored, {
        type: "move",
        id: "title",
        direction: -1,
      }),
    ).toEqual(stored);
  });

  it("renames, retypes, toggles required and describes one field", () => {
    expect(
      editSchemaBuilderFields(stored, {
        type: "rename",
        id: "customer",
        name: "client",
      }).find((item) => item.id === "customer")?.name,
    ).toBe("client");
    expect(
      editSchemaBuilderFields(stored, {
        type: "type",
        id: "customer",
        choice: "list:schema",
      }).find((item) => item.id === "customer"),
    ).toEqual({
      id: "customer",
      name: "customer",
      kind: "sequence",
      required: false,
      description: "",
      item_kind: "schema",
    });
    expect(
      editSchemaBuilderFields(stored, {
        type: "type",
        id: "lines",
        choice: "string",
      }).find((item) => item.id === "lines"),
    ).toEqual({
      id: "lines",
      name: "lines",
      kind: "string",
      required: false,
      description: "",
    });
    expect(
      editSchemaBuilderFields(stored, {
        type: "required",
        id: "title",
        required: true,
      }).find((item) => item.id === "title")?.required,
    ).toBe(true);
    expect(
      editSchemaBuilderFields(stored, {
        type: "describe",
        id: "title",
        description: "The headline",
      }).find((item) => item.id === "title")?.description,
    ).toBe("The headline");
  });

  it("returns the repaired list unchanged for an unknown id", () => {
    const repaired = editSchemaBuilderFields(
      [{ name: "a", kind: "sequence" }],
      { type: "remove", id: "ghost" },
    );
    expect(repaired).toEqual([
      {
        id: "field-1",
        name: "a",
        kind: "sequence",
        required: false,
        description: "",
        item_kind: "string",
      },
    ]);
    const edits: SchemaBuilderEdit[] = [
      { type: "move", id: "ghost", direction: -1 },
      { type: "rename", id: "ghost", name: "x" },
      { type: "type", id: "ghost", choice: "schema" },
      { type: "required", id: "ghost", required: true },
      { type: "describe", id: "ghost", description: "x" },
    ];
    for (const edit of edits) {
      expect(editSchemaBuilderFields(stored, edit)).toEqual(stored);
    }
  });

  it("writes the repairs of the other rows with any edit", () => {
    const broken = [
      { name: "a", kind: "sequence", required: true },
      { id: "b", name: "b", kind: "string", item_kind: "string" },
    ];
    const next = editSchemaBuilderFields(broken, {
      type: "rename",
      id: "b",
      name: "renamed",
    });
    expect(next).toEqual([
      {
        id: "field-1",
        name: "a",
        kind: "sequence",
        required: true,
        description: "",
        item_kind: "string",
      },
      {
        id: "b",
        name: "renamed",
        kind: "string",
        required: false,
        description: "",
      },
    ]);
  });

  it("lets a blank or repeated name stay wrong", () => {
    const next = editSchemaBuilderFields(stored, {
      type: "rename",
      id: "customer",
      name: "title",
    });
    expect(next.find((item) => item.id === "customer")?.name).toBe("title");
    const blank = editSchemaBuilderFields(stored, {
      type: "rename",
      id: "customer",
      name: "  ",
    });
    expect(blank.find((item) => item.id === "customer")?.name).toBe("  ");
  });
});

describe("changing types on a constrained schema", () => {
  it("keeps nested fields when making an object repeatable", () => {
    const object = field("line", {
      kind: "object",
      fields: [field("id", { min_length: 1 })],
      additional_properties: true,
    });

    const list = withSchemaBuilderTypeChoice(object, "list:object");

    expect(list).toEqual({ ...object, kind: "sequence", item_kind: "object" });
  });

  it("keeps compatible bounds and list settings across item type changes", () => {
    const scores = field("scores", {
      kind: "sequence",
      item_kind: "integer",
      item_options: { minimum: 0, nullable: true },
      min_items: 1,
      max_items: 3,
    });

    const numbers = withSchemaBuilderTypeChoice(scores, "list:number");
    const labels = withSchemaBuilderTypeChoice(scores, "list:string");

    expect(numbers).toEqual({ ...scores, item_kind: "number" });
    expect(labels).toEqual({
      ...scores,
      item_kind: "string",
      item_options: { nullable: true },
    });
  });
});
