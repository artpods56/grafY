import type { ArtifactRef } from "@/lib/api";

import {
  initialSchemaEditorState,
  isSchemaEditorDirty,
  reduceSchemaEditor,
  schemaEditorValue,
  validateSchemaDraft,
  type SchemaEditorAction,
  type SchemaEditorState,
} from "../../editors/schema-editor-reducer";
import type { ArtifactPaneEditScope, ReplaceArtifactResult } from "../types";

export function projectScopeKey(
  workspaceId: string,
  projectId: string | null,
): string {
  return `${workspaceId}\0${projectId ?? ""}`;
}

export function cardScopeKey(scope: ArtifactPaneEditScope): string {
  return `${scope.workspaceId}\0${scope.projectId ?? ""}\0${scope.graphId ?? ""}\0${scope.cardId}`;
}

export function draftStorageKey(
  scope: ArtifactPaneEditScope,
  baselineArtifactId: string,
): string {
  return `${cardScopeKey(scope)}\0${baselineArtifactId}`;
}

export interface SchemaDraftEntry {
  readonly scope: ArtifactPaneEditScope;
  readonly projectKey: string;
  readonly cardKey: string;
  readonly baselineArtifactId: string;
  readonly editor: SchemaEditorState;
}

export type SchemaDraftListener = (change: {
  readonly baselineArtifactId: string;
  readonly editor: SchemaEditorState | null;
}) => void;

/**
 * Unsaved View drafts keyed by `(workspace, project, graph, card, baselineArtifactId)`.
 * Two independent cards showing the same Library artifact never share a draft;
 * two mounted panes on the same card stay synchronized via card-scoped listeners;
 * switching or leaving a project evicts its abandoned drafts.
 */
export class SchemaDraftStore {
  private readonly entries = new Map<string, SchemaDraftEntry>();
  private readonly listeners = new Map<string, Set<SchemaDraftListener>>();

  get(
    scope: ArtifactPaneEditScope,
    baselineArtifactId: string,
  ): SchemaEditorState | null {
    return (
      this.entries.get(draftStorageKey(scope, baselineArtifactId))?.editor ??
      null
    );
  }

  set(
    scope: ArtifactPaneEditScope,
    baselineArtifactId: string,
    editor: SchemaEditorState,
  ): void {
    const key = draftStorageKey(scope, baselineArtifactId);
    const cardKey = cardScopeKey(scope);
    const current = this.entries.get(key);
    if (current?.editor === editor) return;
    this.entries.set(key, {
      scope,
      projectKey: projectScopeKey(scope.workspaceId, scope.projectId),
      cardKey,
      baselineArtifactId,
      editor,
    });
    this.notify(cardKey, { baselineArtifactId, editor });
  }

  delete(scope: ArtifactPaneEditScope, baselineArtifactId: string): void {
    const key = draftStorageKey(scope, baselineArtifactId);
    if (!this.entries.delete(key)) return;
    this.notify(cardScopeKey(scope), { baselineArtifactId, editor: null });
  }

  clearProject(workspaceId: string, projectId: string | null): void {
    const targetProject = projectScopeKey(workspaceId, projectId);
    for (const [key, entry] of this.entries) {
      if (entry.projectKey !== targetProject) continue;
      this.entries.delete(key);
      this.notify(entry.cardKey, {
        baselineArtifactId: entry.baselineArtifactId,
        editor: null,
      });
    }
  }

  pruneOtherProjects(workspaceId: string, projectId: string | null): void {
    const activeProject = projectScopeKey(workspaceId, projectId);
    for (const [key, entry] of this.entries) {
      if (entry.projectKey === activeProject) continue;
      this.entries.delete(key);
      this.notify(entry.cardKey, {
        baselineArtifactId: entry.baselineArtifactId,
        editor: null,
      });
    }
  }

  clearAll(): void {
    const previous = [...this.entries.values()];
    this.entries.clear();
    for (const entry of previous) {
      this.notify(entry.cardKey, {
        baselineArtifactId: entry.baselineArtifactId,
        editor: null,
      });
    }
  }

