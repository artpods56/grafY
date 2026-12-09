"use client";

import { artifactInlineContentUrl } from "@/lib/api";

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
    />
  );
}

export const TABLE_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("table"),
  PaneRenderer: TablePaneRenderer,
};
