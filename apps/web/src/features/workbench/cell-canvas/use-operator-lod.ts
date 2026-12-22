"use client";

import * as React from "react";

import {
  isSmallOperatorScene,
  nextOperatorLodMode,
  OPERATOR_LOD_BATCH_SIZE,
  OPERATOR_LOD_COLLAPSE_BATCH_SIZE,
  OPERATOR_LOD_HOVER_INTENT_MS,
  OPERATOR_LOD_SETTLE_MS,
  planOperatorLodTarget,
  stepOperatorLodTransition,
  touchWarmCard,
  type OperatorConfigLodMode,
  type OperatorLodCardInput,
} from "./operator-lod";

export interface OperatorLodSyncInput {
  readonly zoom: number;
  readonly passive: boolean;
  readonly viewMeasured: boolean;
  readonly cards: readonly OperatorLodCardInput[];
  /** Changes whenever the camera moves (x, y, or zoom). */
  readonly cameraKey?: string;
}

export interface OperatorLodStore {
  subscribeCard(cardId: string, listener: () => void): () => void;
  subscribeMode(listener: () => void): () => void;
  getCardMode(cardId: string): OperatorConfigLodMode;
  getMode(): OperatorConfigLodMode;
  /** Warm an unselected hovered card after hover intent when the camera rests. */
  setHoveredCard(cardId: string | null): void;
  /** Clear hover only if `cardId` is still the active hovered card. */
  clearHoveredCard(cardId: string): void;
  /** Warm a card right away on explicit pointer press at reading zoom. */
  warmCard(cardId: string): void;
}

interface InternalOperatorLodStore extends OperatorLodStore {
  sync(input: OperatorLodSyncInput): void;
  activate(): void;
  dispose(): void;
}

