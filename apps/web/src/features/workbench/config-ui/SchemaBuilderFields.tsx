"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TextArea } from "@/components/ui/field";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  SchemaFieldLine,
  SchemaFieldLineHeader,
} from "../artifacts/editors/SchemaFieldLine";
import {
  editSchemaBuilderFields,
  isMalformedSchemaBuilderFieldsValue,
  readSchemaBuilderFields,
  readSchemaBuilderRows,
  SCHEMA_BUILDER_TYPE_LABELS,
  schemaBuilderTypeChoice,
  type SchemaBuilderEdit,
  type SchemaBuilderTypeChoice,
} from "../authoring/schema-builder";
import { createUuid } from "../authoring/uuid";
import { SCHEMA_BUILDER_NOTE_ROWS } from "./field-footprints";

import type {
  BuilderEditorProps,
  InitialChoice,
} from "./schema-builder-editor";

const SchemaBuilderEditor = React.lazy(() => import("./SchemaBuilderEditor"));
const ROW = 25;
const MALFORMED_CONTAINER_PROBLEM =
  "Saved fields are malformed and could not be read.";

const s = stylex.create({
  list: { minWidth: 0 },
  /** On a card every line stands on one lattice row, so the card can count them. */
  listDense: { display: "grid", gridAutoRows: `${ROW}px` },
  lineDense: { minHeight: 0 },
  headerDense: { minHeight: 0, alignItems: "end", paddingBlockEnd: "3px" },
  /** Short of the row, so two lines never touch. */
  controlDense: { height: "22px" },
  /** The card lattice reserves the note's rows; its height is set beside stylex. */
  noteCellDense: { minHeight: 0, paddingBlockEnd: "3px" },
  noteDense: { height: "100%", minWidth: 0 },
  note: { marginBlockEnd: "8px" },
  foot: { display: "flex", alignItems: "center", gap: "6px", minWidth: 0 },
  malformed: { display: "grid", gap: "8px", minWidth: 0 },
  add: { flexShrink: 0, color: tokens.colorMuted },
  addDense: { fontSize: "9px" },
  problem: { color: tokens.colorDanger, fontSize: tokens.fontSizeXs },
  problemDense: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: "9px",
  },
});

/** The note stands on as many lattice rows as the shared footprint counts. */
const noteCellSpan = {
  gridRow: `span ${SCHEMA_BUILDER_NOTE_ROWS}`,
  height: `${SCHEMA_BUILDER_NOTE_ROWS * ROW}px`,
} satisfies React.CSSProperties;

const TYPE_OPTIONS = Object.entries(SCHEMA_BUILDER_TYPE_LABELS).map(
  ([value, label]) => ({ value: value as SchemaBuilderTypeChoice, label }),
);

