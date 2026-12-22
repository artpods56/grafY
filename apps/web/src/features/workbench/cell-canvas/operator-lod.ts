export const OPERATOR_LOD_SIMPLIFY_ZOOM = 0.72;
export const OPERATOR_LOD_RESTORE_ZOOM = 0.78;
export const OPERATOR_LOD_SMALL_SCENE_SIMPLIFY_ZOOM = 0.38;
export const OPERATOR_LOD_SMALL_SCENE_RESTORE_ZOOM = 0.46;
export const OPERATOR_LOD_SMALL_SCENE_LIMIT = 6;
export const OPERATOR_LOD_BATCH_SIZE = 2;
export const OPERATOR_LOD_COLLAPSE_BATCH_SIZE = 3;
export const OPERATOR_LOD_WARM_LIMIT = 6;
export const OPERATOR_LOD_SETTLE_MS = 140;
export const OPERATOR_LOD_HOVER_INTENT_MS = 45;

export type OperatorConfigLodMode = "summary" | "full";

export interface OperatorLodCardInput {
  readonly id: string;
  readonly inViewport: boolean;
  readonly nearViewport: boolean;
  /**
   * Jumps the restore queue (e.g. sole committed selection or open service
   * port). Never restores a form while the canvas is below reading zoom, so
   * holding a card to drag it keeps its summary.
   */
  readonly immediate: boolean;
}

export function isSmallOperatorScene(cardCount: number): boolean {
  return cardCount <= OPERATOR_LOD_SMALL_SCENE_LIMIT;
}

export function nextOperatorLodMode(
  current: OperatorConfigLodMode | null,
  zoom: number,
  smallScene = false,
): OperatorConfigLodMode {
  const simplify = smallScene
    ? OPERATOR_LOD_SMALL_SCENE_SIMPLIFY_ZOOM
    : OPERATOR_LOD_SIMPLIFY_ZOOM;
  const restore = smallScene
    ? OPERATOR_LOD_SMALL_SCENE_RESTORE_ZOOM
    : OPERATOR_LOD_RESTORE_ZOOM;
  if (current === "summary") {
    return zoom >= restore ? "full" : "summary";
  }
  return zoom < simplify ? "summary" : "full";
}

/** Insert or bump `cardId` at the newest end of the warmed LRU list. */
export function touchWarmCard(
  warmedIds: readonly string[],
  cardId: string,
  limit: number = OPERATOR_LOD_WARM_LIMIT,
): readonly string[] {
  if (limit <= 0) return [];
  const filtered = warmedIds.filter((id) => id !== cardId);
  filtered.push(cardId);
  return filtered.length > limit
    ? filtered.slice(filtered.length - limit)
    : filtered;
}

/**
 * Compute which operator forms should be mounted once the camera settles.
 * Small scenes restore directly at reading zoom; large scenes restore only
 * visible cards at close-up zoom plus warmed/selected cards at reading zoom.
 */
export function planOperatorLodTarget({
  mode,
  passive,
  viewMeasured,
  cards,
  warmedIds,
}: {
  mode: OperatorConfigLodMode;
  passive: boolean;
  viewMeasured: boolean;
  cards: readonly OperatorLodCardInput[];
  warmedIds: readonly string[];
}) {
  const smallScene = isSmallOperatorScene(cards.length);
  const activeIds = new Set<string>();
  const immediateIds = new Set<string>();
  const desiredOrderedIds: string[] = [];
  const desiredSet = new Set<string>();

  const pushDesired = (id: string) => {
    if (desiredSet.has(id)) return;
    desiredSet.add(id);
    desiredOrderedIds.push(id);
  };

  for (const card of cards) {
    activeIds.add(card.id);
  }

  // Small scenes stay immediately interactive at reading zoom, including
  // before the first ResizeObserver measurement (tests, small workflows).
  if (smallScene && mode === "full") {
    for (const card of cards) {
      if (!viewMeasured || card.nearViewport) {
        immediateIds.add(card.id);
        pushDesired(card.id);
      }
    }
    return { activeIds, immediateIds, desiredOrderedIds, desiredSet };
  }

  // Explicit user focus/selection/warmed cards stay responsive at reading zoom.
  if (!passive) {
    for (const card of cards) {
      if (card.immediate) {
        immediateIds.add(card.id);
        pushDesired(card.id);
      }
    }
    for (let index = warmedIds.length - 1; index >= 0; index--) {
      const id = warmedIds[index]!;
      if (activeIds.has(id)) {
        immediateIds.add(id);
        pushDesired(id);
      }
    }
  }

  // Automatic batch hydration at close-up zoom only touches cards on screen,
  // never the 4x-area offscreen buffer.
  if (mode === "full" && viewMeasured) {
    for (const card of cards) {
      if (card.inViewport) {
        pushDesired(card.id);
      }
    }
  }

  return { activeIds, immediateIds, desiredOrderedIds, desiredSet };
}

/**
 * Advance the mounted form set toward `desiredOrderedIds` within per-frame add
 * and remove budgets, while always applying explicit `immediateIds` and
 * dropping deleted cards right away.
 */
export function stepOperatorLodTransition({
  currentIds,
  activeIds,
  immediateIds,
  desiredOrderedIds,
  desiredSet,
  addBudget,
  removeBudget,
}: {
  currentIds: ReadonlySet<string>;
  activeIds: ReadonlySet<string>;
  immediateIds: ReadonlySet<string>;
  desiredOrderedIds: readonly string[];
  desiredSet: ReadonlySet<string>;
  addBudget: number;
  removeBudget: number;
}) {
  let next: Set<string> | undefined;
  const changed: string[] = [];
  let addsRemaining = addBudget;
  let removesRemaining = removeBudget;
  let remainingWork = 0;

  const ensureNext = () => {
    next ??= new Set(currentIds);
    return next;
  };

  for (const id of currentIds) {
    if (desiredSet.has(id)) continue;
    if (!activeIds.has(id)) {
      ensureNext().delete(id);
      changed.push(id);
      continue;
    }
    if (removesRemaining > 0) {
      ensureNext().delete(id);
      changed.push(id);
      removesRemaining--;
    } else {
      remainingWork++;
    }
  }

  for (const id of desiredOrderedIds) {
    if ((next ?? currentIds).has(id)) continue;
    if (immediateIds.has(id)) {
      ensureNext().add(id);
      changed.push(id);
      continue;
    }
    if (addsRemaining > 0) {
      ensureNext().add(id);
      changed.push(id);
      addsRemaining--;
    } else {
      remainingWork++;
    }
  }

  return {
    nextIds: next ?? currentIds,
    changed,
    remainingWork,
  };
}

const EMPTY: ReadonlySet<string> = new Set();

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
