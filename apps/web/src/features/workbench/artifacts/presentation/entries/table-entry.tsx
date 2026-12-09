"use client";

import { artifactInlineContentUrl } from "@/lib/api";

import { isInlineEditableTableArtifact } from "../../artifact-renderers/inline-table-edit-session";
import { TableArtifactRenderer } from "../../artifact-renderers/table-renderer";
import { InlineTableEditor } from "../../artifact-renderers/table/inline-table-editor";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

function TablePaneRenderer({
  workspaceId,
  artifact,
  mode,
  interaction,
  canEdit,
  editing,
  onEditingChange,
  onSaveArtifact,
}: ArtifactPaneRendererProps) {
  // The pane's table is the canvas card's table: when the host can carry an
  // edit session, the same inline editor runs here and a save hands the pane
  // the artifact it wrote.
  if (
    canEdit &&
    onEditingChange &&
    onSaveArtifact &&
    isInlineEditableTableArtifact(artifact)
  ) {
    return (
      <InlineTableEditor
        workspaceId={workspaceId}
        artifact={artifact}
        surface="pane"
        mode={mode}
        interaction={interaction}
        canEdit
        editing={editing}
        onEditingChange={onEditingChange}
        onSaveArtifact={onSaveArtifact}
      />
    );
  }
  return (
    <TableArtifactRenderer
      artifact={{
        artifact_id: artifact.artifact_id,
        content_url: artifactInlineContentUrl(
          workspaceId,
          artifact.artifact_id,
        ),
      }}
      mode={mode === "raw" ? "raw" : "table"}
      interaction={interaction}
    />
  );
}

export const TABLE_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("table"),
  PaneRenderer: TablePaneRenderer,
};
