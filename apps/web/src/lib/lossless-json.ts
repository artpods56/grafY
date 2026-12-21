import { t } from "./i18n";

// Match entire strings first so their contents never count as number tokens.
const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const INPUT_TOKEN = new RegExp(String.raw`${TOKEN.source}|[[\]{}]`, "g");
// Bound nesting before restoring tokens or walking a draft in an editor.
const MAX_JSON_DEPTH = 256;

class StoredNumber {
  readonly source: string;

  constructor(source: string) {
    this.source = source;
    Object.freeze(this);
  }
}

export function isStoredNumber(
  value: unknown,
): value is { readonly source: string } {
  return value instanceof StoredNumber;
}

/**
 * Let the native parser validate the original text. Only if a number needs its
 * source do we parse a second copy with those tokens quoted. Pair by key so
 * integer-like keys, duplicate keys and strings that look like numbers work.
 */
export function parseLosslessJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  let depth = 0;
  const quoted = text.replace(INPUT_TOKEN, (token) => {
    if (token.startsWith('"')) return token;
    if (token === "[" || token === "{") {
      depth++;
      if (depth > MAX_JSON_DEPTH) throw new RangeError(t("files.json.tooDeep"));
      return token;
    }
    if (token === "]" || token === "}") {
      depth--;
      return token;
    }
    const number = Number(token);
    if (!Number.isFinite(number))
      throw new RangeError(t("files.json.nonFinite"));
    return Number.isInteger(number) && !Number.isSafeInteger(number)
      ? '"' + token + '"'
      : token;
  });
  if (quoted === text) return value;
  return restoreNumbers(value, JSON.parse(quoted));
}

function restoreNumbers(value: unknown, quoted: unknown): unknown {
  if (typeof value === "number" && typeof quoted === "string") {
    return new StoredNumber(quoted);
  }
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    const tokens = quoted as Record<string, unknown>;
    for (const key of Object.keys(object)) {
      object[key] = restoreNumbers(object[key], tokens[key]);
    }
  }
  return value;
}

/** A stored token is allowed only at the same path and with its exact spelling. */
export function jsonNumberError(
  value: unknown,
  original?: unknown,
  depth = 0,
): string | null {
  if (isStoredNumber(value)) {
    if (isStoredNumber(original) && value.source === original.source)
      return null;
    return t("files.json.unsafeInteger");
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return t("files.json.nonFinite");
    if (Number.isInteger(value) && !Number.isSafeInteger(value))
      return t("files.json.unsafeInteger");
  }
  if (value !== null && typeof value === "object") {
    if (depth >= MAX_JSON_DEPTH) return t("files.json.tooDeep");
    const base =
      original !== null &&
      typeof original === "object" &&
      Array.isArray(value) === Array.isArray(original)
        ? (original as Record<string, unknown>)
        : null;
    for (const [key, nested] of Object.entries(value)) {
      const previous = base && Object.hasOwn(base, key) ? base[key] : undefined;
      const error = jsonNumberError(nested, previous, depth + 1);
      if (error) return error;
    }
  }
  return null;
}

/**
 * The replacer visits numbers in output order. Record the positions where
 * it wrote a placeholder, then restore just those tokens, never user strings.
 */
export function stringifyLosslessJson(value: unknown, indent?: number): string {
  const sources = new Map<number, string>();
  let index = 0;
  const text = JSON.stringify(
    value,
    (_key, item: unknown) => {
      if (isStoredNumber(item)) {
        sources.set(index++, item.source);
        return 0;
      }
      if (typeof item === "number") {
        if (!Number.isFinite(item))
          throw new RangeError(t("files.json.nonFinite"));
        index++;
      }
      return item;
    },
    indent,
  );
  if (!sources.size) return text;
  index = 0;
  return text.replace(TOKEN, (token) =>
    token.startsWith('"') ? token : (sources.get(index++) ?? token),
  );
}
