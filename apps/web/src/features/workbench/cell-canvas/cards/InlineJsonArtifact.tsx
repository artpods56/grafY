"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import { createArtifact, createdArtifactToRef } from "@/lib/api/artifacts";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
} from "../../artifacts/artifact-renderers/card-text";
import { CardTextBody } from "../../artifacts/artifact-renderers/card-text-body";
import {
  INITIAL_INLINE_TEXT_EDIT_SESSION,
  jsonValueKey,
  reduceInlineTextEditSession,
} from "../../artifacts/artifact-renderers/inline-text-edit-session";
import {
  parseJsonObject,
  prettyJson,
} from "../../artifacts/editors/JsonArtifactEditor";
import { useReportDraft } from "../../config-ui/CommitOnBlur";
import { stopCardDrag } from "./CellOperatorCard";
import { InlineEditFooter } from "./InlineEditFooter";
import type { InlineArtifactProps } from "./inline-artifact-editing";

const x = stylex.create({
  root: {
    boxSizing: "border-box",
    height: "100%",
    paddingBlock: "8px",
    paddingInline: "10px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    overflow: "hidden",
  },
  preview: { minHeight: 0, flexGrow: 1, display: "flex", overflow: "hidden" },
  area: {
    boxSizing: "border-box",
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    backgroundColor: "transparent",
    color: tokens.colorText,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "10px",
    lineHeight: 1.5,
    whiteSpace: "pre",
    overflowWrap: "normal",
    tabSize: 2,
    overflow: "auto",
    resize: "none",
  },
});

