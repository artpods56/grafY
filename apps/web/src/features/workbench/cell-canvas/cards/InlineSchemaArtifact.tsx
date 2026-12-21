"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { type ArtifactRef } from "@/lib/api";
import { createArtifact, createdArtifactToRef } from "@/lib/api/artifacts";
import { isComposingKeyEvent, isEditorSaveShortcut } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
} from "../../artifacts/artifact-renderers/card-text";
import {
  INITIAL_INLINE_SCHEMA_EDIT_SESSION,
  reduceInlineSchemaEditSession,
} from "../../artifacts/artifact-renderers/inline-schema-edit-session";
import {
  isSchemaEditorDirty,
  schemaEditorValue,
  storedSchemaText,
  validateSchemaDraft,
} from "../../artifacts/editors/schema-editor-reducer";
import { SchemaFieldEditor } from "../../artifacts/editors/LazySchemaFieldEditor";
import { SchemaSummary } from "../../artifacts/editors/SchemaSummary";
import { PreviewSkeleton } from "../../artifacts/preview-skeleton";
import { stopCardDrag } from "./CellOperatorCard";

const s = stylex.create({
  editor: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    gap: "4px",
    paddingBlock: "6px",
    paddingInlineStart: "8px",
  },
  footer: { display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 },
  gripClearance: { paddingInlineEnd: "4px" },
  status: {
    flex: 1,
    minWidth: 0,
    color: tokens.colorMuted,
    fontSize: "9px",
    overflowWrap: "anywhere",
  },
  error: { color: tokens.colorDanger },
  preview: { height: "100%" },
  editable: { cursor: "text" },
});

