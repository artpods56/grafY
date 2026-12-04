/**
 * Review's reader as a pure state machine (§8.2, A4). Phases:
 * `loading → reading ⇄ editing → saving → reading | confirmStep | conflict | error`.
 * Effects are data (`exec`), run by `useReviewSession`.
 *
 * The page on screen is the URL's `item` (owned by `use-review-route.ts`):
 * paging emits `setItem`, and the route answers with `itemFromRoute`, so a
 * reload or Back lands on the same page. Indexes here are 0-based positions
 * in the current filter's entries; the URL's `item` is 1-based.
 *
 * Corrections (§8.3) and Checked marks (§8.4): E edits, ⌘S saves, ⌘↵ saves
 * and goes on, X marks checked and moves on. The draft itself lives in the
 * adapter (browser memory only, C-6); the reducer knows whether it changed.
 */

import { EMPTY_SUBSETS, type ReviewSubsets } from "./checks-model";

/** Which entries the pager walks. */
export type ReviewFilter =
  "all" | "notChecked" | "corrected" | "failed" | "newReading";

/** Where the reader goes once a draft is saved or discarded. */
export type ReviewThen =
  | { readonly kind: "stay" }
  | { readonly kind: "next" }
  | { readonly kind: "goTo"; readonly index: number }
  | { readonly kind: "close" };

export type ReviewPhase =
  | { readonly kind: "loading" }
  | { readonly kind: "reading" }
  | {
      readonly kind: "editing";
      readonly dirty: boolean;
      /** Paging or leaving with unsaved changes asks first (§8.5). */
      readonly ask: ReviewThen | null;
      readonly error: string | null;
    }
  | { readonly kind: "saving"; readonly then: ReviewThen }
  | { readonly kind: "confirmStep"; readonly then: ReviewThen }
  | { readonly kind: "conflict"; readonly name: string }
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
  /** Item indexes the mark-based filters walk. */
  readonly subsets: ReviewSubsets;
}

export type ReviewAction =
  | {
      readonly type: "loaded";
      readonly count: number;
      readonly failedCount: number;
      readonly subsets?: ReviewSubsets;
    }
  | { readonly type: "marks"; readonly subsets: ReviewSubsets }
  | { readonly type: "loadFailed"; readonly message: string | null }
  | { readonly type: "retry" }
  | { readonly type: "itemFromRoute"; readonly index: number }
  | { readonly type: "next" }
  | { readonly type: "prev" }
  | { readonly type: "goTo"; readonly index: number }
  | { readonly type: "setFilter"; readonly filter: ReviewFilter }
  | { readonly type: "check" }
  | { readonly type: "uncheck" }
  | { readonly type: "edit" }
  | { readonly type: "draftChanged"; readonly dirty: boolean }
  | {
      readonly type: "save";
      readonly next?: boolean;
      /** A Corrections step already follows the output. */
      readonly hasStep: boolean;
    }
  | { readonly type: "confirmStep" }
  | { readonly type: "cancelConfirm" }
  | { readonly type: "saved" }
  | { readonly type: "saveFailed"; readonly message: string }
  | { readonly type: "discard" }
  | { readonly type: "keepEditing" }
  | { readonly type: "peerCorrected"; readonly name: string }
  | { readonly type: "keepMine" }
  | { readonly type: "useTheirs" }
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
  | { readonly kind: "close" }
  /** Mark item `item` (an index of All) checked, or remove its mark. */
  | {
      readonly kind: "putCheck";
      readonly item: number;
      readonly checked: boolean;
    }
  /** Save the draft of item `item` as a correction (adding the step first). */
  | {
      readonly kind: "submitCorrection";
      readonly item: number;
      readonly addStep: boolean;
    };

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
    subsets: EMPTY_SUBSETS,
  };
}

function subsetOf(
  state: Pick<ReviewState, "filter" | "subsets">,
): readonly number[] | null {
  switch (state.filter) {
    case "notChecked":
    case "corrected":
    case "newReading":
      return state.subsets[state.filter];
    default:
      return null;
  }
}

/** How many entries the current filter walks. */
export function entryCount(state: ReviewState): number {
  if (state.filter === "failed") return state.failedCount;
  return subsetOf(state)?.length ?? state.count;
}

/**
 * The item (an index of All) at a position of the current filter; under
 * Failed, the position in the failed list. -1 when there is none.
 */
export function itemIndexAt(state: ReviewState, position: number): number {
  const subset = subsetOf(state);
  if (subset) return subset[position] ?? -1;
  return position < entryCount(state) ? position : -1;
}

