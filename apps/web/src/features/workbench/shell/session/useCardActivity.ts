"use client";

import * as React from "react";

import type { ArtifactCardActivity } from "../../artifacts/artifact-interactions";

export interface ActiveArtifactCardActivity {
  readonly activity: ArtifactCardActivity;
  readonly revision: number;
}

const SUCCESS_AUTO_DISMISS_MS = 4000;

/**
 * Tracks the most recent linked-view activity across artifact cards,
 * automatically dismissing transient success notices after 4 seconds.
 */
export function useCardActivity(
  activities: Readonly<Record<string, ActiveArtifactCardActivity>>,
  setActivities: React.Dispatch<
    React.SetStateAction<Record<string, ActiveArtifactCardActivity>>
  >,
): {
  readonly cardActivity: ArtifactCardActivity | null;
  readonly dismissLinkedView: () => void;
} {
  const latest = React.useMemo(() => {
    let winner: {
      nodeId: string;
      value: ActiveArtifactCardActivity;
    } | null = null;
    for (const [nodeId, value] of Object.entries(activities)) {
      if (!winner || value.revision > winner.value.revision) {
        winner = { nodeId, value };
      }
    }
    return winner;
  }, [activities]);

  const dismiss = React.useCallback(
    (nodeId: string, revision: number) => {
      setActivities((current) => {
        if (current[nodeId]?.revision !== revision) return current;
        const next = { ...current };
        delete next[nodeId];
        return next;
      });
    },
    [setActivities],
  );

  React.useEffect(() => {
    if (!latest || latest.value.activity.state !== "success") {
      return;
    }
    const { nodeId, value } = latest;
    const timeout = window.setTimeout(
      () => dismiss(nodeId, value.revision),
      SUCCESS_AUTO_DISMISS_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [dismiss, latest]);

  const dismissLinkedView = React.useCallback(() => {
    if (!latest) return;
    dismiss(latest.nodeId, latest.value.revision);
  }, [dismiss, latest]);

  return {
    cardActivity: latest?.value.activity ?? null,
    dismissLinkedView,
  };
}
