"use client";

import * as React from "react";

import type { ArtifactRef } from "@/lib/api";

import { CellCanvas, type CellCanvasProps } from "../../cell-canvas/CellCanvas";
import type { ProjectRoomPresenceStore } from "../../collaboration";
import { cellRemotePeersFromParticipants } from "../workbench-cell-canvas";

export interface PresenceAwareCellCanvasProps extends Omit<
  CellCanvasProps,
  "remotePeers"
> {
  presenceStore: ProjectRoomPresenceStore;
  localSessionId: string | null;
  graphId: string | null;
}

/** Subscribes to room presence without re-rendering the workbench. */
export function PresenceAwareCellCanvas({
  presenceStore,
  localSessionId,
  graphId,
  ...canvasProps
}: PresenceAwareCellCanvasProps) {
  const participants = React.useSyncExternalStore(
    presenceStore.subscribe,
    () => presenceStore.getParticipants(),
    () => presenceStore.getParticipants(),
  );
  const remotePeers = React.useMemo(
    () =>
      cellRemotePeersFromParticipants(participants, localSessionId, graphId),
    [graphId, localSessionId, participants],
  );
  return (
    <CellCanvas
      {...canvasProps}
      remotePeers={remotePeers}
      remoteDragScope={graphId}
    />
  );
}

/** TIFF text regions a card edits in place rather than in the editor dialog. */
export function isInlineEditableTiffRegions(ref: ArtifactRef): boolean {
  return (
    ref.schema_version === 1 &&
    (ref.artifact_type === "ocr.tiff_text_regions" ||
      ref.artifact_type === "ocr.tiff_recognized_text")
  );
}
