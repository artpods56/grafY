"use client";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";
import { AreaLocator } from "./AreaLocator";
import { useImageInfo } from "./use-image-info";
import { Button } from "@/components/ui/button";
import type { ArtifactRef } from "@/lib/api/contract";
import { artifactThumbnailUrl } from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { ImageCardPreview } from "./artifact-renderers/image-card-preview";
import { TiffArtifactView } from "./TiffArtifactView";

import { useVirtualRaster } from "./virtual-raster";

const s = stylex.create({
  frame: {
    containerType: "size",
    position: "relative",
    width: "100%",
    height: "100%",
  },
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
  onRequestOpenInStage,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  title: string;
  live: boolean;
  selected: boolean;
  thumbnailUrl?: string | null;
  onImageLoad?: React.ComponentProps<typeof ImageCardPreview>["onImageLoad"];
  onRequestOpenInStage?: () => void;
}) {
  const { data, error, mutate } = useVirtualRaster(
    workspaceId,
    artifact.artifact_id,
  );
  const area = data?.window;
  const { data: info } = useImageInfo(
    workspaceId,
    area ? artifact.artifact_id : undefined,
    area?.page ?? 0,
  );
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
      {selected && error ? (
        <span
          {...stylex.props(s.badge)}
          role="status"
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {t("area.layersFailed")}{" "}
          <Button
            size="xs"
            onClick={() => void mutate().catch(() => undefined)}
          >
            {t("area.retry")}
          </Button>
        </span>
      ) : area && info ? (
        info.extent && info.frame === null ? (
          <span {...stylex.props(s.badge)}>{t("area.nothing")}</span>
        ) : (
          <AreaLocator
            workspaceId={workspaceId}
            id={artifact.artifact_id}
            page={area.page}
            info={info}
          />
        )
      ) : null}
    </div>
  );
}
