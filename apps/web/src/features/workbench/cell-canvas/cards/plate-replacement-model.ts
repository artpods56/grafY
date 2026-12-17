import type { ExecEffect } from "@/lib/state/effect-reducer";

/**
 * How a card that follows a producer moves from the artifact it shows to the
 * one the producer just landed. The plate keeps the old content (still under
 * the shine) while the new content loads, so it never drops to an empty
 * plate, then reveals the new content behind a band of light that wipes
 * across in the shine's direction. `T` is whatever the plate draws from.
 */
export type PlateReplacementState<T> =
  | { readonly phase: "settled"; readonly shownId: string | null }
  | {
      readonly phase: "loading";
      readonly held: T;
      readonly heldId: string;
      readonly pendingId: string;
      readonly motion: boolean;
    }
  | {
      readonly phase: "revealing";
      /** What the plate showed before, wiped away under the new content. */
      readonly outgoing: T;
      readonly shownId: string;
    };

export type PlateReplacementAction<T> =
  | {
      readonly type: "landed";
      readonly id: string | null;
      /** What the plate showed until now. */
      readonly previous: T;
      /** False under reduced motion: the new content replaces the old when it is ready. */
      readonly motion: boolean;
    }
  | { readonly type: "loaded"; readonly id: string }
  | { readonly type: "revealed"; readonly id: string };

export type PlateReplacementEffect =
  | { readonly type: "load"; readonly id: string }
  | { readonly type: "reveal"; readonly id: string };

/** The artifact the plate is on its way to, or already shows. */
export function plateTargetId<T>(
  state: PlateReplacementState<T>,
): string | null {
  return state.phase === "loading" ? state.pendingId : state.shownId;
}

export function initialPlateReplacement<T>(
  id: string | null,
): PlateReplacementState<T> {
  return { phase: "settled", shownId: id };
}

export function reducePlateReplacement<T>(
  state: PlateReplacementState<T>,
  action: PlateReplacementAction<T>,
  exec: ExecEffect<PlateReplacementEffect>,
): PlateReplacementState<T> {
  switch (action.type) {
    case "landed": {
      if (action.id === plateTargetId(state)) return state;
      const shownId = state.phase === "loading" ? state.heldId : state.shownId;
      // A first artifact, an emptied card, or a return to the one still on
      // the plate: there is nothing to replace, so no ceremony.
      if (action.id === null || shownId === null || action.id === shownId) {
        return { phase: "settled", shownId: action.id };
      }
      exec({ type: "load", id: action.id });
      return {
        phase: "loading",
        held: state.phase === "loading" ? state.held : action.previous,
        heldId: shownId,
        pendingId: action.id,
        motion: action.motion,
      };
    }
    case "loaded": {
      if (state.phase !== "loading" || state.pendingId !== action.id) {
        return state;
      }
      if (!state.motion) return { phase: "settled", shownId: action.id };
      exec({ type: "reveal", id: action.id });
      return { phase: "revealing", outgoing: state.held, shownId: action.id };
    }
    case "revealed": {
      if (state.phase !== "revealing" || state.shownId !== action.id) {
        return state;
      }
      return { phase: "settled", shownId: action.id };
    }
  }
}
