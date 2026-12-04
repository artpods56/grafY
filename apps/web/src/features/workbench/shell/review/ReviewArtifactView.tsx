"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { artifactInlineContentUrl, type ArtifactRef } from "@/lib/api";
import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { SafeMarkdown } from "../../artifacts/safe-markdown";
import { TiffArtifactView } from "../../artifacts/TiffArtifactView";
import {
  CARD_TEXT_VALUE_BYTES,
  cardTextKey,
  fetchCardText,
  formatCardText,
} from "../../artifacts/artifact-renderers/card-text";
import { ImageCardPreview } from "../../artifacts/artifact-renderers/image-card-preview";
import { TableArtifactRenderer } from "../../artifacts/artifact-renderers/table-renderer";
import { usePdfPageInfos } from "../../artifacts/use-pdf-page-infos";

const s = stylex.create({
  fill: {
    width: "100%",
    height: "100%",
    minHeight: 0,
    position: "relative",
  },
  scroll: {
    width: "100%",
    height: "100%",
    overflow: "auto",
    boxSizing: "border-box",
    paddingBlock: tokens.space4,
    paddingInline: tokens.space5,
  },
  reading: {
    maxWidth: "72ch",
    marginInline: "auto",
    fontSize: tokens.fontSizeReading,
    lineHeight: 1.6,
    color: tokens.colorText,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    userSelect: "text",
  },
  markdown: { whiteSpace: "normal" },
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

/** A centred line in an empty pane: loading, nothing paired, nothing to show. */
export function PaneMessage({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" {...stylex.props(s.quiet)}>
      {children}
    </div>
  );
}

function TextView({
  workspaceId,
  artifact,
  markdown,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  markdown: boolean;
}) {
  const { data, error } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, CARD_TEXT_VALUE_BYTES),
    fetchCardText,
  );
  if (error) return <PaneMessage>{t("review.error")}</PaneMessage>;
  if (data === undefined)
    return <PaneMessage>{t("review.loading")}</PaneMessage>;
  const text = data ? formatCardText(data, artifact.artifact_type) : "";
  return (
    <div {...stylex.props(s.scroll)} data-review-text="">
      <div {...stylex.props(s.reading, markdown && s.markdown)}>
        {markdown ? <SafeMarkdown>{text}</SafeMarkdown> : text}
      </div>
    </div>
  );
}

function PdfView({
  workspaceId,
  artifact,
  alt,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  alt: string;
}) {
  const ids = React.useMemo(() => [artifact.artifact_id], [artifact]);
  const { pageInfos } = usePdfPageInfos(workspaceId, ids);
  const info = pageInfos.get(artifact.artifact_id);
  const path = pdfPath(workspaceId, artifact.artifact_id);
  const count = info?.status === "ready" ? info.pageCount : 1;
  // A multi-page PDF pages on its own (§8.6 rule 4): "Page 3 of 8".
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
  if (info?.status === "error")
    return <PaneMessage>{info.message}</PaneMessage>;
  return (
    <ImageCardPreview
      imageUrl={pdfPageUrl(path, 0)}
      alt={alt}
      focused
      pages={pages}
      unit="page"
    />
  );
}

/**
 * One artifact shown as a reader, not a canvas card (§8.2): the picture
 * viewer with zoom and pan, TIFF and PDF pages, the table, or the text at
 * reading size (15/1.6, at most 72ch).
 */
export function ReviewArtifactView({
  workspaceId,
  artifact,
  previewKind,
  name,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  previewKind: string | null;
  /** What the picture is, for its alternative text. */
  name: string;
}) {
  let body: React.ReactNode;
  switch (previewKind) {
    case "image":
      body = (
        <ImageCardPreview
          key={artifact.artifact_id}
          imageUrl={artifactInlineContentUrl(workspaceId, artifact.artifact_id)}
          alt={name}
          focused
        />
      );
      break;
    case "tiff":
      body = (
        <TiffArtifactView
          key={artifact.artifact_id}
          workspaceId={workspaceId}
          artifactId={artifact.artifact_id}
          name={name}
        />
      );
      break;
    case "pdf":
      body = (
        <PdfView
          key={artifact.artifact_id}
          workspaceId={workspaceId}
          artifact={artifact}
          alt={name}
        />
      );
      break;
    case "table":
      body = (
        <TableArtifactRenderer
          key={artifact.artifact_id}
          artifact={{
            artifact_id: artifact.artifact_id,
            content_url: artifactInlineContentUrl(
              workspaceId,
              artifact.artifact_id,
            ),
          }}
          mode="table"
        />
      );
      break;
    default:
      body = (
        <TextView
          key={artifact.artifact_id}
          workspaceId={workspaceId}
          artifact={artifact}
          markdown={previewKind === "markdown"}
        />
      );
  }
  return (
    <div data-review-artifact={previewKind ?? "text"} {...stylex.props(s.fill)}>
      {body}
    </div>
  );
}
