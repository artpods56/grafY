import { SCHEMA_TYPE_LABELS } from "../artifacts/editors/schema-editor-reducer";

export const SCHEMA_BUILDER_OPERATOR_ID = "schema.builder";
export const SCHEMA_BUILDER_INPUT_PORT = "schemas";

export const SCHEMA_FIELD_KINDS = [
  "string",
  "integer",
  "number",
  "boolean",
  "sequence",
  "schema",
] as const;

export const SCHEMA_SEQUENCE_ITEM_KINDS = [
  "string",
  "integer",
  "number",
  "boolean",
  "schema",
] as const;

export type SchemaFieldKind = (typeof SCHEMA_FIELD_KINDS)[number];
export type SchemaSequenceItemKind =
  (typeof SCHEMA_SEQUENCE_ITEM_KINDS)[number];

export interface SchemaBuilderField {
  id: string;
  name: string;
  kind: SchemaFieldKind;
  required: boolean;
  description: string;
  item_kind?: SchemaSequenceItemKind;
}

/**
 * The one type choice a field row offers: the plain types, then a connected
 * format, then the lists in the same order. A field whose choice takes a
 * connected format owns one input plug on the `schemas` port.
 */
export type SchemaBuilderTypeChoice =
  | "string"
  | "integer"
  | "number"
  | "boolean"
  | "schema"
  | "list:string"
  | "list:integer"
  | "list:number"
  | "list:boolean"
  | "list:schema";

/** Labels for {@link SchemaBuilderTypeChoice}, in the order a menu lists them. */
export const SCHEMA_BUILDER_TYPE_LABELS: Readonly<
  Record<SchemaBuilderTypeChoice, string>
> = {
  string: SCHEMA_TYPE_LABELS.string,
  integer: SCHEMA_TYPE_LABELS.integer,
  number: SCHEMA_TYPE_LABELS.number,
  boolean: SCHEMA_TYPE_LABELS.boolean,
  schema: "Connected format",
  "list:string": SCHEMA_TYPE_LABELS["list:string"],
  "list:integer": SCHEMA_TYPE_LABELS["list:integer"],
  "list:number": SCHEMA_TYPE_LABELS["list:number"],
  "list:boolean": SCHEMA_TYPE_LABELS["list:boolean"],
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
  const base = {
    id: field.id,
    name: field.name,
    required: field.required,
    description: field.description,
  };
  if (choice === "schema") return { ...base, kind: "schema" };
  if (choice.startsWith("list:")) {
    return {
      ...base,
      kind: "sequence",
      item_kind: choice.slice("list:".length) as SchemaSequenceItemKind,
    };
  }
  return { ...base, kind: choice as SchemaFieldKind };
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

/** Reads the persisted `fields` config without dropping or inventing rows. */
export function readSchemaBuilderRows(value: unknown): SchemaBuilderFieldRow[] {
  if (!Array.isArray(value)) return [];

  const storedIds = new Set<string>();
  for (const item of value) {
    const entry = objectRecord(item);
    if (entry && typeof entry.id === "string" && entry.id !== "") {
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
    const idBroken =
      storedId === "" || storedId !== storedId.trim() || seenIds.has(storedId);
    seenIds.add(storedId);
    let id: string;
    if (idBroken) {
      id = deriveFieldId(index, storedIds);
      if (kind === "schema" || (kind === "sequence" && itemKind === "schema")) {
        problem ??=
          "This field's connection was lost. Connect its format again.";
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

    rows.push({ field, problem, needsSave: !sameStoredEntry(entry, field) });
  });

  return rows;
}

/** The stored `fields` value as valid fields. */
export function readSchemaBuilderFields(value: unknown): SchemaBuilderField[] {
  return readSchemaBuilderRows(value).map(({ field }) => field);
}

/**
 * The plug that feeds each field taking a connected format, by field id.
 *
 * The step pairs them by position and never sees an empty plug. So a graph that
 * runs today is read the way it runs: its connected plugs in order, one for
 * each field. Plug ids say nothing here, because plugs added by hand or by an
 * agent carry ids of their own.
 */
export function schemaBuilderPlugsByField<Plug>(
  fields: readonly SchemaBuilderField[],
  plugs: readonly Plug[],
  isConnected: (plug: Plug) => boolean,
): Map<string, Plug> {
  const taking = fields.filter(schemaFieldConsumesInput);
  const connected = plugs.filter(isConnected);
  const inOrder = connected.length === taking.length ? connected : plugs;
  const pairs = new Map<string, Plug>();
  taking.forEach((field, index) => {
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
            return { ...field, required: edit.required };
          case "describe":
            return { ...field, description: edit.description };
        }
      });
    }
  }
}
