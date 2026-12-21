"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { type ArtifactRef } from "@/lib/api";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";

import { TiffTextArtifact } from "../../artifact-renderers/tiff-text-renderer";
import { TiffArtifactView } from "../../TiffArtifactView";
import type { TiffWindow } from "../../TiffWindowSelector";
import { PaneLiveToolDock } from "../pane-live-tools";
import type { PaneSelection, PaneToolResultPreview } from "../selection-tools";
import { useLiveNodeTool } from "../useLiveNodeTool";
import { useTiffLiveToolOutput } from "../tiff-live-tools";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
  PaneLiveToolHost,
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

/**
 * A scan shown on its own gets a detection window: the whole page to start, and
 * whatever the person draws with the pane's crop tool. It is the area a live
 * tool call is pointed at, so a plain TIFF pane can run a step too.
 */
function PlainTiffPane({
  workspaceId,
  artifact,
  title,
  liveTools,
}: {
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly title: string;
  readonly liveTools?: PaneLiveToolHost;
}) {
  const [{ page, window }, setPage] = React.useState<{
    page: number;
    window: TiffWindow | null;
  }>({ page: 0, window: null });
  const onSize = React.useCallback(
    (width: number, height: number, page: number) => {
      setPage((current) => {
        if (current.page !== page || current.window) return current;
        return { page, window: { page, col: 0, row: 0, width, height } };
      });
    },
    [],
  );
  const selection = React.useMemo<PaneSelection | null>(
    () =>
      liveTools === undefined || window === null
        ? null
        : { kind: "tiff-window", tiffRef: artifact, window },
    [artifact, liveTools, window],
  );
  const liveTool = useLiveNodeTool({
    workspaceId,
    projectId: liveTools?.projectId ?? null,
    graphId: liveTools?.graphId ?? null,
    selection,
    nodes: liveTools?.nodes ?? [],
    edges: liveTools?.edges ?? [],
    registry: liveTools?.registry ?? null,
    canStartRun: liveTools?.canStartRun ?? false,
    scopeKey: `${artifact.artifact_id}:${page}`,
  });
  // Nothing to merge into here: the regions a call found are an artifact to
  // open, and the pane that holds them is where they join a draft.
  const output = useTiffLiveToolOutput(workspaceId, liveTool.result, null);
  const { result: liveResult, dismiss } = liveTool;
  const preview = React.useMemo<PaneToolResultPreview | null>(() => {
    const primaryRef = liveResult?.primaryRef;
    if (!liveResult || !primaryRef || !liveTools) return null;
    const count = output?.kind === "regions" ? output.regions.length : null;
    return {
      summary:
        count === null
          ? `${liveResult.tool.title} finished`
          : `Detected ${count} ${count === 1 ? "region" : "regions"}`,
      actions: [
        {
          id: "open-beside",
          label: "Open beside",
          primary: true,
          onSelect: () => {
            liveTools.onOpenArtifactBeside(primaryRef, liveResult.tool.title);
            dismiss();
          },
        },
      ],
      onDismiss: dismiss,
    };
  }, [dismiss, liveResult, liveTools, output]);

  return (
    <>
      <TiffArtifactView
        workspaceId={workspaceId}
        artifactId={artifact.artifact_id}
        name={title}
        preview={
          artifact.artifact_type === "image.virtual_raster" &&
          artifact.schema_version === 1
            ? { virtual: true }
            : undefined
        }
        pagination={{
          page,
          onChange: (next) => setPage({ page: next, window: null }),
        }}
        selection={
          window
            ? { window, onChange: (next) => setPage({ page, window: next }) }
            : undefined
        }
        onSize={onSize}
      />
      {liveTools ? (
        <PaneLiveToolDock
          liveTool={liveTool}
          canStartRun={liveTools.canStartRun}
          label="Selected area"
          preview={preview}
        />
      ) : null}
    </>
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
          origin={props.resultOrigin}
          recognized={
            props.artifact.artifact_type === "ocr.tiff_recognized_text"
          }
          canEdit={props.canEdit}
          editing={props.editing}
          onEditingChange={props.onEditingChange}
          onSaveArtifact={props.onSaveArtifact}
          liveTools={props.liveTools}
        />
      </div>
    );
  }
  return (
    <div {...stylex.props(s.fill)}>
      <PlainTiffPane
        key={props.artifact.artifact_id}
        workspaceId={props.workspaceId}
        artifact={props.artifact}
        title={props.title}
        liveTools={props.liveTools}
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
