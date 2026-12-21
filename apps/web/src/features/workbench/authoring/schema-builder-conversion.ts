import {
  isSchemaRecord,
  isSchemaScalar,
  parseObjectSchema,
  schemaPath,
  schemaTypeParts,
  type SchemaObject,
  type SchemaReason,
} from "../artifacts/editors/schema-editor-reducer";
import type {
  SchemaBuilderConfig,
  SchemaBuilderField,
  SchemaValueOptions,
} from "./schema-builder";

export type SchemaBuilderConversion = {
  config: SchemaBuilderConfig;
  blockers: SchemaReason[];
};

const dialect = "https://json-schema.org/draft/2020-12/schema";
const objectKeys = ["type", "properties", "required", "additionalProperties"];
const annotations = ["title", "description"];

function definitionName(ref: unknown): string | null {
  if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return null;
  try {
    const token = decodeURIComponent(ref.slice("#/$defs/".length));
    if (token.includes("/") || /~(?![01])/.test(token)) return null;
    return token.replaceAll("~1", "/").replaceAll("~0", "~");
  } catch {
    return null;
  }
}

/** Only import shapes the editor can reproduce. A blocker prevents the entire
 * replacement, including when a keyword is buried inside a list or definition. */
export function planSchemaBuilderConversion(
  schemaText: string,
  idFor: (path: string) => string,
): SchemaBuilderConversion {
  const config: SchemaBuilderConfig = {
    title: "",
    description: "",
    additional_properties: true,
    declare_dialect: false,
    fields: [],
    definitions: [],
  };
  const blockers: SchemaReason[] = [];
  const block = (path: string, keyword: string) => {
    blockers.push({ path: path || "/", keyword });
  };
  const parsed = parseObjectSchema(schemaText);
  if ("error" in parsed) {
    block("", parsed.error);
    return { config, blockers };
  }
  const { schema } = parsed;
  const defs = isSchemaRecord(schema.$defs) ? schema.$defs : {};
  if (schema.$defs !== undefined && !isSchemaRecord(schema.$defs))
    block("", "$defs");
  if (schema.$schema !== undefined) {
    if (schema.$schema !== dialect && schema.$schema !== dialect + "#")
      block("", "$schema");
    config.declare_dialect = true;
  }

  function checkKeys(value: SchemaObject, path: string, keys: string[]) {
    for (const key of Object.keys(value)) {
      if (!keys.includes(key) && !annotations.includes(key)) block(path, key);
    }
    for (const key of annotations) {
      if (value[key] !== undefined && typeof value[key] !== "string")
        block(path, key);
    }
  }

  function object(value: SchemaObject, path: string, depth: number) {
    checkKeys(
      value,
      path,
      path ? objectKeys : [...objectKeys, "$schema", "$defs"],
    );
    const properties = value.properties === undefined ? {} : value.properties;
    if (!isSchemaRecord(properties)) {
      block(path, "properties");
      return {};
    }
    const required = value.required === undefined ? [] : value.required;
    if (
      !Array.isArray(required) ||
      required.some(
        (name) => typeof name !== "string" || !Object.hasOwn(properties, name),
      ) ||
      new Set(required).size !== required.length
    ) {
      block(path, "required");
      return {};
    }
    if (
      value.additionalProperties !== undefined &&
      typeof value.additionalProperties !== "boolean"
    )
      block(path, "additionalProperties");
    const fields = Object.entries(properties).map(([name, property]) =>
      read(
        property,
        schemaPath(path + "/properties", name),
        name,
        required.includes(name),
        depth + 1,
      ),
    );
    return {
      fields,
      additional_properties: value.additionalProperties !== false,
    };
  }

  function read(
    raw: unknown,
    path: string,
    name: string,
    required: boolean,
    depth: number,
    item = false,
  ): SchemaBuilderField {
    const field: SchemaBuilderField = {
      id: item ? "" : idFor(path),
      name,
      kind: "string",
      required,
      nullable: false,
      description: "",
    };
    if (!name.trim()) block(path, "name");
    if (depth > 24) {
      block(path, "Schema nesting is too deep.");
      return field;
    }
    if (!isSchemaRecord(raw)) {
      block(path, "type");
      return field;
    }
    let value = raw;
    if (raw.anyOf !== undefined) {
      checkKeys(raw, path, ["anyOf"]);
      const branches = raw.anyOf;
      const concrete =
        Array.isArray(branches) && branches.length === 2
          ? branches.filter(
              (branch) =>
                !(
                  isSchemaRecord(branch) &&
                  branch.type === "null" &&
                  Object.keys(branch).length === 1
                ),
            )
          : [];
      if (concrete.length !== 1 || !isSchemaRecord(concrete[0])) {
        block(path, "anyOf");
        return field;
      }
      value = concrete[0];
      field.nullable = true;
    }
    const title = raw.title ?? value.title;
    const description = raw.description ?? value.description;
    if (typeof title === "string") field.title = title;
    if (typeof description === "string") field.description = description;
    const { base, nullable } = schemaTypeParts(value.type);
    field.nullable ||= nullable;

    if (value.$ref !== undefined) {
      checkKeys(value, path, ["$ref"]);
      const ref = definitionName(value.$ref);
      if (!ref || !Object.hasOwn(defs, ref))
        block(path, "Unresolved local $ref");
      else {
        field.kind = "ref";
        field.ref = ref;
      }
    } else if (base === "object") {
      field.kind = "object";
      Object.assign(field, object(value, path, depth));
    } else if (base === "array" && !item) {
      checkKeys(value, path, ["type", "items", "minItems", "maxItems"]);
      field.kind = "sequence";
      const child = read(
        value.items,
        path + "/items",
        name,
        false,
        depth + 1,
        true,
      );
      if (child.kind !== "sequence") field.item_kind = child.kind;
      const options: SchemaValueOptions = {};
      if (child.title) options.title = child.title;
      if (child.description) options.description = child.description;
      if (child.nullable) options.nullable = true;
      for (const key of [
        "min_length",
        "max_length",
        "minimum",
        "maximum",
      ] as const) {
        if (child[key] !== undefined) options[key] = child[key];
      }
      if (Object.keys(options).length) field.item_options = options;
      if (child.fields) field.fields = child.fields;
      if (child.additional_properties !== undefined)
        field.additional_properties = child.additional_properties;
      if (child.enum_values) field.enum_values = child.enum_values;
      if (child.ref) field.ref = child.ref;
      bounds(
        value,
        path,
        field,
        "minItems",
        "maxItems",
        "min_items",
        "max_items",
      );
    } else if (
      base === "string" ||
      (value.type === undefined && value.enum !== undefined)
    ) {
      checkKeys(value, path, ["type", "enum", "minLength", "maxLength"]);
      if (value.enum !== undefined) {
        const options = value.enum;
        if (
          !Array.isArray(options) ||
          !options.length ||
          new Set(options).size !== options.length ||
          options.some(
            (option) =>
              typeof option !== "string" &&
              !(option === null && (nullable || value.type === undefined)),
          )
        ) {
          block(path, "enum");
        } else {
          field.kind = "enum";
          field.enum_values = options.filter((option) => option !== null);
          if (!field.enum_values.length) block(path, "enum");
          field.nullable = raw !== value || options.includes(null);
        }
      }
      bounds(
        value,
        path,
        field,
        "minLength",
        "maxLength",
        "min_length",
        "max_length",
      );
    } else if (isSchemaScalar(base)) {
      field.kind = base;
      const numeric = base !== "boolean";
      checkKeys(
        value,
        path,
        numeric ? ["type", "minimum", "maximum"] : ["type"],
      );
      if (numeric)
        bounds(value, path, field, "minimum", "maximum", "minimum", "maximum");
    } else block(path, "type");
    return field;
  }

  function bounds(
    value: SchemaObject,
    path: string,
    field: SchemaBuilderField,
    lower: string,
    upper: string,
    min: "minimum" | "min_length" | "min_items",
    max: "maximum" | "max_length" | "max_items",
  ) {
    for (const [key, setting] of [
      [lower, min],
      [upper, max],
    ] as const) {
      const bound = value[key];
      if (bound === undefined) continue;
      if (
        typeof bound !== "number" ||
        !Number.isFinite(bound) ||
        (min !== "minimum" && (!Number.isSafeInteger(bound) || bound < 0)) ||
        (Number.isInteger(bound) && !Number.isSafeInteger(bound))
      )
        block(path, key);
      else field[setting] = bound;
    }
    if (
      field[min] !== undefined &&
      field[max] !== undefined &&
      field[min] > field[max]
    )
      block(path, lower + " exceeds " + upper);
  }

  if (typeof schema.title === "string") config.title = schema.title;
  if (typeof schema.description === "string")
    config.description = schema.description;
  Object.assign(config, object(schema, "", 0));
  for (const [name, definition] of Object.entries(defs)) {
    const path = schemaPath("/$defs", name);
    const field = read(definition, path, name, false, 0);
    if (field.nullable || (field.kind !== "object" && field.kind !== "enum"))
      block(path, "Expected an object or choice definition");
    config.definitions.push(field);
  }
  return { config, blockers };
}