export function InlineSchemaArtifact({
  artifact,
  workspaceId,
  plateHeight,
  selected,
  focused = false,
  hasOutputPort = false,
  fits,
  canEdit,
  editing,
  onEditingChange,
  onSaveArtifact,
  onRequestDialogEdit,
  onConvertToSchemaBuilder,
}: {
  artifact: ArtifactRef;
  workspaceId: string;
  plateHeight: number;
  selected: boolean;
  focused?: boolean;
  hasOutputPort?: boolean;
  fits: boolean;
  canEdit: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  onSaveArtifact: (ref: ArtifactRef) => void;
  onRequestDialogEdit?: () => void;
  onConvertToSchemaBuilder?: () => void;
}) {
  const { data: head, error: loadError } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, cardTextLimit(artifact)),
    fetchCardText,
    { revalidateIfStale: false },
  );
  const [session, dispatch] = useEffectReducer(
    reduceInlineSchemaEditSession,
    INITIAL_INLINE_SCHEMA_EDIT_SESSION,
    (effect, send) => {
      void createArtifact(effect.workspaceId, {
        artifact_type: effect.artifact.artifact_type,
        schema_version: effect.artifact.schema_version,
        payload: effect.payload,
        derived_from_artifact_id: effect.artifact.artifact_id,
      }).then(
        (created) => {
          const ref = createdArtifactToRef(created);
          send({ type: "saved", effect, nextArtifactId: ref.artifact_id });
          onSaveArtifact(ref);
        },
        (failure: unknown) =>
          send({
            type: "save_failed",
            effect,
            message:
              failure instanceof Error
                ? failure.message
                : "Could not save schema.",
          }),
      );
    },
  );

  const root = React.useRef<HTMLDivElement>(null);
  const wasSelected = React.useRef(selected);
  const text = React.useMemo(
    () => (head && !head.truncated ? storedSchemaText(head.text) : null),
    [head],
  );
  const recentlySaved =
    session.kind === "idle" &&
    session.lastSaved?.artifactId === artifact.artifact_id
      ? session.lastSaved.schemaText
      : null;
  const baseText = recentlySaved ?? text;
  const truncated = head?.truncated ?? false;
  const ready =
    baseText !== null || head !== undefined || loadError !== undefined;
  const inlineAvailable = canEdit && fits && !truncated && ready && !loadError;
  const dirty = session.kind !== "idle" && isSchemaEditorDirty(session.editor);
  const active = session.kind !== "idle";
  const saving = session.kind === "saving";
  const cancel = () => {
    dispatch({ type: "cancel" });
    if (editing) onEditingChange(false);
  };
  const start = () => {
    dispatch({
      type: "start",
      artifactId: artifact.artifact_id,
      schemaText: baseText ?? "",
    });
    onEditingChange(true);
  };

  React.useEffect(() => {
    if (head) dispatch({ type: "synced", artifactId: artifact.artifact_id });
  }, [artifact.artifact_id, dispatch, head]);

  React.useEffect(() => {
    if (!editing || !canEdit || active || !ready) return;
    if (!inlineAvailable) {
      onEditingChange(false);
      onRequestDialogEdit?.();
      return;
    }
    dispatch({
      type: "start",
      artifactId: artifact.artifact_id,
      schemaText: baseText ?? "",
    });
  }, [
    active,
    artifact.artifact_id,
    baseText,
    canEdit,
    dispatch,
    editing,
    inlineAvailable,
    onEditingChange,
    onRequestDialogEdit,
    ready,
  ]);

  React.useEffect(() => {
    const deselected = wasSelected.current && !selected;
    wasSelected.current = selected;
    if (deselected && active && !dirty && !saving) {
      dispatch({ type: "cancel" });
      if (editing) onEditingChange(false);
    }
  }, [active, dirty, dispatch, editing, onEditingChange, saving, selected]);

  React.useEffect(() => {
    if (!active) return;
    root.current
      ?.querySelector<HTMLElement>(
        "input:not([type=hidden]), textarea, [role=radio][aria-checked=true]",
      )
      ?.focus({ preventScroll: true });
  }, [active]);

  if (canEdit && session.kind !== "idle") {
    const { editor } = session;
    const fieldErrors =
      editor.mode === "fields" ? validateSchemaDraft(editor.draft).size : 0;
    const changedArtifact = session.artifactId !== artifact.artifact_id;
    const error = changedArtifact
      ? "This card now shows a different schema."
      : session.kind === "editing"
        ? session.error
        : null;
    const valid = schemaEditorValue(editor) !== null;
    const save = () => {
      if (!valid || saving || changedArtifact) return;
      dispatch({ type: "save", workspaceId, artifact });
      if (!dirty && editing) onEditingChange(false);
    };
    const convert = onConvertToSchemaBuilder
      ? () => {
          cancel();
          onConvertToSchemaBuilder();
        }
      : undefined;
    const styled = stylex.props(s.editor);
    return (
      <div
        {...styled}
        className={`nodrag nowheel ${styled.className ?? ""}`}
        ref={root}
        data-inline-schema-editor="true"
        onPointerDown={stopCardDrag}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onCopy={(event) => event.stopPropagation()}
        onCut={(event) => event.stopPropagation()}
        onPaste={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (isEditorSaveShortcut(event.nativeEvent, event.currentTarget)) {
            event.preventDefault();
            save();
          } else if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !isComposingKeyEvent(event.nativeEvent) &&
            event.target instanceof Element &&
            // Escape belongs to an open option list first, and the kit Select
            // draws that list in a portal: it is told apart by its roles,
            // not by a `select` tag under this element.
            !event.target.closest('[role="combobox"], [role="listbox"]') &&
            !saving
          ) {
            event.preventDefault();
            cancel();
          }
        }}
      >
        <SchemaFieldEditor
          density="card"
          state={editor}
          disabled={saving}
          dispatch={(action) => dispatch({ type: "edit", action })}
          onConvertToSchemaBuilder={convert}
        />
        <div
          {...stylex.props(
            s.footer,
            !focused && !hasOutputPort && s.gripClearance,
          )}
          onMouseDown={(event) => event.preventDefault()}
        >
          <span
            role="status"
            title={error ?? undefined}
            {...stylex.props(
              s.status,
              Boolean(error || fieldErrors) && s.error,
            )}
          >
            {error ??
              (saving
                ? "Saving…"
                : fieldErrors
                  ? `${fieldErrors} ${fieldErrors === 1 ? "field needs" : "fields need"} attention`
                  : dirty
                    ? "Unsaved"
                    : "")}
          </span>
          <Button
            className="nodrag"
            size="xs"
            variant="ghost"
            disabled={saving}
            onClick={cancel}
          >
            Cancel
          </Button>
          <Button
            className="nodrag"
            size="xs"
            variant="primary"
            disabled={saving || !valid || changedArtifact}
            onClick={save}
          >
            Save
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      {...stylex.props(s.preview, inlineAvailable && s.editable)}
      onClick={(event) => {
        if (!selected || !inlineAvailable) return;
        event.stopPropagation();
        start();
      }}
      onDoubleClick={(event) => {
        if (!canEdit || !ready) return;
        event.stopPropagation();
        if (inlineAvailable) start();
        else onRequestDialogEdit?.();
      }}
    >
      {ready ? (
        <SchemaSummary
          text={baseText}
          plateHeight={plateHeight}
          selected={selected}
          canEdit={inlineAvailable}
          truncatedPreview={truncated ? head?.text.slice(0, 200) : undefined}
        />
      ) : (
        <PreviewSkeleton kind="text" loading status="Loading schema…" />
      )}
    </div>
  );
}