export function InlineJsonArtifact({
  cardTitle,
  workspaceId,
  artifact,
  plateHeight,
  selected,
  canEditInline,
  editing = false,
  punched = false,
  onEditingChange,
  onSaveArtifact,
}: InlineArtifactProps) {
  const { data } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, cardTextLimit(artifact)),
    fetchCardText,
    { revalidateIfStale: false },
  );
  const truncated = data?.truncated === true;
  const storedPayload = React.useMemo(
    () => (data && !truncated ? parseJsonObject(data.text) : null),
    [data, truncated],
  );
  const storedText = React.useMemo(
    () => (storedPayload?.ok ? prettyJson(storedPayload.value) : null),
    [storedPayload],
  );
  const [session, dispatch] = useEffectReducer(
    reduceInlineTextEditSession,
    INITIAL_INLINE_TEXT_EDIT_SESSION,
    (effect, send) => {
      void createArtifact(effect.workspaceId, {
        artifact_type: effect.artifact.artifact_type,
        schema_version: effect.artifact.schema_version,
        payload: effect.payload,
        derived_from_artifact_id: effect.artifact.artifact_id,
      }).then(
        (created) => {
          const nextRef = createdArtifactToRef(created);
          send({ type: "saved", effect, nextArtifactId: nextRef.artifact_id });
          onSaveArtifact?.(nextRef);
        },
        (failure: unknown) =>
          send({
            type: "save_failed",
            effect,
            message:
              failure instanceof Error
                ? failure.message
                : "Could not save JSON.",
          }),
      );
    },
  );

  React.useEffect(() => {
    if (storedText !== null)
      dispatch({ type: "synced", artifactId: artifact.artifact_id });
  }, [artifact.artifact_id, storedText, dispatch]);

  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const skipNextBlur = React.useRef(false);
  const saving = session.kind === "saving";
  const draft =
    session.kind !== "idle" && session.artifactId === artifact.artifact_id
      ? session
      : null;
  const lastSaved =
    session.kind === "idle" &&
    session.lastSaved?.artifactId === artifact.artifact_id
      ? session.lastSaved.text
      : null;
  const savedText = React.useMemo(() => {
    if (lastSaved === null) return null;
    const saved = parseJsonObject(lastSaved);
    return saved.ok ? prettyJson(saved.value) : null;
  }, [lastSaved]);
  const baseText = draft?.initialText ?? savedText ?? storedText;
  const editable = canEditInline && baseText !== null && !truncated;
  const showEditor = editable && (selected || editing || draft !== null);
  const [focused, setFocused] = React.useState(false);
  // A removed editor reports no blur.
  if (focused && !showEditor) setFocused(false);
  // Saving the Project while the words are only here would pause editing.
  useReportDraft(focused || saving || draft !== null);
  const text = draft?.draftText ?? baseText ?? "";
  const base = React.useMemo(() => {
    if (baseText === null) return null;
    const result = parseJsonObject(baseText);
    return result.ok ? result.value : null;
  }, [baseText]);
  const parsed = React.useMemo(
    () => parseJsonObject(text, base ?? undefined),
    [text, base],
  );
  const baseKey = React.useMemo(() => base && jsonValueKey(base), [base]);
  const semanticDirty =
    draft !== null &&
    text !== baseText &&
    parsed.ok &&
    jsonValueKey(parsed.value) !== baseKey;
  const parseError = parsed.ok ? null : parsed.error;
  const error =
    parseError ?? (session.kind === "editing" ? session.error : null);
  const blocked = !canEditInline || truncated || storedPayload?.ok === false;

  React.useEffect(() => {
    if (!editing) return;
    if (blocked) {
      onEditingChange?.(false);
      return;
    }
    textareaRef.current?.focus({ preventScroll: true });
  }, [blocked, editing, onEditingChange, showEditor]);

  if (!showEditor) {
    return (
      <div {...stylex.props(x.root)}>
        <div {...stylex.props(x.preview)}>
          <CardTextBody
            height={plateHeight}
            interactive={selected}
            wrap={false}
          >
            {baseText ?? data?.text}
          </CardTextBody>
        </div>
        {truncated ? (
          <InlineEditFooter
            status="Too large to edit here"
            gripClear={!punched}
          />
        ) : null}
      </div>
    );
  }

  const change = (next: string) =>
    dispatch({
      type: "change",
      artifactId: artifact.artifact_id,
      initialText: baseText,
      text: next,
    });
  const commit = () => {
    if (saving || !parsed.ok) return;
    if (semanticDirty) {
      dispatch({ type: "save", workspaceId, artifact, payload: parsed.value });
    } else {
      dispatch({ type: "cancel" });
      onEditingChange?.(false);
    }
  };
  const cancel = () => {
    if (saving) return;
    const area = textareaRef.current;
    if (area && document.activeElement === area) {
      skipNextBlur.current = true;
      area.blur();
    }
    dispatch({ type: "cancel" });
    onEditingChange?.(false);
  };
  const format = () => {
    if (!parsed.ok || saving) return;
    const formatted = prettyJson(parsed.value);
    if (formatted !== text) change(formatted);
  };
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  const status =
    error ?? (saving ? "Saving…" : semanticDirty ? "Unsaved" : null);
  const area = stylex.props(x.area);

  return (
    <div
      {...stylex.props(x.root)}
      onPointerDown={stopCardDrag}
      onDoubleClick={stop}
      onCopy={stop}
      onCut={stop}
      onPaste={stop}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.defaultPrevented) stop(event);
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props -- The rule uses role metadata that predates aria-description. */}
      <textarea
        ref={textareaRef}
        {...area}
        className={`nodrag nowheel ${area.className ?? ""}`}
        aria-label={`Edit ${cardTitle}`}
        aria-description="Tab indents. Shift Tab leaves the editor."
        aria-invalid={!!parseError}
        value={text}
        readOnly={saving}
        spellCheck={false}
        autoComplete="off"
        wrap="off"
        onChange={(event) => change(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          // The feedback picker's focus grab is not a person leaving the
          // editor: keep the draft uncommitted so it can be the target.
          if (isFeedbackFrozen()) return;
          if (skipNextBlur.current) skipNextBlur.current = false;
          else commit();
        }}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event.nativeEvent)) return;
          const shortcut = event.metaKey || event.ctrlKey;
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          } else if (shortcut && event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (
            shortcut &&
            event.shiftKey &&
            event.key.toLowerCase() === "f"
          ) {
            event.preventDefault();
            format();
          } else if (event.key === "Tab" && !event.shiftKey && !saving) {
            event.preventDefault();
            const { selectionStart, selectionEnd } = event.currentTarget;
            const input = event.currentTarget;
            const next = `${text.slice(0, selectionStart)}  ${text.slice(selectionEnd)}`;
            change(next);
            // The browser places the caret after the inserted indentation.
            input.setRangeText("  ", selectionStart, selectionEnd, "end");
          }
        }}
      />
      <InlineEditFooter
        status={status}
        tone={error ? "danger" : "muted"}
        gripClear={!punched}
        actions={[
          {
            label: "Format",
            variant: "quiet",
            disabled: !parsed.ok || saving,
            onClick: format,
          },
          {
            label: "Cancel",
            disabled: saving || (draft === null && !editing),
            onClick: cancel,
          },
          {
            label: "Save",
            variant: "primary",
            disabled: saving || !semanticDirty,
            onClick: commit,
          },
        ]}
      />
    </div>
  );
}
