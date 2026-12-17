export const SCHEMA_MAX_DEPTH = 3;
export const SCHEMA_SCALAR_TYPES = [
  "string",
  "integer",
  "number",
  "boolean",
] as const;

export type SchemaScalarType = (typeof SCHEMA_SCALAR_TYPES)[number];
export type SchemaFieldTypeChoice =
  | SchemaScalarType
  | "choice"
  | "object"
  | `list:${SchemaScalarType}`
  | "list:choice"
  | "list:object";

/** Every type a field can have, in the order the type menu lists them. */
export const SCHEMA_TYPE_LABELS: Readonly<
  Record<SchemaFieldTypeChoice, string>
> = {
  string: "Text",
  integer: "Whole number",
  number: "Number",
  boolean: "Yes or no",
  choice: "Choice",
  object: "Record",
  "list:string": "List of text",
  "list:integer": "List of whole numbers",
  "list:number": "List of numbers",
  "list:boolean": "List of yes or no",
  "list:choice": "List of choices",
  "list:object": "List of records",
};

export type SchemaFieldDraft = {
  id: string;
  name: string;
  type: SchemaFieldTypeChoice;
  required: boolean;
  nullable: boolean;
  description: string;
  descriptionOpen: boolean;
  childrenOpen: boolean;
  children: readonly SchemaFieldDraft[];
  choices: readonly string[];
  additionalProperties: boolean | null;
  annotations: Partial<Record<"title" | "$comment" | "deprecated", unknown>>;
};

export type SchemaDraft = {
  title: string;
  description: string;
  additionalProperties: boolean | null;
  dialect: string | null;
  fields: readonly SchemaFieldDraft[];
};

export type SchemaReason = { path: string; keyword: string };
export type SchemaObject = Record<string, unknown>;
export type SchemaClassification =
  | { kind: "structured"; draft: SchemaDraft }
  | { kind: "advanced"; schema: SchemaObject; reasons: readonly SchemaReason[] }
  | { kind: "invalid"; error: string };

export function isSchemaRecord(value: unknown): value is SchemaObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseObjectSchema(
  text: string,
): { schema: SchemaObject } | { error: string } {
  try {
    const value: unknown = JSON.parse(text);
    return isSchemaRecord(value) && value.type === "object"
      ? { schema: value }
      : { error: 'Use a JSON object with type "object".' };
  } catch {
    return { error: "Enter valid JSON." };
  }
}

/** The schema text inside a stored `json.schema@1` payload. */
export function storedSchemaText(payloadText: string): string | null {
  try {
    const payload: unknown = JSON.parse(payloadText);
    return isSchemaRecord(payload) && typeof payload.value === "string"
      ? payload.value
      : null;
  } catch {
    return null;
  }
}

