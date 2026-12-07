import type { ArtifactRef } from "@/lib/api";

import {
  createTableEditorState,
  formatCellInput,
  parseCellInput,
  reduceTableEditor,
  tableEditorPayload,
  type TableEditorAction,
  type TableEditorCell,
  type TableEditorState,
  type TableValueType,
} from "../editors/table-editor-reducer";

export const INLINE_TABLE_MAX_CELLS = 5_000;
export const INLINE_TABLE_TOO_LARGE = "Too large to edit on the card";

export function isInlineEditableTableArtifact(
  ref: Pick<ArtifactRef, "artifact_type" | "schema_version">,
): boolean {
  return ref.artifact_type === "table.data" && ref.schema_version === 1;
}

export type TableEditTarget =
  | { kind: "cell"; rowIndex: number; columnId: string }
  | { kind: "header"; columnId: string };

export type Cursor =
  { kind: "cell"; row: number; col: number } | { kind: "header"; col: number };

type CellDraft = { text: string; error: string | null };
type SheetDraft = CellDraft & { as: "json" | "text" };
type HeaderDraft = { title: string };
type Draft =
  | { on: "cell"; draft: CellDraft }
  | { on: "sheet"; draft: SheetDraft }
  | { on: "header"; draft: HeaderDraft };

type EditingState = {
  kind: "editing";
  artifactId: string;
  table: TableEditorState;
  cursor: Cursor;
  edit: Draft | null;
  discardArmed: boolean;
  saveError: string | null;
};

export type InlineTableSaveEffect = {
  kind: "save";
  workspaceId: string;
  artifact: ArtifactRef;
  payload: Record<string, unknown>;
};

export type InlineTableEffect =
  | { kind: "load"; workspaceId: string; artifactId: string }
  | InlineTableSaveEffect;

export type InlineTableEditSession =
  | { kind: "idle" }
  | { kind: "loading"; artifactId: string; seed: TableEditTarget | null }
  | {
      kind: "load_failed";
      artifactId: string;
      seed: TableEditTarget | null;
      message: string;
    }
  | EditingState
  | {
      kind: "saving";
      artifactId: string;
      table: TableEditorState;
      cursor: Cursor;
      effect: InlineTableSaveEffect;
    };

type Direction = "down" | "up" | "right" | "left" | "stay";

export type InlineTableEditAction =
  | {
      type: "start";
      workspaceId: string;
      artifactId: string;
      seed: TableEditTarget | null;
    }
  | { type: "loaded"; payload: Record<string, unknown> }
  | { type: "load_failed"; message: string }
  | { type: "retry"; workspaceId: string }
  | { type: "move"; dRow: number; dCol: number; wrap?: boolean }
  | { type: "focus"; cursor: Cursor }
  | { type: "begin_edit"; replaceWith?: string }
  | { type: "draft"; text: string }
  | { type: "commit_edit"; then: Direction }
  | { type: "cancel_edit" }
  | { type: "toggle_boolean" }
  | { type: "clear_cell" }
  | { type: "table"; action: TableEditorAction }
  | { type: "save"; workspaceId: string; artifact: ArtifactRef }
  | { type: "saved"; effect: InlineTableSaveEffect }
  | { type: "save_failed"; effect: InlineTableSaveEffect; message: string }
  | { type: "escape" }
  | { type: "cancel" };

export const INITIAL_INLINE_TABLE_EDIT_SESSION: InlineTableEditSession = {
  kind: "idle",
};

function clampCursor(table: TableEditorState, cursor: Cursor): Cursor {
  const col = Math.max(0, Math.min(cursor.col, table.columns.length - 1));
  if (cursor.kind === "header" || !table.rows.length)
    return { kind: "header", col };
  return {
    kind: "cell",
    row: Math.max(0, Math.min(cursor.row, table.rows.length - 1)),
    col,
  };
}

function seedCursor(
  table: TableEditorState,
  seed: TableEditTarget | null,
): Cursor {
  const col = seed
    ? table.columns.findIndex((column) => column.id === seed.columnId)
    : -1;
  if (col < 0) return clampCursor(table, { kind: "cell", row: 0, col: 0 });
  if (seed?.kind === "cell")
    return clampCursor(table, { kind: "cell", row: seed.rowIndex, col });
  return { kind: "header", col };
}

