import {
  readSchemaBuilderFields,
  schemaFieldConsumesInput,
  withSchemaBuilderTypeChoice,
  type SchemaBuilderConfig,
  type SchemaBuilderField,
  type SchemaValueOptions,
  type SchemaBuilderTypeChoice,
} from "../authoring/schema-builder";
import type { SchemaBuilderConversion } from "../authoring/schema-builder-conversion";

export type BuilderEditorProps = {
  config: Readonly<Record<string, unknown>>;
  onApply: (config: SchemaBuilderConfig) => void;
};

export type InitialChoice = { id: string; choice: SchemaBuilderTypeChoice };

export function readBuilderConfig(
  config: BuilderEditorProps["config"],
): SchemaBuilderConfig {
  return {
    title: typeof config.title === "string" ? config.title : "",
    description:
      typeof config.description === "string" ? config.description : "",
    additional_properties: config.additional_properties === true,
    declare_dialect: config.declare_dialect === true,
    fields: readSchemaBuilderFields(config.fields),
    definitions: readSchemaBuilderFields(config.definitions),
  };
}

// References point to stable IDs while editing so even a temporary duplicate
// name during a rename cannot redirect another field.
function mapReferences(
  config: SchemaBuilderConfig,
  direction: "toId" | "toName",
): SchemaBuilderConfig {
  const targets = new Map(
    config.definitions.map(({ id, name }) =>
      direction === "toId" ? [name, id] : [id, name],
    ),
  );
  function visit(field: SchemaBuilderField): SchemaBuilderField {
    if (field.fields)
      return {
        ...field,
        fields: readSchemaBuilderFields(field.fields).map(visit),
      };
    if (field.ref !== undefined)
      return { ...field, ref: targets.get(field.ref) ?? "" };
    return field;
  }
  return {
    ...config,
    fields: config.fields.map(visit),
    definitions: config.definitions.map(visit),
  };
}

type Section = "fields" | "definitions";
type Draft = { draft: SchemaBuilderConfig };
export type EditorState = Draft &
  (
    | { section: Section }
    | { section: "import"; text: string; error?: string; reading: boolean }
  );
export type EditorAction =
  | { type: "section"; section: Section | "import" }
  | { type: "edit"; patch: Partial<SchemaBuilderConfig> }
  | { type: "read" }
  | { type: "text"; text: string; error?: string }
  | { type: "review"; plan: SchemaBuilderConversion };

export function startEditor(
  config: SchemaBuilderConfig,
  initial?: InitialChoice,
): EditorState {
  const draft = mapReferences(config, "toId");
  if (initial)
    draft.fields = draft.fields.map((field) =>
      field.id === initial.id
        ? withSchemaBuilderTypeChoice(field, initial.choice)
        : field,
    );
  return { section: "fields", draft };
}

export function reduceEditor(
  state: EditorState,
  action: EditorAction,
): EditorState {
  switch (action.type) {
    case "section":
      if (state.section === "import" && state.reading) return state;
      return action.section === "import"
        ? { section: "import", draft: state.draft, text: "", reading: false }
        : { section: action.section, draft: state.draft };
    case "edit":
      return { ...state, draft: { ...state.draft, ...action.patch } };
    case "read":
      return state.section === "import"
        ? { ...state, reading: true, error: undefined }
        : state;
    case "text":
      return state.section === "import"
        ? { ...state, reading: false, text: action.text, error: action.error }
        : state;
    case "review": {
      if (state.section !== "import" || state.reading) return state;
      const problem = action.plan.blockers[0];
      if (problem)
        return { ...state, error: `${problem.path} — ${problem.keyword}` };
      return startEditor(action.plan.config);
    }
  }
}

export function boundsFor(kind: SchemaBuilderField["kind"]) {
  switch (kind) {
    case "sequence":
      return ["min_items", "max_items", "Items"] as const;
    case "string":
    case "enum":
      return ["min_length", "max_length", "Length"] as const;
    case "integer":
    case "number":
      return ["minimum", "maximum", "Value"] as const;
  }
}

function boundsProblem(
  kind: SchemaBuilderField["kind"],
  options: SchemaValueOptions,
  label: string,
) {
  const bounds = boundsFor(kind);
  if (bounds) {
    const [min, max] = bounds;
    const low = options[min],
      high = options[max];
    for (const value of [low, high]) {
      if (value === undefined) continue;
      if (
        !Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value))
      )
        return label + " needs a valid number.";
      if (min !== "minimum" && (!Number.isInteger(value) || value < 0))
        return label + " needs a non-negative whole number.";
    }
    if (low !== undefined && high !== undefined && low > high)
      return label + " has a minimum above its maximum.";
  }
}

export function prepareBuilderSave(draft: SchemaBuilderConfig) {
  const config = mapReferences(draft, "toName");
  function check(
    fields: SchemaBuilderField[],
    path: string,
  ): string | undefined {
    const seen = new Set<string>();
    for (const [index, field] of fields.entries()) {
      if (!field.name.trim()) return `${path} · Give row ${index + 1} a name.`;
      const label = path + " · " + field.name;
      if (seen.has(field.name)) return label + " has a duplicate name.";
      seen.add(field.name);
      const kind = field.item_kind ?? field.kind;
      if (kind === "ref" && !field.ref) return label + " needs a definition.";
      if (kind === "enum") {
        const choices = field.enum_values;
        if (!choices?.length || new Set(choices).size !== choices.length)
          return label + " needs a list of unique choices.";
      }
      const issue = boundsProblem(field.kind, field, label);
      if (issue) return issue;
      if (field.item_kind && field.item_options) {
        const itemIssue = boundsProblem(
          field.item_kind,
          field.item_options,
          label + " items",
        );
        if (itemIssue) return itemIssue;
      }
      if (field.fields) {
        const issue = check(field.fields, label);
        if (issue) return issue;
      }
    }
  }
  return {
    config,
    issue:
      check(config.definitions, "Definitions") ??
      check(config.fields, "Fields"),
  };
}

export function removedInputs(
  original: SchemaBuilderConfig,
  draft: SchemaBuilderConfig,
) {
  const retained = new Set(
    draft.fields.filter(schemaFieldConsumesInput).map((field) => field.id),
  );
  return original.fields
    .filter(
      (field) => schemaFieldConsumesInput(field) && !retained.has(field.id),
    )
    .map((field) => field.name);
}
