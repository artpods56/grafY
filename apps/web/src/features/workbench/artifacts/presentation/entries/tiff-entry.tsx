"use client";

import { Button } from "@/components/ui/button";
import {
  TiffWindowContext,
  type AreaEditor,
} from "../../../authoring/tiff-window-context";
import { usePaneChrome } from "../pane-chrome-context";
import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { type ArtifactRef } from "@/lib/api";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";

import { TiffTextArtifact } from "../../artifact-renderers/tiff-text-renderer";
import { TiffArtifactView } from "../../TiffArtifactView";
import type { TiffWindowSelection } from "../../TiffWindowSelector";
import type { TiffWindow } from "../../tiff-window";
import { useVirtualRaster, type VirtualRaster } from "../../virtual-raster";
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
  raster,
  editor,
  selectArea,
  editArea,
}: {
  raster?: VirtualRaster;
  editor?: AreaEditor;
  selectArea?: (page: number) => void;
  editArea?: () => void;
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly title: string;
  readonly liveTools?: PaneLiveToolHost;
}) {
  const area = raster?.window;
  const [{ page, window }, setPage] = React.useState<{
    page: number;
    window: TiffWindow | null;
  }>({ page: area?.page ?? editor?.page ?? 0, window: null });
  const slots = React.useMemo(
    () =>
      (selectArea || editArea) && !editor
        ? {
            headerTools: (
              <>
                {editArea && (
                  <Button
                    size="xs"
                    variant="secondary"
                    onKeyDown={(e) => e.stopPropagation()}
                    onClick={editArea}
                  >
                    Edit area…
                  </Button>
                )}
                {selectArea && (
                  <Button
                    size="xs"
                    variant="secondary"
                    onKeyDown={(e) => e.stopPropagation()}
                    onClick={() => selectArea(page)}
                  >
                    Select area…
                  </Button>
                )}
              </>
            ),
          }
        : null,
    [selectArea, editArea, editor, page],
  );
  usePaneChrome(slots);
  const onSize = React.useCallback(
    (width: number, height: number, page: number) => {
      setPage((current) => {
        if (current.page !== page || current.window) return current;
        return {
          page,
          window:
            editor?.seed?.page === page
              ? editor.seed
              : { page, col: 0, row: 0, width, height },
        };
      });
    },
    [editor],
  );
  const selectedArea = area ?? window;
  const selection = React.useMemo<PaneSelection | null>(
    () =>
      !liveTools
        ? null
        : selectedArea
          ? {
              kind: "tiff-window",
              tiffRef: artifact,
              raster,
              window: selectedArea,
              windowRef: area ? artifact : undefined,
            }
          : null,
    [artifact, liveTools, area, selectedArea, raster],
  );
  const liveTool = useLiveNodeTool({
    workspaceId,
    projectId: liveTools?.projectId ?? null,
    graphId: liveTools?.graphId ?? null,
    projectGraphs: liveTools?.projectGraphs,
    secretStatusesByGraph: liveTools?.secretStatusesByGraph,
    selection: editor ? null : selection,
    nodes: liveTools?.nodes ?? [],
    edges: liveTools?.edges ?? [],
    registry: liveTools?.registry ?? null,
    canStartRun: liveTools?.canStartRun ?? false,
    scopeKey: `${artifact.artifact_id}:${page}`,
  });
  const onlyTool = liveTool.tools.length === 1 ? liveTool.tools[0] : undefined;
  const singleCrop =
    onlyTool?.operatorId === "ocr.detect_tiff_text" &&
    liveTools?.nodes.some(
      (node) =>
        node.id === onlyTool.nodeId &&
        node.data.config.strategy === "Single crop",
    );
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

  function viewerSelection(): TiffWindowSelection | undefined {
    if (!selectedArea) return undefined;
    if (editor) {
      return {
        window:
          area && editor.seed
            ? { ...editor.seed, page: area.page }
            : selectedArea,
        bounds: area ?? undefined,
        editing: true,
        onCancel: editor.cancel,
        onChange: (next, whole) => editor.apply(next, !!whole),
      };
    }
    if (area) return { window: area, readOnly: true };
    return {
      window: selectedArea,
      singleCrop,
      onChange: (next) => setPage({ page, window: next }),
    };
  }

  return (
    <>
      <TiffArtifactView
        workspaceId={workspaceId}
        artifactId={artifact.artifact_id}
        name={title}
        preview={
          artifact.artifact_type === "image.virtual_raster" &&
          artifact.schema_version === 1
            ? { virtual: true, area: area ?? undefined }
            : undefined
        }
        pagination={
          area
            ? undefined
            : {
                page,
                onChange: (next) => setPage({ page: next, window: null }),
              }
        }
        selection={viewerSelection()}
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
  const areas = React.useContext(TiffWindowContext);
  const cardId = props.editScope?.cardId;
  const origin = props.resultOrigin;
  const canAuthor = props.canEdit && !props.isSequence;
  const editId =
    cardId ?? (origin?.port === "window" ? origin.nodeId : undefined);
  const editArea =
    canAuthor &&
    props.artifact.artifact_type === "image.virtual_raster" &&
    !origin?.historyId &&
    origin?.isCurrentSingle !== false &&
    editId
      ? areas?.edit.get(editId)
      : undefined;
  const selectArea = React.useMemo(
    () =>
      canAuthor && areas?.select
        ? (page: number) =>
            areas.select?.(
              props.artifact,
              cardId,
              origin && !origin.historyId
                ? { nodeId: origin.nodeId, port: origin.port }
                : undefined,
              page,
            )
        : undefined,
    [canAuthor, areas, props.artifact, cardId, origin],
  );
  const source = areas?.editor?.source;
  const matches =
    source?.kind === "output"
      ? origin?.nodeId === source.nodeId &&
        origin.port === source.port &&
        !origin.historyId
      : source?.kind === "artifact" &&
        source.ref.artifact_id === props.artifact.artifact_id &&
        (!source.cardId || source.cardId === cardId);
  const editor =
    matches && canAuthor ? (areas?.editor ?? undefined) : undefined;
  // Keep the Stage anchor while following a replacement input. Remounting by
  // ID drops both the old page dimensions and any uncommitted pointer gesture.
  const scan = editor?.input ?? props.artifact;
  const isVirtual = scan.artifact_type === "image.virtual_raster";
  const {
    data: descriptor,
    error,
    mutate,
  } = useVirtualRaster(
    props.workspaceId,
    isVirtual ? scan.artifact_id : undefined,
  );
  if (isVirtual && !descriptor)
    return (
      <span role="status">
        {error ? (
          <Button onClick={() => void mutate().catch(() => undefined)}>
            Retry loading virtual raster
          </Button>
        ) : (
          "Loading area…"
        )}
      </span>
    );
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
        key={JSON.stringify([
          scan.artifact_id,
          !!editor,
          editor?.page,
          editor?.seed,
        ])}
        editor={editor}
        raster={descriptor}
        selectArea={selectArea}
        editArea={editArea}
        workspaceId={props.workspaceId}
        artifact={scan}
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
