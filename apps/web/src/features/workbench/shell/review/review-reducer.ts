/**
 * Review's reader as a pure state machine (§8.2, A4). Phases:
 * `loading → reading ⇄ editing → saving → reading | confirmStep | conflict | error`.
 * Effects are data (`exec`), run by `useReviewSession`.
 *
 * The page on screen is the URL's `item` (owned by `use-review-route.ts`):
 * paging emits `setItem`, and the route answers with `itemFromRoute`, so a
 * reload or Back lands on the same page. Indexes here are 0-based; the URL's
 * `item` is 1-based.
 *
 * 14a reads: loading, reading, error, paging and the All · Failed filters.
 * The editing phases are declared here and filled in by 14b (corrections).
 */

/** Which entries the pager walks. More filters arrive with checks (14b). */
export type ReviewFilter =
  "all" | "notChecked" | "corrected" | "failed" | "newReading";

export type ReviewPhase =
  | { readonly kind: "loading" }
  | { readonly kind: "reading" }
  | { readonly kind: "editing"; readonly dirty: boolean }
  | { readonly kind: "saving" }
  | { readonly kind: "confirmStep" }
  | { readonly kind: "conflict" }
  | { readonly kind: "error"; readonly message: string | null };

export interface ReviewState {
  readonly phase: ReviewPhase;
  readonly filter: ReviewFilter;
  /** 0-based position in the current filter's entries. */
  readonly index: number;
  /** Entries of the output (All). */
  readonly count: number;
  /** Failed sources of a failed mapped step (Failed). */
  readonly failedCount: number;
}

export type ReviewAction =
  | {
      readonly type: "loaded";
      readonly count: number;
      readonly failedCount: number;
    }
  | { readonly type: "loadFailed"; readonly message: string | null }
  | { readonly type: "retry" }
  | { readonly type: "itemFromRoute"; readonly index: number }
  | { readonly type: "next" }
  | { readonly type: "prev" }
  | { readonly type: "goTo"; readonly index: number }
  | { readonly type: "setFilter"; readonly filter: ReviewFilter }
  | { readonly type: "edit" }
  | { readonly type: "cancelEdit" }
  | { readonly type: "close" };

export type ReviewEffect =
  /** Write the 1-based `item` param (replace). */
  | { readonly kind: "setItem"; readonly index: number }
  /** Read the entries around `index` ahead of time (i ± 2). */
  | { readonly kind: "prefetch"; readonly indexes: readonly number[] }
  /** Read the output again. */
  | { readonly kind: "reload" }
  /** Leave Review (back over its entry). */
  | { readonly kind: "close" };

export type ReviewExec = (effect: ReviewEffect) => void;

/** How many entries either side are read ahead. */
export const PREFETCH_RADIUS = 2;

export function initialReviewState({
  index = 0,
  filter = "all",
}: { index?: number; filter?: ReviewFilter } = {}): ReviewState {
  return {
    phase: { kind: "loading" },
    filter,
    index: Math.max(0, index),
    count: 0,
    failedCount: 0,
  };
}

/** How many entries the current filter walks. */
export function entryCount(state: ReviewState): number {
  return state.filter === "failed" ? state.failedCount : state.count;
}

function clamp(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.floor(index)));
}

function prefetchAround(index: number, count: number): number[] {
  const out: number[] = [];
  for (let step = 1; step <= PREFETCH_RADIUS; step += 1) {
    if (index + step < count) out.push(index + step);
    if (index - step >= 0) out.push(index - step);
  }
  return out;
}

function moveTo(
  state: ReviewState,
  target: number,
  exec: ReviewExec,
): ReviewState {
  const count = entryCount(state);
  if (count === 0) return state;
  const index = clamp(target, count);
  if (index === state.index) return state;
  exec({ kind: "setItem", index });
  exec({ kind: "prefetch", indexes: prefetchAround(index, count) });
  return { ...state, index };
}

const reading: ReviewPhase = { kind: "reading" };

export function reviewReducer(
  state: ReviewState,
  action: ReviewAction,
  exec: ReviewExec,
): ReviewState {
  switch (action.type) {
    case "loaded": {
      const next: ReviewState = {
        ...state,
        count: Math.max(0, action.count),
        failedCount: Math.max(0, action.failedCount),
        // A Failed filter with nothing failed has nothing to walk; an
        // output that is nothing but failures opens on them.
        filter:
          state.filter === "failed" && action.failedCount === 0
            ? "all"
            : action.count === 0 && action.failedCount > 0
              ? "failed"
              : state.filter,
        phase:
          state.phase.kind === "loading" || state.phase.kind === "error"
            ? reading
            : state.phase,
      };
      const count = entryCount(next);
      const index = clamp(next.index, count);
      // A shared link past the end lands on the last entry.
      if (index !== state.index) exec({ kind: "setItem", index });
      exec({ kind: "prefetch", indexes: prefetchAround(index, count) });
      return { ...next, index };
    }
    case "loadFailed":
      return { ...state, phase: { kind: "error", message: action.message } };
    case "retry":
      if (state.phase.kind !== "error") return state;
      exec({ kind: "reload" });
      return { ...state, phase: { kind: "loading" } };
    case "itemFromRoute": {
      const index =
        state.phase.kind === "loading"
          ? Math.max(0, action.index)
          : clamp(action.index, entryCount(state));
      return index === state.index ? state : { ...state, index };
    }
    case "next":
    case "prev":
    case "goTo": {
      // A draft is never left by paging alone (14b asks first).
      if (state.phase.kind !== "reading") return state;
      const target =
        action.type === "goTo"
          ? action.index
          : state.index + (action.type === "next" ? 1 : -1);
      return moveTo(state, target, exec);
    }
    case "setFilter": {
      if (action.filter === state.filter) return state;
      if (state.phase.kind === "editing" || state.phase.kind === "saving") {
        return state;
      }
      const next = { ...state, filter: action.filter, index: 0 };
      if (state.index !== 0) exec({ kind: "setItem", index: 0 });
      exec({
        kind: "prefetch",
        indexes: prefetchAround(0, entryCount(next)),
      });
      return next;
    }
    case "edit":
      if (state.phase.kind !== "reading" || state.filter === "failed") {
        return state;
      }
      return { ...state, phase: { kind: "editing", dirty: false } };
    case "cancelEdit":
      if (state.phase.kind !== "editing") return state;
      return { ...state, phase: reading };
    case "close":
      // Esc cancels an edit first, then leaves (§8.2 Keys).
      if (state.phase.kind === "editing") return { ...state, phase: reading };
      exec({ kind: "close" });
      return state;
  }
}
