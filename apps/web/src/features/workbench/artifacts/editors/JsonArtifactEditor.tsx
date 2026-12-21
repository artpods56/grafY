"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Field, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import {
  isStoredNumber,
  jsonNumberError,
  parseLosslessJson,
  stringifyLosslessJson,
} from "@/lib/lossless-json";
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
    minHeight: "16rem",
    resize: "vertical",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  },
});

export function prettyJson(value: unknown): string {
  try {
    return stringifyLosslessJson(value, 2) ?? "";
  } catch {
    return "";
  }
}

export function parseJsonObject(
  text: string,
  original?: Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const parsed = parseLosslessJson(text);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      isStoredNumber(parsed)
    ) {
      return {
        ok: false,
        error: "JSON must be an object, not an array or value.",
      };
    }
    if (original) {
      const error = jsonNumberError(parsed, original);
      if (error) return { ok: false, error };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "This is not valid JSON.",
    };
  }
}

export function JsonArtifactEditor({
  initialPayload,
  saving = false,
  error = null,
  onSave,
  onCancel,
  onDraftChange,
}: ArtifactEditorProps) {
  // The dialog echoes every valid draft back as initialPayload. Keep the
  // original tokens and Reset target stable for this editor session.
  const [original] = React.useState(initialPayload);
  const initialText = React.useMemo(() => prettyJson(original), [original]);
  const [{ text, parsed }, setDraft] = React.useState(() => ({
    text: initialText,
    parsed: parseJsonObject(initialText, original),
  }));

  const update = (next: string) => {
    const result = parseJsonObject(next, original);
    setDraft({ text: next, parsed: result });
    if (result.ok) onDraftChange?.(result.value);
  };

  return (
    <div {...stylex.props(s.root)}>
      <Field
        label="JSON"
        error={parsed.ok ? undefined : parsed.error}
        description={
          parsed.ok ? "An object the artifact stores as-is." : undefined
        }
      >
        <TextArea
          mono
          rows={16}
          value={text}
          spellCheck={false}
          aria-invalid={!parsed.ok}
          xstyle={s.editor}
          onChange={(event) => update(event.target.value)}
        />
      </Field>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <ArtifactEditorActions
        saving={saving}
        saveDisabled={!parsed.ok}
        onReset={() => update(initialText)}
        onCancel={onCancel}
        onSave={() => {
          if (parsed.ok) void onSave(parsed.value);
        }}
      />
    </div>
  );
}
