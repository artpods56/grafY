/**
 * The queue that draws static frames of map artifacts for settled canvas cards.
 *
 * A settled map card shows a picture of its map instead of a live MapLibre
 * instance: a browser keeps only about 16 WebGL contexts, and a canvas full of
 * live maps loses the oldest ones. Frames are drawn one at a time on a hidden
 * map, never while the canvas camera moves, newest Run results first.
 *
 * Pure: no React, no DOM, no MapLibre. The store in `map-snapshot-store.ts`
 * runs the effects.
 */

export interface MapFrameRequest {
  readonly artifactId: string;
  readonly workspaceId: string;
  /** The card plate's size in CSS pixels; the frame is drawn at this size. */
  readonly width: number;
  readonly height: number;
  /** The card's artifact changed while it was on the canvas: a Run's new result. */
  readonly fresh: boolean;
}

interface WantedFrame {
  readonly request: MapFrameRequest;
  /** How many mounted cards wait for this frame. */
  readonly holders: number;
}

export interface MapSnapshotQueueState {
  /** Frames cards wait for, in the order they first asked. */
  readonly wanted: ReadonlyMap<string, WantedFrame>;
  /** The artifact the hidden map is drawing, or `null`. */
  readonly rendering: string | null;
  /** The canvas camera is moving: start nothing until it rests. */
  readonly moving: boolean;
  /** Artifacts with a frame, or with a live map's frame being encoded. */
  readonly framed: ReadonlySet<string>;
  /** Artifacts whose frame could not be drawn; retried only when asked to. */
  readonly failed: ReadonlySet<string>;
}

export type MapSnapshotQueueAction =
  | { readonly type: "wanted"; readonly request: MapFrameRequest }
  | { readonly type: "unwanted"; readonly artifactId: string }
  | { readonly type: "camera_moved" }
  | { readonly type: "camera_settled" }
  | {
      readonly type: "render_finished";
      readonly artifactId: string;
      readonly outcome: "ok" | "failed" | "aborted";
    }
  /** A person asked for a failed frame again. */
  | { readonly type: "failure_forgotten"; readonly artifactId: string }
  /** A live map is handing over its last frame (see `keepLiveMapFrame`). */
  | { readonly type: "frame_kept"; readonly artifactId: string }
  /** A kept frame could not be encoded, or was evicted from the cache. */
  | { readonly type: "frame_dropped"; readonly artifactId: string };

export type MapSnapshotQueueEffect =
  | { readonly type: "render"; readonly request: MapFrameRequest }
  | { readonly type: "abort" };

export const initialMapSnapshotQueue: MapSnapshotQueueState = {
  wanted: new Map(),
  rendering: null,
  moving: false,
  framed: new Set(),
  failed: new Set(),
};

export function reduceMapSnapshotQueue(
  state: MapSnapshotQueueState,
  action: MapSnapshotQueueAction,
  exec: (effect: MapSnapshotQueueEffect) => void,
): MapSnapshotQueueState {
  return startNext(applyAction(state, action, exec), exec);
}

function applyAction(
  state: MapSnapshotQueueState,
  action: MapSnapshotQueueAction,
  exec: (effect: MapSnapshotQueueEffect) => void,
): MapSnapshotQueueState {
  switch (action.type) {
    case "wanted": {
      const id = action.request.artifactId;
      const wanted = new Map(state.wanted);
      wanted.set(id, {
        request: action.request,
        holders: (state.wanted.get(id)?.holders ?? 0) + 1,
      });
      return { ...state, wanted };
    }
    case "unwanted": {
      const current = state.wanted.get(action.artifactId);
      if (!current) return state;
      const wanted = new Map(state.wanted);
      if (current.holders > 1) {
        wanted.set(action.artifactId, {
          ...current,
          holders: current.holders - 1,
        });
      } else {
        wanted.delete(action.artifactId);
        // Keep the slot until the renderer has torn down its WebGL context.
        if (state.rendering === action.artifactId) exec({ type: "abort" });
      }
      return { ...state, wanted };
    }
    case "camera_moved":
      return state.moving ? state : { ...state, moving: true };
    case "camera_settled":
      return state.moving ? { ...state, moving: false } : state;
    case "render_finished": {
      if (state.rendering !== action.artifactId) return state;
      if (action.outcome === "aborted") return { ...state, rendering: null };
      if (action.outcome === "ok") {
        return {
          ...state,
          rendering: null,
          framed: withMember(state.framed, action.artifactId),
        };
      }
      return {
        ...state,
        rendering: null,
        failed: withMember(state.failed, action.artifactId),
      };
    }
    case "failure_forgotten": {
      if (!state.failed.has(action.artifactId)) return state;
      const failed = new Set(state.failed);
      failed.delete(action.artifactId);
      return { ...state, failed };
    }
    case "frame_kept":
      return {
        ...state,
        framed: withMember(state.framed, action.artifactId),
      };
    case "frame_dropped": {
      if (!state.framed.has(action.artifactId)) return state;
      const framed = new Set(state.framed);
      framed.delete(action.artifactId);
      return { ...state, framed };
    }
  }
}

/** Starts the hidden map on the most urgent frame, if it is free to start. */
function startNext(
  state: MapSnapshotQueueState,
  exec: (effect: MapSnapshotQueueEffect) => void,
): MapSnapshotQueueState {
  if (state.rendering !== null || state.moving) return state;
  let next: MapFrameRequest | null = null;
  for (const { request } of state.wanted.values()) {
    const id = request.artifactId;
    if (state.framed.has(id) || state.failed.has(id)) continue;
    if (request.fresh) {
      next = request;
      break;
    }
    next ??= request;
  }
  if (next === null) return state;
  exec({ type: "render", request: next });
  return { ...state, rendering: next.artifactId };
}

function withMember(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (set.has(id)) return set;
  const next = new Set(set);
  next.add(id);
  return next;
}
