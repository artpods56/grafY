"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Boxes,
  File,
  FileCode,
  FileText,
  Image as ImageIcon,
  Map as MapIcon,
  Table2,
  type LucideIcon,
} from "lucide-react";

import type { PlacedLibraryItem } from "@/lib/api";
import { artifactContentUrl, artifactThumbnailUrl } from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { formatArtifactTypeTooltip } from "../artifact-type-label";
import {
  isVirtualRasterItem,
  isBrowserRenderableImage,
  isThumbnailableImage,
  libraryFileBadge,
  type LibraryFileBadgeKind,
} from "./library-tree";

const ICONS: Record<LibraryFileBadgeKind, LucideIcon> = {
  image: ImageIcon,
  map: MapIcon,
  table: Table2,
  code: FileCode,
  text: FileText,
  model: Boxes,
  other: File,
};

const s = stylex.create({
  frame: {
    width: "32px",
    height: "32px",
    position: "relative",
    flexShrink: 0,
    display: "inline-grid",
    placeItems: "center",
    color: tokens.colorMuted,
    overflow: "hidden",
    borderRadius: tokens.radiusSm,
  },
  small: { width: "22px", height: "22px", borderRadius: "3px" },
  image: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
    backgroundColor: tokens.colorSurfaceSunken,
    opacity: 0,
  },
  loaded: { opacity: 1 },
});

export function FileTypeIcon({
  item,
  size,
}: {
  item: PlacedLibraryItem | undefined;
  size: number;
}) {
  const Icon = item ? ICONS[libraryFileBadge(item).kind] : File;
  return <Icon size={size} aria-hidden="true" strokeWidth={1.6} />;
}

/** Both explorers use the same small image endpoint, including expanded pages. */
export function FileThumbnail({
  item,
  workspaceId,
  small = false,
}: {
  item: PlacedLibraryItem | undefined;
  workspaceId: string;
  small?: boolean;
}) {
  const artifact = item?.artifact;
  const url =
    item && (isVirtualRasterItem(item) || isBrowserRenderableImage(item))
      ? isThumbnailableImage(item)
        ? artifactThumbnailUrl(workspaceId, item.artifact.artifact_id, 128)
        : artifactContentUrl(workspaceId, item.artifact.content_url)
      : null;

  return (
    <span
      aria-hidden="true"
      title={
        artifact
          ? formatArtifactTypeTooltip({
              id: artifact.artifact_type,
              schema_version: artifact.schema_version,
            })
          : undefined
      }
      {...stylex.props(s.frame, small && s.small)}
    >
      <FileTypeIcon item={item} size={small ? 13 : 17} />
      {url ? <ThumbnailImage key={url} url={url} /> : null}
    </span>
  );
}

function ThumbnailImage({ url }: { url: string }) {
  const [state, setState] = React.useState<"loading" | "ready" | "error">(
    "loading",
  );
  if (state === "error") return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- same-origin artifact thumbnail
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onLoad={() => setState("ready")}
      onError={() => setState("error")}
      {...stylex.props(s.image, state === "ready" && s.loaded)}
    />
  );
}
