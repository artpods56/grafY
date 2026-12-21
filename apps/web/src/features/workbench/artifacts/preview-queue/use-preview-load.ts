"use client";

import * as React from "react";

import type { PreviewPhase, PreviewProgress } from "./preview-queue-reducer";
import {
  createPreviewHolder,
  holdPreview,
  readPreviewPhase,
  readPreviewProgress,
  subscribePreviews,
  type PreviewRequest,
} from "./preview-queue-store";

/**
 * Holds a preview in the page's queue while the card asks for it and says how
 * far it is. Keyed by value: a card re-rendered with the same request keeps
 * its place, and one that only moves in or out of view keeps a running load.
 */
export function usePreviewLoad(request: PreviewRequest | null): PreviewPhase {
  const [holder] = React.useState(createPreviewHolder);
  const latest = React.useRef(request);
  React.useLayoutEffect(() => {
    latest.current = request;
  });
  const key = request?.key ?? null;
  const priority = request?.priority;
  const ready = request?.ready ?? false;
  const countedCardId = request?.countedCardId;
  React.useEffect(() => {
    if (key === null || !latest.current) return;
    return holdPreview(holder, latest.current);
  }, [holder, key, priority, countedCardId, ready]);
  const read = () => (key === null ? "waiting" : readPreviewPhase(key));
  return React.useSyncExternalStore(subscribePreviews, read, waiting);
}

const waiting = () => "waiting" as const;

export function usePreviewProgress(): PreviewProgress {
  return React.useSyncExternalStore(
    subscribePreviews,
    readPreviewProgress,
    readPreviewProgress,
  );
}
