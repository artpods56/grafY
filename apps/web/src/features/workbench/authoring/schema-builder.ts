import { SCHEMA_TYPE_LABELS } from "../artifacts/editors/schema-editor-reducer";

export const SCHEMA_BUILDER_OPERATOR_ID = "schema.builder";
export const SCHEMA_BUILDER_INPUT_PORT = "schemas";
export const SCHEMA_BUILDER_FIELD_ID_MAX_LENGTH = 255;

const BOUNDS = [
  "min_length",
  "max_length",
  "minimum",
  "maximum",
  "min_items",
  "max_items",
] as const;

const ALLOWED_STORED_FIELD_KEYS = new Set([
  "id",
  "name",
  "kind",
  "required",
  "description",
  "item_kind",
  "nullable",
  "title",
  "enum_values",
  "fields",
  "ref",
  "additional_properties",
  "item_options",
  ...BOUNDS,
]);

export const SCHEMA_SEQUENCE_ITEM_KINDS = [
  "string",
  "integer",
  "number",
  "boolean",
  "schema",
  "enum",
  "object",
  "ref",
] as const;

export const SCHEMA_FIELD_KINDS = [
  ...SCHEMA_SEQUENCE_ITEM_KINDS,
  "sequence",
] as const;

export type SchemaFieldKind = (typeof SCHEMA_FIELD_KINDS)[number];
export type SchemaSequenceItemKind =
  (typeof SCHEMA_SEQUENCE_ITEM_KINDS)[number];

export type SchemaBuilderConfig = {
  title: string;
  description: string;
  additional_properties: boolean;
  declare_dialect: boolean;
  fields: SchemaBuilderField[];
  definitions: SchemaBuilderField[];
};

export type SchemaValueOptions = Partial<
  Record<(typeof BOUNDS)[number], number>
> & {
  nullable?: boolean;
  title?: string;
  description?: string;
};

export type SchemaBuilderField = SchemaValueOptions & {
  enum_values?: string[];
  ref?: string;
  fields?: SchemaBuilderField[];
  additional_properties?: boolean;
  item_options?: SchemaValueOptions;
  id: string;
  name: string;
  kind: SchemaFieldKind;
  required: boolean;
  description: string;
  item_kind?: SchemaSequenceItemKind;
};

/**
 * The one type choice a field row offers: the plain types, then a connected
 * format, then the lists in the same order. A field whose choice takes a
 * connected format owns one input plug on the `schemas` port.
 */
export type SchemaBuilderTypeChoice =
  SchemaSequenceItemKind | `list:${SchemaSequenceItemKind}`;

/** Labels for {@link SchemaBuilderTypeChoice}, in the order a menu lists them. */
export const SCHEMA_BUILDER_TYPE_LABELS: Readonly<
  Record<SchemaBuilderTypeChoice, string>
> = {
  string: SCHEMA_TYPE_LABELS.string,
  integer: SCHEMA_TYPE_LABELS.integer,
  number: SCHEMA_TYPE_LABELS.number,
  boolean: SCHEMA_TYPE_LABELS.boolean,
  enum: "Choice",
  object: "Object",
  ref: "Definition",
  schema: "Connected format",
  "list:string": SCHEMA_TYPE_LABELS["list:string"],
  "list:integer": SCHEMA_TYPE_LABELS["list:integer"],
  "list:number": SCHEMA_TYPE_LABELS["list:number"],
  "list:boolean": SCHEMA_TYPE_LABELS["list:boolean"],
  "list:enum": "List of choices",
  "list:object": "List of objects",
  "list:ref": "List of definitions",
  "list:schema": "List of connected formats",
};

export function schemaBuilderTypeChoice(
  field: SchemaBuilderField,
): SchemaBuilderTypeChoice {
  if (field.kind !== "sequence") return field.kind;
  const item = isSchemaSequenceItemKind(field.item_kind)
    ? field.item_kind
    : "string";
  return `list:${item}`;
}

