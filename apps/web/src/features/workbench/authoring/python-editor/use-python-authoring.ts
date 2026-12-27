"use client";

import * as React from "react";
import type { NodeRegistry, CollaborativeHead } from "@/lib/api/contract";
import { addPythonInput, pythonFailure } from "@/lib/api/python-nodes";
import type { AddPythonInput } from "./python-input";

export interface PythonAuthoring {
  workspaceId: string;
  projectId: string;
  observed: { observed_sequence: number; observed_room_epoch: string };
  catalog: NodeRegistry["artifact_types"] | null;
  editable: boolean;
  addInput: AddPythonInput;
  hold: (nodeId: string, active: boolean) => void;
  refresh: () => void;
}

export const PythonContext = React.createContext<PythonAuthoring | null>(null);

export function usePythonAuthoring(
  workspaceId: string,
  projectId: string | null,
  room: {
    head: CollaborativeHead | null;
    canSubmitCommands: boolean;
    hasPendingCommands: boolean;
  },
  enabled: boolean,
  registry: NodeRegistry | undefined,
  refresh: () => void,
  setError: (message: string | null) => void,
): PythonAuthoring | null {
  const held = React.useRef(new Set<string>());
  const pending = React.useRef(new Set<string>());
  const sequence = room.head?.collaboration_sequence;
  const epoch = room.head?.room_epoch;
  const editable =
    enabled && room.canSubmitCommands && !room.hasPendingCommands;
  const scope = React.useRef(projectId);
  React.useLayoutEffect(() => {
    scope.current = projectId;
    return () => {
      scope.current = null;
    };
  }, [projectId]);

  return React.useMemo(() => {
    if (!projectId || sequence == null || !epoch) return null;
    const observed = {
      observed_sequence: sequence,
      observed_room_epoch: epoch,
    };
    return {
      workspaceId,
      projectId,
      observed,
      catalog: registry?.artifact_types ?? null,
      editable,
      refresh,
      hold(nodeId, active) {
        if (active) held.current.add(nodeId);
        else held.current.delete(nodeId);
      },
      addInput(nodeId, input) {
        if (!editable || pending.current.has(nodeId)) return;
        if (held.current.has(nodeId)) {
          setError("Apply or revert the Python draft before adding an input.");
          return;
        }
        pending.current.add(nodeId);
        setError(null);
        void addPythonInput(
          { workspaceId, projectId, nodeId },
          { ...input, ...observed },
        )
          .then(() => {
            if (scope.current === projectId) refresh();
          })
          .catch((error: unknown) => {
            if (scope.current !== projectId) return;
            const failure = pythonFailure(error);
            if (failure.conflict) refresh();
            setError(
              failure.diagnostics.map((item) => item.message).join(" ") ||
                failure.message,
            );
          })
          .finally(() => pending.current.delete(nodeId));
      },
    };
  }, [
    workspaceId,
    projectId,
    sequence,
    epoch,
    editable,
    refresh,
    registry,
    setError,
  ]);
}
