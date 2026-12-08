"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Field, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ArtifactEditorActions } from "./editor-actions";
import type { ArtifactEditorProps } from "./types";

const s = stylex.create({
  root: {
    display: "grid",
    gap: tokens.space3,
    minHeight: 0,
  },
  editor: {
    minHeight: "12rem",
    resize: "vertical",
  },
  // The Review reading pane: the textarea takes the pane the reading view
  // held, at the same type size and measure, so editing is the reading with
  // a caret, not a form field a fraction of the size.
  rootReading: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space3,
    height: "100%",
    minHeight: 0,
    maxWidth: "72ch",
    width: "100%",
    marginInline: "auto",
    paddingInline: tokens.space5,
    paddingBlock: tokens.space4,
    boxSizing: "border-box",
  },
  fieldReading: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    flexGrow: 1,
    minHeight: 0,
  },
  editorReading: {
    height: "100%",
    minHeight: 0,
    resize: "none",
    fontSize: tokens.fontSizeReading,
    lineHeight: 1.6,
  },
});

export function textPayloadValue(
  payload: Record<string, unknown>,
  field: "value" | "markdown",
): string {
  const value = payload[field];
  return typeof value === "string" ? value : "";
}

export function textCounts(value: string): {
  characters: number;
  lines: number;
} {
  return {
    characters: value.length,
    lines: value.length === 0 ? 1 : value.split("\n").length,
  };
}

export function TextArtifactEditor({
  artifactType,
  surface = "dialog",
  initialPayload,
  saving = false,
  error = null,
  onSave,
  onCancel,
  onDraftChange,
}: ArtifactEditorProps) {
  // `text.markdown` names its string `markdown`; `scalar.text` names it `value`.
  const field = artifactType === "text.markdown" ? "markdown" : "value";
  const reading = surface === "reading";
  const initialValue = textPayloadValue(initialPayload, field);
  const [value, setValue] = React.useState(initialValue);
  const counts = textCounts(value);

  const update = (next: string) => {
    setValue(next);
    onDraftChange?.({ [field]: next });
  };

  return (
    <div {...stylex.props(reading ? s.rootReading : s.root)}>
      <Field
        label="Text"
        aside={`${counts.characters} characters · ${counts.lines} ${counts.lines === 1 ? "line" : "lines"}`}
        xstyle={reading ? s.fieldReading : undefined}
      >
        <TextArea
          rows={12}
          value={value}
          xstyle={reading ? s.editorReading : s.editor}
          onChange={(event) => update(event.target.value)}
        />
      </Field>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <ArtifactEditorActions
        saving={saving}
        onReset={() => update(initialValue)}
        onCancel={onCancel}
        onSave={() => void onSave({ [field]: value })}
      />
    </div>
  );
}