/** Writes `kind` and `item_kind` together, so neither is left stale. */
export function withSchemaBuilderTypeChoice(
  field: SchemaBuilderField,
  choice: SchemaBuilderTypeChoice,
): SchemaBuilderField {
  if (choice === schemaBuilderTypeChoice(field)) return field;
  const base = {
    ...(field.title !== undefined && { title: field.title }),
    ...(field.nullable !== undefined && { nullable: field.nullable }),
    id: field.id,
    name: field.name,
    required: field.required,
    description: field.description,
  };
  const list = choice.startsWith("list:");
  const kind = choice.replace(/^list:/, "") as SchemaSequenceItemKind;
  const next: SchemaBuilderField = list
    ? { ...base, kind: "sequence", item_kind: kind }
    : { ...base, kind };
  // Switching between a value and a list of that value keeps the declaration.
  if (kind === "object") {
    if (field.fields) next.fields = field.fields;
    if (field.additional_properties !== undefined)
      next.additional_properties = field.additional_properties;
  }
  if (kind === "ref" && field.ref) next.ref = field.ref;
  if (kind === "enum" && field.enum_values)
    next.enum_values = field.enum_values;
  const previous = field.item_kind ? field.item_options : field;
  const options: SchemaValueOptions = {};
  if (list && field.item_kind) {
    if (field.min_items !== undefined) next.min_items = field.min_items;
    if (field.max_items !== undefined) next.max_items = field.max_items;
    if (previous?.title) options.title = previous.title;
    if (previous?.description) options.description = previous.description;
    if (previous?.nullable !== undefined) options.nullable = previous.nullable;
  }
  if (kind === "integer" || kind === "number") {
    if (previous?.minimum !== undefined) options.minimum = previous.minimum;
    if (previous?.maximum !== undefined) options.maximum = previous.maximum;
  }
  if (kind === "string" || kind === "enum") {
    if (previous?.min_length !== undefined)
      options.min_length = previous.min_length;
    if (previous?.max_length !== undefined)
      options.max_length = previous.max_length;
  }
  if (!list) return { ...next, ...options };
  if (Object.keys(options).length) next.item_options = options;
  return next;
}

export function fieldAllowsNull(field: SchemaBuilderField): boolean {
  return (
    field.nullable ??
    (!field.required &&
      ["string", "integer", "number", "boolean"].includes(field.kind))
  );
}

