import type { ArtifactValueFilter, TableSchema } from "@/lib/api/contract";
import { isStoredNumber } from "@/lib/lossless-json";

export const MAX_FILTERS = 8;
type Column = TableSchema["columns"][number];
type Op = ArtifactValueFilter["op"];
type Scalar = string | number | boolean;

// Python orders Unicode code points, while JS relational operators order UTF-16 units.
function compareText(left: string, right: string): number {
  const other = right[Symbol.iterator]();
  for (const char of left) {
    const next = other.next();
    if (next.done) return 1;
    if (char !== next.value)
      return char.codePointAt(0)! - next.value.codePointAt(0)!;
  }
  return other.next().done ? 0 : -1;
}

export function matchesValue(
  actual: unknown,
  { op, value }: ArtifactValueFilter,
): boolean {
  if (op === "is_empty" || op === "is_not_empty") {
    // Match str.strip(), including the four ASCII information separators.
    const empty =
      actual == null ||
      (typeof actual === "string" &&
        /^[\p{White_Space}\u001c-\u001f]*$/u.test(actual));
    return op === "is_empty" ? empty : !empty;
  }
  if (value == null) return false;
  switch (op) {
    case "in":
    case "not_in":
      return Array.isArray(value) && value.includes(actual) === (op === "in");
    case "eq":
      return actual === value;
    case "ne":
      return actual !== value;
    case "contains":
      return (
        typeof actual === "string" &&
        typeof value === "string" &&
        actual.includes(value)
      );
  }
  // Lossless table reads wrap integers outside the safe range. Their
  // ordering against any safe numeric operand is still unambiguous.
  if (isStoredNumber(actual)) actual = Number(actual.source);
  let order: number;
  if (typeof actual === "string" && typeof value === "string")
    order = compareText(actual, value);
  else if (typeof actual === "number" && typeof value === "number")
    order = actual - value;
  else return false;
  switch (op) {
    case "lt":
      return order < 0;
    case "lte":
      return order <= 0;
    case "gt":
      return order > 0;
    case "gte":
      return order >= 0;
  }
}

export function matchesFilters(
  row: Readonly<Record<string, unknown>>,
  filters: readonly ArtifactValueFilter[],
): boolean {
  return filters.every((filter) =>
    matchesValue(
      Object.hasOwn(row, filter.column) ? row[filter.column] : null,
      filter,
    ),
  );
}

export function takesList(op: Op) {
  return op === "in" || op === "not_in";
}

function scalar(text: string, type: Column["value_type"]): Scalar | null {
  if (!text.length || Array.from(text).length > 1024) return null;
  if (type === "number" || type === "integer") {
    const n = Number(text);
    if (
      !text.trim() ||
      !Number.isFinite(n) ||
      (Number.isInteger(n) && !Number.isSafeInteger(n))
    )
      return null;
    return n;
  }
  if (type === "boolean")
    return text === "true" ? true : text === "false" ? false : null;
  if (type === "mixed" || type === "unknown" || type === "json") {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "boolean" || typeof parsed === "string")
        return parsed;
      if (typeof parsed === "number") return scalar(text, "number");
    } catch {
      /* Unquoted text is a string. */
    }
  }
  return text;
}

export function makeFilter(
  column: Column,
  op: Op,
  text: string,
): ArtifactValueFilter | null {
  const base = { column: column.id, op };
  if (op === "is_empty" || op === "is_not_empty") return base;
  if (takesList(op)) {
    if (text.trimStart().startsWith("[")) {
      try {
        const list: unknown = JSON.parse(text);
        if (!Array.isArray(list) || !list.length || list.length > 64)
          return null;
        const valid = list.every((part: unknown) => {
          if (typeof part === "string") return Array.from(part).length <= 1024;
          if (typeof part === "number")
            return (
              Number.isFinite(part) &&
              (!Number.isInteger(part) || Number.isSafeInteger(part))
            );
          return typeof part === "boolean";
        });
        return valid ? { ...base, value: list } : null;
      } catch {
        return null;
      }
    }
    const values: Scalar[] = [];
    for (const part of text.split(/[,\n]/)) {
      const value = scalar(part.trim(), column.value_type);
      if (value == null || values.length === 64) return null;
      values.push(value);
    }
    return { ...base, value: values };
  }
  const value = scalar(text, op === "contains" ? "text" : column.value_type);
  if (
    value == null ||
    (typeof value === "boolean" && op !== "eq" && op !== "ne")
  )
    return null;
  return { ...base, value };
}
