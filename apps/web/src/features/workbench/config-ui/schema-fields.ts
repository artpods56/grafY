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

function declaresArray(property: unknown): boolean {
  if (!isRecord(property)) return false;
  if (property.type === "array") return true;
  return Array.isArray(property.type) && property.type.includes("array");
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
  if (!isRecord(parsed) || parsed.type !== "object") return null;
  const properties = parsed.properties === undefined ? {} : parsed.properties;
  if (!isRecord(properties)) return null;
  const arrays: string[] = [];
  const repeatables: string[] = [];
  for (const [name, property] of Object.entries(properties)) {
    if (name === "") continue;
    (declaresArray(property) ? arrays : repeatables).push(name);
  }
  return { arrays, repeatables };
}
