"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Trash2 } from "lucide-react";

import { Button, IconButton, type ButtonProps } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TextArea, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import {
  artifactInlineContentUrl,
  createArtifact,
  createdArtifactToRef,
  fetchArtifactJsonPayload,
  type ArtifactRef,
} from "@/lib/api";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ArtifactViewerInteractionContext } from "../../artifact-interactions";
import {
  formatCellInput,
  isValueType,
  TABLE_VALUE_TYPES,
  type TableEditorAction,
} from "../../editors/table-editor-reducer";
import {
  hasTableDateWarning,
  INITIAL_INLINE_TABLE_EDIT_SESSION,
  INLINE_TABLE_TOO_LARGE,
  inlineTableDraftError,
  isInlineTableDirty,
  matchesTableColumnType,
  moveTableCursor,
  reduceInlineTableEditSession,
  tableMismatchCount,
  type Cursor,
  type InlineTableEditAction,
  type InlineTableEditSession,
} from "../inline-table-edit-session";
import { TableArtifactRenderer, type TableEditTarget } from "../table-renderer";
import { s, STICKY_EDGE_SHADOW_COLOR } from "./styles";

const styles = stylex.create({
  root: {
    width: "100%",
    height: "100%",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    fontSize: "9.5px",
    color: tokens.colorSubtle,
  },
  rootFocused: { fontSize: tokens.fontSizeXs },
  feedback: {
    flex: "1 1 auto",
    display: "grid",
    placeItems: "center",
    paddingInline: "8px",
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    height: "24px",
    flexShrink: 0,
    paddingInline: "6px 10px",
  },
  barFocused: { height: "32px" },
  footer: { paddingRight: "18px" },
  footerFocused: { paddingRight: "10px" },
  actions: { display: "flex", alignItems: "center", gap: "2px" },
  endActions: { marginLeft: "auto" },
  counts: {
    display: "flex",
    gap: "6px",
    marginLeft: "auto",
    whiteSpace: "nowrap",
  },
  status: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  statusError: { color: tokens.colorDanger },
  hiddenStatus: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  button: {
    height: "18px",
    paddingInline: "4px",
    fontSize: "inherit",
    fontWeight: 500,
    textDecoration: "none",
  },
  buttonFocused: { height: "22px", paddingInline: "6px" },
  save: {
    color: { default: tokens.colorOnAccent, ":disabled": tokens.colorMuted },
    backgroundColor: {
      default: tokens.colorAccent,
      ":hover:not(:disabled)": tokens.colorAccentHover,
      ":disabled": tokens.colorAccentDisabled,
    },
  },
  viewport: {
    outline: {
      default: "none",
      ":focus-visible": `1px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-1px",
  },
  table: { fontSize: "9.5px" },
  tableFocused: { fontSize: tokens.fontSizeXs },
  header: {
    minWidth: "112px",
    padding: "3px 6px",
  },
  headerControls: { display: "grid", gap: "2px", justifyItems: "start" },
  headerTitle: { width: "100%", height: "16px", lineHeight: "16px" },
  headerTitleFocused: { height: "20px", lineHeight: "20px" },
  headerCompactTitle: { paddingRight: "20px", boxSizing: "border-box" },
  headerActive: {
    backgroundImage: `linear-gradient(${tokens.colorAccentSoft}, ${tokens.colorAccentSoft})`,
    boxShadow: `inset 0 0 0 1px ${tokens.colorAccentBorder}`,
  },
  headerActiveScrolled: (shadow: string) => ({
    boxShadow: `inset 0 0 0 1px ${tokens.colorAccentBorder}, 0 6px 8px -6px ${shadow}`,
  }),
  deleteHeader: {
    "--grafy-inline-table-delete-visibility": {
      default: "hidden",
      ":hover": "visible",
      ":focus-within": "visible",
    },
  },
  deleteButton: {
    position: "absolute",
    top: "3px",
    right: "3px",
    visibility: "var(--grafy-inline-table-delete-visibility)",
  },
  typeSelect: { height: "18px" },
  typeSelectFocused: { height: "22px", fontSize: tokens.fontSizeXs },
  index: {
    width: "28px",
    minWidth: "28px",
    padding: "0 6px",
    verticalAlign: "middle",
  },
  cell: {
    height: "22px",
    boxSizing: "border-box",
    minWidth: "112px",
    padding: "0 6px",
    lineHeight: "20px",
    verticalAlign: "middle",
  },
  cellFocused: { height: "28px", lineHeight: "26px" },
  cellActive: {
    backgroundColor: tokens.colorAccentSoft,
    boxShadow: `inset 0 0 0 1px ${tokens.colorAccentBorder}`,
  },
  dateWarning: {
    color: tokens.colorWarning,
    backgroundColor: tokens.colorWarningSoft,
  },
  binary: { color: tokens.colorSubtle, fontStyle: "italic" },
  checkbox: {
    display: "inline-flex",
    verticalAlign: "middle",
    minHeight: 0,
    paddingBlock: 0,
  },
  booleanNull: { marginLeft: "4px" },
  input: {
    height: "20px",
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
    boxShadow: "none",
    outline: "none",
    fontSize: "inherit",
    lineHeight: "inherit",
  },
  headerInput: { height: "16px", fontWeight: 700 },
  headerInputFocused: { height: "20px" },
  cellInputFocused: { height: "26px" },
  invalidCell: { boxShadow: `inset 0 0 0 1px ${tokens.colorDanger}` },
  sheet: { gap: "3px", padding: "4px 6px" },
  sheetArea: { height: "100%", minHeight: 0, resize: "none" },
});

/** Where the editor is hosted: a card on the CellCanvas, or a Stage pane. */
export type InlineTableEditorSurface = "canvas" | "pane";

export type InlineTableEditorProps = {
  workspaceId: string;
  artifact: ArtifactRef;
  surface: InlineTableEditorSurface;
  /**
   * The host allows editing: its permissions and callbacks are the caller's
   * gate. A pane is its own selection, so a double-click may start editing
   * whenever this is set; a canvas card must also be selected.
   */
  canEdit: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  onSaveArtifact: (nextRef: ArtifactRef) => void;
  /** Canvas: the card's plate height, which picks the compact toolbar. */
  plateHeight?: number;
  /** Canvas: the card is selected. */
  selected?: boolean;
  /** Canvas: the card is focused, so the editor draws at full size. */
  focused?: boolean;
  /** Canvas: the card's pointer events stay on the card. */
  interactive?: boolean;
  interaction?: ArtifactViewerInteractionContext;
  /** Pane: the pane's mode; `raw` keeps the read-only JSON view. */
  mode?: string | null;
};

function TableButton({
  focused,
  primary,
  ...props
}: Omit<ButtonProps, "variant" | "xstyle" | "size"> & {
  focused: boolean;
  primary?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      {...props}
      type="button"
      size="text"
      variant={primary ? "primary" : "ghost"}
      xstyle={[
        styles.button,
        focused && styles.buttonFocused,
        primary && styles.save,
      ]}
    />
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function stopPropagation(event: React.SyntheticEvent) {
  event.stopPropagation();
}

/**
 * A press inside the editor stays there: it must not drag the card behind it.
 */
function stopCardPointer(event: React.PointerEvent) {
  event.stopPropagation();
}

export function InlineTableEditor(props: InlineTableEditorProps) {
  return (
    <TableArtifactSession
      key={JSON.stringify([props.workspaceId, props.artifact.artifact_id])}
      {...props}
    />
  );
}

function TableArtifactSession({
  workspaceId,
  artifact,
  surface,
  canEdit,
  editing = false,
  onEditingChange,
  onSaveArtifact,
  plateHeight,
  selected = false,
  focused = false,
  interactive = true,
  interaction,
  mode,
}: InlineTableEditorProps) {
  const canvas = surface === "canvas";
  const request = React.useRef<AbortController | null>(null);
  const closeCallbacks = React.useRef({ onEditingChange, onSaveArtifact });
  React.useLayoutEffect(() => {
    closeCallbacks.current = { onEditingChange, onSaveArtifact };
  }, [onEditingChange, onSaveArtifact]);
  const [session, dispatch] = useEffectReducer(
    reduceInlineTableEditSession,
    INITIAL_INLINE_TABLE_EDIT_SESSION,
    (effect, send) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      if (effect.kind === "load") {
        void fetchArtifactJsonPayload(
          effect.workspaceId,
          effect.artifactId,
          controller.signal,
        ).then(
          (payload) => {
            if (!controller.signal.aborted) send({ type: "loaded", payload });
          },
          (error: unknown) => {
            if (!controller.signal.aborted)
              send({
                type: "load_failed",
                message: errorMessage(error, "Could not load the table."),
              });
          },
        );
        return;
      }
      void createArtifact(
        effect.workspaceId,
        {
          artifact_type: effect.artifact.artifact_type,
          schema_version: effect.artifact.schema_version,
          payload: effect.payload,
          derived_from_artifact_id: effect.artifact.artifact_id,
        },
        controller.signal,
      ).then(
        (created) => {
          if (controller.signal.aborted) return;
          send({ type: "saved", effect });
          closeCallbacks.current.onSaveArtifact(createdArtifactToRef(created));
          closeCallbacks.current.onEditingChange(false);
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            send({
              type: "save_failed",
              effect,
              message: errorMessage(error, "Could not save the table."),
            });
        },
      );
    },
    { flush: "sync" },
  );

  React.useLayoutEffect(() => () => request.current?.abort(), []);
  React.useEffect(() => {
    if (!canEdit) {
      request.current?.abort();
      dispatch({ type: "cancel" });
    } else if (editing) {
      // Strict Mode can replay the mount after aborting its first read.
      if (request.current?.signal.aborted) dispatch({ type: "cancel" });
      dispatch({
        type: "start",
        workspaceId,
        artifactId: artifact.artifact_id,
        seed: null,
      });
    }
  }, [artifact.artifact_id, canEdit, dispatch, editing, workspaceId]);

  function requestEdit(seed: TableEditTarget) {
    dispatch({
      type: "start",
      workspaceId,
      artifactId: artifact.artifact_id,
      seed,
    });
    onEditingChange(true);
  }

  function cancel() {
    request.current?.abort();
    dispatch({ type: "cancel" });
    onEditingChange(false);
  }

  if (!(canEdit && (editing || session.kind !== "idle"))) {
    const renderer = (
      <TableArtifactRenderer
        artifact={{
          artifact_id: artifact.artifact_id,
          content_url: artifactInlineContentUrl(
            workspaceId,
            artifact.artifact_id,
          ),
        }}
        presentation={canvas ? "canvas" : "inspector"}
        mode={!canvas && mode === "raw" ? "raw" : "table"}
        availableHeight={canvas ? plateHeight : undefined}
        interaction={interaction}
        onRequestEdit={
          canEdit && (canvas ? selected : true) ? requestEdit : undefined
        }
      />
    );
    if (!canvas) return renderer;
    return (
      <div
        onPointerDown={interactive ? stopCardPointer : undefined}
        style={{ width: "100%", height: "100%" }}
      >
        {renderer}
      </div>
    );
  }

  const editorFocused = canvas ? focused : true;
  const rootStyle = stylex.props(
    styles.root,
    editorFocused && styles.rootFocused,
  );
  return (
    <div
      {...rootStyle}
      className={`nodrag ${rootStyle.className ?? ""}`}
      data-inline-table-editor="true"
      onPointerDown={canvas ? stopCardPointer : undefined}
      onDoubleClick={stopPropagation}
      onCopy={stopPropagation}
      onCut={stopPropagation}
      onPaste={stopPropagation}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.nativeEvent.isComposing &&
          !event.defaultPrevented
        ) {
          event.stopPropagation();
          event.preventDefault();
          if (session.kind === "saving") return;
          if (
            session.kind === "editing" &&
            (session.edit ||
              (!session.discardArmed && isInlineTableDirty(session.table)))
          ) {
            dispatch({ type: "escape" });
          } else {
            cancel();
          }
        } else if (isGridKey(event)) {
          event.stopPropagation();
        }
      }}
    >
      {session.kind === "editing" || session.kind === "saving" ? (
        <TableEditGrid
          session={session}
          focused={editorFocused}
          compact={canvas && !editorFocused && (plateHeight ?? 0) < 150}
          dispatch={dispatch}
          onCancel={cancel}
          onSave={() => dispatch({ type: "save", workspaceId, artifact })}
        />
      ) : (
        <div {...stylex.props(styles.feedback)}>
          {session.kind === "load_failed" ? (
            <Notice
              tone="danger"
              action={
                <>
                  {session.message !== INLINE_TABLE_TOO_LARGE && (
                    <TableButton
                      focused={editorFocused}
                      onClick={() => dispatch({ type: "retry", workspaceId })}
                    >
                      Retry
                    </TableButton>
                  )}
                  <TableButton
                    focused={editorFocused}
                    onClick={cancel}
                    ref={focusWithoutScroll}
                  >
                    Close
                  </TableButton>
                </>
              }
            >
              {session.message}
            </Notice>
          ) : (
            <Notice
              action={
                <TableButton
                  focused={editorFocused}
                  onClick={cancel}
                  ref={focusWithoutScroll}
                >
                  Cancel
                </TableButton>
              }
            >
              Loading table…
            </Notice>
          )}
        </div>
      )}
    </div>
  );
}

function focusWithoutScroll(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
}

function focusInput(element: HTMLInputElement | HTMLTextAreaElement | null) {
  if (!element) return;
  focusWithoutScroll(element);
  element.setSelectionRange(element.value.length, element.value.length);
}

const ARROW_MOVES = new Map([
  ["ArrowUp", { dRow: -1, dCol: 0 }],
  ["ArrowDown", { dRow: 1, dCol: 0 }],
  ["ArrowLeft", { dRow: 0, dCol: -1 }],
  ["ArrowRight", { dRow: 0, dCol: 1 }],
]);

/**
 * The column type picker is the kit `Select`: a button trigger, plus an open
 * option list the portal hangs off this editor in the React tree, so its keys
 * still arrive here and stay the picker's.
 */
function isTypePicker(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[role="combobox"], [role="listbox"]') !== null
  );
}

function isGridKey(event: React.KeyboardEvent) {
  return (
    ARROW_MOVES.has(event.key) ||
    [
      "Delete",
      "Backspace",
      "Escape",
      "Enter",
      "Tab",
      "F2",
      "Home",
      "End",
      " ",
    ].includes(event.key) ||
    ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z")
  );
}

// Canvas zoom scales rectangles; scrollTop and scrollLeft stay in layout pixels.
// The sticky row numbers and column titles occupy part of the scrollport.
function revealCursor(viewport: HTMLDivElement, active: HTMLElement) {
  if (!viewport.offsetWidth || !viewport.offsetHeight) return;
  const frame = viewport.getBoundingClientRect();
  const cell = active.getBoundingClientRect();
  const scaleX = frame.width / viewport.offsetWidth;
  const scaleY = frame.height / viewport.offsetHeight;
  if (!scaleX || !scaleY) return;
  const index = viewport.querySelector<HTMLTableCellElement>(
    "th[data-inline-table-index]",
  );
  const header = viewport.querySelector("thead");
  const x = (cell.left - frame.left) / scaleX - viewport.clientLeft;
  const y = (cell.top - frame.top) / scaleY - viewport.clientTop;
  const minX = index?.offsetWidth ?? 0;
  const minY = header?.offsetHeight ?? 0;
  const endX = (cell.right - frame.left) / scaleX - viewport.clientLeft;
  const endY = (cell.bottom - frame.top) / scaleY - viewport.clientTop;
  if (x < minX || endX - x > viewport.clientWidth - minX) {
    viewport.scrollLeft += x - minX;
  } else if (endX > viewport.clientWidth) {
    viewport.scrollLeft += endX - viewport.clientWidth;
  }
  if (active.getAttribute("role") !== "columnheader") {
    if (y < minY || endY - y > viewport.clientHeight - minY) {
      viewport.scrollTop += y - minY;
    } else if (endY > viewport.clientHeight) {
      viewport.scrollTop += endY - viewport.clientHeight;
    }
  }
}

function TableEditGrid({
  session,
  focused,
  compact,
  dispatch,
  onCancel,
  onSave,
}: {
  session: Extract<InlineTableEditSession, { kind: "editing" | "saving" }>;
  focused: boolean;
  compact: boolean;
  dispatch: React.Dispatch<InlineTableEditAction>;
  onCancel: () => void;
  onSave: () => void;
}) {
  const { table, cursor } = session;
  const { columns, rows } = table;
  const activeColumn = columns[cursor.col];
  const saving = session.kind === "saving";
  const edit = session.kind === "editing" ? session.edit : null;
  const editOn = edit?.on;
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const activeCellRef = React.useRef<HTMLTableCellElement>(null);
  const leavingGrid = React.useRef(false);
  const id = React.useId();
  const cellId = (row: number, col: number) => `${id}-${row}-${col}`;
  const activeId = cellId(
    cursor.kind === "header" ? -1 : cursor.row,
    cursor.col,
  );
  const [scrolled, setScrolled] = React.useState({ top: false, left: false });
  const dirty = React.useMemo(() => isInlineTableDirty(table), [table]);
  const mismatches = React.useMemo(() => tableMismatchCount(table), [table]);
  const draftError =
    session.kind === "editing" ? inlineTableDraftError(session) : null;
  const error =
    draftError ?? (session.kind === "editing" ? session.saveError : null);
  const status = saving
    ? "Saving…"
    : session.discardArmed
      ? "Press Esc again to discard"
      : (error ??
        (mismatches
          ? `${mismatches} mismatched ${mismatches === 1 ? "cell" : "cells"}`
          : dirty
            ? "Unsaved"
            : ""));

  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const active = activeCellRef.current;
    if (viewport && active) revealCursor(viewport, active);
  }, [activeId, columns.length, rows.length, editOn]);

  React.useLayoutEffect(() => {
    if (leavingGrid.current) {
      leavingGrid.current = false;
      return;
    }
    if (!editOn) {
      focusWithoutScroll(viewportRef.current);
    } else if (editOn === "cell") {
      focusWithoutScroll(
        activeCellRef.current?.querySelector<HTMLElement>(
          '[role="checkbox"]',
        ) ?? null,
      );
    }
  }, [editOn, saving]);

  function tableAction(action: TableEditorAction) {
    dispatch({ type: "table", action });
  }

  function handleGridKey(event: React.KeyboardEvent) {
    if (
      event.nativeEvent.isComposing ||
      event.defaultPrevented ||
      event.key === "Escape"
    )
      return;
    const { key, shiftKey } = event;
    const mod = event.metaKey || event.ctrlKey;
    if (isGridKey(event)) event.stopPropagation();
    if (saving) return;
    const target = event.target;
    if (isTypePicker(target) && key !== "Tab") return;
    if (mod && key.toLowerCase() === "z") {
      event.preventDefault();
      if (!shiftKey) tableAction({ type: "undo" });
      return;
    }
    if (mod && shiftKey && key === "Backspace") {
      event.preventDefault();
      deleteActiveColumn();
      return;
    }
    if (key === "Tab") {
      const dCol = shiftKey ? -1 : 1;
      if (moveTableCursor(table, cursor, 0, dCol, true)) {
        event.preventDefault();
        dispatch({ type: "move", dRow: 0, dCol, wrap: true });
        if (isTypePicker(target)) focusWithoutScroll(viewportRef.current);
      } else if (edit) {
        const commit = {
          type: "commit_edit",
          then: "stay",
        } satisfies InlineTableEditAction;
        const next = reduceInlineTableEditSession(session, commit, () => {});
        if (next.kind === "editing" && next.edit) {
          event.preventDefault();
        } else {
          leavingGrid.current = true;
          focusWithoutScroll(viewportRef.current);
        }
        dispatch(commit);
      }
      return;
    }
    if (key === "Enter" || key === "F2") {
      if (edit?.on === "sheet" && key === "Enter" && !mod) return;
      event.preventDefault();
      if (edit) {
        dispatch({
          type: "commit_edit",
          then: key === "F2" || mod ? "stay" : shiftKey ? "up" : "down",
        });
      } else {
        dispatch({ type: "begin_edit" });
      }
      return;
    }
    if (edit) return;
    const movement = ARROW_MOVES.get(key);
    if (event.altKey && key === "ArrowDown" && cursor.kind === "header") {
      event.preventDefault();
      focusWithoutScroll(
        activeCellRef.current?.querySelector<HTMLElement>(
          '[role="combobox"]',
        ) ?? null,
      );
    } else if (movement) {
      event.preventDefault();
      dispatch({ type: "move", ...movement });
    } else if (key === "Home" || key === "End") {
      event.preventDefault();
      dispatch({
        type: "focus",
        cursor: { ...cursor, col: key === "Home" ? 0 : columns.length - 1 },
      });
    } else if (key === "Backspace" || key === "Delete") {
      event.preventDefault();
      dispatch({ type: "clear_cell" });
    } else if (
      cursor.kind === "cell" &&
      activeColumn?.value_type === "boolean"
    ) {
      if (key === " " && target === viewportRef.current) {
        event.preventDefault();
        dispatch({ type: "toggle_boolean" });
      }
    } else if (!mod && !event.altKey && key.length === 1) {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "begin_edit", replaceWith: key });
    }
  }

  function deleteActiveColumn() {
    if (activeColumn)
      tableAction({ type: "delete-column", columnId: activeColumn.id });
  }

  function focusCell(next: Cursor, begin = false) {
    if (saving) return;
    dispatch({ type: "focus", cursor: next });
    if (begin) dispatch({ type: "begin_edit" });
    else if (!edit) focusWithoutScroll(viewportRef.current);
  }

  function pickCell(event: React.MouseEvent, next: Cursor, begin = false) {
    if (
      event.target instanceof Element &&
      event.target.closest("input, select, button, label")
    )
      return;
    focusCell(next, begin);
  }

  const bar = stylex.props(styles.bar, focused && styles.barFocused);
  const additions = (
    <>
      <TableButton
        focused={focused}
        disabled={saving || (!table.past.length && !edit)}
        onClick={() => tableAction({ type: "undo" })}
      >
        Undo
      </TableButton>
      <TableButton
        focused={focused}
        disabled={saving}
        onClick={() => tableAction({ type: "add-row" })}
      >
        + Row
      </TableButton>
    </>
  );
  const addColumn = (
    <TableButton
      focused={focused}
      disabled={saving}
      onClick={() => tableAction({ type: "add-column" })}
    >
      + Col
    </TableButton>
  );
  const canDeleteColumn = !saving && columns.length > 1;
  const sheet = edit?.on === "sheet" ? edit.draft : null;
  const viewportStyle = stylex.props(
    s.tableViewport,
    s.tableCanvasViewport,
    styles.viewport,
  );

  return (
    <>
      {!compact && (
        <div {...bar}>
          <div {...stylex.props(styles.actions)}>
            {additions}
            <TableButton
              focused={focused}
              disabled={saving || cursor.kind !== "cell"}
              onClick={() =>
                cursor.kind === "cell" &&
                tableAction({ type: "delete-row", row: cursor.row })
              }
            >
              − Row
            </TableButton>
            {addColumn}
            <TableButton
              focused={focused}
              disabled={!canDeleteColumn}
              onClick={deleteActiveColumn}
            >
              − Col
            </TableButton>
          </div>
          <div {...stylex.props(styles.counts)}>
            <span>{rows.length} r</span>
            <span>{columns.length} c</span>
          </div>
        </div>
      )}
      <div {...stylex.props(s.tableStage, s.tableCanvasStage)}>
        <div
          {...viewportStyle}
          ref={viewportRef}
          role="grid"
          aria-label="Edit table"
          aria-busy={saving}
          aria-activedescendant={activeId}
          tabIndex={sheet ? -1 : 0}
          className={`nodrag nowheel ${viewportStyle.className ?? ""}`}
          onKeyDown={handleGridKey}
          onScroll={(event) => {
            const { scrollTop, scrollLeft } = event.currentTarget;
            const top = scrollTop > 0;
            const left = scrollLeft > 0;
            setScrolled((current) =>
              current.top === top && current.left === left
                ? current
                : { top, left },
            );
          }}
        >
          <table
            role="presentation"
            {...stylex.props(
              s.dataTable,
              styles.table,
              focused && styles.tableFocused,
            )}
          >
            <thead role="rowgroup">
              <tr role="row">
                <th
                  scope="col"
                  role="columnheader"
                  aria-label="Row number"
                  data-inline-table-index
                  {...stylex.props(
                    s.tableIndexHeader,
                    styles.index,
                    (scrolled.top || scrolled.left) &&
                      s.tableIndexHeaderScrolled,
                  )}
                >
                  #
                </th>
                {columns.map((column, col) => {
                  const active = cursor.kind === "header" && cursor.col === col;
                  const headerEdit =
                    active && edit?.on === "header" ? edit.draft : null;
                  const deleteButton = active && compact && canDeleteColumn;
                  return (
                    <th
                      id={cellId(-1, col)}
                      key={column.id}
                      scope="col"
                      role="columnheader"
                      aria-selected={active}
                      aria-keyshortcuts="Alt+ArrowDown"
                      ref={active ? activeCellRef : undefined}
                      {...stylex.props(
                        s.tableHeader,
                        styles.header,
                        scrolled.top && s.tableHeaderScrolled,
                        active && styles.headerActive,
                        active &&
                          scrolled.top &&
                          styles.headerActiveScrolled(STICKY_EDGE_SHADOW_COLOR),
                        deleteButton && styles.deleteHeader,
                      )}
                      onClick={(event) =>
                        pickCell(event, { kind: "header", col })
                      }
                      onDoubleClick={(event) =>
                        pickCell(event, { kind: "header", col }, true)
                      }
                    >
                      <div {...stylex.props(styles.headerControls)}>
                        <div
                          {...stylex.props(
                            styles.headerTitle,
                            focused && styles.headerTitleFocused,
                            deleteButton && styles.headerCompactTitle,
                          )}
                        >
                          {headerEdit ? (
                            <TextInput
                              ref={focusInput}
                              size="dense"
                              aria-label="Column title"
                              tabIndex={-1}
                              maxLength={1024}
                              value={headerEdit.title}
                              xstyle={[
                                styles.input,
                                styles.headerInput,
                                focused && styles.headerInputFocused,
                              ]}
                              onChange={(event) =>
                                dispatch({
                                  type: "draft",
                                  text: event.target.value,
                                })
                              }
                            />
                          ) : (
                            <span
                              title={column.title || column.id}
                              {...stylex.props(s.tableHeaderTitle)}
                            >
                              {column.title || column.id}
                            </span>
                          )}
                        </div>
                        <Select
                          size="dense"
                          block={false}
                          mono
                          aria-label={`Type for ${column.title || column.id}`}
                          aria-keyshortcuts="Alt+ArrowDown"
                          tabIndex={-1}
                          disabled={saving || Boolean(sheet)}
                          value={column.value_type}
                          options={TABLE_VALUE_TYPES.map((type) => ({
                            value: type,
                            label: type,
                          }))}
                          onFocus={() => {
                            if (!active)
                              dispatch({
                                type: "focus",
                                cursor: { kind: "header", col },
                              });
                          }}
                          xstyle={
                            focused
                              ? styles.typeSelectFocused
                              : styles.typeSelect
                          }
                          onValueChange={(next) => {
                            if (!isValueType(next)) return;
                            tableAction({
                              type: "set-column-type",
                              columnId: column.id,
                              value_type: next,
                            });
                            focusCell({ kind: "header", col });
                          }}
                        />
                      </div>
                      {deleteButton && (
                        <span {...stylex.props(styles.deleteButton)}>
                          <IconButton
                            size="2xs"
                            variant="ghost"
                            tabIndex={-1}
                            label="Delete column"
                            onClick={() => {
                              deleteActiveColumn();
                              focusWithoutScroll(viewportRef.current);
                            }}
                          >
                            <Trash2 size={11} />
                          </IconButton>
                        </span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((row, rowIndex) => (
                <tr role="row" key={rowIndex}>
                  <th
                    scope="row"
                    role="rowheader"
                    {...stylex.props(
                      s.tableIndexCell,
                      styles.index,
                      scrolled.left && s.tableIndexCellScrolled,
                    )}
                  >
                    {rowIndex + 1}
                  </th>
                  {columns.map((column, col) => {
                    const value = row[column.id] ?? null;
                    const active =
                      cursor.kind === "cell" &&
                      cursor.row === rowIndex &&
                      cursor.col === col;
                    const cellEdit =
                      active && edit?.on === "cell" ? edit.draft : null;
                    const boolean = column.value_type === "boolean";
                    const binary = column.value_type === "binary";
                    const dateWarning = hasTableDateWarning(
                      cellEdit?.text ?? value,
                      column.value_type,
                    );
                    const mismatch =
                      mismatches > 0 &&
                      !matchesTableColumnType(value, column.value_type);
                    const next: Cursor = { kind: "cell", row: rowIndex, col };
                    const cellLabel = `${column.title || column.id}, row ${rowIndex + 1}`;
                    return (
                      <td
                        id={cellId(rowIndex, col)}
                        key={column.id}
                        role="gridcell"
                        aria-selected={active}
                        aria-readonly={binary || saving}
                        ref={active ? activeCellRef : undefined}
                        aria-invalid={mismatch || undefined}
                        title={
                          mismatch
                            ? `Value does not match ${column.value_type}`
                            : dateWarning
                              ? "ISO date or time expected"
                              : undefined
                        }
                        {...stylex.props(
                          s.tableCell,
                          styles.cell,
                          focused && styles.cellFocused,
                          active && styles.cellActive,
                          (dateWarning || mismatch) && styles.dateWarning,
                          cellEdit?.error ? styles.invalidCell : null,
                        )}
                        onClick={(event) => pickCell(event, next)}
                        onDoubleClick={(event) => pickCell(event, next, true)}
                      >
                        {binary ? (
                          <span {...stylex.props(styles.binary)}>binary</span>
                        ) : boolean ? (
                          <>
                            <Checkbox
                              size="dense"
                              checked={value === true}
                              disabled={saving || Boolean(sheet)}
                              tabIndex={-1}
                              aria-label={cellLabel}
                              xstyle={styles.checkbox}
                              onCheckedChange={(checked) => {
                                if (cellEdit) {
                                  dispatch({
                                    type: "draft",
                                    text: String(checked),
                                  });
                                  dispatch({
                                    type: "commit_edit",
                                    then: "stay",
                                  });
                                } else {
                                  focusCell(next);
                                  dispatch({ type: "toggle_boolean" });
                                }
                              }}
                            />
                            {value === null && (
                              <span
                                {...stylex.props(
                                  s.tableCellNull,
                                  styles.booleanNull,
                                )}
                              >
                                null
                              </span>
                            )}
                            {mismatch && (
                              <span {...stylex.props(styles.booleanNull)}>
                                {formatCellInput(value)}
                              </span>
                            )}
                          </>
                        ) : cellEdit ? (
                          <TextInput
                            ref={focusInput}
                            size="dense"
                            tabIndex={-1}
                            aria-label={cellLabel}
                            aria-invalid={Boolean(cellEdit.error)}
                            title={cellEdit.error ?? undefined}
                            value={cellEdit.text}
                            xstyle={[
                              styles.input,
                              focused && styles.cellInputFocused,
                            ]}
                            onChange={(event) =>
                              dispatch({
                                type: "draft",
                                text: event.target.value,
                              })
                            }
                            onPaste={(event) => {
                              if (column.value_type !== "text") return;
                              const pasted =
                                event.clipboardData.getData("text");
                              if (!pasted.includes("\n")) return;
                              const {
                                value: draftText,
                                selectionStart,
                                selectionEnd,
                              } = event.currentTarget;
                              event.preventDefault();
                              dispatch({
                                type: "draft",
                                text:
                                  draftText.slice(0, selectionStart ?? 0) +
                                  pasted +
                                  draftText.slice(selectionEnd ?? 0),
                              });
                            }}
                          />
                        ) : value === null ? (
                          <span {...stylex.props(s.tableCellNull)}>null</span>
                        ) : (
                          formatCellInput(value)
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {sheet && (
          <div
            role="region"
            aria-label="Edit cell value"
            {...stylex.props(
              s.tableCellDetail,
              s.tableCanvasCellDetail,
              styles.sheet,
            )}
            onKeyDown={handleGridKey}
          >
            <div {...stylex.props(s.tableCellDetailHeader)}>
              <span>{sheet.as === "json" ? "JSON value" : "Text value"}</span>
              <span {...stylex.props(styles.actions)}>
                <TableButton
                  focused={focused}
                  onClick={() => dispatch({ type: "cancel_edit" })}
                >
                  Close
                </TableButton>
                <TableButton
                  focused={focused}
                  onClick={() =>
                    dispatch({ type: "commit_edit", then: "stay" })
                  }
                >
                  Apply
                </TableButton>
              </span>
            </div>
            <TextArea
              ref={focusInput}
              size="dense"
              mono
              tabIndex={-1}
              aria-label={sheet.as === "json" ? "JSON value" : "Text value"}
              aria-invalid={Boolean(sheet.error)}
              title={sheet.error ?? undefined}
              className="nodrag nowheel"
              value={sheet.text}
              xstyle={styles.sheetArea}
              onChange={(event) =>
                dispatch({ type: "draft", text: event.target.value })
              }
            />
          </div>
        )}
      </div>
      <div
        {...stylex.props(
          styles.bar,
          styles.footer,
          focused && styles.barFocused,
          focused && styles.footerFocused,
        )}
        title={status || undefined}
      >
        {compact && (
          <div {...stylex.props(styles.actions)}>
            {additions}
            {addColumn}
          </div>
        )}
        <span
          aria-live="polite"
          {...stylex.props(
            compact ? styles.hiddenStatus : styles.status,
            error ? styles.statusError : null,
          )}
        >
          {status}
        </span>
        <div {...stylex.props(styles.actions, styles.endActions)}>
          <TableButton focused={focused} disabled={saving} onClick={onCancel}>
            Cancel
          </TableButton>
          <TableButton
            focused={focused}
            primary
            disabled={saving || !dirty || mismatches > 0 || Boolean(draftError)}
            onClick={onSave}
          >
            Save
          </TableButton>
        </div>
      </div>
    </>
  );
}
