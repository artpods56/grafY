"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Field, TextInput } from "@/components/ui/field";
import { MultiSelect, Select } from "@/components/ui/select";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PortSchemaFieldState } from "./schema-fields";

/**
 * Fields that name something inside the answer format on an input port:
 * `SchemaArrayPickerField` names one list, `SchemaRepeatablePickerField`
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
function unavailableNotice(state: PortSchemaFieldState): string | null {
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

  let control: React.ReactElement;
  if (state.status === "ready") {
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

export interface SchemaRepeatablePickerFieldProps extends PickerProps {
  readonly value: unknown;
  readonly onChange: (value: string[]) => void;
}

/** The saved names, kept in order; anything that is not a string drops out. */
function savedNames(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** `a, b` → `["a", "b"]`; empty parts and repeats drop out. */
function parseNamesDraft(draft: string): string[] {
  const names: string[] = [];
  for (const part of draft.split(",")) {
    const name = part.trim();
    if (name !== "" && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The non-list fields of the connected answer format, chosen as many at a
 * time. A saved name the format no longer lists stays offered, marked, and
 * stays chosen until it is unchecked. With no listing the control is one
 * comma-separated row — the same names, typed, committed on blur or Enter.
 */
export function SchemaRepeatablePickerField({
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
}: SchemaRepeatablePickerFieldProps) {
  const saved = savedNames(value);
  const notice = unavailableNotice(state);

  const [draft, setDraft] = React.useState(saved.join(", "));
  const [synced, setSynced] = React.useState(saved);
  if (synced.join("\u0000") !== saved.join("\u0000")) {
    // A collaborator, an undo or the picker changed it: the row follows.
    setSynced(saved);
    setDraft(saved.join(", "));
  }

  let control: React.ReactElement;
  if (state.status === "ready") {
    const options = state.fields.repeatables.map((name) => ({
      value: name,
      label: name,
    }));
    for (const name of saved) {
      if (!state.fields.repeatables.includes(name)) {
        options.push({ value: name, label: `${name} (not in format)` });
      }
    }
    control = (
      <MultiSelect
        size={size}
        block
        value={saved}
        options={options}
        placeholder="None"
        disabled={readOnly}
        invalid={Boolean(issue)}
        aria-label={title}
        onValueChange={(next) => onChange(next)}
      />
    );
  } else {
    const commit = () => {
      const names = parseNamesDraft(draft);
      if (names.join("\u0000") !== saved.join("\u0000")) onChange(names);
    };
    control = (
      <TextInput
        size={size}
        type="text"
        value={draft}
        placeholder="Type field names, separated by commas"
        disabled={readOnly}
        spellCheck={false}
        autoComplete="off"
        aria-label={title}
        aria-invalid={Boolean(issue)}
        title={notice ?? undefined}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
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
