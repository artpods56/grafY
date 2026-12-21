import { isJsonContainer, validateCellDraft } from "./table-cell-draft";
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
}

export type TableEditorSessionAction =
  | { type: "draft"; row: number; columnId: string; text: string }
  | { type: "cancel" }
  | { type: "commit" }
  | { type: "save" }
  | { type: "table"; action: TableEditorAction };

export type TableEditorEffect =
  | { type: "publish"; payload: Record<string, unknown> }
  | { type: "save"; payload: Record<string, unknown> };

function commitCell({ table, draft }: TableEditorSession): TableEditorSession {
  if (!draft) return { table, draft };
  const { row, columnId, text } = draft;
  const column = table.columns.find((item) => item.id === columnId);
  const current = table.rows[row]?.[columnId] ?? null;
  if (!column || text === formatCellInput(current))
    return { table, draft: null };
  const parsed = validateCellDraft(
    text,
    column.value_type,
    isJsonContainer(current),
  );
  if ("error" in parsed)
    return { table, draft: { ...draft, error: parsed.error } };
  if (JSON.stringify(parsed.value) === JSON.stringify(current))
    return { table, draft: null };
  return {
    table: reduceTableEditor(table, {
      type: "set-cell",
      row,
      columnId,
      value: parsed.value,
    }),
    draft: null,
  };
}

export function reduceTableEditorSession(
  state: TableEditorSession,
  action: TableEditorSessionAction,
  exec: (effect: TableEditorEffect) => void,
): TableEditorSession {
  if (action.type === "cancel") return { ...state, draft: null };
  if (action.type === "draft") {
    const { row, columnId, text } = action;
    if (
      state.draft &&
      (state.draft.row !== row || state.draft.columnId !== columnId)
    )
      return state;
    return { ...state, draft: { row, columnId, text, error: null } };
  }
  const discard =
    action.type === "table" &&
    (action.action.type === "undo" || action.action.type === "reset");
  const next = discard
    ? { table: state.table, draft: null }
    : commitCell(state);
  if (next.draft) return next;
  const table =
    action.type === "table"
      ? reduceTableEditor(next.table, action.action)
      : next.table;
  if (table !== state.table || action.type === "save") {
    const payload = tableEditorPayload(table);
    if (table !== state.table) exec({ type: "publish", payload });
    if (action.type === "save") exec({ type: "save", payload });
  }
  return { table, draft: null };
}