export function schemaFieldConsumesInput(field: SchemaBuilderField): boolean {
  return (
    field.kind === "schema" ||
    (field.kind === "sequence" && field.item_kind === "schema")
  );
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function isSchemaFieldKind(value: unknown): value is SchemaFieldKind {
  return SCHEMA_FIELD_KINDS.some((kind) => kind === value);
}

function isSchemaSequenceItemKind(
  value: unknown,
): value is SchemaSequenceItemKind {
  return SCHEMA_SEQUENCE_ITEM_KINDS.some((kind) => kind === value);
}

/**
 * One row per stored field entry, in stored order. Nothing is dropped: a stored
 * entry that breaks a rule comes back repaired, with the sentence that tells a
 * historian what happened to it.
 */
export interface SchemaBuilderFieldRow {
  /** Always a valid field: what saving this row writes. */
  readonly field: SchemaBuilderField;
  /** One short plain sentence, or null when the stored entry is already valid. */
  readonly problem: string | null;
  /** True when the stored entry is not already what saving this row writes. */
  readonly needsSave: boolean;
}

/**
 * Derives a replacement id from the row's position and the ids the stored value
 * already uses, so reading the same stored value twice yields the same rows.
 */
function deriveFieldId(index: number, taken: Set<string>): string {
  const base = `field-${index + 1}`;
  let candidate = base;
  let attempt = 1;
  while (taken.has(candidate)) {
    attempt += 1;
    candidate = `${base}-${attempt}`;
  }
  taken.add(candidate);
  return candidate;
}

function sameStoredEntry(
  entry: Record<string, unknown> | null,
  field: SchemaBuilderField,
): boolean {
  if (!entry) return false;
  const keys = Object.keys(field) as (keyof SchemaBuilderField)[];
  if (Object.keys(entry).length !== keys.length) return false;
  const stored = entry as Record<string, unknown>;
  const repaired = field as unknown as Record<string, unknown>;
  return keys.every((key) => stored[key] === repaired[key]);
}

/** True when stored `fields` is a non-empty malformed value instead of a list. */
export function isMalformedSchemaBuilderFieldsValue(value: unknown): boolean {
  return value !== undefined && value !== null && !Array.isArray(value);
}

/** True when any stored entry has a missing or unknown type or list item type. */
export function hasMalformedSchemaBuilderFieldType(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((item) => {
    const entry = objectRecord(item);
    if (!entry || !isSchemaFieldKind(entry.kind)) return true;
    if (
      entry.kind === "sequence" &&
      !isSchemaSequenceItemKind(entry.item_kind)
    ) {
      return true;
    }
    return false;
  });
}

/** Reads the persisted `fields` config without dropping or inventing rows. */
export function readSchemaBuilderRows(value: unknown): SchemaBuilderFieldRow[] {
  if (!Array.isArray(value)) return [];

  const storedIds = new Set<string>();
  for (const item of value) {
    const entry = objectRecord(item);
    if (
      entry &&
      typeof entry.id === "string" &&
      entry.id !== "" &&
      entry.id.length <= SCHEMA_BUILDER_FIELD_ID_MAX_LENGTH
    ) {
      storedIds.add(entry.id);
    }
  }

  const rows: SchemaBuilderFieldRow[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  value.forEach((item, index) => {
    const entry = objectRecord(item);

    let kind: SchemaFieldKind = "string";
    let itemKind: SchemaSequenceItemKind | undefined;
    let problem: string | null = null;
    if (!entry || !isSchemaFieldKind(entry.kind)) {
      problem = "Choose a type.";
    } else if (entry.kind === "sequence") {
      kind = "sequence";
      if (isSchemaSequenceItemKind(entry.item_kind)) {
        itemKind = entry.item_kind;
      } else {
        itemKind = "string";
        problem = "Choose what this list holds.";
      }
    } else {
      kind = entry.kind;
      if (entry.item_kind !== undefined && entry.item_kind !== null) {
        problem =
          "This field was saved with an extra setting. Any change here removes it.";
      }
    }

    if (
      entry &&
      Object.keys(entry).some((key) => !ALLOWED_STORED_FIELD_KEYS.has(key))
    ) {
      problem ??=
        "This field was saved with an extra setting. Any change here removes it.";
    }

    const storedName =
      entry && typeof entry.name === "string" ? entry.name : "";
    let name = storedName;
    if (storedName.trim() === "") {
      name = "";
      problem ??= "Give this field a name.";
    } else if (seenNames.has(storedName)) {
      problem ??= "Another field has this name.";
    }
    if (name !== "") seenNames.add(name);

    const storedId = entry && typeof entry.id === "string" ? entry.id : "";
    const idTooLong = storedId.length > SCHEMA_BUILDER_FIELD_ID_MAX_LENGTH;
    const idBroken =
      storedId === "" ||
      idTooLong ||
      storedId !== storedId.trim() ||
      seenIds.has(storedId);
    seenIds.add(storedId);
    let id: string;
    if (idBroken) {
      id = deriveFieldId(index, storedIds);
      if (
        idTooLong ||
        kind === "schema" ||
        (kind === "sequence" && itemKind === "schema")
      ) {
        problem ??=
          "This field's internal id needs repair. Any change here fixes it.";
      }
    } else {
      id = storedId;
    }

    const required =
      entry && typeof entry.required === "boolean" ? entry.required : false;
    const description =
      entry && typeof entry.description === "string" ? entry.description : "";

    const field: SchemaBuilderField =
      itemKind === undefined
        ? { id, name, kind, required, description }
        : { id, name, kind, required, description, item_kind: itemKind };

    if (entry) {
      const options = objectRecord(entry.item_options);
      if (options) field.item_options = options;
      for (const key of ["title", "ref"] as const) {
        if (typeof entry[key] === "string") field[key] = entry[key];
      }
      for (const key of ["nullable", "additional_properties"] as const) {
        if (typeof entry[key] === "boolean") field[key] = entry[key];
      }
      for (const key of BOUNDS) {
        if (typeof entry[key] === "number") field[key] = entry[key];
      }
      if (
        Array.isArray(entry.enum_values) &&
        entry.enum_values.every((item) => typeof item === "string")
      )
        field.enum_values = entry.enum_values;
      if (Array.isArray(entry.fields)) field.fields = entry.fields;
    }
    rows.push({ field, problem, needsSave: !sameStoredEntry(entry, field) });
  });

  return rows;
}

/** The stored `fields` value as valid fields. */
export function readSchemaBuilderFields(value: unknown): SchemaBuilderField[] {
  return readSchemaBuilderRows(value).map(({ field }) => field);
}

export interface SchemaBuilderPlugMatchOptions<Plug> {
  readonly plugId?: (plug: Plug) => string;
  /**
   * True when the stored fields contain a malformed type, so the count of
   * schema-taking fields is uncertain and connected-count compression must not
   * reassign plugs across fields.
   */
  readonly hasMalformedTypes?: boolean;
}

/**
 * The plug that feeds each field taking a connected format, by field id.
 *
 * When a plug carries a field's own id it pairs with that field first. Any
 * remaining plugs (for example in legacy graphs whose plugs were added by hand
 * with foreign ids) pair by position; when every remaining field has an exact
 * match in connected plugs and no field type is malformed, empty leading plugs
 * are skipped the way a run skips them.
 */
export function schemaBuilderPlugsByField<Plug>(
  fields: readonly SchemaBuilderField[],
  plugs: readonly Plug[],
  isConnected: (plug: Plug) => boolean,
  options?: SchemaBuilderPlugMatchOptions<Plug>,
): Map<string, Plug> {
  const taking = fields.filter(schemaFieldConsumesInput);
  const pairs = new Map<string, Plug>();
  const used = new Set<Plug>();

  const plugId = options?.plugId;
  if (plugId) {
    const byId = new Map<string, Plug>();
    for (const plug of plugs) {
      const id = plugId(plug);
      if (!byId.has(id)) byId.set(id, plug);
    }
    for (const field of taking) {
      const exact = byId.get(field.id);
      if (exact !== undefined && !used.has(exact)) {
        pairs.set(field.id, exact);
        used.add(exact);
      }
    }
  }

  const remainingFields = taking.filter((field) => !pairs.has(field.id));
  if (remainingFields.length === 0) return pairs;

  const remainingPlugs = plugs.filter((plug) => !used.has(plug));
  const remainingConnected = remainingPlugs.filter(isConnected);
  const inOrder =
    !options?.hasMalformedTypes &&
    remainingConnected.length === remainingFields.length
      ? remainingConnected
      : remainingPlugs;
  remainingFields.forEach((field, index) => {
    const plug = inOrder[index];
    if (plug !== undefined) pairs.set(field.id, plug);
  });
  return pairs;
}

/** One row edit. `add` takes a caller-owned id from `createUuid()`. */
export type SchemaBuilderEdit =
  | { type: "add"; id: string }
  | { type: "remove"; id: string }
  | { type: "move"; id: string; direction: -1 | 1 }
  | { type: "rename"; id: string; name: string }
  | { type: "type"; id: string; choice: SchemaBuilderTypeChoice }
  | { type: "required"; id: string; required: boolean }
  | { type: "describe"; id: string; description: string };

/**
 * Applies one edit to the stored `fields` value and returns the next fields,
 * all valid. The other rows' repairs are written too, because the backend
 * refuses the whole list otherwise; a blank or repeated name is the only thing
 * that may stay wrong. An edit with an unknown id returns the repaired list
 * unchanged.
 */
export function editSchemaBuilderFields(
  stored: unknown,
  edit: SchemaBuilderEdit,
): SchemaBuilderField[] {
  const fields = readSchemaBuilderFields(stored);

  switch (edit.type) {
    case "add": {
      if (fields.some((field) => field.id === edit.id)) return fields;
      return [
        ...fields,
        {
          id: edit.id,
          name: "",
          kind: "string",
          required: false,
          description: "",
        },
      ];
    }
    case "remove": {
      if (!fields.some((field) => field.id === edit.id)) return fields;
      return fields.filter((field) => field.id !== edit.id);
    }
    case "move": {
      const from = fields.findIndex((field) => field.id === edit.id);
      if (from === -1) return fields;
      const to = from + edit.direction;
      if (to < 0 || to >= fields.length) return fields;
      const next = [...fields];
      const moved = next.splice(from, 1)[0];
      if (!moved) return fields;
      next.splice(to, 0, moved);
      return next;
    }
    case "rename":
    case "type":
    case "required":
    case "describe": {
      if (!fields.some((field) => field.id === edit.id)) return fields;
      return fields.map((field) => {
        if (field.id !== edit.id) return field;
        switch (edit.type) {
          case "rename":
            return { ...field, name: edit.name };
          case "type":
            return withSchemaBuilderTypeChoice(field, edit.choice);
          case "required":
            return {
              ...field,
              required: edit.required,
              nullable: fieldAllowsNull(field),
            };
          case "describe":
            return { ...field, description: edit.description };
        }
      });
    }
  }
}
