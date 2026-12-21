import { stringifyLosslessJson } from "@/lib/lossless-json";

import {
  isJsonContainer,
  tableMismatchCount,
  validateCellDraft,
} from "./table-cell-draft";
import {
  formatCellInput,
  reduceTableEditor,
  tableEditorPayload,
  type TableEditorAction,
  type TableEditorState,
} from "./table-editor-reducer";

interface CellDraft {
  row: number;
  columnId: string;
  text: string;
  error: string | null;
}

export interface TableEditorSession {
  table: TableEditorState;
  draft: CellDraft | null;
  tableError?: string | null;
}

export type TableEditorSessionAction =
  | { type: "draft"; row: number; columnId: string; text: string }
  | { type: "cancel" }
  | { type: "commit" }
  | { type: "save" }
  | { type: "table"; action: TableEditorAction };

export type TableEditorEffect =
  | { type: "save-rejected" }
  | { type: "publish"; payload: Record<string, unknown> }
  | { type: "save"; payload: Record<string, unknown> };

function commitCell({ table, draft }: TableEditorSession): TableEditorSession {
  if (!draft) return { table, draft, tableError: null };
  const { row, columnId, text } = draft;
  const column = table.columns.find((item) => item.id === columnId);
  const current = table.rows[row]?.[columnId] ?? null;
  if (!column || text === formatCellInput(current))
    return { table, draft: null, tableError: null };
  const parsed = validateCellDraft(
    text,
    column.value_type,
    isJsonContainer(current),
    { original: current },
  );
  if ("error" in parsed)
    return {
      table,
      draft: { ...draft, error: parsed.error },
      tableError: null,
    };
  if (stringifyLosslessJson(parsed.value) === stringifyLosslessJson(current))
    return { table, draft: null, tableError: null };
  return {
    table: reduceTableEditor(table, {
      type: "set-cell",
      row,
      columnId,
      value: parsed.value,
    }),
    draft: null,
    tableError: null,
  };
}

export function reduceTableEditorSession(
  state: TableEditorSession,
  action: TableEditorSessionAction,
  exec: (effect: TableEditorEffect) => void,
): TableEditorSession {
  if (action.type === "cancel")
    return { ...state, draft: null, tableError: null };
  if (action.type === "draft") {
    const { row, columnId, text } = action;
    if (
      state.draft &&
      (state.draft.row !== row || state.draft.columnId !== columnId)
    )
      return state;
    return {
      ...state,
      draft: { row, columnId, text, error: null },
      tableError: null,
    };
  }
  if (action.type === "table" && action.action.type === "undo" && state.draft) {
    // Undo reverts an uncommitted cell edit first without also popping history.
    return { table: state.table, draft: null, tableError: null };
  }
  const discard = action.type === "table" && action.action.type === "reset";
  const next = discard
    ? { table: state.table, draft: null, tableError: null }
    : commitCell(state);
  if (next.draft) {
    if (action.type === "save") exec({ type: "save-rejected" });
    return next;
  }
  const table =
    action.type === "table"
      ? reduceTableEditor(next.table, action.action)
      : next.table;
  if (action.type === "save") {
    const mismatches = tableMismatchCount(table);
    if (mismatches > 0) {
      exec({ type: "save-rejected" });
      return {
        table,
        draft: null,
        tableError:
          mismatches === 1
            ? "1 cell does not match its column type. Fix the cell or change the column type before saving."
            : `${mismatches} cells do not match their column types. Fix those cells or change the column type before saving.`,
      };
    }
  }
  if (table !== state.table || action.type === "save") {
    const payload = tableEditorPayload(table);
    if (table !== state.table) exec({ type: "publish", payload });
    if (action.type === "save") exec({ type: "save", payload });
  }
  return { table, draft: null, tableError: null };
}
