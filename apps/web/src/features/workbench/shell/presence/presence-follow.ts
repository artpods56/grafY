import type { WorldBounds } from "../../cell-canvas/use-cell-viewport";

/**
 * Whose place the camera is going to, if anyone's. The camera only ever moves
 * for a person who was asked for: a jump moves it once, a follow keeps the
 * followed person in view until the local person takes the camera back.
 */
export type PresenceFollowState =
  | { readonly kind: "idle" }
  /** Waiting for another Graph to open before showing the person in it. */
  | { readonly kind: "jumping"; readonly key: string; readonly graphId: string }
  | { readonly kind: "following"; readonly key: string };

export type PresenceFollowAction =
  | {
      readonly kind: "jump";
      readonly key: string;
      readonly graphId: string;
      readonly openGraphId: string | null;
    }
  | {
      readonly kind: "follow";
      readonly key: string;
      readonly graphId: string | null;
      readonly openGraphId: string | null;
    }
  /** A Graph opened and the canvas finished fitting it. */
  | {
      readonly kind: "graphSettled";
      readonly graphId: string | null;
      /** Where the followed person is, or null when nobody is followed. */
      readonly followedGraphId: string | null;
    }
  /** The local person pressed, panned or zoomed the canvas, or pressed Esc. */
  | { readonly kind: "cameraTaken" }
  | { readonly kind: "stop" }
  | { readonly kind: "peopleChanged"; readonly keys: ReadonlySet<string> };

export type PresenceFollowEffect =
  | { readonly kind: "openGraph"; readonly graphId: string }
  | { readonly kind: "show"; readonly key: string };

export const IDLE_FOLLOW: PresenceFollowState = { kind: "idle" };

export function reducePresenceFollow(
  state: PresenceFollowState,
  action: PresenceFollowAction,
  exec: (effect: PresenceFollowEffect) => void,
): PresenceFollowState {
  switch (action.kind) {
    case "jump": {
      const alreadyFollowed =
        state.kind === "following" && state.key === action.key;
      if (action.graphId !== action.openGraphId) {
        exec({ kind: "openGraph", graphId: action.graphId });
        if (alreadyFollowed) return state;
        return { kind: "jumping", key: action.key, graphId: action.graphId };
      }
      exec({ kind: "show", key: action.key });
      return alreadyFollowed ? state : IDLE_FOLLOW;
    }
    case "follow":
      if (action.graphId !== null && action.graphId !== action.openGraphId) {
        exec({ kind: "openGraph", graphId: action.graphId });
      }
      return { kind: "following", key: action.key };
    case "graphSettled":
      if (state.kind === "jumping" && state.graphId === action.graphId) {
        exec({ kind: "show", key: state.key });
        return IDLE_FOLLOW;
      }
      // Opening a Graph the followed person is not on is going somewhere else.
      if (
        state.kind === "following" &&
        action.followedGraphId !== action.graphId
      ) {
        return IDLE_FOLLOW;
      }
      return state;
    case "cameraTaken":
    case "stop":
      return IDLE_FOLLOW;
    case "peopleChanged":
      if (state.kind === "idle" || action.keys.has(state.key)) return state;
      return IDLE_FOLLOW;
  }
}

export interface CameraView {
  /** The world point at the middle of the canvas. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** The share of the canvas at each edge a followed thing may not sit in. */
const EDGE_SHARE = 0.12;

/**
 * Where the camera must centre to bring `target` into view at the zoom the
 * local person has, or null while it is already in view. Leaving it alone when
 * it can be seen is what keeps a follow from chasing every pointer move.
 */
export function followCentre(
  view: CameraView,
  canvas: { readonly width: number; readonly height: number },
  target: WorldBounds,
): { readonly x: number; readonly y: number } | null {
  const halfWidth = ((0.5 - EDGE_SHARE) * canvas.width) / view.zoom;
  const halfHeight = ((0.5 - EDGE_SHARE) * canvas.height) / view.zoom;
  const centre = {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  };
  // A target larger than the canvas counts as seen while its middle is.
  const reachX = Math.max(halfWidth - target.width / 2, 0);
  const reachY = Math.max(halfHeight - target.height / 2, 0);
  const seen =
    Math.abs(centre.x - view.x) <= reachX + 1 &&
    Math.abs(centre.y - view.y) <= reachY + 1;
  return seen ? null : centre;
}
