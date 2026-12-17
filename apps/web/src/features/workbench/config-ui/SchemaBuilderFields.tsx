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
  readSchemaBuilderRows,
  SCHEMA_BUILDER_TYPE_LABELS,
  schemaBuilderTypeChoice,
  type SchemaBuilderEdit,
  type SchemaBuilderTypeChoice,
} from "../authoring/schema-builder";
import { createUuid } from "../authoring/uuid";
import { SCHEMA_BUILDER_NOTE_ROWS } from "./field-footprints";

const ROW = 25;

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

/**
 * The fields of a Schema Builder, one line each: the lines of the Answer format
 * editor, plus the two types that take a format from a port.
 */
export function SchemaBuilderFields({
  title,
  value,
  dense,
  disabled,
  isNoteOpen,
  onNoteOpenChange,
  onChange,
}: {
  title: string;
  value: unknown;
  dense: boolean;
  disabled: boolean;
  isNoteOpen: (fieldId: string) => boolean;
  onNoteOpenChange: (fieldId: string, open: boolean) => void;
  onChange: (value: unknown) => void;
}) {
  const [addedId, setAddedId] = React.useState<string | null>(null);
  const rows = readSchemaBuilderRows(value);
  // A field just added has no name yet. It is not called wrong for that.
  const problemOf = (row: (typeof rows)[number]) =>
    row.field.id === addedId ? null : row.problem;
  const firstProblem = rows.map(problemOf).find((problem) => problem !== null);
  const edit = (change: SchemaBuilderEdit) =>
    onChange(editSchemaBuilderFields(value, change));
  return (
    <div
      role="group"
      aria-label={title}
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
        const label = field.name || `field ${index + 1}`;
        const problem = problemOf(row) ?? undefined;
        const noteOpen = isNoteOpen(field.id);
        return (
          <React.Fragment key={field.id}>
            <SchemaFieldLine
              label={label}
              name={field.name}
              type={schemaBuilderTypeChoice(field)}
              typeOptions={TYPE_OPTIONS}
              required={field.required}
              note={field.description}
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
              onRename={(name) => edit({ type: "rename", id: field.id, name })}
              onType={(choice) => edit({ type: "type", id: field.id, choice })}
              onRequired={(required) =>
                edit({ type: "required", id: field.id, required })
              }
              onToggleNote={() => onNoteOpenChange(field.id, !noteOpen)}
              onMove={(direction) =>
                edit({ type: "move", id: field.id, direction })
              }
              onRemove={() => edit({ type: "remove", id: field.id })}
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
                  value={field.description}
                  disabled={disabled}
                  onChange={(event) =>
                    edit({
                      type: "describe",
                      id: field.id,
                      description: event.target.value,
                    })
                  }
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
            edit({ type: "add", id });
          }}
        >
          <Plus size={dense ? 10 : 12} />
          Add field
        </Button>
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
