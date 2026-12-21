"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR, { useSWRConfig } from "swr";

import { Button } from "@/components/ui/button";
import { type ArtifactRef } from "@/lib/api";
import { createArtifact, createdArtifactToRef } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { isEditorSaveShortcut } from "@/lib/keyboard";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { createUuid } from "../../../authoring/uuid";
import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
} from "../../artifact-renderers/card-text";
import {
  storedSchemaText,
  type SchemaEditorAction,
} from "../../editors/schema-editor-reducer";
import { SchemaFieldEditor } from "../../editors/LazySchemaFieldEditor";
import { SchemaReading } from "../../editors/SchemaReading";
import type { PaneChromeSlots } from "../chrome-types";
import { usePaneChrome } from "../pane-chrome-context";
import type {
  ArtifactPaneEditScope,
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
  ReplaceArtifactResult,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";
import {
  cardScopeKey,
  defaultSchemaDraftStore,
  initialSchemaEntrySession,
  reduceSchemaEntrySession,
  schemaEntryCanSave,
  schemaEntryDirty,
  schemaEntryEditor,
  schemaEntryStatus,
  type SchemaEntrySessionAction,
  type SchemaEntrySessionEffect,
  type SchemaEntrySessionState,
} from "./schema-entry-reducer";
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

function SchemaPaneEditor({
  workspaceId,
  artifact,
  text,
  editScope,
  onReplaceArtifact,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  /** The stored format, or null while it is being read. */
  text: string | null;
  editScope?: ArtifactPaneEditScope;
  onReplaceArtifact: (
    nextRef: ArtifactRef,
    expectedArtifactId: string,
  ) => ReplaceArtifactResult;
}) {
  const { mutate } = useSWRConfig();
  const artifactId = artifact.artifact_id;

  const [state, setState] = React.useState<SchemaEntrySessionState>(() =>
    initialSchemaEntrySession(
      artifactId,
      text,
      editScope ? defaultSchemaDraftStore.get(editScope, artifactId) : null,
    ),
  );
  const stateRef = React.useRef(state);
  const mountedRef = React.useRef(true);
  const artifactRef = React.useRef(artifact);
  const onReplaceRef = React.useRef(onReplaceArtifact);
  const editScopeRef = React.useRef(editScope);

  React.useLayoutEffect(() => {
    stateRef.current = state;
    artifactRef.current = artifact;
    onReplaceRef.current = onReplaceArtifact;
    editScopeRef.current = editScope;
  });

  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (!editScope) return;
    defaultSchemaDraftStore.pruneOtherProjects(
      editScope.workspaceId,
      editScope.projectId,
    );
  }, [editScope]);

  const dispatchRef = React.useRef<(action: SchemaEntrySessionAction) => void>(
    () => {},
  );

  // Save belongs to the card. Closing the pane must not cancel it, but a
  // discarded or replaced draft must never be applied by a late response.
  const canFinishSave = React.useCallback(() => {
    if (mountedRef.current) return true;
    const scope = editScopeRef.current;
    const pending = stateRef.current;
    return (
      scope !== undefined &&
      pending.phase === "saving" &&
      defaultSchemaDraftStore.get(scope, pending.baselineArtifactId) ===
        pending.editor
    );
  }, []);

  const runEffect = React.useCallback(
    (effect: SchemaEntrySessionEffect) => {
      const scope = editScopeRef.current;
      switch (effect.type) {
        case "sync-draft": {
          if (!scope) return;
          if (effect.editor) {
            defaultSchemaDraftStore.set(
              scope,
              effect.baselineArtifactId,
              effect.editor,
            );
          } else {
            defaultSchemaDraftStore.delete(scope, effect.baselineArtifactId);
          }
          return;
        }
        case "create-artifact": {
          const currentArtifact = artifactRef.current;
          void createArtifact(workspaceId, {
            artifact_type: currentArtifact.artifact_type,
            schema_version: currentArtifact.schema_version,
            payload: { value: effect.text },
            derived_from_artifact_id: effect.baselineArtifactId,
          }).then(
            (created) => {
              if (!canFinishSave()) return;
              dispatchRef.current({
                type: "save-created",
                requestId: effect.requestId,
                createdRef: createdArtifactToRef(created),
              });
            },
            (failure: unknown) => {
              if (!mountedRef.current) return;
              dispatchRef.current({
                type: "save-failed",
                requestId: effect.requestId,
                message:
                  failure instanceof Error
                    ? failure.message
                    : "Could not save this format.",
              });
            },
          );
          return;
        }
        case "commit-replace": {
          const commit = () => {
            if (!canFinishSave()) return;
            const live = stateRef.current;
            if (
              live.phase !== "saving" ||
              live.requestId !== effect.requestId ||
              live.cardArtifactId !== effect.baselineArtifactId
            ) {
              dispatchRef.current({
                type: "save-committed",
                requestId: effect.requestId,
                createdRef: effect.createdRef,
                result: { ok: false, reason: "conflict" },
              });
              return;
            }
            const result = onReplaceRef.current(
              effect.createdRef,
              effect.baselineArtifactId,
            );
            dispatchRef.current({
              type: "save-committed",
              requestId: effect.requestId,
              createdRef: effect.createdRef,
              result,
            });
          };
          // A closed pane may already have released its SWR provider. The
          // card can fetch the saved payload normally without a warm cache.
          if (!mountedRef.current) {
            commit();
            return;
          }
          const payload = { value: effect.savedText };
          void mutate(
            cardTextKey(
              workspaceId,
              effect.createdRef.artifact_id,
              cardTextLimit(effect.createdRef),
            ),
            { text: JSON.stringify(payload), truncated: false },
            { revalidate: false },
          ).then(commit, commit);
          return;
        }
      }
    },
    [canFinishSave, mutate, workspaceId],
  );

  const dispatch = React.useCallback(
    (action: SchemaEntrySessionAction) => {
      const effects: SchemaEntrySessionEffect[] = [];
      const next = reduceSchemaEntrySession(
        stateRef.current,
        action,
        (effect) => {
          effects.push(effect);
        },
      );
      if (next !== stateRef.current) {
        stateRef.current = next;
        if (mountedRef.current) setState(next);
      }
      for (const effect of effects) {
        runEffect(effect);
      }
    },
    [runEffect],
  );

  React.useLayoutEffect(() => {
    dispatchRef.current = dispatch;
  }, [dispatch]);

  React.useEffect(() => {
    const restoredDraft = editScope
      ? defaultSchemaDraftStore.get(editScope, artifactId)
      : null;
    dispatch({ type: "card-sync", artifactId, text, restoredDraft });
  }, [artifactId, dispatch, editScope, text]);

  React.useEffect(() => {
    if (!editScope) return;
    return defaultSchemaDraftStore.subscribe(editScope, (change) => {
      dispatch({
        type: "peer-draft-synced",
        baselineArtifactId: change.baselineArtifactId,
        editor: change.editor,
      });
    });
  }, [dispatch, editScope]);

  const dirty = schemaEntryDirty(state);
  const saving = state.phase === "saving";
  const canSave = schemaEntryCanSave(state);
  const status = schemaEntryStatus(state);
  const editor = schemaEntryEditor(state);

  const save = React.useCallback(() => {
    dispatch({ type: "save-requested", requestId: createUuid() });
  }, [dispatch]);

  const discard = React.useCallback(() => {
    dispatch({ type: "discard" });
  }, [dispatch]);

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
              onClick={save}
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

  if (!editor) return <PaneQuiet>{t("review.loading")}</PaneQuiet>;
  return (
    <div
      data-schema-pane="edit"
      {...stylex.props(s.scroll)}
      onKeyDown={(event) => {
        if (!isEditorSaveShortcut(event.nativeEvent, event.currentTarget))
          return;
        event.preventDefault();
        event.stopPropagation();
        save();
      }}
    >
      <div {...stylex.props(s.page)}>
        <SchemaFieldEditor
          density="page"
          state={editor}
          disabled={saving}
          dispatch={(action: SchemaEditorAction) =>
            dispatch({ type: "edit", action })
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
  const { workspaceId, artifact, canEdit, editScope, onReplaceArtifact } =
    props;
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
        key={editScope ? cardScopeKey(editScope) : undefined}
        workspaceId={workspaceId}
        artifact={artifact}
        text={text}
        editScope={editScope}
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
