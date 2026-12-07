import type { ArtifactRef } from "@/lib/api";

import {
  initialSchemaEditorState,
  isSchemaEditorDirty,
  reduceSchemaEditor,
  schemaEditorValue,
  type SchemaEditorAction,
  type SchemaEditorState,
} from "../editors/schema-editor-reducer";

export type InlineSchemaSaveEffect = {
  workspaceId: string;
  artifact: ArtifactRef;
  payload: { value: string };
};

export type InlineSchemaEditSession =
  | {
      kind: "idle";
      lastSaved: { artifactId: string; schemaText: string } | null;
    }
  | {
      kind: "editing";
      artifactId: string;
      editor: SchemaEditorState;
      error: string | null;
    }
  | {
      kind: "saving";
      artifactId: string;
      editor: SchemaEditorState;
      effect: InlineSchemaSaveEffect;
    };

export const INITIAL_INLINE_SCHEMA_EDIT_SESSION: InlineSchemaEditSession = {
  kind: "idle",
  lastSaved: null,
};

export type InlineSchemaEditAction =
  | { type: "start"; artifactId: string; schemaText: string }
  | { type: "edit"; action: SchemaEditorAction }
  | { type: "save"; workspaceId: string; artifact: ArtifactRef }
  | { type: "saved"; effect: InlineSchemaSaveEffect; nextArtifactId: string }
  | { type: "save_failed"; effect: InlineSchemaSaveEffect; message: string }
  | { type: "synced"; artifactId: string }
  | { type: "cancel" };

export function isInlineEditableSchemaArtifact(
  ref: Pick<ArtifactRef, "artifact_type" | "schema_version">,
): boolean {
  return ref.artifact_type === "json.schema" && ref.schema_version === 1;
}

export function reduceInlineSchemaEditSession(
  state: InlineSchemaEditSession,
  action: InlineSchemaEditAction,
  exec: (effect: InlineSchemaSaveEffect) => void,
): InlineSchemaEditSession {
  switch (action.type) {
    case "start":
      if (state.kind !== "idle") return state;
      return {
        kind: "editing",
        artifactId: action.artifactId,
        editor: initialSchemaEditorState(action.schemaText),
        error: null,
      };
    case "edit":
      if (state.kind !== "editing") return state;
      return {
        ...state,
        editor: reduceSchemaEditor(state.editor, action.action),
      };
    case "save": {
      if (
        state.kind !== "editing" ||
        state.artifactId !== action.artifact.artifact_id
      )
        return state;
      const value = schemaEditorValue(state.editor);
      if (value === null) return state;
      if (!isSchemaEditorDirty(state.editor))
        return INITIAL_INLINE_SCHEMA_EDIT_SESSION;
      const effect = {
        workspaceId: action.workspaceId,
        artifact: action.artifact,
        payload: { value },
      };
      exec(effect);
      return {
        kind: "saving",
        artifactId: state.artifactId,
        editor: state.editor,
        effect,
      };
    }
    case "saved":
      if (state.kind !== "saving" || state.effect !== action.effect)
        return state;
      return {
        kind: "idle",
        lastSaved: {
          artifactId: action.nextArtifactId,
          schemaText: action.effect.payload.value,
        },
      };
    case "save_failed":
      if (state.kind !== "saving" || state.effect !== action.effect)
        return state;
      return {
        kind: "editing",
        artifactId: state.artifactId,
        editor: state.editor,
        error: action.message,
      };
    case "cancel":
      return state.kind === "editing"
        ? INITIAL_INLINE_SCHEMA_EDIT_SESSION
        : state;
    case "synced":
      if (
        state.kind === "idle" &&
        state.lastSaved?.artifactId === action.artifactId
      ) {
        return INITIAL_INLINE_SCHEMA_EDIT_SESSION;
      }
      if (
        state.kind === "editing" &&
        state.artifactId !== action.artifactId &&
        !isSchemaEditorDirty(state.editor)
      ) {
        return INITIAL_INLINE_SCHEMA_EDIT_SESSION;
      }
      return state;
  }
}
