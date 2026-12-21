import {
  parseCellInput,
  type TableEditorCell,
  type TableValueType,
} from "./table-editor-reducer";

export function isJsonContainer(value: unknown): boolean {
  return value !== null && typeof value === "object";
}

export function isFiniteJson(value: TableEditorCell): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (value !== null && typeof value === "object")
    return Object.values(value).every(isFiniteJson);
  return true;
}

export const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function validateCellDraft(
  text: string,
  valueType: TableValueType,
  asJson: boolean,
): { value: TableEditorCell } | { error: string } {
  if (!text.trim()) return { value: null };
  const inputType =
    asJson && (valueType === "unknown" || valueType === "mixed")
      ? "json"
      : valueType;
  const value = parseCellInput(text, inputType);
  switch (inputType) {
    case "integer":
      return typeof value === "number"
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
    case "json": {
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
