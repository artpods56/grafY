"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Field, TextInput } from "@/components/ui/field";
import { MultiSelect, Select } from "@/components/ui/select";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { resolveColumnId } from "./ColumnPickerField";
import type { PortTableColumnState } from "./table-columns";
import type { PortSchemaFieldState } from "./schema-fields";

/**
 * Fields that name something inside the answer format on an input port:
 * `SchemaArrayPickerField` names one list, `PortMultiPickerField`
 * names fields beside it. Both read the format the way a column picker reads
 * a table — from what the producer step stored, never by running it — and
 * both keep taking a typed name when no listing is available, so a saved
 * value survives an unconnected port, an unrun step, or an unreadable format.
 */

const s = stylex.create({
  root: {
    display: "grid",
    gap: "4px",
    minWidth: 0,
  },
  /** Why the list is unavailable, under an md control; a tooltip in dense. */
  notice: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
});

/** Why the listing is missing, in the person's terms. */
function unavailableNotice(
  state: PortSchemaFieldState | PortTableColumnState,
): string | null {
  switch (state.status) {
    case "unconnected":
      return `Connect ${state.portLabel} to list its fields`;
    case "not_run":
      return `Run ${state.sourceLabel} to list its fields`;
    case "loading":
      return "Loading fields…";
    case "error":
      return state.message;
    case "ready":
      return null;
  }
}

interface PickerProps {
  /** `"dense"` for compact 25px Canvas cards; `"md"` for the Stage's pane. */
  readonly size: "dense" | "md";
  readonly title: string;
  /** Label rendered by `Field` (pass `undefined` if the host wraps in one). */
  readonly label?: React.ReactNode;
  readonly labelAside?: React.ReactNode;
  readonly description?: string;
  readonly issue?: string;
  readonly readOnly?: boolean;
  readonly state: PortSchemaFieldState;
  readonly xstyle?: stylex.StyleXStyles;
}

export interface SchemaArrayPickerFieldProps extends PickerProps {
  readonly value: unknown;
  /** What naming nothing means, e.g. "Document" or "Source row". */
  readonly noneLabel?: string;
  readonly onChange: (value: string) => void;
}

/**
 * One list of the connected answer format, chosen by name. Picking the
 * `noneLabel` choice writes the empty string; a saved name the format no
 * longer lists stays visible, marked, and stays the value until it is
 * changed. With no listing the control is the text field it always was.
 */
export function SchemaArrayPickerField({
  size,
  title,
  label,
  labelAside,
  description,
  value,
  noneLabel,
  issue,
  readOnly = false,
  state,
  xstyle,
  onChange,
}: SchemaArrayPickerFieldProps) {
  const saved = typeof value === "string" ? value : "";
  const notice = unavailableNotice(state);
  const placeholder = noneLabel
    ? `${noneLabel} (or type a list name)`
    : "Type a list name";

  // Keep a focused fallback text input mounted until blur/Enter finishes so
  // loading completion cannot drop an in-progress typed edit inside CommitOnBlur.
  const [editingText, setEditingText] = React.useState(false);

  let control: React.ReactElement;
  if (state.status === "ready" && !editingText) {
    const options = [
      { value: "", label: noneLabel ?? "None" },
      ...state.fields.arrays.map((name) => ({ value: name, label: name })),
    ];
    if (saved !== "" && !state.fields.arrays.includes(saved)) {
      options.splice(1, 0, {
        value: saved,
        label: `${saved} (not in format)`,
      });
    }
    control = (
      <Select
        size={size}
        block
        value={saved}
        options={options}
        disabled={readOnly}
        invalid={Boolean(issue)}
        aria-label={title}
        onValueChange={(next) => onChange(next)}
      />
    );
  } else {
    control = (
      <TextInput
        size={size}
        type="text"
        value={saved}
        placeholder={placeholder}
        disabled={readOnly}
        spellCheck={false}
        autoComplete="off"
        aria-label={title}
        aria-invalid={Boolean(issue)}
        title={notice ?? undefined}
        onFocus={() => setEditingText(true)}
        onBlur={() => setEditingText(false)}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    );
  }

  const mdNotice =
    size === "md" && notice !== null ? (
      <p data-schema-fields-notice="" {...stylex.props(s.notice)}>
        {notice}
      </p>
    ) : null;

  if (label === undefined) {
    return (
      <div {...stylex.props(s.root, xstyle)}>
        {control}
        {mdNotice}
      </div>
    );
  }
  return (
    <Field
      size={size}
      label={label}
      aside={labelAside}
      description={description}
      error={size === "dense" ? undefined : issue}
      xstyle={xstyle}
    >
      {control}
      {mdNotice}
    </Field>
  );
}

export interface PortMultiPickerFieldProps extends Omit<PickerProps, "state"> {
  readonly state: PortSchemaFieldState | PortTableColumnState;
  readonly value: unknown;
  readonly onChange: (value: string[]) => void;
}