/** A wrapped move past the first or last item lets Tab leave the grid. */
export function moveTableCursor(
  table: TableEditorState,
  cursor: Cursor,
  dRow: number,
  dCol: number,
  wrap = false,
): Cursor | null {
  const row = cursor.kind === "header" ? -1 : cursor.row;
  const width = table.columns.length;
  if (wrap) {
    const index = (row + 1 + dRow) * width + cursor.col + dCol;
    if (index < 0 || index >= (table.rows.length + 1) * width) return null;
    const nextRow = Math.floor(index / width) - 1;
    const col = index % width;
    return nextRow === -1
      ? { kind: "header", col }
      : { kind: "cell", row: nextRow, col };
  }
  const col = cursor.col + dCol;
  const nextRow = row + dRow;
  return nextRow < 0
    ? clampCursor(table, { kind: "header", col })
    : clampCursor(table, { kind: "cell", row: nextRow, col });
}

export function isInlineTableDirty(table: TableEditorState): boolean {
  return (
    JSON.stringify(tableEditorPayload(table)) !==
    JSON.stringify(tableEditorPayload(table.initial))
  );
}

function isJsonContainer(value: TableEditorCell): boolean {
  return value !== null && typeof value === "object";
}

function needsTextSheet(text: string): boolean {
  return text.includes("\n") || text.length > 120;
}

function isFiniteJson(value: TableEditorCell): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (value !== null && typeof value === "object")
    return Object.values(value).every(isFiniteJson);
  return true;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const STORED_DECIMAL = /^[+-]?(?:inf(?:inity)?|s?nan\d*)$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function hasTableDateWarning(
  value: TableEditorCell,
  valueType: TableValueType,
): boolean {
  if (typeof value !== "string") return false;
  if (valueType === "date") return !ISO_DATE.test(value);
  if (valueType === "datetime") return !ISO_DATETIME_START.test(value);
  return false;
}

function isIsoDate(value: string): boolean {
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

function isIsoDateTime(value: string): boolean {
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
      return isJsonContainer(value) && isFiniteJson(value);
    case "date":
      return typeof value === "string" && isIsoDate(value);
    case "datetime":
      return typeof value === "string" && isIsoDateTime(value);
    case "binary":
      return (
        typeof value === "string" &&
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
          value,
        )
      );
    case "unknown":
    case "mixed":
      return isFiniteJson(value);
  }
}

export function tableMismatchCount(table: TableEditorState): number {
  let count = 0;
  for (const row of table.rows) {
    for (const column of table.columns) {
      if (!matchesTableColumnType(row[column.id] ?? null, column.value_type))
        count++;
    }
  }
  return count;
}

function beginEdit(state: EditingState, replaceWith?: string): EditingState {
  const { table, cursor } = state;
  const column = table.columns[cursor.col];
  if (!column) return state;
  if (cursor.kind === "header") {
    return {
      ...state,
      edit: { on: "header", draft: { title: replaceWith ?? column.title } },
    };
  }
  if (column.value_type === "binary") return state;
  const value = table.rows[cursor.row]?.[column.id] ?? null;
  const json = column.value_type === "json" || isJsonContainer(value);
  const text =
    replaceWith ??
    (json && value !== null
      ? JSON.stringify(value, null, 2)
      : formatCellInput(value));
  if (json || (column.value_type === "text" && needsTextSheet(text))) {
    return {
      ...state,
      edit: {
        on: "sheet",
        draft: { text, error: null, as: json ? "json" : "text" },
      },
    };
  }
  return { ...state, edit: { on: "cell", draft: { text, error: null } } };
}

