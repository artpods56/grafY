import {
  initialSchemaEditorState,
  reduceSchemaEditor,
  schemaEditorValue,
  type SchemaEditorAction,
  type SchemaEditorEffect,
  type SchemaEditorState,
} from "./schema-editor-reducer";

export interface SchemaEditorSession {
  editor: SchemaEditorState;
  /**
   * The schema text the session started from. Fixed at mount: the dialog
   * echoes published drafts back as `initialPayload`, so the baseline must
   * not follow the prop. Reset returns to this text.
   */
  baselineText: string;
}

export type SchemaEditorSessionAction =
  | { type: "edit"; action: SchemaEditorAction }
  | { type: "reset" }
  | { type: "save" };

export type SchemaEditorSessionEffect =
  | { type: "publish"; value: string }
  | { type: "save"; value: string }
  | { type: "save-rejected" };

export function initialSchemaEditorSession(
  text: string,
  settingsOpen = false,
): SchemaEditorSession {
  return {
    editor: initialSchemaEditorState(text, settingsOpen),
    baselineText: text,
  };
}

export function reduceSchemaEditorSession(
  state: SchemaEditorSession,
  action: SchemaEditorSessionAction,
  exec: (effect: SchemaEditorSessionEffect) => void,
): SchemaEditorSession {
  if (action.type === "reset") {
    // Back to the mount baseline, published so Review's dirty flag clears.
    exec({ type: "publish", value: state.baselineText });
    return {
      baselineText: state.baselineText,
      editor: initialSchemaEditorState(
        state.baselineText,
        state.editor.settingsOpen,
      ),
    };
  }
  if (action.type === "save") {
    const value = schemaEditorValue(state.editor);
    if (value === null) {
      // Invalid: nothing is published or saved, and the state stays as it
      // is so the field errors remain visible.
      exec({ type: "save-rejected" });
      return state;
    }
    exec({ type: "save", value });
    return state;
  }
  const inner: SchemaEditorEffect[] = [];
  const editor = reduceSchemaEditor(state.editor, action.action, (effect) =>
    inner.push(effect),
  );
  for (const effect of inner) {
    // A `draft` publishes; `draft-invalid` publishes nothing.
    if (effect.type === "draft") exec({ type: "publish", value: effect.value });
  }
  return { ...state, editor };
}
