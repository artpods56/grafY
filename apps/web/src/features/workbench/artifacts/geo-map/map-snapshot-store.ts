import { ApiError } from "@/lib/api/client";

import { setPreviewCameraMoving } from "../preview-queue/preview-queue-store";
import {
  initialMapSnapshotQueue,
  reduceMapSnapshotQueue,
  type MapFrameRequest,
  type MapSnapshotQueueAction,
  type MapSnapshotQueueEffect,
} from "./map-snapshot-queue-reducer";

/**
 * Static frames of map artifacts for settled canvas cards, by artifact id.
 *
 * One store for the page: an artifact id names one immutable map, so a frame
 * drawn for one card serves every card and Graph that shows the artifact, and
 * a canvas re-render (presence, a peer's drag) never restarts the queue.
 * Which card's frame is asked for next is the page's preview queue's choice
 * (`preview-queue/`); this one makes sure only one map draws at a time.
 * The React hooks over it live in `use-map-frame.ts`.
 */

/** Frames kept beyond this many are evicted, oldest first, unless a card shows them. */
const MAX_FRAMES = 64;
/** The camera is at rest once it has not moved for this long. */
const CAMERA_REST_MS = 250;

const frames = new Map<string, string>();
/** Failures the server will repeat: the artifact cannot be a map (400, 413). */
const rejections = new Map<string, ApiError>();
const listeners = new Map<string, Set<() => void>>();
let queue = initialMapSnapshotQueue;
let renderer: AbortController | null = null;
let restTimer: ReturnType<typeof setTimeout> | null = null;

function dispatch(action: MapSnapshotQueueAction) {
  const effects: MapSnapshotQueueEffect[] = [];
  queue = reduceMapSnapshotQueue(queue, action, (effect) =>
    effects.push(effect),
  );
  for (const effect of effects) {
    if (effect.type === "abort") renderer?.abort();
    else {
      renderer = new AbortController();
      void drawFrame(effect.request, renderer.signal);
    }
  }
}

async function drawFrame(request: MapFrameRequest, signal: AbortSignal) {
  let frame: Blob | null = null;
  let rejection: ApiError | null = null;
  try {
    const { renderMapFrame } = await import("./map-snapshot-render");
    signal.throwIfAborted();
    frame = await renderMapFrame(request, signal);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 400 || error.status === 413)
    ) {
      rejection = error;
    }
  }
  renderer = null;
  // A live map may have handed over its own frame meanwhile. It wins.
  const superseded = signal.aborted || queue.framed.has(request.artifactId);
  if (rejection && !superseded) rejections.set(request.artifactId, rejection);
  dispatch({
    type: "render_finished",
    artifactId: request.artifactId,
    outcome: superseded ? "aborted" : frame ? "ok" : "failed",
  });
  if (superseded) return;
  if (frame) setFrame(request.artifactId, URL.createObjectURL(frame));
  else notify(request.artifactId);
}

function setFrame(artifactId: string, url: string) {
  const previous = frames.get(artifactId);
  if (previous) URL.revokeObjectURL(previous);
  frames.delete(artifactId);
  frames.set(artifactId, url);
  notify(artifactId);
  evictFrames();
}

function evictFrames() {
  for (const [artifactId, url] of frames) {
    if (frames.size <= MAX_FRAMES) return;
    if (listeners.get(artifactId)?.size) continue;
    frames.delete(artifactId);
    URL.revokeObjectURL(url);
    dispatch({ type: "frame_dropped", artifactId });
  }
}

function notify(artifactId: string) {
  for (const listener of listeners.get(artifactId) ?? []) listener();
}

/**
 * Keeps the frame a live map has just drawn as the artifact's settled picture.
 * Call it right after `map.redraw()` and before `map.remove()`: the canvas is
 * read in the same task, before its WebGL context goes away.
 */
export function keepLiveMapFrame(
  artifactId: string,
  canvas: HTMLCanvasElement,
) {
  dispatch({ type: "frame_kept", artifactId });
  canvas.toBlob((frame) => {
    if (frame) {
      setFrame(artifactId, URL.createObjectURL(frame));
    } else if (!frames.has(artifactId)) {
      dispatch({ type: "frame_dropped", artifactId });
    }
  }, "image/png");
}

/**
 * Tells the queue the canvas camera moved (wheel, pinch, pan, a followed
 * peer's glide). Nothing new is drawn until it has rested for a moment.
 */
export function noteCanvasCameraMotion() {
  if (!queue.moving) {
    dispatch({ type: "camera_moved" });
    setPreviewCameraMoving(true);
  }
  if (restTimer !== null) clearTimeout(restTimer);
  restTimer = setTimeout(() => {
    restTimer = null;
    dispatch({ type: "camera_settled" });
    setPreviewCameraMoving(false);
  }, CAMERA_REST_MS);
}

/**
 * The settled frame of a map artifact as an object URL; `undefined` while none
 * exists yet, `null` once the map could not be drawn.
 */
export function readMapFrame(artifactId: string): string | null | undefined {
  const frame = frames.get(artifactId);
  if (frame !== undefined) return frame;
  return queue.failed.has(artifactId) ? null : undefined;
}

/** The answer that says this artifact will never draw as a map, if one came. */
export function readMapRejection(artifactId: string): ApiError | undefined {
  return rejections.get(artifactId);
}

/** Calls `listener` whenever the artifact's frame arrives, changes or fails. */
export function subscribeMapFrame(artifactId: string, listener: () => void) {
  let set = listeners.get(artifactId);
  if (!set) {
    set = new Set();
    listeners.set(artifactId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(artifactId);
  };
}

/** Lets a map that could not be drawn be asked for again. */
export function forgetMapFailure(artifactId: string) {
  if (!queue.failed.has(artifactId)) return;
  rejections.delete(artifactId);
  dispatch({ type: "failure_forgotten", artifactId });
  notify(artifactId);
}

/** Queues a frame for a settled card; the returned function withdraws it. */
export function requestMapFrame(request: MapFrameRequest): () => void {
  dispatch({ type: "wanted", request });
  return () => dispatch({ type: "unwanted", artifactId: request.artifactId });
}