function validateCellDraft(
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

function applyTable(
  state: EditingState,
  action: TableEditorAction,
): EditingState {
  const table = reduceTableEditor(state.table, action);
  return {
    ...state,
    table,
    cursor: clampCursor(table, state.cursor),
    edit: null,
    saveError: table === state.table ? state.saveError : null,
  };
}

function updateCellDraft(
  edit: Extract<Draft, { on: "cell" | "sheet" }>,
  change: Partial<CellDraft>,
): Draft {
  if (edit.on === "sheet")
    return { on: "sheet", draft: { ...edit.draft, ...change } };
  return { on: "cell", draft: { ...edit.draft, ...change } };
}

function commitDraft(state: EditingState): EditingState {
  const { edit, cursor, table } = state;
  if (!edit) return state;
  const column = table.columns[cursor.col];
  if (!column) return state;
  if (edit.on === "header") {
    return applyTable(state, {
      type: "rename-column",
      columnId: column.id,
      title: edit.draft.title,
    });
  }
  if (cursor.kind !== "cell") return state;
  const { text } = edit.draft;
  const result = validateCellDraft(
    text,
    column.value_type,
    edit.on === "sheet" && edit.draft.as === "json",
  );
  if ("error" in result)
    return { ...state, edit: updateCellDraft(edit, { error: result.error }) };
  const current = table.rows[cursor.row]?.[column.id];
  if (JSON.stringify(current) === JSON.stringify(result.value))
    return { ...state, edit: null };
  return applyTable(state, {
    type: "set-cell",
    row: cursor.row,
    columnId: column.id,
    value: result.value,
  });
}

const MOVES: Record<Direction, readonly [number, number]> = {
  down: [1, 0],
  up: [-1, 0],
  right: [0, 1],
  left: [0, -1],
  stay: [0, 0],
};

function applyTableAction(
  state: EditingState,
  action: TableEditorAction,
): EditingState {
  if (action.type === "undo" || action.type === "reset")
    return applyTable(state, action);
  const next = commitDraft(state);
  if (next.edit) return next;
  if (action.type === "add-row") {
    const at =
      next.cursor.kind === "cell"
        ? next.cursor.row + 1
        : next.table.rows.length;
    return {
      ...applyTable(next, { ...action, at }),
      cursor: { kind: "cell", row: at, col: next.cursor.col },
    };
  }
  const updated = applyTable(next, action);
  if (action.type === "add-column") {
    return beginEdit({
      ...updated,
      cursor: { kind: "header", col: updated.table.columns.length - 1 },
    });
  }
  return updated;
}

export function inlineTableDraftError(state: EditingState): string | null {
  return state.edit && state.edit.on !== "header"
    ? state.edit.draft.error
    : null;
}

function reduceEditing(
  state: EditingState,
  action: InlineTableEditAction,
  exec: (effect: InlineTableEffect) => void,
): InlineTableEditSession {
  if (action.type === "escape") {
    if (state.edit) return { ...state, edit: null, discardArmed: false };
    if (state.discardArmed || !isInlineTableDirty(state.table))
      return INITIAL_INLINE_TABLE_EDIT_SESSION;
    return { ...state, discardArmed: true };
  }
  const current = state.discardArmed
    ? { ...state, discardArmed: false }
    : state;
  switch (action.type) {
    case "begin_edit":
      return current.edit ? current : beginEdit(current, action.replaceWith);
    case "draft": {
      const { edit } = current;
      if (!edit) return current;
      if (
        edit.on === "cell" &&
        current.table.columns[current.cursor.col]?.value_type === "text" &&
        needsTextSheet(action.text)
      ) {
        return {
          ...current,
          edit: {
            on: "sheet",
            draft: { text: action.text, error: null, as: "text" },
          },
        };
      }
      return {
        ...current,
        edit:
          edit.on === "header"
            ? { ...edit, draft: { title: action.text } }
            : updateCellDraft(edit, { text: action.text, error: null }),
      };
    }
    case "cancel_edit":
      return { ...current, edit: null };
    case "focus":
    case "move":
    case "commit_edit": {
      const next = commitDraft(current);
      if (next.edit) return next;
      const cursor =
        action.type === "focus"
          ? clampCursor(next.table, action.cursor)
          : action.type === "commit_edit"
            ? moveTableCursor(next.table, next.cursor, ...MOVES[action.then])
            : moveTableCursor(
                next.table,
                next.cursor,
                action.dRow,
                action.dCol,
                action.wrap,
              );
      return cursor ? { ...next, cursor } : next;
    }
    case "toggle_boolean":
    case "clear_cell": {
      const { cursor, table } = current;
      if (cursor.kind !== "cell" || current.edit) return current;
      const column = table.columns[cursor.col];
      if (!column || column.value_type === "binary") return current;
      if (action.type === "toggle_boolean" && column.value_type !== "boolean")
        return current;
      return applyTable(current, {
        type: "set-cell",
        row: cursor.row,
        columnId: column.id,
        value:
          action.type === "clear_cell"
            ? null
            : table.rows[cursor.row]?.[column.id] !== true,
      });
    }
    case "table":
      return applyTableAction(current, action.action);
    case "save": {
      if (
        action.artifact.artifact_id !== current.artifactId ||
        inlineTableDraftError(current) ||
        !isInlineTableDirty(current.table) ||
        tableMismatchCount(current.table)
      )
        return current;
      const next = commitDraft(current);
      if (
        next.edit ||
        !isInlineTableDirty(next.table) ||
        tableMismatchCount(next.table)
      )
        return next;
      const effect: InlineTableSaveEffect = {
        kind: "save",
        workspaceId: action.workspaceId,
        artifact: action.artifact,
        payload: tableEditorPayload(next.table),
      };
      exec(effect);
      return {
        kind: "saving",
        artifactId: next.artifactId,
        table: next.table,
        cursor: next.cursor,
        effect,
      };
    }
    default:
      return current;
  }
}

export function reduceInlineTableEditSession(
  state: InlineTableEditSession,
  action: InlineTableEditAction,
  exec: (effect: InlineTableEffect) => void,
): InlineTableEditSession {
  if (action.type === "cancel") return INITIAL_INLINE_TABLE_EDIT_SESSION;
  if (action.type === "start" && state.kind === "idle") {
    exec({
      kind: "load",
      workspaceId: action.workspaceId,
      artifactId: action.artifactId,
    });
    return {
      kind: "loading",
      artifactId: action.artifactId,
      seed: action.seed,
    };
  }
  if (
    state.kind === "load_failed" &&
    action.type === "retry" &&
    state.message !== INLINE_TABLE_TOO_LARGE
  ) {
    exec({
      kind: "load",
      workspaceId: action.workspaceId,
      artifactId: state.artifactId,
    });
    return { kind: "loading", artifactId: state.artifactId, seed: state.seed };
  }
  if (state.kind === "loading") {
    if (action.type === "load_failed")
      return { ...state, kind: "load_failed", message: action.message };
    if (action.type === "loaded") {
      // Check the codec's full row/column counts before copying each cell.
      const { columns, rows } = action.payload;
      const width = Array.isArray(columns) ? Math.max(columns.length, 1) : 1;
      if (Array.isArray(rows) && width * rows.length > INLINE_TABLE_MAX_CELLS) {
        return {
          ...state,
          kind: "load_failed",
          message: INLINE_TABLE_TOO_LARGE,
        };
      }
      const table = createTableEditorState(action.payload);
      const editing: EditingState = {
        kind: "editing",
        artifactId: state.artifactId,
        table,
        cursor: seedCursor(table, state.seed),
        edit: null,
        discardArmed: false,
        saveError: null,
      };
      return state.seed ? beginEdit(editing) : editing;
    }
  }
  if (state.kind === "saving") {
    if (action.type === "saved" && state.effect === action.effect)
      return INITIAL_INLINE_TABLE_EDIT_SESSION;
    if (action.type === "save_failed" && state.effect === action.effect) {
      return {
        kind: "editing",
        artifactId: state.artifactId,
        table: state.table,
        cursor: state.cursor,
        edit: null,
        discardArmed: false,
        saveError: action.message,
      };
    }
    return state;
  }
  if (state.kind === "editing") return reduceEditing(state, action, exec);
  if (action.type === "escape") return INITIAL_INLINE_TABLE_EDIT_SESSION;
  return state;
}
