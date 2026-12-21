"use client";
import * as stylex from "@stylexjs/stylex";

import { useSWRConfig } from "swr";
import { Button } from "@/components/ui/button";
import type { ArtifactRef } from "@/lib/api/contract";
import {
  artifactInlineContentUrl,
  artifactThumbnailUrl,
} from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { ImageCardPreview } from "./artifact-renderers/image-card-preview";
import { TiffArtifactView } from "./TiffArtifactView";
import { areaLabel, numberLabel } from "./tiff-window";
import { useVirtualRaster, type VirtualRaster } from "./virtual-raster";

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
  selected,
  thumbnailUrl,
  onImageLoad,
  onSize,
  onRequestOpenInStage,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  title: string;
  live: boolean;
  selected: boolean;
  thumbnailUrl?: string | null;
  onImageLoad?: React.ComponentProps<typeof ImageCardPreview>["onImageLoad"];
  onSize?: React.ComponentProps<typeof TiffArtifactView>["onSize"];
  onRequestOpenInStage?: () => void;
}) {
  const { cache } = useSWRConfig();
  const active = selected || live;
  const { data, error, mutate } = useVirtualRaster(
    workspaceId,
    active ? artifact.artifact_id : undefined,
  );
  const descriptor: VirtualRaster | undefined = active
    ? data
    : cache.get(artifactInlineContentUrl(workspaceId, artifact.artifact_id))
        ?.data;
  const area = descriptor?.window;
  if (live && data && !error)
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
      {active && error ? (
        <span
          {...stylex.props(s.badge)}
          role="status"
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          Layer details unavailable{" "}
          <Button size="xs" onClick={() => void mutate()}>
            Retry
          </Button>
        </span>
      ) : area ? (
        <span
          {...stylex.props(s.badge)}
          title={`Column ${area.col}, row ${area.row} · ${areaLabel(area)}`}
        >
          Page {area.page + 1} · {numberLabel(area.width)} ×{" "}
          {numberLabel(area.height)} px
        </span>
      ) : null}
    </div>
  );
}
