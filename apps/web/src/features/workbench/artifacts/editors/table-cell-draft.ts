import {
  parseCellInput,
  type TableEditorCell,
  type TableEditorSnapshot,
  type TableValueType,
} from "./table-editor-reducer";

export const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const STORED_DECIMAL = /^[+-]?(?:inf(?:inity)?|s?nan\d*)$/i;
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isJsonContainer(value: unknown): boolean {
  return value !== null && typeof value === "object";
}

export function isFiniteJson(value: TableEditorCell): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (value !== null && typeof value === "object")
    return Object.values(value).every(isFiniteJson);
  return true;
}

export function hasUnsafeIntegerValue(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isInteger(value) && !Number.isSafeInteger(value);
  }
  if (Array.isArray(value)) return value.some(hasUnsafeIntegerValue);
  if (value !== null && typeof value === "object") {
    return Object.values(value).some(hasUnsafeIntegerValue);
  }
  return false;
}

/** Detects unquoted integer literals in JSON text that JS would silently round. */
export function hasUnsafeJsonIntegerLiteral(text: string): boolean {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      let end = i + 1;
      while (end < text.length && /[0-9.eE+-]/.test(text[end]!)) end += 1;
      const token = text.slice(i, end);
      if (/^-?\d+$/.test(token)) {
        try {
          const parsed = BigInt(token);
          if (
            parsed > BigInt(Number.MAX_SAFE_INTEGER) ||
            parsed < BigInt(Number.MIN_SAFE_INTEGER)
          ) {
            return true;
          }
        } catch {
          return true;
        }
      }
      i = end - 1;
    }
  }
  return false;
}

export function isIsoDate(value: string): boolean {
  const week = /^(\d{4})(?:-W(\d{2})(?:-[1-7])?|W(\d{2})[1-7]?)$/.exec(value);
  if (week) {
    const year = Number(week[1]);
    const number = Number(week[2] ?? week[3]);
    // A year has ISO week 53 when Jan 1 is Thursday, or Wednesday in a leap year.
    const jan1 = new Date(0);
    jan1.setUTCFullYear(year, 0, 1);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return (
      year > 0 &&
      number > 0 &&
      (number <= 52 ||
        (number === 53 &&
          (jan1.getUTCDay() === 4 || (jan1.getUTCDay() === 3 && leap))))
    );
  }
  const date = /^(\d{4})(-?)(\d{2})\2(\d{2})$/.exec(value);
  if (!date) return false;
  const year = Number(date[1]);
  const month = Number(date[3]) - 1;
  const day = Number(date[4]);
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month, day);
  return (
    year > 0 &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month &&
    parsed.getUTCDate() === day
  );
}

export function isIsoDateTime(value: string): boolean {
  if (isIsoDate(value)) return true;
  const match =
    /^(\d{4}(?:-\d{2}-\d{2}|\d{4}|-W\d{2}(?:-[1-7])?|W\d{2}[1-7]?))[\s\S]([01]\d|2[0-3])(?:(:?)[0-5]\d(?:\3[0-5]\d)?)?(?:[.,]\d+)?(?:Z|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?(?::?[0-5]\d)?(?:[.,]\d+)?)?$/u.exec(
      value,
    );
  return match?.[1] !== undefined && isIsoDate(match[1]);
}

// The table codec checks declared types when it writes a table bundle.
export function matchesTableColumnType(
  value: TableEditorCell,
  valueType: TableValueType,
): boolean {
  if (value === null) return true;
  switch (valueType) {
    case "text":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "decimal": {
      if (typeof value !== "string") return false;
      const decimal = value.trim().replaceAll("_", "");
      return DECIMAL.test(decimal) || STORED_DECIMAL.test(decimal);
    }
    case "boolean":
      return typeof value === "boolean";
    case "json":
      return (
        isJsonContainer(value) &&
        isFiniteJson(value) &&
        !hasUnsafeIntegerValue(value)
      );
    case "date":
      return typeof value === "string" && isIsoDate(value);
    case "datetime":
      return typeof value === "string" && isIsoDateTime(value);
    case "binary":
      return typeof value === "string" && BASE64.test(value);
    case "unknown":
    case "mixed":
      return isFiniteJson(value);
  }
}

export function tableMismatchCount(table: TableEditorSnapshot): number {
  let count = 0;
  for (const row of table.rows) {
    for (const column of table.columns) {
      if (!matchesTableColumnType(row[column.id] ?? null, column.value_type)) {
        count += 1;
      }
    }
  }
  return count;
}

export function validateCellDraft(
  text: string,
  valueType: TableValueType,
  asJson: boolean,
  options?: { allowLooseTemporal?: boolean },
): { value: TableEditorCell } | { error: string } {
  if (!text.trim()) return { value: null };
  const inputType =
    asJson && (valueType === "unknown" || valueType === "mixed")
      ? "json"
      : valueType;
  const value = parseCellInput(text, inputType);
  switch (inputType) {
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value)
        ? { value }
        : { error: "Whole number expected" };
    case "number":
      return typeof value === "number"
        ? { value }
        : { error: "Number expected" };
    case "decimal":
      // Keep the original precision and scale in the codec's string format.
      return typeof value === "number" && DECIMAL.test(text.trim())
        ? { value: text.trim() }
        : { error: "Number expected" };
    case "boolean":
      return typeof value === "boolean"
        ? { value }
        : { error: "Use true or false" };
    case "date":
      if (options?.allowLooseTemporal) return { value };
      return typeof value === "string" && isIsoDate(value)
        ? { value }
        : { error: "ISO date expected (YYYY-MM-DD)" };
    case "datetime":
      if (options?.allowLooseTemporal) return { value };
      return typeof value === "string" && isIsoDateTime(value)
        ? { value }
        : { error: "ISO date and time expected" };
    case "binary":
      return typeof value === "string" && BASE64.test(value)
        ? { value }
        : { error: "Base64 text expected" };
    case "json": {
      if (hasUnsafeJsonIntegerLiteral(text)) {
        return {
          error:
            "JSON integer exceeds JavaScript safe range; quote it as a string to preserve precision",
        };
      }
      if (value === text) {
        try {
          JSON.parse(text);
        } catch (error) {
          return {
            error:
              error instanceof Error ? error.message : "Valid JSON expected",
          };
        }
      }
      if (!isFiniteJson(value)) return { error: "JSON numbers must be finite" };
      if (valueType === "json" && value !== null && !isJsonContainer(value)) {
        return { error: "JSON array or object expected" };
      }
      return { value };
    }
    default:
      return { value };
  }
}
