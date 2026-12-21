import type { TableCell } from "@/lib/api/contract";
import {
  isStoredNumber,
  jsonNumberError,
  parseLosslessJson,
  stringifyLosslessJson,
} from "@/lib/lossless-json";
import {
  isJsonContainer,
  validateCellDraft,
} from "../../editors/table-cell-draft";
import {
  parseCellInput,
  type TableValueType,
} from "../../editors/table-editor-reducer";

interface Target {
  artifactId: string;
  key: string;
  rowIndex: number;
  columnId: string;
  valueType: TableValueType;
  /** Changing the text creates the first explicit coordinate override (#600). */
  createOverride?: boolean;
}

interface Source extends Target {
  /** Missing values need a full cell read. Null is already a complete value. */
  value: unknown;
  /** The field being edited can differ from the point shown in the table. */
  currentValue?: unknown;
}

export type ReviewCellEdit =
  | { kind: "idle" }
  | { kind: "loading"; target: Target }
  | { kind: "failed"; target: Target }
  | {
      kind: "editing";
      target: Target;
      original: string;
      originalValue: unknown;
      text: string;
      asJson: boolean;
      error: string | null;
    };

export type ReviewCellAction =
  | { type: "begin"; source: Source }
  | { type: "loaded"; target: Target; cell: TableCell }
  | { type: "failed"; target: Target }
  | { type: "draft"; text: string }
  | { type: "cancel" }
  | { type: "commit"; next?: Source }
  | { type: "save" };

export type ReviewCellEffect =
  | { type: "load"; target: Target }
  | { type: "edit"; target: Target; value: unknown }
  | { type: "save" };

export const IDLE_REVIEW_CELL: ReviewCellEdit = { kind: "idle" };

function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isStoredNumber(a) || isStoredNumber(b))
    return isStoredNumber(a) && isStoredNumber(b) && a.source === b.source;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((item, index) => sameJsonValue(item, b[index]));
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) => Object.hasOwn(bObj, key) && sameJsonValue(aObj[key], bObj[key]),
  );
}

function isUnchangedValue(
  next: unknown,
  state: Extract<ReviewCellEdit, { kind: "editing" }>,
): boolean {
  const original = state.originalValue;
  if (state.target.valueType === "decimal") return next === original;
  if (state.asJson || isJsonContainer(original) || isJsonContainer(next)) {
    return sameJsonValue(next, original);
  }
  if (typeof next === "number" && typeof original === "number") {
    return next === original;
  }
  return Object.is(next, original);
}

function beginEdit(
  { value, currentValue = value, ...target }: Source,
  exec: (effect: ReviewCellEffect) => void,
  fromLoad = false,
): ReviewCellEdit {
  if (value === undefined || (!fromLoad && jsonNumberError(value, value))) {
    exec({ type: "load", target });
    return { kind: "loading", target };
  }
  const asJson = target.valueType === "json" || isJsonContainer(value);
  const original =
    value === null
      ? ""
      : asJson || isStoredNumber(value)
        ? stringifyLosslessJson(value)
        : String(value);
  const originalValue =
    !asJson &&
    typeof currentValue === "string" &&
    (target.valueType === "integer" ||
      target.valueType === "number" ||
      target.valueType === "boolean")
      ? parseCellInput(
          target.valueType === "boolean"
            ? currentValue.toLowerCase()
            : currentValue,
          target.valueType,
        )
      : currentValue;
  return {
    kind: "editing",
    target,
    original,
    originalValue,
    text: original,
    asJson,
    error: null,
  };
}

export function reduceReviewCellEdit(
  state: ReviewCellEdit,
  action: ReviewCellAction,
  exec: (effect: ReviewCellEffect) => void,
): ReviewCellEdit {
  switch (action.type) {
    case "cancel":
      return IDLE_REVIEW_CELL;
    case "begin":
      if (state.kind === "editing") return state;
      return beginEdit(action.source, exec);
    case "loaded": {
      if (state.kind !== "loading" || action.target !== state.target)
        return state;
      const { target, cell } = action;
      if (
        cell.row_index !== target.rowIndex ||
        cell.column_id !== target.columnId
      )
        return { kind: "failed", target };
      if (cell.encoding === "json" && typeof cell.value === "string") {
        let originalValue;
        try {
          originalValue = parseLosslessJson(cell.value);
        } catch {
          return { kind: "failed", target };
        }
        return {
          kind: "editing",
          target,
          original: cell.value,
          originalValue,
          text: cell.value,
          asJson: true,
          error: null,
        };
      }
      return beginEdit({ ...target, value: cell.value }, exec, true);
    }
    case "failed":
      return state.kind === "loading" && action.target === state.target
        ? { kind: "failed", target: action.target }
        : state;
    case "draft":
      return state.kind === "editing"
        ? { ...state, text: action.text, error: null }
        : state;
    case "commit":
    case "save": {
      if (state.kind === "loading") return state;
      if (state.kind === "editing" && state.text !== state.original) {
        const { target, text, asJson } = state;
        const { valueType } = target;
        const result =
          valueType === "text"
            ? { value: text }
            : validateCellDraft(
                valueType === "boolean" ? text.toLowerCase() : text,
                valueType,
                asJson,
                { original: state.originalValue },
              );
        if ("error" in result) return { ...state, error: result.error };
        if (target.createOverride || !isUnchangedValue(result.value, state)) {
          exec({ type: "edit", target, value: result.value });
        }
      }
      if (action.type === "save") exec({ type: "save" });
      else if (action.next) return beginEdit(action.next, exec);
      return IDLE_REVIEW_CELL;
    }
  }
}
