import type { TableCell } from "@/lib/api/contract";
import {
  isJsonContainer,
  validateCellDraft,
} from "../../editors/table-cell-draft";
import type { TableValueType } from "../../editors/table-editor-reducer";

interface Target {
  artifactId: string;
  key: string;
  rowIndex: number;
  columnId: string;
  valueType: TableValueType;
}

interface Source extends Target {
  /** Missing values need a full cell read. Null is already a complete value. */
  value: unknown;
}

export type ReviewCellEdit =
  | { kind: "idle" }
  | { kind: "loading"; target: Target }
  | { kind: "failed"; target: Target }
  | {
      kind: "editing";
      target: Target;
      original: string;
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

function beginEdit(
  { value, ...target }: Source,
  exec: (effect: ReviewCellEffect) => void,
): ReviewCellEdit {
  if (value === undefined) {
    exec({ type: "load", target });
    return { kind: "loading", target };
  }
  const asJson = target.valueType === "json" || isJsonContainer(value);
  const original =
    value === null ? "" : asJson ? JSON.stringify(value) : String(value);
  return {
    kind: "editing",
    target,
    original,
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
      if (cell.encoding === "json" && typeof cell.value === "string")
        return {
          kind: "editing",
          target,
          original: cell.value,
          text: cell.value,
          asJson: true,
          error: null,
        };
      return beginEdit({ ...target, value: cell.value }, exec);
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
              );
        if ("error" in result) return { ...state, error: result.error };
        exec({ type: "edit", target, value: result.value });
      }
      if (action.type === "save") exec({ type: "save" });
      else if (action.next) return beginEdit(action.next, exec);
      return IDLE_REVIEW_CELL;
    }
  }
}
