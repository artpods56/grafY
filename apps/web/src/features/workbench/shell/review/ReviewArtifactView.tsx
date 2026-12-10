"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { ErrorBoundary } from "@/components/error-boundary";
import type { ArtifactPreviewKind, ArtifactRef } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { defaultPresentationRegistry } from "../../artifacts/presentation/registry";

const s = stylex.create({
  fill: {
    width: "100%",
    height: "100%",
    minHeight: 0,
    position: "relative",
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

/** A centred line in an empty pane: loading, nothing paired, nothing to show. */
export function PaneMessage({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" {...stylex.props(s.quiet)}>
      {children}
    </div>
  );
}

function isPreviewKind(value: string | null): value is ArtifactPreviewKind {
  if (!value) return false;
  const entry = defaultPresentationRegistry.resolveByPreviewKind(
    value as ArtifactPreviewKind,
  );
  return entry.previewKinds?.includes(value as ArtifactPreviewKind) ?? false;
}

/**
 * One artifact shown as a reader, not a canvas card (§8.2). Which viewer
 * draws it comes from the presentation registry, so a text-region scan keeps
 * its polygons instead of falling through to a raw text dump.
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
  const requested = isPreviewKind(previewKind) ? previewKind : null;
  const entry = defaultPresentationRegistry.resolve({
    artifact,
    previewKind: requested,
  });
  const renderedKind =
    requested && entry.previewKinds?.includes(requested)
      ? requested
      : (entry.previewKinds?.[0] ?? "file");
  const Pane = entry.PaneRenderer;
  return (
    <div data-review-artifact={previewKind ?? "text"} {...stylex.props(s.fill)}>
      <ErrorBoundary
        boundary="artifact viewer"
        resetKeys={[artifact.artifact_id, renderedKind]}
      >
        <Pane
          key={artifact.artifact_id}
          workspaceId={workspaceId}
          artifact={artifact}
          previewKind={renderedKind}
          title={name}
          canEdit={false}
          editing={false}
        />
      </ErrorBoundary>
    </div>
  );
}
