export const OPERATOR_LOD_SIMPLIFY_ZOOM = 0.32;
export const OPERATOR_LOD_RESTORE_ZOOM = 0.42;
export const OPERATOR_LOD_BATCH_SIZE = 4;

export type OperatorConfigLodMode = "summary" | "full";

export interface OperatorLodCardInput {
  readonly id: string;
  readonly inViewport: boolean;
  readonly nearViewport: boolean;
  readonly immediate: boolean;
}

export function nextOperatorLodMode(
  current: OperatorConfigLodMode | null,
  zoom: number,
): OperatorConfigLodMode {
  if (current === "summary") {
    return zoom >= OPERATOR_LOD_RESTORE_ZOOM ? "full" : "summary";
  }
  return zoom < OPERATOR_LOD_SIMPLIFY_ZOOM ? "summary" : "full";
}

/** Spend the frame budget only on forms that still need to mount. */
export function stepOperatorLodRestore(
  eligibleOrderedIds: readonly string[],
  restoredIds: ReadonlySet<string>,
  batchSize: number,
) {
  let added: Set<string> | undefined;
  let remainingCount = 0;
  for (const id of eligibleOrderedIds) {
    if ((added ?? restoredIds).has(id)) continue;
    if (batchSize <= 0) {
      remainingCount++;
      continue;
    }
    added ??= new Set(restoredIds);
    added.add(id);
    batchSize--;
  }
  return { nextRestoredIds: added ?? restoredIds, remainingCount };
}

const EMPTY: ReadonlySet<string> = new Set();

export function planOperatorLodBatch({
  mode,
  viewMeasured,
  cards,
  restoredIds,
}: {
  mode: OperatorConfigLodMode;
  viewMeasured: boolean;
  cards: readonly OperatorLodCardInput[];
  restoredIds: ReadonlySet<string>;
}) {
  const immediate = new Set<string>();
  const visible: string[] = [];
  const nearby: string[] = [];
  const measuredFull = mode === "full" && viewMeasured;
  for (const card of cards) {
    if (card.immediate) immediate.add(card.id);
    if (!measuredFull || !card.nearViewport) continue;
    (card.inViewport ? visible : nearby).push(card.id);
  }

  // Count all eligible cards, never just the tail of a partial restore.
  const eligibleOrderedIds = visible.concat(nearby);
  const allFit = eligibleOrderedIds.length <= OPERATOR_LOD_BATCH_SIZE;
  const keep = new Set<string>();
  let added = false;
  for (const id of eligibleOrderedIds) {
    if (restoredIds.has(id)) keep.add(id);
    else if (allFit || immediate.has(id)) {
      keep.add(id);
      added = true;
    }
  }

  const retained =
    !added && keep.size === restoredIds.size ? restoredIds : keep;
  const unmeasured = mode === "full" && !viewMeasured;
  return {
    restoredIds: retained,
    eligibleOrderedIds,
    remainingCount: eligibleOrderedIds.length - retained.size,
    configModeFor: (cardId: string): OperatorConfigLodMode =>
      unmeasured || immediate.has(cardId) || retained.has(cardId)
        ? "full"
        : "summary",
  };
}

/** A mounted editor can outlive the camera's request to simplify it. */
export type OperatorEditorState =
  | { phase: "summary" }
  | {
      phase: "full" | "request-edit";
      focusWithin: boolean;
      dirtyDrafts: ReadonlySet<string>;
    };

type OperatorEditorAction =
  | { type: "restore" }
  | { type: "request-edit" }
  | { type: "focus"; within: boolean }
  | { type: "draft"; id: string; dirty: boolean }
  | { type: "collapse" };

export function initialOperatorEditorState(
  mode: OperatorConfigLodMode,
): OperatorEditorState {
  return mode === "summary"
    ? { phase: "summary" }
    : { phase: "full", focusWithin: false, dirtyDrafts: EMPTY };
}

export function operatorEditorReducer(
  state: OperatorEditorState,
  action: OperatorEditorAction,
): OperatorEditorState {
  if (state.phase === "summary") {
    if (action.type === "restore") return initialOperatorEditorState("full");
    if (action.type === "request-edit") {
      return { phase: "request-edit", focusWithin: false, dirtyDrafts: EMPTY };
    }
    return state;
  }
  switch (action.type) {
    case "focus":
      if (state.phase === "full" && state.focusWithin === action.within)
        return state;
      return { ...state, phase: "full", focusWithin: action.within };
    case "draft": {
      if (state.dirtyDrafts.has(action.id) === action.dirty) return state;
      const dirtyDrafts = new Set(state.dirtyDrafts);
      if (action.dirty) dirtyDrafts.add(action.id);
      else dirtyDrafts.delete(action.id);
      return { ...state, dirtyDrafts };
    }
    case "collapse":
      return state.phase === "full" &&
        !state.focusWithin &&
        state.dirtyDrafts.size === 0
        ? { phase: "summary" }
        : state;
    default:
      return state;
  }
}