  subscribe(
    scope: ArtifactPaneEditScope,
    listener: SchemaDraftListener,
  ): () => void {
    const key = cardScopeKey(scope);
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(key);
    };
  }

  private notify(
    cardKey: string,
    change: {
      readonly baselineArtifactId: string;
      readonly editor: SchemaEditorState | null;
    },
  ): void {
    const set = this.listeners.get(cardKey);
    if (!set) return;
    for (const listener of set) listener(change);
  }
}

export const defaultSchemaDraftStore = new SchemaDraftStore();

export function clearSchemaDraftsForProject(
  workspaceId: string,
  projectId: string | null,
): void {
  defaultSchemaDraftStore.clearProject(workspaceId, projectId);
}

export type SchemaEntrySessionState =
  | {
      readonly phase: "loading";
      readonly cardArtifactId: string;
    }
  | {
      readonly phase: "editing";
      readonly baselineArtifactId: string;
      readonly cardArtifactId: string;
      readonly editor: SchemaEditorState;
      readonly error: string | null;
      readonly savedAs: string | null;
    }
  | {
      readonly phase: "saving";
      readonly requestId: string;
      readonly baselineArtifactId: string;
      readonly cardArtifactId: string;
      readonly editor: SchemaEditorState;
      readonly savedText: string;
      readonly pendingCardText: string | null;
    }
  | {
      readonly phase: "conflict";
      readonly baselineArtifactId: string;
      readonly cardArtifactId: string;
      readonly latestCardText: string | null;
      readonly editor: SchemaEditorState;
    };

export type SchemaEntrySessionAction =
  | {
      readonly type: "card-sync";
      readonly artifactId: string;
      readonly text: string | null;
      readonly restoredDraft: SchemaEditorState | null;
    }
  | {
      readonly type: "edit";
      readonly action: SchemaEditorAction;
    }
  | {
      readonly type: "peer-draft-synced";
      readonly baselineArtifactId: string;
      readonly editor: SchemaEditorState | null;
    }
  | {
      readonly type: "save-requested";
      readonly requestId: string;
    }
  | {
      readonly type: "save-created";
      readonly requestId: string;
      readonly createdRef: ArtifactRef;
    }
  | {
      readonly type: "save-committed";
      readonly requestId: string;
      readonly createdRef: ArtifactRef;
      readonly result: ReplaceArtifactResult;
    }
  | {
      readonly type: "save-failed";
      readonly requestId: string;
      readonly message: string;
    }
  | {
      readonly type: "discard";
    };

export type SchemaEntrySessionEffect =
  | {
      readonly type: "sync-draft";
      readonly baselineArtifactId: string;
      readonly editor: SchemaEditorState | null;
    }
  | {
      readonly type: "create-artifact";
      readonly requestId: string;
      readonly baselineArtifactId: string;
      readonly text: string;
    }
  | {
      readonly type: "commit-replace";
      readonly requestId: string;
      readonly baselineArtifactId: string;
      readonly createdRef: ArtifactRef;
      readonly savedText: string;
    };

export function initialSchemaEntrySession(
  artifactId: string,
  text: string | null,
  restoredDraft: SchemaEditorState | null,
): SchemaEntrySessionState {
  if (restoredDraft) {
    return {
      phase: "editing",
      baselineArtifactId: artifactId,
      cardArtifactId: artifactId,
      editor: restoredDraft,
      error: null,
      savedAs: null,
    };
  }
  if (text !== null) {
    return {
      phase: "editing",
      baselineArtifactId: artifactId,
      cardArtifactId: artifactId,
      editor: initialSchemaEditorState(text),
      error: null,
      savedAs: null,
    };
  }
  return { phase: "loading", cardArtifactId: artifactId };
}

export function schemaEntryEditor(
  state: SchemaEntrySessionState,
): SchemaEditorState | null {
  return state.phase === "loading" ? null : state.editor;
}

export function schemaEntryDirty(state: SchemaEntrySessionState): boolean {
  return state.phase !== "loading" && isSchemaEditorDirty(state.editor);
}

export function schemaEntryCanSave(state: SchemaEntrySessionState): boolean {
  if (state.phase !== "editing") return false;
  return (
    isSchemaEditorDirty(state.editor) &&
    schemaEditorValue(state.editor) !== null
  );
}

