"use client";

import * as React from "react";

import type { MapFrameRequest } from "./map-snapshot-queue-reducer";
import {
  readMapFrame,
  requestMapFrame,
  subscribeMapFrame,
} from "./map-snapshot-store";

const noFrame = () => undefined;

/**
 * The settled frame of a map artifact as an object URL; `undefined` while none
 * exists yet, `null` once the map could not be drawn.
 */
export function useMapFrame(
  artifactId: string | null,
): string | null | undefined {
  const subscribe = React.useCallback(
    (listener: () => void) =>
      artifactId === null ? () => {} : subscribeMapFrame(artifactId, listener),
    [artifactId],
  );
  const read = () =>
    artifactId === null ? undefined : readMapFrame(artifactId);
  return React.useSyncExternalStore(subscribe, read, noFrame);
}

/**
 * Queues a frame for a settled card while it is mounted and asks. Keyed by
 * value, so a card re-rendered with the same request keeps its place.
 */
export function useMapFrameRequest(request: MapFrameRequest | null) {
  const artifactId = request?.artifactId ?? null;
  const workspaceId = request?.workspaceId ?? null;
  const width = request ? Math.round(request.width) : 0;
  const height = request ? Math.round(request.height) : 0;
  const fresh = request?.fresh ?? false;
  React.useEffect(() => {
    if (artifactId === null || workspaceId === null) return;
    if (width <= 0 || height <= 0) return;
    return requestMapFrame({ artifactId, workspaceId, width, height, fresh });
  }, [artifactId, workspaceId, width, height, fresh]);
}
