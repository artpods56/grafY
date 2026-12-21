"use client";
import * as stylex from "@stylexjs/stylex";

import type { ArtifactRef } from "@/lib/api/contract";
import { artifactThumbnailUrl } from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { ImageCardPreview } from "./artifact-renderers/image-card-preview";
import { TiffArtifactView } from "./TiffArtifactView";
import { areaLabel, numberLabel } from "./tiff-window";
import { useVirtualRaster } from "./virtual-raster";

const s = stylex.create({
  frame: { position: "relative", width: "100%", height: "100%" },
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

export function VirtualRasterCard({
  workspaceId,
  artifact,
  title,
  live,
  thumbnailUrl,
  onImageLoad,
  onSize,
  onRequestOpenInStage,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  title: string;
  live: boolean;
  thumbnailUrl?: string | null;
  onImageLoad?: React.ComponentProps<typeof ImageCardPreview>["onImageLoad"];
  onSize?: React.ComponentProps<typeof TiffArtifactView>["onSize"];
  onRequestOpenInStage?: () => void;
}) {
  const { data, error } = useVirtualRaster(workspaceId, artifact.artifact_id);
  const area = data?.window;
  if (live && (data || error))
    return (
      <div
        {...stylex.props(s.frame)}
        data-cell-interactive-viewport="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <TiffArtifactView
          workspaceId={workspaceId}
          artifactId={artifact.artifact_id}
          name={title}
          preview={{ virtual: true, area: area ?? undefined }}
          fitContent={!area}
          onSize={area ? undefined : onSize}
          selection={area ? { window: area, readOnly: true } : undefined}
          onRequestOpenInStage={onRequestOpenInStage}
        />
      </div>
    );
  return (
    <div {...stylex.props(s.frame)}>
      <ImageCardPreview
        contain
        onImageLoad={onImageLoad}
        imageUrl={
          thumbnailUrl ??
          artifactThumbnailUrl(workspaceId, artifact.artifact_id, 512)
        }
        alt={title}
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
