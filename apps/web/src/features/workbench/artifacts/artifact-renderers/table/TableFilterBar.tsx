"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Eye, EyeOff, ListFilterPlus, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, TextInput } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import type { ArtifactValueFilter, TableSchema } from "@/lib/api/contract";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { TableFiltersContext } from "./pane-filters";
import { makeFilter, MAX_FILTERS, takesList } from "./value-filters";

const s = stylex.create({
  bar: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 6,
    overflowX: "auto",
    padding: "4px 8px",
    borderBottom: `1px solid ${tokens.colorDivider}`,
    whiteSpace: "nowrap",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    backgroundColor: `color-mix(in srgb, ${tokens.colorAccent} 10%, transparent)`,
    borderRadius: tokens.radiusSm,
  },
  paused: {
    backgroundColor: tokens.colorSurfaceSunken,
    textDecoration: "line-through",
  },
  text: {
    maxWidth: "28ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  note: { color: tokens.colorMuted, fontSize: 12, flexShrink: 0 },
  actions: { display: "flex", justifyContent: "flex-end", gap: 8 },
});

type Op = ArtifactValueFilter["op"];
const labels: Record<Op, string> = {
  eq: "equals",
  ne: "does not equal",
  contains: "contains",
  in: "is one of",
  not_in: "is not one of",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
};
const operators = Object.entries(labels).map(([value, label]) => ({
  value,
  label,
}));

function valueText({ value }: ArtifactValueFilter) {
  if (!Array.isArray(value)) return String(value ?? "");
  if (
    value.some(
      (part) =>
        typeof part === "string" &&
        (!part || part !== part.trim() || /[,\n\[]/.test(part)),
    )
  )
    return JSON.stringify(value);
  return value.join(", ");
}

function FilterEditor({
  columns,
  initial,
  apply,
  close,
}: {
  columns: TableSchema["columns"];
  initial?: ArtifactValueFilter;
  apply: (next: ArtifactValueFilter) => void;
  close: () => void;
}) {
  const [id, setId] = React.useState(initial?.column ?? columns[0]?.id);
  const [op, setOp] = React.useState<Op>(initial?.op ?? "eq");
  const [text, setText] = React.useState(initial ? valueText(initial) : "");
  const column = columns.find((c) => c.id === id);
  const next = column && makeFilter(column, op, text);
  const list = takesList(op);
  const boolean = column?.value_type === "boolean";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent size="compact" onKeyDown={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>
            {initial ? "Edit column filter" : "Add column filter"}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <form
            className="grafy-dialog-stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (next) apply(next);
            }}
          >
            <Field label="Column">
              <Select
                value={id ?? null}
                placeholder="Choose a column"
                options={columns.map((c) => ({
                  value: c.id,
                  label:
                    c.title && c.title !== c.id ? `${c.title} (${c.id})` : c.id,
                }))}
                onValueChange={(value) => {
                  setId(value);
                  setText("");
                  setOp("eq");
                }}
              />
            </Field>
            <Field label="Condition">
              <Select
                value={op}
                options={operators.filter(
                  ({ value }) =>
                    !boolean ||
                    [
                      "eq",
                      "ne",
                      "in",
                      "not_in",
                      "is_empty",
                      "is_not_empty",
                    ].includes(value),
                )}
                onValueChange={(value) => setOp(value as Op)}
              />
            </Field>
            {op !== "is_empty" && op !== "is_not_empty" && (
              <Field
                label={list ? "Values" : "Value"}
                description={
                  list
                    ? "Separate up to 64 values with commas or paste a JSON array."
                    : undefined
                }
                error={
                  text && !next ? "Check the value and column type." : undefined
                }
              >
                {boolean && !list ? (
                  <Select
                    value={text || null}
                    options={[
                      { value: "true", label: "true" },
                      { value: "false", label: "false" },
                    ]}
                    onValueChange={setText}
                  />
                ) : (
                  <TextInput
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                )}
              </Field>
            )}
            <div {...stylex.props(s.actions)}>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!next}>
                Apply filter
              </Button>
            </div>
          </form>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

export function TableFilterBar({
  columns,
  observed,
  linked,
}: {
  columns: TableSchema["columns"];
  observed: readonly ArtifactValueFilter[];
  linked: boolean;
}) {
  const state = React.useContext(TableFiltersContext);
  const [editing, setEditing] = React.useState<number | null>(null);
  if (!state && !observed.length && !linked) return null;
  const filters = state?.filters ?? [];
  const label = (filter: ArtifactValueFilter) => {
    const title =
      columns.find((c) => c.id === filter.column)?.title || filter.column;
    return `${title} ${labels[filter.op]} ${valueText(filter)}`.trimEnd();
  };
  return (
    <div
      role="group"
      aria-label="Column filters"
      {...stylex.props(s.bar)}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {state && (
        <Button
          size="xs"
          variant="ghost"
          disabled={filters.length >= MAX_FILTERS || !columns.length}
          onClick={() => setEditing(filters.length)}
        >
          <ListFilterPlus size={14} /> Filter
        </Button>
      )}
      {linked && (
        <span
          {...stylex.props(s.note)}
          title="Only rows linked to the selection in another pane are shown."
        >
          Linked selection
        </span>
      )}
      {observed.map((filter, index) => (
        <span
          key={index}
          title={label(filter)}
          {...stylex.props(s.note, s.text)}
        >
          Session · {label(filter)}
        </span>
      ))}
      {state &&
        filters.map((filter, index) => {
          const paused = state.paused.has(index);
          const name = label(filter);
          return (
            <span key={index} {...stylex.props(s.chip, paused && s.paused)}>
              {state.toggle && (
                <IconButton
                  size="xs"
                  label={`${paused ? "Enable" : "Disable"} filter ${name}`}
                  onClick={() => state.toggle?.(index)}
                >
                  {paused ? <EyeOff size={13} /> : <Eye size={13} />}
                </IconButton>
              )}
              <Button
                size="xs"
                variant="ghost"
                title={name}
                aria-label={`Edit filter ${name}`}
                onClick={() => setEditing(index)}
              >
                <span {...stylex.props(s.text)}>{name}</span>
              </Button>
              <IconButton
                size="xs"
                label={`Remove filter ${name}`}
                onClick={() =>
                  state.change(filters.filter((_, i) => i !== index))
                }
              >
                <X size={13} />
              </IconButton>
            </span>
          );
        })}
      {state && filters.length > 0 && (
        <Button size="xs" variant="ghost" onClick={() => state.change([])}>
          Clear filters
        </Button>
      )}
      {state?.reset && (
        <Button size="xs" variant="ghost" onClick={state.reset}>
          Restore saved
        </Button>
      )}
      {state && editing !== null && (
        <FilterEditor
          columns={columns}
          initial={filters[editing]}
          close={() => setEditing(null)}
          apply={(next) => {
            const updated = [...filters];
            updated.splice(editing, 1, next);
            state.change(updated);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}