function createOperatorLodStore(
  initial: OperatorLodSyncInput,
  {
    settleMs = OPERATOR_LOD_SETTLE_MS,
    hoverIntentMs = OPERATOR_LOD_HOVER_INTENT_MS,
  }: { settleMs?: number; hoverIntentMs?: number } = {},
): InternalOperatorLodStore {
  let latest = initial;
  let mode: OperatorConfigLodMode = nextOperatorLodMode(
    null,
    initial.zoom,
    isSmallOperatorScene(initial.cards.length),
  );
  let lastCameraKey = initial.cameraKey ?? String(initial.zoom);
  let cameraMoving = false;
  let hoveredCardId: string | null = null;
  let warmedIds: readonly string[] = [];

  const initialPlan = planOperatorLodTarget({
    mode,
    passive: initial.passive,
    viewMeasured: initial.viewMeasured,
    cards: initial.cards,
    warmedIds,
  });
  let mountedIds: ReadonlySet<string> = new Set(initialPlan.immediateIds);

  const cardListeners = new Map<string, Set<() => void>>();
  const modeListeners = new Set<() => void>();

  let rafId: number | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const notifyCards = (ids: readonly string[]) => {
    for (const id of ids) {
      const listeners = cardListeners.get(id);
      if (!listeners) continue;
      for (const listener of listeners) listener();
    }
  };

  const notifyMode = () => {
    for (const listener of modeListeners) listener();
  };

  const cancelFrame = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const cancelHoverTimer = () => {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  };

  const cancelSettleTimer = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const computePlan = () =>
    planOperatorLodTarget({
      mode,
      passive: latest.passive,
      viewMeasured: latest.viewMeasured,
      cards: latest.cards,
      warmedIds,
    });

  const scheduleFrame = () => {
    if (disposed || cameraMoving || rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (disposed || cameraMoving) return;
      const plan = computePlan();
      const step = stepOperatorLodTransition({
        currentIds: mountedIds,
        activeIds: plan.activeIds,
        immediateIds: plan.immediateIds,
        desiredOrderedIds: plan.desiredOrderedIds,
        desiredSet: plan.desiredSet,
        addBudget: OPERATOR_LOD_BATCH_SIZE,
        removeBudget: OPERATOR_LOD_COLLAPSE_BATCH_SIZE,
      });
      if (step.changed.length > 0) {
        mountedIds = step.nextIds;
        notifyCards(step.changed);
      }
      if (step.remainingWork > 0) {
        scheduleFrame();
      }
    });
  };

  /** Apply zero-budget immediate updates (explicit selection/warm + deleted cards). */
  const applyImmediate = () => {
    const plan = computePlan();
    const step = stepOperatorLodTransition({
      currentIds: mountedIds,
      activeIds: plan.activeIds,
      immediateIds: plan.immediateIds,
      desiredOrderedIds: plan.desiredOrderedIds,
      desiredSet: plan.desiredSet,
      addBudget: 0,
      removeBudget: 0,
    });
    if (step.changed.length > 0) {
      mountedIds = step.nextIds;
      notifyCards(step.changed);
    }
    if (!cameraMoving && step.remainingWork > 0) {
      scheduleFrame();
    }
  };

  const armHoverWarm = (cardId: string | null) => {
    cancelHoverTimer();
    if (
      disposed ||
      !cardId ||
      cameraMoving ||
      latest.passive ||
      mountedIds.has(cardId)
    ) {
      return;
    }
    if (hoverIntentMs <= 0) {
      warmCard(cardId);
      return;
    }
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (
        disposed ||
        cameraMoving ||
        latest.passive ||
        hoveredCardId !== cardId
      ) {
        return;
      }
      warmCard(cardId);
    }, hoverIntentMs);
  };

  const warmCard = (cardId: string) => {
    if (disposed || latest.passive) return;
    warmedIds = touchWarmCard(warmedIds, cardId);
    applyImmediate();
  };

  const sync = (input: OperatorLodSyncInput) => {
    latest = input;
    const smallScene = isSmallOperatorScene(input.cards.length);
    const nextMode = nextOperatorLodMode(mode, input.zoom, smallScene);
    const modeChanged = nextMode !== mode;
    if (modeChanged) mode = nextMode;

    // Drop stale warmed IDs when leaving reading zoom or when cards are deleted.
    if (input.passive && warmedIds.length > 0) {
      warmedIds = [];
    } else if (warmedIds.length > 0) {
      const existing = new Set(input.cards.map((card) => card.id));
      const pruned = warmedIds.filter((id) => existing.has(id));
      if (pruned.length !== warmedIds.length) warmedIds = pruned;
    }

    const nextCameraKey = input.cameraKey ?? String(input.zoom);
    const moved = nextCameraKey !== lastCameraKey;
    if (moved) {
      lastCameraKey = nextCameraKey;
      if (settleMs > 0) {
        cameraMoving = true;
        cancelFrame();
        cancelHoverTimer();
        cancelSettleTimer();
        settleTimer = setTimeout(() => {
          settleTimer = null;
          if (disposed) return;
          cameraMoving = false;
          applyImmediate();
          if (hoveredCardId) armHoverWarm(hoveredCardId);
        }, settleMs);
      }
    }

    // Immediate changes (small scenes, sole selection, active service port,
    // deleted cards) apply synchronously; batch work waits for camera rest.
    applyImmediate();
    if (modeChanged) notifyMode();
  };

  return {
    subscribeCard(cardId, listener) {
      let listeners = cardListeners.get(cardId);
      if (!listeners) {
        listeners = new Set();
        cardListeners.set(cardId, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) cardListeners.delete(cardId);
      };
    },
    subscribeMode(listener) {
      modeListeners.add(listener);
      return () => modeListeners.delete(listener);
    },
    getCardMode(cardId) {
      return mountedIds.has(cardId) ? "full" : "summary";
    },
    getMode() {
      return mode;
    },
    setHoveredCard(cardId) {
      hoveredCardId = cardId;
      armHoverWarm(cardId);
    },
    clearHoveredCard(cardId) {
      if (hoveredCardId !== cardId) return;
      hoveredCardId = null;
      cancelHoverTimer();
    },
    warmCard,
    sync,
    activate() {
      disposed = false;
      if (!cameraMoving) applyImmediate();
    },
    dispose() {
      disposed = true;
      cancelFrame();
      cancelHoverTimer();
      cancelSettleTimer();
    },
  };
}

export function useOperatorConfigLod({
  zoom,
  passive = false,
  viewMeasured,
  cards,
  cameraKey,
  settleMs = OPERATOR_LOD_SETTLE_MS,
  hoverIntentMs = OPERATOR_LOD_HOVER_INTENT_MS,
}: OperatorLodSyncInput & {
  readonly settleMs?: number;
  readonly hoverIntentMs?: number;
}): OperatorLodStore {
  const [store] = React.useState(() =>
    createOperatorLodStore(
      { zoom, passive, viewMeasured, cards, cameraKey },
      { settleMs, hoverIntentMs },
    ),
  );

  React.useLayoutEffect(() => {
    store.sync({ zoom, passive, viewMeasured, cards, cameraKey });
  }, [store, zoom, passive, viewMeasured, cards, cameraKey]);

  React.useEffect(() => {
    store.activate();
    return () => store.dispose();
  }, [store]);

  return store;
}