interface FieldTextDraft {
  readonly name?: string;
  readonly description?: string;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Keeps keys pressed on controls inside the fields editor from bubbling to
 * window-level canvas shortcuts (so Delete, Backspace, or `F` on a checkbox,
 * button, or note toggle never deletes or opens the selected card). Escape and
 * Enter keep behaving normally, and modifier chords on non-text controls still
 * reach the workbench.
 */
function isolateEditorKeys(event: React.KeyboardEvent<HTMLElement>) {
  if (event.target === event.currentTarget) return;
  if (event.key === "Escape" || event.key === "Enter") return;
  if ((event.metaKey || event.ctrlKey) && !isEditableElement(event.target)) {
    return;
  }
  event.stopPropagation();
  event.nativeEvent.stopPropagation();
}

/**
 * The fields of a Schema Builder, one line each: the lines of the Answer format
 * editor, plus the two types that take a format from a port.
 *
 * Text edits (field names and notes) are held per field id and reapplied
 * against the latest stored fields on blur, Enter, unmount, or before any
 * structural action so a collaborator adding or wiring another field mid-edit
 * is never overwritten by a stale snapshot.
 */
export function SchemaBuilderFields({
  builder,
  title,
  value,
  dense,
  disabled,
  isNoteOpen,
  onNoteOpenChange,
  onChange,
}: {
  builder?: BuilderEditorProps;
  title: string;
  value: unknown;
  dense: boolean;
  disabled: boolean;
  isNoteOpen: (fieldId: string) => boolean;
  onNoteOpenChange: (fieldId: string, open: boolean) => void;
  onChange: (value: unknown) => void;
}) {
  const [editing, setEditing] = React.useState<InitialChoice | "all" | null>(
    null,
  );
  const [addedId, setAddedId] = React.useState<string | null>(null);
  const [drafts, setDrafts] = React.useState<
    Readonly<Record<string, FieldTextDraft>>
  >({});
  const draftsRef = React.useRef<Readonly<Record<string, FieldTextDraft>>>({});
  const latestValueRef = React.useRef(value);
  const latestOnChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    latestValueRef.current = value;
    latestOnChangeRef.current = onChange;
  });

  const setDraftField = React.useCallback(
    (id: string, key: "name" | "description", text: string) => {
      const current = draftsRef.current;
      const next: Record<string, FieldTextDraft> = {
        ...current,
        [id]: { ...current[id], [key]: text },
      };
      draftsRef.current = next;
      setDrafts(next);
    },
    [],
  );

  const clearDraftField = React.useCallback(
    (id: string, key: "name" | "description"): string | undefined => {
      const current = draftsRef.current;
      const entry = current[id];
      if (!entry || entry[key] === undefined) return undefined;
      const text = entry[key];
      const rest: FieldTextDraft =
        key === "name"
          ? entry.description !== undefined
            ? { description: entry.description }
            : {}
          : entry.name !== undefined
            ? { name: entry.name }
            : {};
      const next = { ...current };
      if (rest.name === undefined && rest.description === undefined) {
        delete next[id];
      } else {
        next[id] = rest;
      }
      draftsRef.current = next;
      setDrafts(next);
      return text;
    },
    [],
  );

  const commitTextDraft = React.useCallback(
    (id: string, key: "name" | "description") => {
      const text = clearDraftField(id, key);
      if (text === undefined) return;
      const base = latestValueRef.current;
      if (isMalformedSchemaBuilderFieldsValue(base)) return;
      const currentField = readSchemaBuilderFields(base).find(
        (candidate) => candidate.id === id,
      );
      if (!currentField) return;
      if (key === "name" && currentField.name === text) return;
      if (key === "description" && currentField.description === text) return;
      const change: SchemaBuilderEdit =
        key === "name"
          ? { type: "rename", id, name: text }
          : { type: "describe", id, description: text };
      const next = editSchemaBuilderFields(base, change);
      latestValueRef.current = next;
      latestOnChangeRef.current(next);
    },
    [clearDraftField],
  );

  const takePendingDrafts = React.useCallback(
    (
      base: unknown,
      {
        skipId,
        updateState = true,
      }: { skipId?: string; updateState?: boolean } = {},
    ): { next: unknown; changed: boolean } => {
      const entries = Object.entries(draftsRef.current);
      if (entries.length === 0) return { next: base, changed: false };
      draftsRef.current = {};
      if (updateState) setDrafts({});
      if (isMalformedSchemaBuilderFieldsValue(base)) {
        return { next: base, changed: false };
      }
      let current = base;
      let changed = false;
      for (const [id, entry] of entries) {
        if (id === skipId) continue;
        const live = readSchemaBuilderFields(current).find(
          (candidate) => candidate.id === id,
        );
        if (!live) continue;
        if (entry.name !== undefined && live.name !== entry.name) {
          current = editSchemaBuilderFields(current, {
            type: "rename",
            id,
            name: entry.name,
          });
          changed = true;
        }
        if (
          entry.description !== undefined &&
          live.description !== entry.description
        ) {
          current = editSchemaBuilderFields(current, {
            type: "describe",
            id,
            description: entry.description,
          });
          changed = true;
        }
      }
      return { next: current, changed };
    },
    [],
  );

  // Leaving the canvas or closing the View mid-edit still saves pending text.
  React.useEffect(
    () => () => {
      const { next, changed } = takePendingDrafts(latestValueRef.current, {
        updateState: false,
      });
      if (changed) {
        latestValueRef.current = next;
        latestOnChangeRef.current(next);
      }
    },
    [takePendingDrafts],
  );

  const editImmediate = React.useCallback(
    (change: SchemaBuilderEdit) => {
      const base = latestValueRef.current;
      if (isMalformedSchemaBuilderFieldsValue(base)) return;
      const skipId = change.type === "remove" ? change.id : undefined;
      const { next: flushed } = takePendingDrafts(base, { skipId });
      const next = editSchemaBuilderFields(flushed, change);
      latestValueRef.current = next;
      latestOnChangeRef.current(next);
    },
    [takePendingDrafts],
  );

  if (isMalformedSchemaBuilderFieldsValue(value)) {
    return (
      <div
        role="group"
        aria-label={title}
        onKeyDown={isolateEditorKeys}
        {...stylex.props(s.list, dense && s.listDense)}
      >
        {dense ? (
          <div {...stylex.props(s.foot)}>
            <Button
              className="nodrag"
              size="xs"
              variant="ghost"
              xstyle={[s.add, s.addDense]}
              disabled={disabled}
              onClick={() => onChange([])}
            >
              Reset fields
            </Button>
            <span
              role="alert"
              title={MALFORMED_CONTAINER_PROBLEM}
              {...stylex.props(s.problem, s.problemDense)}
            >
              {MALFORMED_CONTAINER_PROBLEM}
            </span>
          </div>
        ) : (
          <div {...stylex.props(s.malformed)}>
            <div role="alert" {...stylex.props(s.problem)}>
              {MALFORMED_CONTAINER_PROBLEM}
            </div>
            <div {...stylex.props(s.foot)}>
              <Button
                className="nodrag"
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => onChange([])}
              >
                Reset fields
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const rows = readSchemaBuilderRows(value);
  // A field just added has no name yet. It is not called wrong for that.
  const problemOf = (row: (typeof rows)[number]) =>
    row.field.id === addedId ? null : row.problem;
  const firstProblem = rows.map(problemOf).find((problem) => problem !== null);
  return (
    <div
      role="group"
      aria-label={title}
      onKeyDown={isolateEditorKeys}
      {...stylex.props(s.list, dense && s.listDense)}
    >
      {rows.length > 0 ? (
        <SchemaFieldLineHeader
          dense={dense}
          xstyle={dense ? s.headerDense : undefined}
        />
      ) : null}
      {rows.map((row, index) => {
        const { field } = row;
        const draft = drafts[field.id];
        const shownName = draft?.name ?? field.name;
        const shownDescription = draft?.description ?? field.description;
        const label = shownName || `field ${index + 1}`;
        const problem = problemOf(row) ?? undefined;
        const noteOpen = isNoteOpen(field.id);
        return (
          <React.Fragment key={field.id}>
            <SchemaFieldLine
              label={label}
              name={shownName}
              type={schemaBuilderTypeChoice(field)}
              typeOptions={TYPE_OPTIONS}
              required={field.required}
              note={shownDescription}
              noteOpen={noteOpen}
              error={problem}
              index={index}
              last={index === rows.length - 1}
              dense={dense}
              disabled={disabled}
              added={addedId === field.id}
              onLeaveAdded={() => setAddedId(null)}
              xstyle={dense ? s.lineDense : undefined}
              controlXstyle={dense ? s.controlDense : undefined}
              onRename={(name) => setDraftField(field.id, "name", name)}
              onRenameCommit={() => commitTextDraft(field.id, "name")}
              onType={(choice) => {
                if (builder && /^(list:)?(enum|ref|object)$/.test(choice)) {
                  setEditing({ id: field.id, choice });
                  return;
                }
                editImmediate({ type: "type", id: field.id, choice });
              }}
              onRequired={(required) =>
                editImmediate({ type: "required", id: field.id, required })
              }
              onToggleNote={() => {
                if (noteOpen) commitTextDraft(field.id, "description");
                onNoteOpenChange(field.id, !noteOpen);
              }}
              onMove={(direction) =>
                editImmediate({ type: "move", id: field.id, direction })
              }
              onRemove={() => editImmediate({ type: "remove", id: field.id })}
            />
            {problem && !dense ? (
              <div {...stylex.props(s.problem)}>{problem}</div>
            ) : null}
            {noteOpen ? (
              <div
                style={dense ? noteCellSpan : undefined}
                {...stylex.props(dense ? s.noteCellDense : undefined)}
              >
                <TextArea
                  className="nodrag nowheel"
                  size={dense ? "dense" : "md"}
                  rows={2}
                  xstyle={dense ? s.noteDense : s.note}
                  aria-label={`Note text for ${label}`}
                  placeholder="A short hint for this field. Longer rules go in Instructions."
                  autoFocus
                  value={shownDescription}
                  disabled={disabled}
                  onChange={(event) =>
                    setDraftField(field.id, "description", event.target.value)
                  }
                  onBlur={() => commitTextDraft(field.id, "description")}
                />
              </div>
            ) : null}
          </React.Fragment>
        );
      })}
      <div {...stylex.props(s.foot)}>
        <Button
          className="nodrag"
          size={dense ? "xs" : "sm"}
          variant="ghost"
          xstyle={[s.add, dense && s.addDense]}
          disabled={disabled}
          onClick={() => {
            const id = createUuid();
            setAddedId(id);
            editImmediate({ type: "add", id });
          }}
        >
          <Plus size={dense ? 10 : 12} />
          Add field
        </Button>
        {builder ? (
          <Button
            className="nodrag"
            size={dense ? "xs" : "sm"}
            variant="secondary"
            xstyle={dense ? s.addDense : undefined}
            disabled={disabled}
            onClick={() => setEditing("all")}
          >
            Edit or import schema
          </Button>
        ) : null}
        {editing && builder && !disabled ? (
          <React.Suspense fallback={null}>
            <SchemaBuilderEditor
              {...builder}
              initial={editing === "all" ? undefined : editing}
              onClose={() => setEditing(null)}
            />
          </React.Suspense>
        ) : null}
        {dense && firstProblem ? (
          <span
            title={firstProblem}
            {...stylex.props(s.problem, s.problemDense)}
          >
            {firstProblem}
          </span>
        ) : null}
      </div>
    </div>
  );
}
