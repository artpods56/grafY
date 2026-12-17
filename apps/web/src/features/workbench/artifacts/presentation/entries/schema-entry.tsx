"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR, { useSWRConfig } from "swr";

import { Button } from "@/components/ui/button";
import {
  createArtifact,
  createdArtifactToRef,
  type ArtifactRef,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
} from "../../artifact-renderers/card-text";
import {
  initialSchemaEditorState,
  isSchemaEditorDirty,
  reduceSchemaEditor,
  schemaEditorValue,
  storedSchemaText,
  validateSchemaDraft,
  type SchemaEditorAction,
  type SchemaEditorState,
} from "../../editors/schema-editor-reducer";
import { SchemaFieldEditor } from "../../editors/SchemaFieldEditor";
import { SchemaReading } from "../../editors/SchemaReading";
import type { PaneChromeSlots } from "../chrome-types";
import { usePaneChrome } from "../pane-chrome-context";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";
import { TextPaneRenderer } from "./text-entry";

const s = stylex.create({
  scroll: {
    width: "100%",
    height: "100%",
    overflow: "auto",
    boxSizing: "border-box",
    paddingBlock: tokens.space4,
    paddingInline: tokens.space5,
  },
  page: { maxWidth: "760px", marginInline: "auto" },
  quiet: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    paddingInline: tokens.space4,
    textAlign: "center",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
});

interface SchemaPaneSession {
  /** The artifact the edits started from. */
  readonly artifactId: string;
  readonly editor: SchemaEditorState;
  /** The artifact the last save made, until the card shows it. */
  readonly savedAs: string | null;
}

/**
 * Edits not saved yet, by the artifact they started from. Closing, splitting or
 * maximizing a pane unmounts it, and its edits are there when it comes back.
 */
const unsavedSessions = new Map<string, SchemaPaneSession>();

function statusOf(editor: SchemaEditorState): string {
  const wrong =
    editor.mode === "fields" ? validateSchemaDraft(editor.draft).size : 0;
  if (wrong > 0)
    return `${wrong} ${wrong === 1 ? "field needs" : "fields need"} attention`;
  return isSchemaEditorDirty(editor) ? "Unsaved changes" : "";
}

function SchemaPaneEditor({
  workspaceId,
  artifact,
  text,
  onReplaceArtifact,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  /** The stored format, or null while it is being read. */
  text: string | null;
  onReplaceArtifact: (nextRef: ArtifactRef) => void;
}) {
  const { mutate } = useSWRConfig();
  const artifactId = artifact.artifact_id;
  const [session, setSession] = React.useState<SchemaPaneSession | null>(
    () => unsavedSessions.get(artifactId) ?? null,
  );
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const dirty = session !== null && isSchemaEditorDirty(session.editor);
  const elsewhere = session !== null && session.artifactId !== artifactId;
  if (elsewhere && session.savedAs === artifactId) {
    setSession({ ...session, artifactId, savedAs: null });
  } else if (text !== null && (session === null || (elsewhere && !dirty))) {
    setSession({
      artifactId,
      editor: initialSchemaEditorState(text),
      savedAs: null,
    });
  }

  React.useEffect(() => {
    if (!session) return;
    if (dirty) unsavedSessions.set(session.artifactId, session);
    else unsavedSessions.delete(session.artifactId);
  }, [dirty, session]);

  const value = session ? schemaEditorValue(session.editor) : null;
  const replaced = dirty && elsewhere && session.savedAs !== artifactId;
  const canSave = dirty && value !== null && !saving && !replaced;

  const save = React.useCallback(async () => {
    if (!canSave || value === null) return;
    setSaving(true);
    setError(null);
    try {
      const payload = { value };
      const ref = createdArtifactToRef(
        await createArtifact(workspaceId, {
          artifact_type: artifact.artifact_type,
          schema_version: artifact.schema_version,
          payload,
          derived_from_artifact_id: artifactId,
        }),
      );
      // The pane and the card show what was saved without reading it back.
      await mutate(
        cardTextKey(workspaceId, ref.artifact_id, cardTextLimit(ref)),
        { text: JSON.stringify(payload), truncated: false },
        { revalidate: false },
      );
      unsavedSessions.delete(artifactId);
      setSession((current) =>
        current
          ? {
              ...current,
              editor: reduceSchemaEditor(current.editor, { type: "saved" }),
              savedAs: ref.artifact_id,
            }
          : current,
      );
      onReplaceArtifact(ref);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save this format.",
      );
    } finally {
      setSaving(false);
    }
  }, [
    artifact,
    artifactId,
    canSave,
    mutate,
    onReplaceArtifact,
    value,
    workspaceId,
  ]);

  const discard = React.useCallback(() => {
    setError(null);
    setSession((current) => {
      if (!current) return current;
      unsavedSessions.delete(current.artifactId);
      return {
        ...current,
        editor: initialSchemaEditorState(current.editor.baselineText),
      };
    });
  }, []);

  const status = replaced
    ? "This card now shows a different format."
    : (error ?? (saving ? "Saving…" : session ? statusOf(session.editor) : ""));
  const slots = React.useMemo<PaneChromeSlots>(
    () => ({
      viewportBar: {
        statusText: status,
        trailing: (
          <>
            <Button
              size="xs"
              variant="ghost"
              disabled={!dirty || saving}
              onClick={discard}
            >
              Discard changes
            </Button>
            <Button
              size="xs"
              variant="primary"
              disabled={!canSave}
              onClick={() => void save()}
            >
              Save
            </Button>
          </>
        ),
      },
    }),
    [canSave, dirty, discard, save, saving, status],
  );
  usePaneChrome(slots);

  if (!session) return <PaneQuiet>{t("review.loading")}</PaneQuiet>;
  return (
    <div
      data-schema-pane="edit"
      {...stylex.props(s.scroll)}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          void save();
        }
      }}
    >
      <div {...stylex.props(s.page)}>
        <SchemaFieldEditor
          density="page"
          state={session.editor}
          disabled={saving}
          dispatch={(action: SchemaEditorAction) =>
            setSession((current) =>
              current
                ? {
                    ...current,
                    editor: reduceSchemaEditor(current.editor, action),
                  }
                : current,
            )
          }
        />
      </div>
    </div>
  );
}

function PaneQuiet({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" {...stylex.props(s.quiet)}>
      {children}
    </div>
  );
}

/**
 * An Answer format in a pane: the editor of the card when the pane shows that
 * card's own format, its lines as text when a step made it or nobody may edit.
 */
function SchemaPaneRenderer(props: ArtifactPaneRendererProps) {
  const { workspaceId, artifact, canEdit, onReplaceArtifact } = props;
  const { data: head, error } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, cardTextLimit(artifact)),
    fetchCardText,
  );
  const text = head && !head.truncated ? storedSchemaText(head.text) : null;
  // Not a format that can be read as fields: too long, or not one at all.
  if (error || (head !== undefined && text === null)) {
    return <TextPaneRenderer {...props} />;
  }
  if (canEdit && onReplaceArtifact) {
    return (
      <SchemaPaneEditor
        workspaceId={workspaceId}
        artifact={artifact}
        text={text}
        onReplaceArtifact={onReplaceArtifact}
      />
    );
  }
  if (text === null) return <PaneQuiet>{t("review.loading")}</PaneQuiet>;
  return (
    <div data-schema-pane="read" {...stylex.props(s.scroll)}>
      <div {...stylex.props(s.page)}>
        <SchemaReading text={text} />
      </div>
    </div>
  );
}

export const SCHEMA_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("schema"),
  PaneRenderer: SchemaPaneRenderer,
};