export function schemaEntryStatus(state: SchemaEntrySessionState): string {
  switch (state.phase) {
    case "loading":
      return "";
    case "conflict":
      return "This card now shows a different format.";
    case "saving":
      return "Saving…";
    case "editing": {
      if (state.error) return state.error;
      const wrong =
        state.editor.mode === "fields"
          ? validateSchemaDraft(state.editor.draft).size
          : 0;
      if (wrong > 0) {
        return `${wrong} ${wrong === 1 ? "field needs" : "fields need"} attention`;
      }
      return isSchemaEditorDirty(state.editor) ? "Unsaved changes" : "";
    }
  }
}

export function reduceSchemaEntrySession(
  state: SchemaEntrySessionState,
  action: SchemaEntrySessionAction,
  exec: (effect: SchemaEntrySessionEffect) => void = () => {},
): SchemaEntrySessionState {
  switch (action.type) {
    case "card-sync": {
      if (state.phase === "loading") {
        if (action.restoredDraft) {
          return {
            phase: "editing",
            baselineArtifactId: action.artifactId,
            cardArtifactId: action.artifactId,
            editor: action.restoredDraft,
            error: null,
            savedAs: null,
          };
        }
        if (action.text !== null) {
          return {
            phase: "editing",
            baselineArtifactId: action.artifactId,
            cardArtifactId: action.artifactId,
            editor: initialSchemaEditorState(action.text),
            error: null,
            savedAs: null,
          };
        }
        return state.cardArtifactId === action.artifactId
          ? state
          : { phase: "loading", cardArtifactId: action.artifactId };
      }

      if (state.phase === "saving") {
        if (
          action.artifactId === state.cardArtifactId &&
          action.text === state.pendingCardText
        ) {
          return state;
        }
        return {
          ...state,
          cardArtifactId: action.artifactId,
          pendingCardText: action.text,
        };
      }

      if (state.phase === "conflict") {
        if (
          action.artifactId === state.cardArtifactId &&
          action.text === state.latestCardText
        ) {
          return state;
        }
        return {
          ...state,
          cardArtifactId: action.artifactId,
          latestCardText: action.text,
        };
      }

      // phase === "editing"
      if (action.artifactId === state.baselineArtifactId) {
        return state;
      }
      if (state.savedAs === action.artifactId) {
        return {
          ...state,
          baselineArtifactId: action.artifactId,
          cardArtifactId: action.artifactId,
          savedAs: null,
        };
      }
      if (!isSchemaEditorDirty(state.editor)) {
        if (action.restoredDraft) {
          return {
            phase: "editing",
            baselineArtifactId: action.artifactId,
            cardArtifactId: action.artifactId,
            editor: action.restoredDraft,
            error: null,
            savedAs: null,
          };
        }
        if (action.text !== null) {
          return {
            phase: "editing",
            baselineArtifactId: action.artifactId,
            cardArtifactId: action.artifactId,
            editor: initialSchemaEditorState(action.text),
            error: null,
            savedAs: null,
          };
        }
        return { phase: "loading", cardArtifactId: action.artifactId };
      }
      return {
        phase: "conflict",
        baselineArtifactId: state.baselineArtifactId,
        cardArtifactId: action.artifactId,
        latestCardText: action.text,
        editor: state.editor,
      };
    }

    case "edit": {
      if (state.phase !== "editing" && state.phase !== "conflict") return state;
      const nextEditor = reduceSchemaEditor(state.editor, action.action);
      if (nextEditor === state.editor) return state;
      exec({
        type: "sync-draft",
        baselineArtifactId: state.baselineArtifactId,
        editor: isSchemaEditorDirty(nextEditor) ? nextEditor : null,
      });
      return state.phase === "editing"
        ? { ...state, editor: nextEditor }
        : { ...state, editor: nextEditor };
    }

    case "peer-draft-synced": {
      if (
        state.phase === "loading" ||
        state.baselineArtifactId !== action.baselineArtifactId
      ) {
        return state;
      }
      if (state.phase === "saving") {
        // A later edit or discard in a sibling pane supersedes this request.
        // A remote replacement still goes through the normal conflict path.
        if (
          action.editor === state.editor ||
          state.cardArtifactId !== state.baselineArtifactId
        )
          return state;
        return initialSchemaEntrySession(
          state.cardArtifactId,
          state.editor.baselineText,
          action.editor,
        );
      }
      if (action.editor === null) {
        if (state.phase === "conflict") {
          return state.latestCardText !== null
            ? {
                phase: "editing",
                baselineArtifactId: state.cardArtifactId,
                cardArtifactId: state.cardArtifactId,
                editor: initialSchemaEditorState(state.latestCardText),
                error: null,
                savedAs: null,
              }
            : { phase: "loading", cardArtifactId: state.cardArtifactId };
        }
        if (!isSchemaEditorDirty(state.editor)) return state;
        return {
          ...state,
          editor: initialSchemaEditorState(state.editor.baselineText),
          error: null,
        };
      }
      if (action.editor === state.editor) return state;
      return { ...state, editor: action.editor };
    }

    case "save-requested": {
      if (state.phase !== "editing") return state;
      const value = schemaEditorValue(state.editor);
      if (!isSchemaEditorDirty(state.editor) || value === null) return state;
      exec({
        type: "create-artifact",
        requestId: action.requestId,
        baselineArtifactId: state.baselineArtifactId,
        text: value,
      });
      return {
        phase: "saving",
        requestId: action.requestId,
        baselineArtifactId: state.baselineArtifactId,
        cardArtifactId: state.cardArtifactId,
        editor: state.editor,
        savedText: value,
        pendingCardText: null,
      };
    }

    case "save-created": {
      if (state.phase !== "saving" || state.requestId !== action.requestId) {
        return state;
      }
      if (state.cardArtifactId !== state.baselineArtifactId) {
        return {
          phase: "conflict",
          baselineArtifactId: state.baselineArtifactId,
          cardArtifactId: state.cardArtifactId,
          latestCardText: state.pendingCardText,
          editor: state.editor,
        };
      }
      exec({
        type: "commit-replace",
        requestId: action.requestId,
        baselineArtifactId: state.baselineArtifactId,
        createdRef: action.createdRef,
        savedText: state.savedText,
      });
      return state;
    }

    case "save-committed": {
      if (state.phase !== "saving" || state.requestId !== action.requestId) {
        return state;
      }
      if (!action.result.ok) {
        if (action.result.reason === "forbidden") {
          return {
            phase: "editing",
            baselineArtifactId: state.baselineArtifactId,
            cardArtifactId: state.cardArtifactId,
            editor: state.editor,
            error: "You can no longer edit this format.",
            savedAs: null,
          };
        }
        return {
          phase: "conflict",
          baselineArtifactId: state.baselineArtifactId,
          cardArtifactId: state.cardArtifactId,
          latestCardText: state.pendingCardText,
          editor: state.editor,
        };
      }
      exec({
        type: "sync-draft",
        baselineArtifactId: state.baselineArtifactId,
        editor: null,
      });
      return {
        phase: "editing",
        baselineArtifactId: state.baselineArtifactId,
        cardArtifactId: state.cardArtifactId,
        editor: reduceSchemaEditor(state.editor, { type: "saved" }),
        error: null,
        savedAs: action.createdRef.artifact_id,
      };
    }

    case "save-failed": {
      if (state.phase !== "saving" || state.requestId !== action.requestId) {
        return state;
      }
      if (state.cardArtifactId !== state.baselineArtifactId) {
        return {
          phase: "conflict",
          baselineArtifactId: state.baselineArtifactId,
          cardArtifactId: state.cardArtifactId,
          latestCardText: state.pendingCardText,
          editor: state.editor,
        };
      }
      return {
        phase: "editing",
        baselineArtifactId: state.baselineArtifactId,
        cardArtifactId: state.cardArtifactId,
        editor: state.editor,
        error: action.message,
        savedAs: null,
      };
    }

    case "discard": {
      if (state.phase !== "editing" && state.phase !== "conflict") return state;
      exec({
        type: "sync-draft",
        baselineArtifactId: state.baselineArtifactId,
        editor: null,
      });
      if (state.phase === "conflict") {
        return state.latestCardText !== null
          ? {
              phase: "editing",
              baselineArtifactId: state.cardArtifactId,
              cardArtifactId: state.cardArtifactId,
              editor: initialSchemaEditorState(state.latestCardText),
              error: null,
              savedAs: null,
            }
          : { phase: "loading", cardArtifactId: state.cardArtifactId };
      }
      return {
        ...state,
        editor: initialSchemaEditorState(state.editor.baselineText),
        error: null,
      };
    }
  }
}
