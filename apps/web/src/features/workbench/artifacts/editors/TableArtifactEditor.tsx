"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Plus, Trash2 } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ArtifactEditorActions } from "./editor-actions";
import { tableMismatchCount } from "./table-cell-draft";
import {
  formatCellInput,
  type TableEditorAction,
  TABLE_VALUE_TYPES,
  createTableEditorState,
  isValueType,
} from "./table-editor-reducer";
import { reduceTableEditorSession } from "./table-editor-session";
import type { ArtifactEditorProps } from "./types";

const s = stylex.create({
  root: {
    display: "grid",
    gap: tokens.space3,
    minHeight: 0,
  },
  toolbar: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.space2,
  },
  scroller: {
    overflow: "auto",
    maxHeight: "24rem",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
  },
  table: {
    borderCollapse: "collapse",
    width: "100%",
    minWidth: "100%",
    fontSize: tokens.fontSizeXs,
  },
  th: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.colorSurfaceRaised,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
    padding: tokens.space2,
    textAlign: "left",
    verticalAlign: "top",
  },
  td: {
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    padding: tokens.space1,
    verticalAlign: "middle",
  },
  heading: {
    display: "grid",
    gap: tokens.space1,
    minWidth: "8rem",
  },
  headingRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
  },
  cellInput: {
    minWidth: "7rem",
  },
  rowIndex: {
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
    paddingInline: tokens.space2,
    whiteSpace: "nowrap",
  },
});

export function TableArtifactEditor({
  initialPayload,
  saving = false,
  error = null,
  onSave,
  onCancel,
  onDraftChange,
}: ArtifactEditorProps) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [{ table: state, draft, tableError }, dispatch] = useEffectReducer(
    reduceTableEditorSession,
    () => ({
      table: createTableEditorState(initialPayload),
      draft: null,
      tableError: null,
    }),
    (effect) => {
      if (effect.type === "save-rejected") {
        rootRef.current?.dispatchEvent(
          new CustomEvent("grafy:review-save-rejected", { bubbles: true }),
        );
      } else if (effect.type === "publish") onDraftChange?.(effect.payload);
      else void onSave(effect.payload);
    },
  );
  const errorId = React.useId();
  const tableErrorId = React.useId();
  const activeDraftRef = React.useRef(draft);
  const hasMismatchesRef = React.useRef(false);
  React.useLayoutEffect(() => {
    activeDraftRef.current = draft;
    hasMismatchesRef.current = tableMismatchCount(state) > 0;
  }, [draft, state]);
  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onSaveRequest = (event: Event) => {
      if (activeDraftRef.current === null && !hasMismatchesRef.current) return;
      event.preventDefault();
      dispatch({ type: "save" });
    };
    el.addEventListener("grafy:review-save-request", onSaveRequest);
    return () =>
      el.removeEventListener("grafy:review-save-request", onSaveRequest);
  }, [dispatch]);

  const reduce = (action: TableEditorAction) =>
    dispatch({ type: "table", action });

  return (
    <div ref={rootRef} data-review-save-target="" {...stylex.props(s.root)}>
      <div {...stylex.props(s.toolbar)}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={saving}
          onClick={() => reduce({ type: "add-row" })}
        >
          <Plus size={13} />
          Add row
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={saving}
          onClick={() => reduce({ type: "add-column" })}
        >
          <Plus size={13} />
          Add column
        </Button>
      </div>
      <div {...stylex.props(s.scroller)}>
        <table {...stylex.props(s.table)}>
          <thead>
            <tr>
              <th {...stylex.props(s.th)} />
              {state.columns.map((column) => (
                <th key={column.id} {...stylex.props(s.th)}>
                  <div {...stylex.props(s.heading)}>
                    <div {...stylex.props(s.headingRow)}>
                      <TextInput
                        size="dense"
                        aria-label={`Title for ${column.id}`}
                        value={column.title}
                        disabled={saving}
                        onChange={(event) =>
                          reduce({
                            type: "rename-column",
                            columnId: column.id,
                            title: event.target.value,
                          })
                        }
                      />
                      <IconButton
                        label={`Delete column ${column.title || column.id}`}
                        size="2xs"
                        variant="ghost"
                        disabled={saving || state.columns.length <= 1}
                        onClick={() =>
                          reduce({
                            type: "delete-column",
                            columnId: column.id,
                          })
                        }
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </div>
                    <Select
                      size="dense"
                      aria-label={`Type for ${column.title || column.id}`}
                      value={column.value_type}
                      options={TABLE_VALUE_TYPES.map((valueType) => ({
                        value: valueType,
                        label: valueType,
                      }))}
                      disabled={saving}
                      onValueChange={(next) =>
                        reduce({
                          type: "set-column-type",
                          columnId: column.id,
                          value_type: isValueType(next) ? next : "text",
                        })
                      }
                    />
                  </div>
                </th>
              ))}
              <th {...stylex.props(s.th)} />
            </tr>
          </thead>
          <tbody>
            {state.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <td {...stylex.props(s.td, s.rowIndex)}>{rowIndex + 1}</td>
                {state.columns.map((column) => {
                  const active =
                    draft?.row === rowIndex && draft.columnId === column.id
                      ? draft
                      : null;
                  return (
                    <td key={column.id} {...stylex.props(s.td)}>
                      <TextInput
                        size="dense"
                        xstyle={s.cellInput}
                        aria-label={`${column.title || column.id}, row ${rowIndex + 1}`}
                        aria-invalid={active?.error ? true : undefined}
                        aria-describedby={active?.error ? errorId : undefined}
                        value={
                          active?.text ??
                          formatCellInput(row[column.id] ?? null)
                        }
                        disabled={saving}
                        onChange={(event) =>
                          dispatch({
                            type: "draft",
                            row: rowIndex,
                            columnId: column.id,
                            text: event.target.value,
                          })
                        }
                        onBlur={() => {
                          if (active) dispatch({ type: "commit" });
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (isComposingKeyEvent(event.nativeEvent)) return;
                          if (event.key === "Escape" && active) {
                            event.preventDefault();
                            dispatch({ type: "cancel" });
                          } else if (event.key === "Enter") {
                            event.preventDefault();
                            dispatch({ type: "commit" });
                          }
                        }}
                      />
                    </td>
                  );
                })}
                <td {...stylex.props(s.td)}>
                  <IconButton
                    label={`Delete row ${rowIndex + 1}`}
                    size="2xs"
                    variant="ghost"
                    disabled={saving}
                    onClick={() =>
                      reduce({ type: "delete-row", row: rowIndex })
                    }
                  >
                    <Trash2 size={12} />
                  </IconButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {state.rows.length === 0 ? (
        <Notice tone="neutral">No rows yet. Add a row to start editing.</Notice>
      ) : null}
      {draft?.error ? (
        <Notice tone="danger">
          <span id={errorId}>{draft.error}</span>
        </Notice>
      ) : null}
      {tableError ? (
        <Notice tone="danger">
          <span id={tableErrorId}>{tableError}</span>
        </Notice>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <ArtifactEditorActions
        saving={saving}
        extra={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving || (draft === null && state.past.length === 0)}
            onClick={() => reduce({ type: "undo" })}
          >
            Undo
          </Button>
        }
        onReset={() => reduce({ type: "reset" })}
        onCancel={onCancel}
        onSave={() => dispatch({ type: "save" })}
      />
    </div>
  );
}
