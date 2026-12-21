"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  ImageCardPreview,
  type FocusedImagePage,
} from "../../artifact-renderers/image-card-preview";
import { usePdfPageInfos } from "../../use-pdf-page-infos";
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
  quiet: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    paddingInline: tokens.space4,
    textAlign: "center",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
});

function PdfPane({
  workspaceId,
  artifactId,
  alt,
}: {
  workspaceId: string;
  artifactId: string;
  alt: string;
}) {
  const ids = React.useMemo(() => [artifactId], [artifactId]);
  const { pageInfos } = usePdfPageInfos(workspaceId, ids);
  const info = pageInfos.get(artifactId);
  const path = pdfPath(workspaceId, artifactId);
  const count = info?.status === "ready" ? info.pageCount : 1;
  const pages = React.useMemo(
    () =>
      Array.from({ length: count }, (_, page) => ({
        imageUrl: pdfPageUrl(path, page),
        label: t("review.pager", {
          unit: t("review.unit.page"),
          index: page + 1,
          count,
        }),
      })),
    [count, path],
  );
  if (info?.status === "error") {
    return (
      <div role="status" {...stylex.props(s.quiet)}>
        {info.message}
      </div>
    );
  }
  return (
    <div {...stylex.props(s.fill)}>
      <ImageCardPreview
        imageUrl={pdfPageUrl(path, 0)}
        alt={alt}
        focused
        pages={pages}
        unit="page"
      />
    </div>
  );
}

function ImagePaneRenderer({
  workspaceId,
  artifact,
  previewKind,
  title,
  sequenceRefs,
  interaction,
}: ArtifactPaneRendererProps) {
  const pages = React.useMemo<FocusedImagePage[] | undefined>(() => {
    if (previewKind !== "image" || !sequenceRefs || sequenceRefs.length < 2)
      return;
    return sequenceRefs.map((ref, index) => ({
      imageUrl: artifactInlineContentUrl(workspaceId, ref.artifact_id),
      label: t("review.pager", {
        unit: t("review.unit.item"),
        index: index + 1,
        count: sequenceRefs.length,
      }),
    }));
  }, [previewKind, sequenceRefs, workspaceId]);
  const incoming = interaction?.lineageIncoming;
  const matches = React.useMemo(() => {
    if (!sequenceRefs || !incoming || incoming.syncMode === "off") return;
    if (incoming.status !== "resolved" && incoming.status !== "no_match")
      return;
    // A page index counts within one scan. The sequence defines reading order,
    // deduplicated by artifact identity to match lineage badge counts.
    const ids = new Set(incoming.pageMatches?.map((match) => match.artifactId));
    const seen = new Set<string>();
    const positions: number[] = [];
    sequenceRefs.forEach((ref, index) => {
      if (!ids.has(ref.artifact_id) || seen.has(ref.artifact_id)) return;
      seen.add(ref.artifact_id);
      positions.push(index);
    });
    return {
      positions,
      filter: incoming.syncMode === "filter",
      revision: incoming.selectionRevision ?? positions.join(","),
    };
  }, [incoming, sequenceRefs]);
  if (previewKind === "pdf") {
    return (
      <PdfPane
        workspaceId={workspaceId}
        artifactId={artifact.artifact_id}
        alt={title}
      />
    );
  }
  return (
    <div {...stylex.props(s.fill)}>
      <ImageCardPreview
        key={sequenceRefs?.map((ref) => ref.artifact_id).join(",")}
        imageUrl={artifactInlineContentUrl(workspaceId, artifact.artifact_id)}
        pages={pages}
        unit="item"
        matches={matches}
        alt={title}
        focused
      />
    </div>
  );
}

/** `image` and `pdf` share one picture presentation. */
export const IMAGE_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("image"),
  PaneRenderer: ImagePaneRenderer,
};
