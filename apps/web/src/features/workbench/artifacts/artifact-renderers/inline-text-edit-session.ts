import type { ArtifactRef } from "@/lib/api";
import { isStoredNumber, stringifyLosslessJson } from "@/lib/lossless-json";

export type InlineTextPayloadField = "value" | "markdown";

export type InlineTextSaveEffect = {
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly payload: Record<string, unknown>;
};

export type InlineTextEditSession =
  | {
      readonly kind: "idle";
      /** Retained across the ref swap until SWR loads the newly saved artifact. */
      readonly lastSaved: {
        readonly artifactId: string;
        readonly text: string;
      } | null;
    }
  | {
      readonly kind: "editing";
      readonly artifactId: string;
      readonly initialText: string;
      readonly draftText: string;
      readonly error: string | null;
    }
  | {
      readonly kind: "saving";
      readonly artifactId: string;
      readonly initialText: string;
      readonly draftText: string;
      readonly effect: InlineTextSaveEffect;
    };

export type InlineTextEditAction =
  | {
      readonly type: "start";
      readonly artifactId: string;
      readonly text: string;
    }
  | {
      readonly type: "change";
      readonly artifactId: string;
      readonly initialText: string;
      readonly text: string;
    }
  | {
      readonly type: "save";
      readonly workspaceId: string;
      readonly artifact: ArtifactRef;
      readonly payload?: Record<string, unknown>;
    }
  | {
      readonly type: "saved";
      readonly effect: InlineTextSaveEffect;
      readonly nextArtifactId: string;
    }
  | {
      readonly type: "save_failed";
      readonly effect: InlineTextSaveEffect;
      readonly message: string;
    }
  | { readonly type: "cancel" }
  | { readonly type: "synced"; readonly artifactId: string };

export const INITIAL_INLINE_TEXT_EDIT_SESSION: InlineTextEditSession = {
  kind: "idle",
  lastSaved: null,
};

/** Text artifacts a card edits directly in place on the canvas. */
export function isInlineEditableTextArtifact(
  ref: Pick<ArtifactRef, "artifact_type" | "schema_version">,
): boolean {
  return (
    ref.schema_version === 1 &&
    (ref.artifact_type === "scalar.text" ||
      ref.artifact_type === "text.markdown")
  );
}

export function inlineTextPayloadField(
  artifactType: string,
): InlineTextPayloadField {
  return artifactType === "text.markdown" ? "markdown" : "value";
}

/** An empty string is a loaded document. Null means we still need its contents. */
export function inlineTextBase(
  session: InlineTextEditSession,
  artifactId: string,
  loaded: string | null,
): string | null {
  if (session.kind === "idle") {
    return session.lastSaved?.artifactId === artifactId
      ? session.lastSaved.text
      : loaded;
  }
  return session.artifactId === artifactId ? session.initialText : loaded;
}

export function isInlineTextDirty(session: InlineTextEditSession): boolean {
  return (
    session.kind === "editing" && session.draftText !== session.initialText
  );
}

export function reduceInlineTextEditSession(
  state: InlineTextEditSession,
  action: InlineTextEditAction,
  exec: (effect: InlineTextSaveEffect) => void,
): InlineTextEditSession {
  switch (action.type) {
    case "start":
      if (state.kind === "saving") return state;
      if (state.kind === "editing" && state.artifactId === action.artifactId) {
        return state;
      }
      return {
        kind: "editing",
        artifactId: action.artifactId,
        initialText: action.text,
        draftText: action.text,
        error: null,
      };
    case "change":
      if (state.kind === "saving") return state;
      if (state.kind === "editing" && state.artifactId === action.artifactId) {
        return {
          ...state,
          draftText: action.text,
          error: null,
        };
      }
      return {
        kind: "editing",
        artifactId: action.artifactId,
        initialText: action.initialText,
        draftText: action.text,
        error: null,
      };
    case "save": {
      if (
        state.kind !== "editing" ||
        state.artifactId !== action.artifact.artifact_id
      )
        return state;
      if (state.draftText === state.initialText) {
        return INITIAL_INLINE_TEXT_EDIT_SESSION;
      }
      const field = inlineTextPayloadField(action.artifact.artifact_type);
      const effect: InlineTextSaveEffect = {
        workspaceId: action.workspaceId,
        artifact: action.artifact,
        payload: action.payload ?? { [field]: state.draftText },
      };
      exec(effect);
      return {
        kind: "saving",
        artifactId: state.artifactId,
        initialText: state.initialText,
        draftText: state.draftText,
        effect,
      };
    }
    case "saved":
      if (state.kind !== "saving" || state.effect !== action.effect) {
        return state;
      }
      return {
        kind: "idle",
        lastSaved: {
          artifactId: action.nextArtifactId,
          text: state.draftText,
        },
      };
    case "save_failed":
      if (state.kind !== "saving" || state.effect !== action.effect) {
        return state;
      }
      return {
        kind: "editing",
        artifactId: state.artifactId,
        initialText: state.initialText,
        draftText: state.draftText,
        error: action.message,
      };
    case "cancel":
      if (state.kind !== "editing") return state;
      return INITIAL_INLINE_TEXT_EDIT_SESSION;
    case "synced":
      if (state.kind === "idle") {
        if (state.lastSaved?.artifactId === action.artifactId) {
          return INITIAL_INLINE_TEXT_EDIT_SESSION;
        }
        return state;
      }
      if (
        state.kind === "editing" &&
        state.artifactId !== action.artifactId &&
        state.draftText === state.initialText
      ) {
        return INITIAL_INLINE_TEXT_EDIT_SESSION;
      }
      return state;
  }
}

/** Object key order and whitespace do not change the stored JSON value. */
export function jsonValueKey(payload: Record<string, unknown>): string {
  function sorted(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== "object" || isStoredNumber(value))
      return value;
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sorted(item)]),
    );
  }
  return stringifyLosslessJson(sorted(payload));
}
