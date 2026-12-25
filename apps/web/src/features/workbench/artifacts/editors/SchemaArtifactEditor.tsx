"use client";

import * as React from "react";

import { isEditorSaveShortcut } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { ArtifactEditorActions } from "./editor-actions";
import { SchemaFieldEditor } from "./LazySchemaFieldEditor";
import { schemaEditorValue } from "./schema-editor-reducer";
import {
  initialSchemaEditorSession,
  reduceSchemaEditorSession,
} from "./schema-editor-session";
import type { ArtifactEditorProps } from "./types";

export function SchemaArtifactEditor({
  initialPayload,
  saving = false,
  error = null,
  onSave,
  onCancel,
  onDraftChange,
}: ArtifactEditorProps) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  // The dialog echoes published drafts back as `initialPayload`, so the
  // baseline is fixed at mount and never follows the prop.
  const [baseline] = React.useState(() =>
    typeof initialPayload.value === "string" ? initialPayload.value : "",
  );

  const [state, dispatch] = useEffectReducer(
    reduceSchemaEditorSession,
    () => initialSchemaEditorSession(baseline, true),
    (effect) => {
      if (effect.type === "save-rejected") {
        rootRef.current?.dispatchEvent(
          new CustomEvent("grafy:review-save-rejected", { bubbles: true }),
        );
      } else if (effect.type === "publish") {
        onDraftChange?.({ ...initialPayload, value: effect.value });
      } else {
        void onSave({ ...initialPayload, value: effect.value });
      }
    },
  );

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onSaveRequest = (event: Event) => {
      // This editor always owns the save, valid or not.
      event.preventDefault();
      if (saving) return;
      dispatch({ type: "save" });
    };
    el.addEventListener("grafy:review-save-request", onSaveRequest);
    return () =>
      el.removeEventListener("grafy:review-save-request", onSaveRequest);
  }, [dispatch, saving]);

  const value = schemaEditorValue(state.editor);
  return (
    <div
      ref={rootRef}
      className="grafy-dialog-stack"
      data-review-save-target=""
      onKeyDown={(event) => {
        if (!isEditorSaveShortcut(event.nativeEvent, event.currentTarget))
          return;
        event.preventDefault();
        event.stopPropagation();
        if (saving) return;
        dispatch({ type: "save" });
      }}
    >
      <SchemaFieldEditor
        density="page"
        state={state.editor}
        disabled={saving}
        dispatch={(action) => dispatch({ type: "edit", action })}
      />
      <ArtifactEditorActions
        saving={saving}
        error={error}
        saveDisabled={value === null}
        resetLabel="Reset"
        onReset={() => dispatch({ type: "reset" })}
        onCancel={onCancel}
        onSave={() => dispatch({ type: "save" })}
      />
    </div>
  );
}
