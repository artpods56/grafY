"use client";

import * as React from "react";

import type { PreviewPriority } from "../preview-queue/preview-queue-reducer";
import { retryPreview } from "../preview-queue/preview-queue-store";
import { usePreviewLoad } from "../preview-queue/use-preview-load";
import type { MapFrameRequest } from "./map-snapshot-queue-reducer";
import {
  forgetMapFailure,
  readMapFrame,
  readMapRejection,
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

/** Whether the server refused to draw the artifact as a map for good. */
export function useMapRejected(artifactId: string | null): boolean {
  const subscribe = React.useCallback(
    (listener: () => void) =>
      artifactId === null ? () => {} : subscribeMapFrame(artifactId, listener),
    [artifactId],
  );
  const read = () =>
    artifactId !== null && readMapRejection(artifactId) !== undefined;
  return React.useSyncExternalStore(subscribe, read, notRejected);
}

const notRejected = () => false;

export function mapFrameKey(artifactId: string): string {
  return `map:${artifactId}`;
}

export function retryMapFrame(artifactId: string): void {
  forgetMapFailure(artifactId);
  retryPreview(mapFrameKey(artifactId));
}

/**
 * Waits in the page's preview queue for a settled card's frame, then has the
 * hidden map draw it. Keyed by value, so a card re-rendered with the same
 * request keeps its place.
 */
export function useMapFrameRequest(
  request: MapFrameRequest | null,
  {
    priority = "view",
    countedCardId = null,
  }: {
    readonly priority?: PreviewPriority;
    readonly countedCardId?: string | null;
  } = {},
) {
  const drawable =
    request !== null &&
    Math.round(request.width) > 0 &&
    Math.round(request.height) > 0;
  return usePreviewLoad(
    drawable
      ? {
          key: mapFrameKey(request.artifactId),
          lane: "map",
          ready: Boolean(readMapFrame(request.artifactId)),
          priority: request.fresh && priority !== "user" ? "fresh" : priority,
          countedCardId,
          run: (signal) =>
            drawMapFrame(
              {
                ...request,
                width: Math.round(request.width),
                height: Math.round(request.height),
              },
              signal,
            ),
        }
      : null,
  );
}

function drawMapFrame(
  request: MapFrameRequest,
  signal: AbortSignal,
): Promise<void> {
  const { artifactId } = request;
  forgetMapFailure(artifactId);
  return new Promise((resolve, reject) => {
    const stop = () => {
      signal.removeEventListener("abort", onAbort);
      unsubscribe();
      withdraw();
    };
    const settle = () => {
      const frame = readMapFrame(artifactId);
      if (frame === undefined) return;
      stop();
      if (frame === null) {
        // On a slow link its tiles time out, and are cached for the next try.
        // A refusal keeps its status, so the preview queue does not retry it.
        reject(
          readMapRejection(artifactId) ??
            new Error("The map could not be drawn."),
        );
      } else resolve();
    };
    const unsubscribe = subscribeMapFrame(artifactId, settle);
    const withdraw = requestMapFrame(request);
    const onAbort = () => {
      stop();
      reject(new DOMException("Preview cancelled", "AbortError"));
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    settle();
  });
}