/** The entry count a filter would walk, for its chip. */
export function filterCount(
  state: Pick<ReviewState, "count" | "failedCount" | "subsets">,
  filter: ReviewFilter,
): number {
  if (filter === "all") return state.count;
  if (filter === "failed") return state.failedCount;
  return state.subsets[filter].length;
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

function editing(dirty: boolean, error: string | null = null): ReviewPhase {
  return { kind: "editing", dirty, ask: null, error };
}

/** Leaves the editor for `then`, back in reading. */
function follow(
  state: ReviewState,
  then: ReviewThen,
  exec: ReviewExec,
): ReviewState {
  const next: ReviewState = { ...state, phase: reading };
  switch (then.kind) {
    case "stay":
      return next;
    case "next":
      return moveTo(next, next.index + 1, exec);
    case "goTo":
      return moveTo(next, then.index, exec);
    case "close":
      exec({ kind: "close" });
      return next;
  }
}

function movement(state: ReviewState, action: ReviewAction): ReviewThen | null {
  switch (action.type) {
    case "next":
      return { kind: "next" };
    case "prev":
      return { kind: "goTo", index: state.index - 1 };
    case "goTo":
      return { kind: "goTo", index: action.index };
    default:
      return null;
  }
}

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
        subsets: action.subsets ?? state.subsets,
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
    case "marks": {
      const shown = itemIndexAt(state, state.index);
      const next: ReviewState = { ...state, subsets: action.subsets };
      const subset = subsetOf(next);
      if (!subset) return next;
      // Keep the item on screen while it is still in the filter.
      const kept = shown >= 0 ? subset.indexOf(shown) : -1;
      // An item being edited stays where it is, whatever its marks.
      if (kept < 0 && state.phase.kind !== "reading") return next;
      const index = kept >= 0 ? kept : clamp(state.index, subset.length);
      if (index !== state.index) exec({ kind: "setItem", index });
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
      const then = movement(state, action);
      if (!then) return state;
      if (state.phase.kind === "editing") {
        // A changed draft is never left by paging alone: ask (§8.5).
        if (state.phase.dirty) {
          return { ...state, phase: { ...state.phase, ask: then } };
        }
        return follow(state, then, exec);
      }
      if (state.phase.kind !== "reading") return state;
      return follow(state, then, exec);
    }
    case "setFilter": {
      if (action.filter === state.filter) return state;
      if (state.phase.kind !== "reading" && state.phase.kind !== "loading") {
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
    case "check": {
      // X / Checked, next: marks the page and moves on in the filter (§8.4).
      if (state.phase.kind !== "reading" || state.filter === "failed") {
        return state;
      }
      const item = itemIndexAt(state, state.index);
      if (item < 0) return state;
      exec({ kind: "putCheck", item, checked: true });
      if (state.filter === "notChecked") {
        // The page leaves this filter; the next one slides into its place.
        const notChecked = state.subsets.notChecked.filter(
          (candidate) => candidate !== item,
        );
        const next = { ...state, subsets: { ...state.subsets, notChecked } };
        const index = clamp(state.index, notChecked.length);
        if (index !== state.index) exec({ kind: "setItem", index });
        return { ...next, index };
      }
      return moveTo(state, state.index + 1, exec);
    }
    case "uncheck": {
      if (state.phase.kind !== "reading" || state.filter === "failed") {
        return state;
      }
      const item = itemIndexAt(state, state.index);
      if (item < 0) return state;
      exec({ kind: "putCheck", item, checked: false });
      return state;
    }
    case "edit":
      if (state.phase.kind !== "reading" || state.filter === "failed") {
        return state;
      }
      if (itemIndexAt(state, state.index) < 0) return state;
      return { ...state, phase: editing(false) };
    case "draftChanged":
      if (state.phase.kind !== "editing") return state;
      if (state.phase.dirty === action.dirty) return state;
      return { ...state, phase: { ...state.phase, dirty: action.dirty } };
    case "save": {
      if (state.phase.kind !== "editing") return state;
      const then: ReviewThen =
        state.phase.ask ?? (action.next ? { kind: "next" } : { kind: "stay" });
      // Nothing changed: there is nothing to save; go on.
      if (!state.phase.dirty) return follow(state, then, exec);
      const item = itemIndexAt(state, state.index);
      if (item < 0) return state;
      if (!action.hasStep) {
        // The step is added only on an explicit confirm (§8.3, D39).
        return { ...state, phase: { kind: "confirmStep", then } };
      }
      exec({ kind: "submitCorrection", item, addStep: false });
      return { ...state, phase: { kind: "saving", then } };
    }
    case "confirmStep": {
      if (state.phase.kind !== "confirmStep") return state;
      const item = itemIndexAt(state, state.index);
      if (item < 0) return state;
      exec({ kind: "submitCorrection", item, addStep: true });
      return { ...state, phase: { kind: "saving", then: state.phase.then } };
    }
    case "cancelConfirm":
      if (state.phase.kind !== "confirmStep") return state;
      return { ...state, phase: editing(true) };
    case "saved":
      if (state.phase.kind !== "saving") return state;
      return follow(state, state.phase.then, exec);
    case "saveFailed":
      if (state.phase.kind !== "saving") return state;
      return { ...state, phase: editing(true, action.message) };
    case "discard":
      if (state.phase.kind !== "editing") return state;
      return follow(state, state.phase.ask ?? { kind: "stay" }, exec);
    case "keepEditing":
      if (state.phase.kind !== "editing") return state;
      return { ...state, phase: { ...state.phase, ask: null } };
    case "peerCorrected":
      // A peer's correction never replaces a draft: it raises a conflict.
      if (state.phase.kind !== "editing" || !state.phase.dirty) return state;
      return { ...state, phase: { kind: "conflict", name: action.name } };
    case "keepMine":
      if (state.phase.kind !== "conflict") return state;
      return { ...state, phase: editing(true) };
    case "useTheirs":
      if (state.phase.kind !== "conflict") return state;
      return { ...state, phase: reading };
    case "cancelEdit":
      if (state.phase.kind !== "editing") return state;
      if (state.phase.dirty) {
        return { ...state, phase: { ...state.phase, ask: { kind: "stay" } } };
      }
      return { ...state, phase: reading };
    case "close":
      // Esc cancels an edit first (asking when it changed), then leaves.
      if (state.phase.kind === "editing") {
        if (state.phase.dirty) {
          return {
            ...state,
            phase: { ...state.phase, ask: state.phase.ask ?? { kind: "stay" } },
          };
        }
        return { ...state, phase: reading };
      }
      if (state.phase.kind === "confirmStep") {
        return { ...state, phase: editing(true) };
      }
      if (state.phase.kind === "saving" || state.phase.kind === "conflict") {
        return state;
      }
      exec({ kind: "close" });
      return state;
  }
}
