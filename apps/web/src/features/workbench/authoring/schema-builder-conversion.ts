import {
  isChoiceEnum,
  isSchemaRecord,
  isSchemaScalar,
  parseObjectSchema,
  schemaPath,
  schemaTypeParts,
  type SchemaObject,
  type SchemaReason,
} from "../artifacts/editors/schema-editor-reducer";
import type { SchemaBuilderField } from "./schema-builder";

export type SchemaBuilderConversion = {
  config: {
    title: string;
    description: string;
    additional_properties: boolean;
    fields: SchemaBuilderField[];
  };
  children: { fieldId: string; fieldName: string; schemaText: string }[];
  blockers: SchemaReason[];
  changes: {
    optionalNullableFields: string[];
    defaultedAdditionalProperties: boolean;
    droppedSchemaDialect: boolean;
    droppedFieldTitles: string[];
  };
};

function blockNestedChoices(
  schema: SchemaObject,
  path: string,
  block: (path: string, keyword: string) => void,
): void {
  if (!isSchemaRecord(schema.properties)) return;
  for (const [name, definition] of Object.entries(schema.properties)) {
    const fieldPath = schemaPath(`${path}/properties`, name);
    if (!isSchemaRecord(definition)) continue;
    const { base, nullable } = schemaTypeParts(definition.type);
    if (!nullable && base === "string" && isChoiceEnum(definition.enum)) {
      block(fieldPath, "enum");
    } else if (base === "object" && !nullable) {
      blockNestedChoices(definition, fieldPath, block);
    } else if (base === "array" && isSchemaRecord(definition.items)) {
      const itemPath = `${fieldPath}/items`;
      const { base: itemBase, nullable: itemNullable } = schemaTypeParts(
        definition.items.type,
      );
      if (
        !itemNullable &&
        itemBase === "string" &&
        isChoiceEnum(definition.items.enum)
      ) {
        block(itemPath, "enum");
      } else if (itemBase === "object" && !itemNullable) {
        blockNestedChoices(definition.items, itemPath, block);
      }
    }
  }
}

export function planSchemaBuilderConversion(
  schemaText: string,
  idFor: (path: string) => string,
): SchemaBuilderConversion {
  const plan: SchemaBuilderConversion = {
    config: {
      title: "",
      description: "",
      additional_properties: true,
      fields: [],
    },
    children: [],
    blockers: [],
    changes: {
      optionalNullableFields: [],
      defaultedAdditionalProperties: false,
      droppedSchemaDialect: false,
      droppedFieldTitles: [],
    },
  };
  const block = (path: string, keyword: string) =>
    plan.blockers.push({ path, keyword });
  const parsed = parseObjectSchema(schemaText);
  if ("error" in parsed) {
    block("/", parsed.error);
    return plan;
  }
  const { schema } = parsed;
  function checkKeys(
    value: SchemaObject,
    path: string,
    allowed: readonly string[],
  ) {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) block(path, key);
    }
  }

  checkKeys(schema, "/", [
    "type",
    "properties",
    "required",
    "additionalProperties",
    "title",
    "description",
    "$schema",
  ]);
  for (const key of ["title", "description", "$schema"] as const) {
    const value = schema[key];
    if (value === undefined) continue;
    if (typeof value !== "string") block("/", key);
    else if (key === "$schema") plan.changes.droppedSchemaDialect = true;
    else plan.config[key] = value;
  }
  if (schema.additionalProperties === undefined) {
    plan.changes.defaultedAdditionalProperties = true;
  } else if (typeof schema.additionalProperties === "boolean") {
    plan.config.additional_properties = schema.additionalProperties;
  } else {
    block("/", "additionalProperties");
  }
  const properties = schema.properties === undefined ? {} : schema.properties;
  if (!isSchemaRecord(properties)) {
    block("/", "properties");
    return plan;
  }
  const required = schema.required === undefined ? [] : schema.required;
  if (
    !Array.isArray(required) ||
    required.some(
      (name) => typeof name !== "string" || !Object.hasOwn(properties, name),
    ) ||
    new Set(required).size !== required.length
  ) {
    block("/", "required");
  }

  for (const [name, field] of Object.entries(properties)) {
    const path = schemaPath("/properties", name);
    if (!name.length) block(path, "name");
    if (!isSchemaRecord(field)) {
      block(path, "type");
      continue;
    }
    const { base, nullable } = schemaTypeParts(field.type);
    const isRequired = Array.isArray(required) && required.includes(name);
    if (nullable && (isRequired || !isSchemaScalar(base)))
      block(path, "nullable type");
    if (
      field.description !== undefined &&
      typeof field.description !== "string"
    )
      block(path, "description");
    const id = idFor(path);
    const common = {
      id,
      name,
      description:
        typeof field.description === "string" ? field.description : "",
      required: isRequired,
    };

    if (base === "object" && !nullable) {
      blockNestedChoices(field, path, block);
      plan.config.fields.push({ ...common, kind: "schema" });
      plan.children.push({
        fieldId: id,
        fieldName: name,
        schemaText: JSON.stringify(field),
      });
      continue;
    }

    checkKeys(
      field,
      path,
      base === "array"
        ? ["type", "description", "title", "items"]
        : ["type", "description", "title"],
    );
    if (Object.hasOwn(field, "title"))
      plan.changes.droppedFieldTitles.push(name);
    if (isSchemaScalar(base)) {
      if (!isRequired && !nullable)
        plan.changes.optionalNullableFields.push(name);
      plan.config.fields.push({ ...common, kind: base });
    } else if (base === "array" && isSchemaRecord(field.items)) {
      if (field.items.type === "object") {
        blockNestedChoices(field.items, `${path}/items`, block);
        plan.config.fields.push({
          ...common,
          kind: "sequence",
          item_kind: "schema",
        });
        plan.children.push({
          fieldId: id,
          fieldName: name,
          schemaText: JSON.stringify(field.items),
        });
      } else {
        checkKeys(field.items, `${path}/items`, ["type"]);
        if (isSchemaScalar(field.items.type)) {
          plan.config.fields.push({
            ...common,
            kind: "sequence",
            item_kind: field.items.type,
          });
        } else {
          block(`${path}/items`, "type");
        }
      }
    } else {
      block(path, base === "array" ? "items" : "type");
    }
  }
  return plan;
}
