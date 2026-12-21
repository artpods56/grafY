"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useSWRConfig } from "swr";

import type { ThumbnailEdge } from "@/lib/api/contract";

import { PlateShine } from "../../artifacts/plate-shine";
import type { PreviewPriority } from "../../artifacts/preview-queue/preview-queue-reducer";
import { retryPreview } from "../../artifacts/preview-queue/preview-queue-store";
import { usePreviewLoad } from "../../artifacts/preview-queue/use-preview-load";
import {
  PreviewFailure,
  PreviewSkeleton,
  previewSkeletonKind,
} from "../../artifacts/preview-skeleton";
import type { CardPreviewMode } from "../cell-card-geometry";
import type { ArtifactCardSurfaceData } from "../cell-contracts";
import { platePreviewLoad } from "./plate-preview-load";

const FULL_EDGE: ThumbnailEdge = 1024;

const fadeIn = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

const s = stylex.create({
  content: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
  },
  reveal: {
    animationName: fadeIn,
    animationDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    animationTimingFunction: "ease-out",
  },
});

interface DrawnPreview {
  /** What the surface shows, whatever size its picture has. */
  readonly content: string;
  readonly key: string;
  readonly edge: ThumbnailEdge;
  readonly surface: ArtifactCardSurfaceData;
  /** The scene's own picture URL: natural sizes are kept under it. */
  readonly imageUrl: string | null | undefined;
}

function contentOf(surface: ArtifactCardSurfaceData): string {
  return JSON.stringify([
    surface.previewKind,
    surface.workspaceId,
    surface.artifact?.artifact_id,
    surface.imageUrl,
    surface.tiffText?.url,
    surface.tiffText?.inputRegionsUrl,
    surface.tiffText?.linkedWindow?.artifactId,
    surface.tiffText?.linkedWindow?.selection.window,
  ]);
}

/** How urgently a settled or selected card wants its preview. */
export function previewPriority(
  mode: CardPreviewMode,
  inView: boolean,
): PreviewPriority {
  if (mode === "selected") return "user";
  return inView ? "view" : "near";
}

/**
 * Draws a card's preview once the page's queue has loaded it.
 *
 * A live card never waits. Any other shows a skeleton until its first preview
 * is there, and from then on always a picture: the old one stays under the
 * shine while a new result loads, and a small one stays until the sharper one
 * a zoom asked for has replaced it. A card that leaves the frame asks for
 * nothing and keeps what it has.
 */
export function QueuedPlatePreview({
  cardId,
  surface,
  mode,
  inView,
  edge,
  interactive,
  contentInsets,
  children,
}: {
  cardId: string;
  surface: ArtifactCardSurfaceData;
  mode: CardPreviewMode;
  inView: boolean;
  /** Long side of the picture the card needs at this zoom, in device pixels. */
  edge: ThumbnailEdge;
  interactive: boolean;
  /** Room the drawn content leaves at the plate's sides. */
  contentInsets?: Pick<React.CSSProperties, "left" | "right">;
  children: (drawn: DrawnPreview) => React.ReactNode;
}) {
  const swr = useSWRConfig();
  const [shown, setShown] = React.useState<DrawnPreview | null>(null);
  const live = mode === "live";
  const content = contentOf(surface);
  const same = shown?.content === content ? shown : null;
  const wantedEdge = live
    ? FULL_EDGE
    : (Math.max(edge, same?.edge ?? 0) as ThumbnailEdge);
  const load = platePreviewLoad(surface, wantedEdge, swr);
  const current: DrawnPreview = {
    content,
    key: load?.key ?? content,
    edge: wantedEdge,
    surface: load?.surface ?? surface,
    imageUrl: surface.imageUrl,
  };
  // An editable card saves into its next artifact and draws the saved words
  // itself while they come back, so its content is never held back.
  const ownsContent =
    shown !== null &&
    surface.authorable === true &&
    surface.producerLinked !== true;
  const direct =
    live ||
    load === null ||
    load.cached ||
    ownsContent ||
    same?.key === current.key;
  const sharper = same !== null && !direct;
  let priority = previewPriority(mode, inView);
  if (sharper) priority = "detail";
  else if (shown !== null && priority !== "user") priority = "fresh";
  const phase = usePreviewLoad(
    load === null || live || mode === "offscreen"
      ? null
      : {
          key: load.key,
          run: load.run,
          lane: load.lane,
          ready: direct,
          priority,
          countedCardId: inView && !sharper ? cardId : null,
        },
  );
  const open = direct || phase === "ready";
  if (
    open &&
    (shown?.key !== current.key || shown.content !== current.content)
  ) {
    setShown(current);
  }
  const held =
    shown?.surface.previewKind === surface.previewKind ? shown : null;
  const drawn = open ? current : held;
  const failed = !open && phase === "failed" && !sharper;
  const onRetry =
    interactive && load ? () => retryPreview(load.key) : undefined;
  // Only a new content mount after a skeleton fades in. Sharpening and
  // replacing a held picture reuse the wrapper, so neither restarts the fade.
  const [waited, setWaited] = React.useState(drawn === null);
  if (!waited && drawn === null) setWaited(true);
  let status: React.ReactNode = null;
  if (failed) {
    status = <PreviewFailure over={drawn !== null} onRetry={onRetry} />;
  } else if (drawn === null) {
    status = (
      <PreviewSkeleton
        kind={previewSkeletonKind(surface.previewKind)}
        loading={phase === "loading"}
      />
    );
  } else if (!open && !sharper && mode !== "offscreen") {
    status = <PlateShine />;
  }
  return (
    <>
      {drawn ? (
        <div
          data-preview-content="true"
          {...stylex.props(s.content, waited && s.reveal)}
          style={contentInsets}
        >
          {children(drawn)}
        </div>
      ) : null}
      {status}
    </>
  );
}
