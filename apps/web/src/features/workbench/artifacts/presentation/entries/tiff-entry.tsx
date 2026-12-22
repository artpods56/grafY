"use client";

import { Button, IconButton } from "@/components/ui/button";
import {
  TiffWindowContext,
  type AreaEdit,
} from "../../../authoring/tiff-window-context";
import { usePaneChrome } from "../pane-chrome-context";
import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { type ArtifactRef } from "@/lib/api";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";

import { TiffTextArtifact } from "../../artifact-renderers/tiff-text-renderer";
import { TiffArtifactView } from "../../TiffArtifactView";
import { Crop, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { TiffAreaEditor } from "./TiffAreaEditor";
import { LiveToolRunnerMenu } from "../LiveToolRunnerMenu";
import { useCanvasCallback } from "../../../authoring/useCanvasCallback";
import { visibleFrame } from "../../image-frame";
import { reduceArea, wholePage, type AreaDraft } from "../../tiff-window";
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

function PlainTiffPane({
  workspaceId,
  artifact,
  title,
  liveTools,
  raster,
  keep,
  selectArea,
  editArea,
}: {
  raster?: VirtualRaster;
  keep?: (area: TiffWindow) => void;
  selectArea?: (page: number) => void;
  editArea?: AreaEdit;
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly title: string;
  readonly liveTools?: PaneLiveToolHost;
}) {
  const area = raster?.window;
  const [draft, dispatch] = React.useReducer(reduceArea, {
    phase: "loading",
    page: area?.page ?? 0,
    seed: null,
  } satisfies AreaDraft);
  const [trying, setTrying] = React.useState(false);
  const page = draft.page;
  const ready = draft.phase === "ready" ? draft : null;
  const trial = ready?.kept;
  const selectedArea = area ?? trial ?? ready?.bounds;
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
    selection,
    nodes: liveTools?.nodes ?? [],
    edges: liveTools?.edges ?? [],
    registry: liveTools?.registry ?? null,
    canStartRun: liveTools?.canStartRun ?? false,
    scopeKey: `${artifact.artifact_id}:${page}`,
  });
  const canTry =
    !!liveTools &&
    !area &&
    (liveTool.tools.length > 0 ||
      liveTool.runningTool !== null ||
      liveTool.result !== null);
  const clear = useCanvasCallback(() => {
    liveTool.cancel();
    liveTool.dismiss();
    if (ready) {
      dispatch({ type: "page", page, seed: null });
      dispatch({
        type: "ready",
        page,
        frame: ready.frame,
        bounds: ready.bounds,
      });
    }
    setTrying(false);
  });
  const toggle = useCanvasCallback(() => {
    if (trying) clear();
    else setTrying(true);
  });
  const slots = React.useMemo(
    () => ({
      headerTools: (
        <>
          {editArea && (
            <Button
              size="xs"
              variant="secondary"
              onKeyDown={(e) => e.stopPropagation()}
              onClick={() => editArea.open()}
            >
              {t("area.edit")}
            </Button>
          )}
          {selectArea && (
            <Button
              size="xs"
              variant="secondary"
              onKeyDown={(e) => e.stopPropagation()}
              onClick={() => selectArea(page)}
            >
              {t("area.select")}
            </Button>
          )}
          {canTry && (
            <IconButton
              size="xs"
              label={t("area.try")}
              pressed={trying}
              onClick={toggle}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape" && trying) clear();
              }}
              onKeyUp={(e) => e.stopPropagation()}
            >
              <Crop size={14} />
            </IconButton>
          )}
        </>
      ),
    }),
    [editArea, selectArea, page, canTry, trying, toggle, clear],
  );
  usePaneChrome(slots);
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

  const previewSource = React.useMemo(
    () => (raster ? { virtual: true, area: area ?? undefined } : undefined),
    [raster, area],
  );
  const { tools, runningTool } = liveTool;
  const tool = tools.length === 1 ? tools[0] : undefined;
  const canRun = liveTools?.canStartRun ?? false;
  const reason = canRun ? tool?.disabledReason : t("area.permission");
  const run =
    tool && !reason && !runningTool && trial
      ? () => void liveTool.run(tool)
      : undefined;
  const strip = (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          flexWrap: "wrap",
        }}
      >
        {runningTool ? (
          <>
            <span role="status">
              {runningTool.operatorId === "ocr.detect_tiff_text"
                ? t("area.detecting")
                : t("area.running", { title: runningTool.title })}
            </span>
            <Button size="xs" variant="ghost" onClick={liveTool.cancel}>
              {t("area.stop")}
            </Button>
          </>
        ) : tool ? (
          <Button size="xs" disabled={!run} onClick={run}>
            {tool.operatorId === "ocr.detect_tiff_text"
              ? t("area.detect")
              : t("area.run", { title: tool.title })}
          </Button>
        ) : (
          <LiveToolRunnerMenu
            tools={tools}
            canStartRun={canRun}
            runningTool={null}
            label={t("area.choose")}
            onRunTool={(item) => void liveTool.run(item)}
            onCancel={liveTool.cancel}
          />
        )}
        {keep && trial && (
          <Button size="xs" variant="secondary" onClick={() => keep(trial)}>
            {t("area.keep")}
          </Button>
        )}
        <IconButton size="xs" label={t("area.clear")} onClick={clear}>
          <X size={14} />
        </IconButton>
      </div>
      {!runningTool && reason && <div role="status">{reason}</div>}
    </>
  );
  return (
    <>
      <TiffArtifactView
        workspaceId={workspaceId}
        artifactId={artifact.artifact_id}
        name={title}
        preview={previewSource}
        pagination={
          area
            ? undefined
            : {
                page,
                onChange: (next) => {
                  setTrying(false);
                  dispatch({ type: "page", page: next, seed: null });
                },
              }
        }
        selection={area ? { window: area, readOnly: true } : undefined}
        areaSession={
          canTry && trying
            ? {
                draft,
                dispatch,
                look: "dashed",
                tool: "area",
                strip,
                onUse: run,
                onCancel: clear,
              }
            : undefined
        }
        onInfo={(info, index) =>
          dispatch({
            type: "ready",
            page: index,
            bounds: wholePage(index, info),
            frame: visibleFrame(info, index),
          })
        }
      />
      {liveTools ? (
        <PaneLiveToolDock
          liveTool={liveTool}
          hideMenu={trying && !!trial}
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
  if (editor)
    return (
      <TiffAreaEditor
        key={JSON.stringify([scan.artifact_id, editor.page, editor.seed])}
        workspaceId={props.workspaceId}
        artifact={scan}
        title={props.title}
        editor={editor}
        descriptor={descriptor}
        descriptorError={error}
        retryDescriptor={mutate}
      />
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
        key={scan.artifact_id}
        keep={
          canAuthor && areas?.keep
            ? (window) =>
                areas.keep?.(
                  {
                    ref: scan,
                    cardId,
                    producer:
                      origin && !origin.historyId
                        ? { nodeId: origin.nodeId, port: origin.port }
                        : undefined,
                  },
                  window,
                  false,
                )
            : undefined
        }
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
