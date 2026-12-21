/**
 * What a picker can offer from an answer format: the top-level lists and the
 * fields beside them. Read-only — the backend projection stays the authority
 * on what a config value may name, and nothing here runs a node to fill a
 * control.
 */

/** The top-level property names an answer format's JSON Schema declares. */
export interface AnswerFormatFieldListing {
  /** Top-level array properties, in declaration order. */
  readonly arrays: readonly string[];
  /** Top-level non-array properties (scalars and records), in declaration order. */
  readonly repeatables: readonly string[];
}

/** Where the field listing for one port stands; every state still takes a typed name. */
export type PortSchemaFieldState =
  | { readonly status: "unconnected"; readonly portLabel: string }
  | { readonly status: "not_run"; readonly sourceLabel: string }
  | { readonly status: "loading"; readonly sourceLabel: string }
  | {
      readonly status: "ready";
      readonly fields: AnswerFormatFieldListing;
      readonly sourceLabel: string;
    }
  | {
      readonly status: "error";
      readonly message: string;
      readonly sourceLabel: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Schema = Record<string, unknown>;

function localPointer(root: Schema, ref: string): unknown {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return;
  let pointer: string;
  try {
    pointer = decodeURIComponent(ref.slice(2));
  } catch {
    return;
  }
  let value: unknown = root;
  for (const token of pointer.split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(value)) {
      if (!/^(0|[1-9]\d*)$/.test(key)) return;
      value = value[Number(key)];
    } else if (isRecord(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return;
    }
  }
  return value;
}

function nullOnly(choice: unknown): boolean {
  if (!isRecord(choice)) return false;
  if (choice.type === "null" || choice.const === null) return true;
  return (
    Array.isArray(choice.enum) &&
    choice.enum.length > 0 &&
    choice.enum.every((value) => value === null)
  );
}

/** Follow only the path to this field's shape. Recursive items and nested
 * properties are never expanded. Draft 2020-12 keeps siblings of a $ref. */
function fieldSchema(root: Schema, value: unknown): Schema {
  const pending = [value];
  const seen = new Set<Schema>();
  let result: Schema = {};
  while (pending.length) {
    const current = pending.pop();
    if (!isRecord(current) || seen.has(current)) continue;
    seen.add(current);
    const { $ref, anyOf, oneOf, ...local } = current;
    if (isRecord(local.properties) && isRecord(result.properties)) {
      // A sibling may add just a title or a constraint to an existing field.
      const fields = { ...local.properties, ...result.properties };
      for (const [name, sibling] of Object.entries(result.properties)) {
        const base = local.properties[name];
        if (isRecord(base) && isRecord(sibling)) {
          fields[name] = { ...base, ...sibling };
        }
      }
      result.properties = fields;
    }
    result = { ...local, ...result };
    if (typeof $ref === "string") pending.push(localPointer(root, $ref));
    for (const choices of [anyOf, oneOf]) {
      if (!Array.isArray(choices)) continue;
      const concrete = choices.filter((choice) => !nullOnly(choice));
      if (concrete.length === 1) pending.push(concrete[0]);
    }
  }
  return result;
}

function declaresType(schema: Schema, type: string): boolean {
  return (
    schema.type === type ||
    (Array.isArray(schema.type) && schema.type.includes(type))
  );
}

/**
 * The top-level fields of a stored answer format payload, as a picker sees
 * them: the payload wraps the JSON Schema document in a `value` string, lists
 * become `arrays`, everything else becomes `repeatables`, and declaration
 * order is kept. Null when the payload is not a readable answer format — a
 * picker then falls back to typing, it never invents a listing.
 */
export function parseAnswerFormatPayload(
  payload: unknown,
): AnswerFormatFieldListing | null {
  if (!isRecord(payload) || typeof payload.value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.value);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const root = fieldSchema(parsed, parsed);
  if (!declaresType(root, "object")) return null;
  const { properties = {} } = root;
  if (!isRecord(properties)) return null;
  const arrays: string[] = [];
  const repeatables: string[] = [];
  for (const [name, property] of Object.entries(properties)) {
    if (name === "") continue;
    const field = fieldSchema(parsed, property);
    (declaresType(field, "array") ? arrays : repeatables).push(name);
  }
  return { arrays, repeatables };
}
