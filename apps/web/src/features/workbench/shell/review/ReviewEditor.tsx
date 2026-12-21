"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { type ArtifactRef } from "@/lib/api";
import { fetchArtifactJsonPayload } from "@/lib/api/artifacts";
import { parseLosslessJson, stringifyLosslessJson } from "@/lib/lossless-json";
import { t } from "@/lib/i18n";

import {
  JSON_EDITOR,
  getArtifactEditor,
} from "../../artifacts/editors/registry";
import { PaneMessage } from "./ReviewArtifactView";

/** The Review editors: Text and Table, never the Raw JSON fallback (D38). */
export function reviewEditorFor(
  ref: Pick<ArtifactRef, "artifact_type" | "schema_version">,
) {
  const editor = getArtifactEditor(ref.artifact_type, ref.schema_version);
  return editor && editor !== JSON_EDITOR ? editor : null;
}

type PayloadKey = readonly ["review-edit-payload", string, string, string];

const s = stylex.create({
  // The pane body has a definite height; hand it down so a `reading`-surface
  // editor can fill the pane instead of sizing itself to its content.
  editor: {
    height: "100%",
    minHeight: 0,
  },
});

function loadPayload([, workspaceId, artifactId, artifactType]: PayloadKey) {
  return fetchArtifactJsonPayload(
    workspaceId,
    artifactId,
    undefined,
    artifactType === "table.data" ? parseLosslessJson : undefined,
  );
}

function samePayload(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  return stringifyLosslessJson(left) === stringifyLosslessJson(right);
}

/**
 * The item being corrected, in the editor registered for its type (§8.2
 * Edit view), embedded in the output pane. It edits the shown text: the
 * correction when there is one (so editing twice builds on it), else the
 * step's reading. Every change goes to the session's draft (browser memory
 * only, C-6) and tells the reader whether the draft differs.
 */
export function ReviewEditor({
  workspaceId,
  artifact,
  saving,
  error,
  onDraft,
  onDirty,
  onSave,
  onCancel,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  saving: boolean;
  error: string | null;
  onDraft: (payload: Record<string, unknown>) => void;
  onDirty: (dirty: boolean) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const editor = reviewEditorFor(artifact);
  const key: PayloadKey = [
    "review-edit-payload",
    workspaceId,
    artifact.artifact_id,
    artifact.artifact_type,
  ];
  const payload = useSWR(editor ? key : null, loadPayload, {
    revalidateOnFocus: false,
  });
  const initial = payload.data;

  React.useEffect(() => {
    if (initial) onDraft(initial);
    // The draft starts as what is shown, once per item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);

  if (!editor) return <PaneMessage>{t("review.noEditor")}</PaneMessage>;
  if (payload.error) return <PaneMessage>{t("review.error")}</PaneMessage>;
  if (!initial) return <PaneMessage>{t("review.loading")}</PaneMessage>;
  const Editor = editor.Component;
  return (
    <div data-review-editor="" {...stylex.props(s.editor)}>
      <Editor
        key={artifact.artifact_id}
        workspaceId={workspaceId}
        artifactType={artifact.artifact_type}
        schemaVersion={artifact.schema_version}
        surface="reading"
        initialPayload={initial}
        saving={saving}
        error={error}
        onDraftChange={(next) => {
          onDraft(next);
          onDirty(!samePayload(next, initial));
        }}
        onSave={(next) => {
          onDraft(next);
          onDirty(!samePayload(next, initial));
          onSave();
        }}
        onCancel={onCancel}
      />
    </div>
  );
}