/** The saved names, kept in order; anything that is not a string drops out. */
function savedNames(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function needsQuoting(name: string): boolean {
  return (
    name === "" ||
    name !== name.trim() ||
    name.includes(",") ||
    name.startsWith('"')
  );
}

/**
 * Reversible single-row format for repeatable names: ordinary names read as
 * `title, author`, while names containing commas, surrounding spaces, or a
 * leading quote are JSON-quoted so round-tripping never loses them.
 */
export function formatNamesDraft(names: readonly string[]): string {
  return names
    .map((name) => (needsQuoting(name) ? JSON.stringify(name) : name))
    .join(", ");
}

/** Parses `formatNamesDraft` back into field names without corrupting quoted entries. */
export function parseNamesDraft(draft: string): string[] {
  const names: string[] = [];
  let index = 0;
  const length = draft.length;

  const pushUnique = (name: string) => {
    if (name !== "" && !names.includes(name)) names.push(name);
  };

  while (index < length) {
    while (
      index < length &&
      (draft[index] === "," || draft[index] === " " || draft[index] === "\t")
    ) {
      index += 1;
    }
    if (index >= length) break;

    if (draft[index] === '"') {
      let end = index + 1;
      let escaped = false;
      let closed = false;
      while (end < length) {
        const ch = draft[end];
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          closed = true;
          end += 1;
          break;
        }
        end += 1;
      }
      if (closed) {
        const token = draft.slice(index, end);
        try {
          const parsed: unknown = JSON.parse(token);
          if (typeof parsed === "string") pushUnique(parsed);
        } catch {
          pushUnique(token.slice(1, -1));
        }
        index = end;
        while (index < length && draft[index] !== ",") index += 1;
        continue;
      }
    }

    let end = index;
    while (end < length && draft[end] !== ",") end += 1;
    pushUnique(draft.slice(index, end).trim());
    index = end + 1;
  }

  return names;
}

/**
 * Columns of a table or fields of an answer format, chosen as many at a
 * time. A saved name the format no longer lists stays offered, marked, and
 * stays chosen until it is unchecked. With no listing the control is one
 * reversible comma-separated row — committed on blur or Enter only when edited.
 */
export function PortMultiPickerField({
  size,
  title,
  label,
  labelAside,
  description,
  value,
  issue,
  readOnly = false,
  state,
  xstyle,
  onChange,
}: PortMultiPickerFieldProps) {
  const saved = savedNames(value);
  const formattedSaved = formatNamesDraft(saved);
  const notice = unavailableNotice(state);

  const [editSession, setEditSession] = React.useState<{
    readonly draft: string;
    readonly dirty: boolean;
  } | null>(null);

  let control: React.ReactElement;
  if (state.status === "ready" && editSession === null) {
    const options =
      "columns" in state
        ? state.columns.map(({ id, title }) => ({
            value: id,
            label: title === id ? title : `${title} (${id})`,
          }))
        : state.fields.repeatables.map((name) => ({
            value: name,
            label: name,
          }));
    const selected = [
      ...new Set(
        "columns" in state
          ? saved.map((name) => resolveColumnId(state.columns, name) ?? name)
          : saved,
      ),
    ];
    const known = new Set(options.map((option) => option.value));
    for (const name of selected) {
      if (!known.has(name)) {
        const label =
          "columns" in state
            ? `${name} (not in table)`
            : `${name} (not in format)`;
        options.push({ value: name, label });
      }
    }
    control = (
      <MultiSelect
        size={size}
        block
        value={selected}
        options={options}
        placeholder="None"
        disabled={readOnly}
        invalid={Boolean(issue)}
        aria-label={title}
        onValueChange={(next) => onChange(next)}
      />
    );
  } else {
    const currentDraft = editSession ? editSession.draft : formattedSaved;
    const commit = (closeSession: boolean) => {
      if (editSession?.dirty) {
        const names = parseNamesDraft(editSession.draft);
        if (names.join("\u0000") !== saved.join("\u0000")) onChange(names);
      }
      if (closeSession) setEditSession(null);
      else if (editSession?.dirty) {
        setEditSession({ draft: editSession.draft, dirty: false });
      }
    };
    control = (
      <TextInput
        size={size}
        type="text"
        value={currentDraft}
        placeholder="Type field names, separated by commas"
        disabled={readOnly}
        spellCheck={false}
        autoComplete="off"
        aria-label={title}
        aria-invalid={Boolean(issue)}
        title={notice ?? undefined}
        onFocus={() =>
          setEditSession(
            (current) => current ?? { draft: formattedSaved, dirty: false },
          )
        }
        onChange={(event) =>
          setEditSession({ draft: event.currentTarget.value, dirty: true })
        }
        onBlur={() => commit(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(state.status === "ready");
          }
        }}
      />
    );
  }

  const mdNotice =
    size === "md" && notice !== null ? (
      <p data-schema-fields-notice="" {...stylex.props(s.notice)}>
        {notice}
      </p>
    ) : null;

  if (label === undefined) {
    return (
      <div {...stylex.props(s.root, xstyle)}>
        {control}
        {mdNotice}
      </div>
    );
  }
  return (
    <Field
      size={size}
      label={label}
      aside={labelAside}
      description={description}
      error={size === "dense" ? undefined : issue}
      xstyle={xstyle}
    >
      {control}
      {mdNotice}
    </Field>
  );
}