export function schemaPath(path: string, key: string): string {
  return `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

export function isSchemaScalar(value: unknown): value is SchemaScalarType {
  return SCHEMA_SCALAR_TYPES.some((type) => type === value);
}

// A choice is a non-empty list of unique, already-trimmed, non-empty strings
// without line breaks. Anything else stays in JSON mode.
export function isChoiceEnum(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") return false;
    if (!item.length || item !== item.trim()) return false;
    if (item.includes("\n") || item.includes("\r")) return false;
    if (seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

// One value per line, so a column pasted from a spreadsheet works. Commas are
// not separators.
export function choicesFromText(text: string): string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const value = line.trim();
    if (!value.length || seen.has(value)) continue;
    seen.add(value);
    values.push(value);
  }
  return values;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function additionalProperties(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function schemaTypeParts(type: unknown): {
  base: unknown;
  nullable: boolean;
} {
  if (Array.isArray(type) && type.length === 2) {
    if (type[1] === "null") return { base: type[0], nullable: true };
    if (type[0] === "null") return { base: type[1], nullable: true };
  }
  return { base: type, nullable: false };
}

const objectKeys = ["type", "properties", "required", "additionalProperties"];
const annotationKeys = ["title", "$comment", "deprecated"] as const;

export function classifySchemaText(
  text: string,
  idFor: (path: string) => string = (path) => path,
): SchemaClassification {
  const parsed = parseObjectSchema(text);
  if ("error" in parsed) return { kind: "invalid", error: parsed.error };
  const schema = parsed.schema;
  const reasons: SchemaReason[] = [];
  const flag = (path: string, keyword: string) =>
    reasons.push({ path: path || "/", keyword });
  const checkKeys = (
    value: SchemaObject,
    path: string,
    keys: readonly string[],
  ) => {
    for (const key of Object.keys(value)) {
      if (!keys.includes(key)) flag(path, key);
    }
  };

  function readObject(
    value: SchemaObject,
    path: string,
    depth: number,
  ): SchemaFieldDraft[] {
    if (depth > SCHEMA_MAX_DEPTH) flag(path, "depth");
    if (
      value.additionalProperties !== undefined &&
      typeof value.additionalProperties !== "boolean"
    ) {
      flag(path, "additionalProperties");
    }
    const properties = value.properties === undefined ? {} : value.properties;
    if (!isSchemaRecord(properties)) {
      flag(path, "properties");
      return [];
    }
    const required = value.required === undefined ? [] : value.required;
    if (
      !Array.isArray(required) ||
      required.some(
        (name) => typeof name !== "string" || !Object.hasOwn(properties, name),
      ) ||
      new Set(required).size !== required.length
    ) {
      flag(path, "required");
    }
    return Object.entries(properties).flatMap(([name, definition]) => {
      const fieldPath = schemaPath(`${path}/properties`, name);
      if (!isSchemaRecord(definition)) {
        flag(fieldPath, "type");
        return [];
      }
      const { base, nullable } = schemaTypeParts(definition.type);
      if (nullable && !isSchemaScalar(base)) flag(fieldPath, "type");
      const common = ["type", "description", ...annotationKeys];
      // An enum reads as a choice only on a plain string field. Every other
      // enum is reported at its own path and the schema stays in JSON mode.
      const choiceEnum =
        !nullable && base === "string" && isChoiceEnum(definition.enum)
          ? definition.enum
          : null;
      checkKeys(
        definition,
        fieldPath,
        base === "object"
          ? [...common, ...objectKeys]
          : base === "array"
            ? [...common, "items"]
            : choiceEnum
              ? [...common, "enum"]
              : common,
      );
      if (
        definition.description !== undefined &&
        typeof definition.description !== "string"
      )
        flag(fieldPath, "description");
      let type: SchemaFieldTypeChoice;
      let children: SchemaFieldDraft[] = [];
      let choices: readonly string[] = [];
      let extras: boolean | null = null;
      if (choiceEnum) {
        type = "choice";
        choices = [...choiceEnum];
      } else if (isSchemaScalar(base)) {
        type = base;
      } else if (base === "object") {
        type = "object";
        children = readObject(definition, fieldPath, depth + 1);
        extras = additionalProperties(definition.additionalProperties);
      } else if (base === "array" && isSchemaRecord(definition.items)) {
        const items = definition.items;
        const itemPath = `${fieldPath}/items`;
        const { base: itemBase, nullable: itemNullable } = schemaTypeParts(
          items.type,
        );
        const itemChoice =
          !itemNullable && itemBase === "string" && isChoiceEnum(items.enum)
            ? items.enum
            : null;
        checkKeys(
          items,
          itemPath,
          items.type === "object"
            ? objectKeys
            : itemChoice
              ? ["type", "enum"]
              : ["type"],
        );
        if (items.type === "object") {
          type = "list:object";
          children = readObject(items, itemPath, depth + 1);
          extras = additionalProperties(items.additionalProperties);
        } else if (itemChoice) {
          type = "list:choice";
          choices = [...itemChoice];
        } else if (isSchemaScalar(items.type)) {
          type = `list:${items.type}`;
        } else {
          flag(itemPath, "type");
          return [];
        }
      } else {
        flag(fieldPath, base === "array" ? "items" : "type");
        return [];
      }

      const annotations: SchemaFieldDraft["annotations"] = {};
      for (const key of annotationKeys) {
        if (Object.hasOwn(definition, key)) annotations[key] = definition[key];
      }
      return [
        {
          id: idFor(fieldPath),
          name,
          type,
          required: Array.isArray(required) && required.includes(name),
          nullable,
          description: stringValue(definition.description),
          descriptionOpen: false,
          childrenOpen: true,
          children,
          choices,
          additionalProperties: extras,
          annotations,
        },
      ];
    });
  }

  checkKeys(schema, "", [...objectKeys, "title", "description", "$schema"]);
  for (const key of ["title", "description", "$schema"]) {
    if (schema[key] !== undefined && typeof schema[key] !== "string")
      flag("", key);
  }
  const fields = readObject(schema, "", 0);
  if (reasons.length) return { kind: "advanced", schema, reasons };
  return {
    kind: "structured",
    draft: {
      title: stringValue(schema.title),
      description: stringValue(schema.description),
      additionalProperties: additionalProperties(schema.additionalProperties),
      dialect: typeof schema.$schema === "string" ? schema.$schema : null,
      fields,
    },
  };
}

function objectContents(
  fields: readonly SchemaFieldDraft[],
  extras: boolean | null,
): SchemaObject {
  const required = fields
    .filter((field) => field.required)
    .map((field) => field.name);
  return {
    properties: Object.fromEntries(
      fields.map((field) => [field.name, fieldSchema(field)]),
    ),
    ...(required.length ? { required } : {}),
    ...(extras === null ? {} : { additionalProperties: extras }),
  };
}

function fieldSchema(field: SchemaFieldDraft): SchemaObject {
  const list = field.type.startsWith("list:");
  const choice = field.type === "choice" || field.type === "list:choice";
  const base = list ? "array" : choice ? "string" : field.type;
  const schema: SchemaObject = {
    type: field.nullable && isSchemaScalar(field.type) ? [base, "null"] : base,
    ...(field.description ? { description: field.description } : {}),
    ...field.annotations,
  };
  if (field.type === "object") {
    Object.assign(
      schema,
      objectContents(field.children, field.additionalProperties),
    );
  } else if (field.type === "list:object") {
    schema.items = {
      type: "object",
      ...objectContents(field.children, field.additionalProperties),
    };
  } else if (field.type === "list:choice") {
    schema.items = { type: "string", enum: [...field.choices] };
  } else if (list) {
    schema.items = { type: field.type.slice("list:".length) };
  } else if (field.type === "choice") {
    schema.enum = [...field.choices];
  }
  return schema;
}

export function serializeSchemaDraft(draft: SchemaDraft): string {
  return JSON.stringify({
    ...(draft.dialect === null ? {} : { $schema: draft.dialect }),
    ...(draft.title ? { title: draft.title } : {}),
    ...(draft.description ? { description: draft.description } : {}),
    type: "object",
    ...objectContents(draft.fields, draft.additionalProperties),
  });
}

export function validateSchemaDraft(
  draft: SchemaDraft,
): ReadonlyMap<string, string> {
  const errors = new Map<string, string>();

  function visit(fields: readonly SchemaFieldDraft[]) {
    const counts = new Map<string, number>();
    for (const { name } of fields)
      counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const { id, name, type, choices, children } of fields) {
      if (!name.trim()) errors.set(id, "Name needed");
      else if (name.trim() !== name)
        errors.set(id, "Remove spaces at the ends");
      else if ((counts.get(name) ?? 0) > 1) errors.set(id, "Name used twice");
      else if (
        (type === "choice" || type === "list:choice") &&
        choices.length === 0
      )
        errors.set(id, "Add at least one choice");
      visit(children);
    }
  }

  visit(draft.fields);
  return errors;
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => jsonEqual(item, right[index]))
    );
  }
  if (!isSchemaRecord(left) || !isSchemaRecord(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]),
    )
  );
}

// The order of properties is the row order in Fields mode. Other object
// key ordering and whitespace are irrelevant to the comparison.
function sameSchema(left: SchemaObject, right: SchemaObject | null): boolean {
  if (!right || !jsonEqual(left, right)) return false;
  function samePropertyOrder(a: SchemaObject, b: SchemaObject): boolean {
    if (isSchemaRecord(a.properties) && isSchemaRecord(b.properties)) {
      if (!jsonEqual(Object.keys(a.properties), Object.keys(b.properties)))
        return false;
      for (const [name, field] of Object.entries(a.properties)) {
        const other = b.properties[name];
        if (
          isSchemaRecord(field) &&
          isSchemaRecord(other) &&
          !samePropertyOrder(field, other)
        )
          return false;
      }
    }
    return (
      !isSchemaRecord(a.items) ||
      !isSchemaRecord(b.items) ||
      samePropertyOrder(a.items, b.items)
    );
  }
  return samePropertyOrder(left, right);
}

type ChildDraft = Pick<SchemaFieldDraft, "children" | "additionalProperties">;
type EditorBase = {
  baseline: SchemaObject | null;
  baselineText: string;
  baselineFields: string | null;
  invalidFieldEdits: boolean;
  settingsOpen: boolean;
  childStash: ReadonlyMap<string, ChildDraft>;
  json: string;
};

export type SchemaEditorState = EditorBase &
  (
    | { mode: "fields"; draft: SchemaDraft }
    | { mode: "json"; classification: SchemaClassification }
  );

export type SchemaEditorAction =
  | { type: "set-mode"; mode: SchemaEditorState["mode"] }
  | { type: "json-change"; text: string }
  | { type: "field-add"; parentId?: string; id: string }
  | { type: "field-remove"; id: string }
  | { type: "field-move"; id: string; direction: -1 | 1 }
  | { type: "field-rename"; id: string; name: string }
  | { type: "field-type"; id: string; choice: SchemaFieldTypeChoice }
  | { type: "field-required"; id: string; required: boolean }
  | { type: "field-choices"; id: string; choices: readonly string[] }
  | { type: "field-description"; id: string; description: string }
  | {
      type: "field-disclosure";
      id: string;
      part: "description" | "children";
      open: boolean;
    }
  | {
      type: "root-settings";
      update: Partial<
        Pick<SchemaDraft, "title" | "description" | "additionalProperties">
      >;
    }
  | { type: "toggle-settings" }
  | { type: "saved" };

export type SchemaEditorEffect =
  { type: "draft"; value: string } | { type: "draft-invalid" };

export function initialSchemaEditorState(
  text: string,
  settingsOpen = false,
): SchemaEditorState {
  const classification = classifySchemaText(text);
  const parsed = parseObjectSchema(text);
  const base: EditorBase = {
    baseline: "schema" in parsed ? parsed.schema : null,
    baselineText: text,
    baselineFields:
      classification.kind === "structured"
        ? serializeSchemaDraft(classification.draft)
        : null,
    invalidFieldEdits: false,
    settingsOpen,
    childStash: new Map(),
    json: text,
  };
  return classification.kind === "structured"
    ? { ...base, mode: "fields", draft: classification.draft }
    : {
        ...base,
        mode: "json",
        classification,
        json: text,
      };
}

function hasUnsafeIntegerLiteral(text: string): boolean {
  const matches = text.match(/-?\d{16,}/g);
  if (!matches) return false;
  return matches.some((token) => !Number.isSafeInteger(Number(token)));
}

export function schemaEditorValue(state: SchemaEditorState): string | null {
  if (state.mode === "fields") {
    return validateSchemaDraft(state.draft).size ? null : state.json;
  }
  return state.classification.kind === "invalid" ? null : state.json;
}

export function isSchemaEditorDirty(state: SchemaEditorState): boolean {
  if (state.invalidFieldEdits) return true;
  if (state.json === state.baselineText) return false;
  const parsed = parseObjectSchema(state.json);
  if ("error" in parsed) return true;
  if (
    hasUnsafeIntegerLiteral(state.json) ||
    hasUnsafeIntegerLiteral(state.baselineText)
  ) {
    return true;
  }
  return !sameSchema(parsed.schema, state.baseline);
}

export function hasSchemaChildren(type: SchemaFieldTypeChoice): boolean {
  return type === "object" || type === "list:object";
}

function updateSiblings(
  fields: readonly SchemaFieldDraft[],
  id: string,
  update: (
    siblings: SchemaFieldDraft[],
    index: number,
    field: SchemaFieldDraft,
  ) => void,
): readonly SchemaFieldDraft[] {
  const index = fields.findIndex((field) => field.id === id);
  const field = fields[index];
  if (field) {
    const next = [...fields];
    update(next, index, field);
    return next;
  }
  return fields.map((item) => ({
    ...item,
    children: updateSiblings(item.children, id, update),
  }));
}

function findField(
  fields: readonly SchemaFieldDraft[],
  id: string,
): SchemaFieldDraft | null {
  for (const field of fields) {
    if (field.id === id) return field;
    const nested = findField(field.children, id);
    if (nested) return nested;
  }
  return null;
}

export function reduceSchemaEditor(
  state: SchemaEditorState,
  action: SchemaEditorAction,
  exec: (effect: SchemaEditorEffect) => void = () => {},
): SchemaEditorState {
  if (action.type === "toggle-settings")
    return { ...state, settingsOpen: !state.settingsOpen };
  if (action.type === "saved") {
    // What is on the screen is what is stored now. Its open parts stay open.
    const { baseline, baselineText, baselineFields } = initialSchemaEditorState(
      state.json,
    );
    return { ...state, baseline, baselineText, baselineFields };
  }
  if (action.type === "field-disclosure") {
    // Opening or closing a part is not an edit: no effect is emitted and no
    // JSON, baseline, stash or invalid flag is touched.
    if (state.mode !== "fields") return state;
    const flag =
      action.part === "description" ? "descriptionOpen" : "childrenOpen";
    const current = findField(state.draft.fields, action.id);
    if (!current || current[flag] === action.open) return state;
    return {
      ...state,
      draft: {
        ...state.draft,
        fields: updateSiblings(
          state.draft.fields,
          action.id,
          (siblings, index, field) => {
            siblings[index] =
              action.part === "description"
                ? { ...field, descriptionOpen: action.open }
                : { ...field, childrenOpen: action.open };
          },
        ),
      },
    };
  }
  if (action.type === "set-mode") {
    if (action.mode === state.mode) return state;
    if (state.mode === "fields") {
      if (validateSchemaDraft(state.draft).size) return state;
      const parsed = parseObjectSchema(state.json);
      if ("error" in parsed) return state;
      return {
        ...state,
        mode: "json",
        json: JSON.stringify(parsed.schema, null, 2),
        classification: { kind: "structured", draft: state.draft },
      };
    }
    if (state.classification.kind !== "structured") return state;
    return { ...state, mode: "fields", draft: state.classification.draft };
  }

  let next: SchemaEditorState;
  if (action.type === "json-change") {
    if (state.mode !== "json") return state;
    const parsed = parseObjectSchema(action.text);
    const current = parseObjectSchema(state.json);
    const same =
      "schema" in parsed &&
      "schema" in current &&
      sameSchema(parsed.schema, current.schema);
    next = {
      ...state,
      json: action.text,
      classification: same
        ? state.classification
        : classifySchemaText(action.text),
      childStash: same ? state.childStash : new Map(),
      invalidFieldEdits: false,
    };
  } else {
    if (state.mode !== "fields") return state;
    const childStash = new Map(state.childStash);
    const draft = editDraft(state.draft, action, childStash);
    const valid = validateSchemaDraft(draft).size === 0;
    const before = serializeSchemaDraft(state.draft);
    const after = serializeSchemaDraft(draft);
    const draftUnchanged = before === after && valid;
    const returnedToBaseline = valid && after === state.baselineFields;
    next = {
      ...state,
      draft,
      childStash,
      json: returnedToBaseline
        ? state.baselineText
        : draftUnchanged
          ? state.json
          : after,
      invalidFieldEdits: !valid,
    };
    if (!valid) {
      exec({ type: "draft-invalid" });
      return next;
    }
  }
  const value = schemaEditorValue(next);
  exec(value === null ? { type: "draft-invalid" } : { type: "draft", value });
  return next;
}

type FieldAction = Exclude<
  SchemaEditorAction,
  {
    type:
      | "toggle-settings"
      | "saved"
      | "set-mode"
      | "json-change"
      | "field-disclosure";
  }
>;

function editDraft(
  draft: SchemaDraft,
  action: FieldAction,
  childStash: Map<string, ChildDraft>,
): SchemaDraft {
  if (action.type === "root-settings") return { ...draft, ...action.update };
  if (action.type === "field-add") {
    const field: SchemaFieldDraft = {
      id: action.id,
      name: "",
      type: "string",
      required: false,
      nullable: false,
      description: "",
      descriptionOpen: false,
      childrenOpen: true,
      children: [],
      choices: [],
      additionalProperties: null,
      annotations: {},
    };
    return {
      ...draft,
      fields: action.parentId
        ? updateSiblings(
            draft.fields,
            action.parentId,
            (siblings, index, parent) => {
              if (hasSchemaChildren(parent.type)) {
                siblings[index] = {
                  ...parent,
                  childrenOpen: true,
                  children: [...parent.children, field],
                };
              }
            },
          )
        : [...draft.fields, field],
    };
  }
  return {
    ...draft,
    fields: updateSiblings(
      draft.fields,
      action.id,
      (siblings, index, field) => {
        switch (action.type) {
          case "field-remove":
            siblings.splice(index, 1);
            return;
          case "field-move": {
            const to = index + action.direction;
            const other = siblings[to];
            if (other) {
              siblings[index] = other;
              siblings[to] = field;
            }
            return;
          }
          case "field-rename":
            siblings[index] = { ...field, name: action.name };
            return;
          case "field-required":
            siblings[index] = { ...field, required: action.required };
            return;
          case "field-choices":
            siblings[index] = { ...field, choices: action.choices };
            return;
          case "field-description":
            siblings[index] = { ...field, description: action.description };
            return;
          case "field-type": {
            const currentHasChildren = hasSchemaChildren(field.type);
            const nextHasChildren = hasSchemaChildren(action.choice);
            if (currentHasChildren && !nextHasChildren) {
              childStash.set(field.id, {
                children: field.children,
                additionalProperties: field.additionalProperties,
              });
            }
            const children = currentHasChildren
              ? field
              : (childStash.get(field.id) ?? {
                  children: [],
                  additionalProperties: draft.additionalProperties,
                });
            siblings[index] = {
              ...field,
              type: action.choice,
              nullable: field.nullable,
              childrenOpen: nextHasChildren ? true : field.childrenOpen,
              children: nextHasChildren ? children.children : [],
              additionalProperties: nextHasChildren
                ? children.additionalProperties
                : null,
            };
            return;
          }
        }
      },
    ),
  };
}

export type SchemaSummaryRow =
  | {
      kind: "title" | "description" | "extra";
      text: string;
      depth: number;
      path: string;
    }
  | {
      kind: "field";
      name: string;
      type: string;
      required: boolean;
      note?: string;
      choices?: readonly string[];
      depth: number;
      path: string;
    };

export function schemaSummaryRows(text: string): readonly SchemaSummaryRow[] {
  const parsed = parseObjectSchema(text);
  if ("error" in parsed) return [];
  const rows: SchemaSummaryRow[] = [];

  function visit(value: SchemaObject, depth: number, path: string) {
    const properties = isSchemaRecord(value.properties) ? value.properties : {};
    const required = value.required;
    for (const [name, field] of Object.entries(properties)) {
      const fieldPath = schemaPath(path, name);
      rows.push({
        kind: "field",
        name,
        type: isSchemaRecord(field) ? describeType(field) : "any",
        required: Array.isArray(required) && required.includes(name),
        note: isSchemaRecord(field)
          ? stringValue(field.description) || undefined
          : undefined,
        choices: isSchemaRecord(field) ? choicesOf(field) : undefined,
        depth,
        path: fieldPath,
      });
      if (depth >= SCHEMA_MAX_DEPTH || !isSchemaRecord(field)) continue;
      const nested =
        schemaTypeParts(field.type).base === "array" ? field.items : field;
      if (
        isSchemaRecord(nested) &&
        schemaTypeParts(nested.type).base === "object"
      ) {
        visit(nested, depth + 1, fieldPath);
      }
    }
    if (value.additionalProperties === true)
      rows.push({ kind: "extra", text: "Extra fields allowed", depth, path });
  }

  for (const kind of ["title", "description"] as const) {
    const value = parsed.schema[kind];
    if (typeof value === "string" && value)
      rows.push({ kind, text: value, depth: 0, path: "" });
  }
  visit(parsed.schema, 0, "");
  return rows;
}

/** The choices of a Choice field, or of the items of a List of choices. */
function choicesOf(field: SchemaObject): readonly string[] | undefined {
  if (isChoiceEnum(field.enum)) return field.enum;
  return isSchemaRecord(field.items) && isChoiceEnum(field.items.enum)
    ? field.items.enum
    : undefined;
}

function plainTypeName(type: SchemaFieldTypeChoice): string {
  return SCHEMA_TYPE_LABELS[type].toLowerCase();
}

function describeList(items: SchemaObject): string {
  const described = describeType(items);
  const { base, nullable } = schemaTypeParts(items.type);
  const plain = isSchemaScalar(base) || base === "object" ? base : null;
  return plain && !nullable && described === plainTypeName(plain)
    ? plainTypeName(`list:${plain}`)
    : `list of ${described}`;
}

function describeType(schema: SchemaObject): string {
  const { base, nullable } = schemaTypeParts(schema.type);
  let label = "any";
  if (isSchemaScalar(base) || base === "object") label = plainTypeName(base);
  else if (typeof base === "string") label = base;
  if (typeof schema.$ref === "string") {
    label = schema.$ref.split("/").pop() || schema.$ref;
  } else if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
    const options = Array.isArray(schema.oneOf) ? schema.oneOf : schema.anyOf;
    if (Array.isArray(options)) label = `one of ${options.length}`;
  } else if (Array.isArray(schema.enum)) {
    label =
      schema.enum.length === 1 ? "1 choice" : `${schema.enum.length} choices`;
  } else if (Object.hasOwn(schema, "const")) {
    label = `const ${JSON.stringify(schema.const)}`;
  } else if (typeof schema.format === "string") {
    label = schema.format;
  } else if (base === "array") {
    label = isSchemaRecord(schema.items) ? describeList(schema.items) : "list";
  }
  return nullable ? `${label} or empty` : label;
}
