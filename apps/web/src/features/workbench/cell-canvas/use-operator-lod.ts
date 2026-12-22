"use client";

import * as React from "react";

import {
  nextOperatorLodMode,
  OPERATOR_LOD_BATCH_SIZE,
  planOperatorLodBatch,
  stepOperatorLodRestore,
  type OperatorConfigLodMode,
  type OperatorLodCardInput,
} from "./operator-lod";

export function useOperatorConfigLod({
  zoom,
  viewMeasured,
  cards,
}: {
  zoom: number;
  viewMeasured: boolean;
  cards: readonly OperatorLodCardInput[];
}): {
  mode: OperatorConfigLodMode;
  configModeFor: (cardId: string) => OperatorConfigLodMode;
} {
  const [state, setState] = React.useState<{
    mode: OperatorConfigLodMode;
    restoredIds: ReadonlySet<string>;
  }>(() => ({
    mode: nextOperatorLodMode(null, zoom),
    restoredIds: new Set<string>(),
  }));
  const mode = nextOperatorLodMode(state.mode, zoom);
  const { restoredIds, eligibleOrderedIds, remainingCount, configModeFor } =
    planOperatorLodBatch({
      mode,
      viewMeasured,
      cards,
      restoredIds: state.restoredIds,
    });

  if (mode !== state.mode || restoredIds !== state.restoredIds) {
    setState({ mode, restoredIds });
  }

  // A pan can reorder the queue every render. Read the latest priority at
  // frame time without restarting a pending frame for every camera move.
  const restore = React.useEffectEvent(() => {
    const { nextRestoredIds } = stepOperatorLodRestore(
      eligibleOrderedIds,
      restoredIds,
      OPERATOR_LOD_BATCH_SIZE,
    );
    if (nextRestoredIds !== restoredIds) {
      setState({ mode, restoredIds: nextRestoredIds });
    }
  });

  const pending = mode === "full" && viewMeasured && remainingCount > 0;
  React.useLayoutEffect(() => {
    if (!pending) return;
    const frame = requestAnimationFrame(() => restore());
    return () => cancelAnimationFrame(frame);
  }, [pending, restoredIds]);

  return { mode, configModeFor };
}
