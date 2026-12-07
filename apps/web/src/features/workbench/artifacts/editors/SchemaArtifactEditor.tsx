"use client";

import * as React from "react";

import { useMediaQuery } from "@/hooks/use-media-query";

import { ArtifactEditorActions } from "./editor-actions";
import {
  initialSchemaEditorState,
  reduceSchemaEditor,
  schemaEditorValue,
  type SchemaEditorAction,
} from "./schema-editor-reducer";
import { SchemaFieldEditor } from "./SchemaFieldEditor";
import type { ArtifactEditorProps } from "./types";

export function SchemaArtifactEditor({
  initialPayload,
  saving,
  error,
  onSave,
  onCancel,
}: ArtifactEditorProps) {
  const [baseline] = React.useState(() =>
    typeof initialPayload.value === "string" ? initialPayload.value : "",
  );
  const [state, setState] = React.useState(() =>
    initialSchemaEditorState(baseline, true),
  );
  const roomy = useMediaQuery("(min-width: 620px)");
  const value = schemaEditorValue(state);
  const save = () => {
    if (!saving && value !== null) void onSave({ ...initialPayload, value });
  };
  return (
    <div
      className="grafy-dialog-stack"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          save();
        }
      }}
    >
      <SchemaFieldEditor
        density="page"
        layout={roomy ? "roomy" : "compact"}
        state={state}
        disabled={saving}
        dispatch={(action: SchemaEditorAction) =>
          setState((current) => reduceSchemaEditor(current, action))
        }
      />
      <ArtifactEditorActions
        saving={saving}
        error={error}
        saveDisabled={value === null}
        resetLabel="Reset"
        onReset={() => setState(initialSchemaEditorState(baseline, true))}
        onCancel={onCancel}
        onSave={save}
      />
    </div>
  );
}
