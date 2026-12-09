"use client";

import * as stylex from "@stylexjs/stylex";

import { artifactInlineContentUrl } from "@/lib/api";

import { TiffTextArtifact } from "../../artifact-renderers/tiff-text-renderer";
import { TiffArtifactView } from "../../TiffArtifactView";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

const s = stylex.create({
  fill: {
    position: "relative",
    width: "100%",
    height: "100%",
    minHeight: 0,
  },
});

function isTiffText(props: ArtifactPaneRendererProps): boolean {
  if (props.previewKind === "tiff-text") return true;
  return (
    props.artifact.artifact_type === "ocr.tiff_text_regions" ||
    props.artifact.artifact_type === "ocr.tiff_recognized_text"
  );
}

function TiffPaneRenderer(props: ArtifactPaneRendererProps) {
  if (isTiffText(props)) {
    return (
      <div {...stylex.props(s.fill)}>
        <TiffTextArtifact
          url={artifactInlineContentUrl(
            props.workspaceId,
            props.artifact.artifact_id,
          )}
          workspaceId={props.workspaceId}
          artifactRef={props.artifact}
          recognized={
            props.artifact.artifact_type === "ocr.tiff_recognized_text"
          }
          canEdit={props.canEdit}
          editing={props.editing}
          onEditingChange={props.onEditingChange}
          onSaveArtifact={props.onSaveArtifact}
        />
      </div>
    );
  }
  return (
    <div {...stylex.props(s.fill)}>
      <TiffArtifactView
        workspaceId={props.workspaceId}
        artifactId={props.artifact.artifact_id}
        name={props.title}
      />
    </div>
  );
}

/** A plain scan. Text regions resolve here by preview kind or by type key. */
export const TIFF_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("tiff"),
  PaneRenderer: TiffPaneRenderer,
};

export const TIFF_TEXT_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("tiff-text"),
  PaneRenderer: TiffPaneRenderer,
};
