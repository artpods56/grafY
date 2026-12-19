"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { ButtonLink } from "@/components/ui/button";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { artifactTypeKey } from "../../artifact-type-key";
import { usePaneChrome } from "../pane-chrome-context";
import type { PaneChromeSlots } from "../chrome-types";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

const s = stylex.create({
  fill: {
    display: "grid",
    alignContent: "center",
    justifyItems: "center",
    gap: tokens.space2,
    height: "100%",
    padding: tokens.space4,
    textAlign: "center",
  },
  title: {
    margin: 0,
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
  },
});

function FilePaneRenderer({
  workspaceId,
  artifact,
  title,
}: ArtifactPaneRendererProps) {
  const href = artifactInlineContentUrl(workspaceId, artifact.artifact_id);
  const typeKey = artifactTypeKey({
    id: artifact.artifact_type,
    schema_version: artifact.schema_version,
  });
  const slots = React.useMemo<PaneChromeSlots>(
    () => ({
      headerTools: (
        <ButtonLink
          href={href}
          download
          prefetch={false}
          variant="ghost"
          size="xs"
        >
          Download
        </ButtonLink>
      ),
      viewportBar: { statusText: typeKey },
    }),
    [href, typeKey],
  );
  usePaneChrome(slots);
  return (
    <div {...stylex.props(s.fill)}>
      <p {...stylex.props(s.title)}>{title}</p>
      <ButtonLink
        href={href}
        download
        prefetch={false}
        variant="secondary"
        size="sm"
      >
        Download
      </ButtonLink>
    </div>
  );
}

export const FILE_FALLBACK_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("file"),
  PaneRenderer: FilePaneRenderer,
};
