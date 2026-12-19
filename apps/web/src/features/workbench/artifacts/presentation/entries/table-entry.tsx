"use client";

import { artifactInlineContentUrl } from "@/lib/api/artifacts";

import { TableArtifactRenderer } from "../../artifact-renderers/table-renderer";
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
  visibleColumns,
  onVisibleColumnsChange,
}: ArtifactPaneRendererProps) {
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
      visibleColumns={visibleColumns}
      onVisibleColumnsChange={onVisibleColumnsChange}
    />
  );
}

export const TABLE_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("table"),
  PaneRenderer: TablePaneRenderer,
};
