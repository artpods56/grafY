"use client";
import * as stylex from "@stylexjs/stylex";
import type { AreaEditor } from "../../authoring/tiff-window-context";
import type { ArtifactRef } from "@/lib/api/contract";
import { artifactThumbnailUrl } from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { TiffArtifactView } from "../TiffArtifactView";
import {
  areaLabel,
  numberLabel,
  type TiffWindowDescriptor,
} from "../tiff-window";
import { useTiffWindow } from "../use-tiff-window";

const s = stylex.create({
  frame: { position: "relative", width: "100%", height: "100%" },
  image: { width: "100%", height: "100%", objectFit: "contain" },
  badge: {
    position: "absolute",
    bottom: 4,
    left: 4,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    borderRadius: tokens.radiusSm,
    padding: "2px 5px",
    maxWidth: "calc(100% - 8px)",
  },
});

export function WindowView({
  workspaceId,
  descriptor,
  editor,
  title,
  onRequestOpenInStage,
}: {
  workspaceId: string;
  descriptor: TiffWindowDescriptor;
  editor?: AreaEditor;
  title: string;
  onRequestOpenInStage?: () => void;
}) {
  const { source, raster, window } = descriptor;
  return (
    <TiffArtifactView
      workspaceId={workspaceId}
      artifactId={(raster ?? source).artifact_id}
      name={title}
      preview={{
        virtual: !!raster,
        sourceId: source.artifact_id,
        area: window,
      }}
      selection={
        editor
          ? {
              window: editor.seed
                ? { ...editor.seed, page: window.page }
                : window,
              bounds: window,
              editing: true,
              onCancel: editor.cancel,
              onChange: (next, whole) => editor.apply(next, !!whole),
            }
          : { window, readOnly: true }
      }
      onRequestOpenInStage={onRequestOpenInStage}
    />
  );
}

export function TiffWindowArtifact({
  workspaceId,
  artifact,
  title,
  live,
  thumbnailUrl,
  onRequestOpenInStage,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  title: string;
  live: boolean;
  thumbnailUrl?: string | null;
  onRequestOpenInStage?: () => void;
}) {
  const { data, error } = useTiffWindow(workspaceId, artifact.artifact_id);
  const area = data?.window;
  if (live && data)
    return (
      <div
        {...stylex.props(s.frame)}
        data-cell-interactive-viewport="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <WindowView
          workspaceId={workspaceId}
          descriptor={data}
          title={title}
          onRequestOpenInStage={onRequestOpenInStage}
        />
      </div>
    );
  return (
    <div {...stylex.props(s.frame)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated thumbnail */}
      <img
        src={
          thumbnailUrl ??
          artifactThumbnailUrl(workspaceId, artifact.artifact_id, 512)
        }
        alt={title}
        {...stylex.props(s.image)}
      />
      {area ? (
        <span
          {...stylex.props(s.badge)}
          title={`Column ${area.col}, row ${area.row} · ${areaLabel(area)}`}
        >
          Page {area.page + 1} · {numberLabel(area.width)} ×{" "}
          {numberLabel(area.height)} px
        </span>
      ) : error ? (
        <span {...stylex.props(s.badge)} role="status">
          Area unavailable
        </span>
      ) : null}
    </div>
  );
}
