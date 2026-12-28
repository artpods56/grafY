import * as React from "react";

import type { ArtifactTypeKey } from "@/lib/api";

import { useCanvasCallback } from "./useCanvasCallback";
import { createWorkflowInputPlug, inputPlugsForPort } from "./input-plugs";
import type { WorkflowInputPlug } from "./types";
import type { GraphCommand } from "./graph-document";
import type { PendingConnectionRoute } from "./ConnectionRouteDialog";

/** The part of a canvas node these gestures touch: its plugs. */
type NodeSubject = {
  readonly id: string;
  readonly data: { readonly inputPlugs: readonly WorkflowInputPlug[] };
};

/** The part of a canvas edge these gestures touch: which node it joins. */
type EdgeSubject = { readonly source: string; readonly target: string };

export type NodeCommandDeps = {
  nodes: readonly NodeSubject[];
  edges: readonly EdgeSubject[];
  applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  forgetNodeSecretStatuses: (nodeId: string) => void;
  setPendingConnectionRoute: React.Dispatch<
    React.SetStateAction<PendingConnectionRoute | null>
  >;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
};

/**
 * Card and node gestures that rewrite one workflow node: delete it, add or reorder an
 * input plug, or rebind an artifact type.
 *
 * Each one ends in the same place, an authoring command, and each one clears the pending
 * connection route and the visible run error afterwards, because the thing the user was
 * connecting to has just changed.
 */
export function useNodeCommands(deps: NodeCommandDeps) {
  const {
    applyAuthoringCommands,
    edges,
    forgetNodeSecretStatuses,
    nodes,
    setPendingConnectionRoute,
    setRunError,
  } = deps;

  const hasIncidentEdges = React.useCallback(
    (nodeId: string) =>
      edges.some((edge) => edge.source === nodeId || edge.target === nodeId),
    [edges],
  );

  const removeNode = React.useCallback(
    (nodeId: string) => {
      // The card links that sourced this node are pruned where the command is applied,
      // so every delete gesture behaves alike: this one, the Delete key, an ungroup.
      applyAuthoringCommands([{ kind: "remove_nodes", node_ids: [nodeId] }]);
      forgetNodeSecretStatuses(nodeId);
      setPendingConnectionRoute(null);
      setRunError(null);
    },
    [
      applyAuthoringCommands,
      forgetNodeSecretStatuses,
      setPendingConnectionRoute,
      setRunError,
    ],
  );

  const addNodeInputPlug = useCanvasCallback(
    (nodeId: string, portName: string) => {
      const node = nodes.find((candidate) => candidate.id === nodeId);
      if (!node) return;
      const plug = createWorkflowInputPlug(portName);
      applyAuthoringCommands([
        {
          kind: "add_input_plug",
          node_id: nodeId,
          plug: { id: plug.id, port: plug.portName },
        },
      ]);
    },
  );

  const removeNodeInputPlug = React.useCallback(
    (nodeId: string, plugId: string) => {
      applyAuthoringCommands([
        {
          kind: "remove_input_plug",
          node_id: nodeId,
          plug_id: plugId,
        },
      ]);
      setPendingConnectionRoute(null);
      setRunError(null);
    },
    [applyAuthoringCommands, setPendingConnectionRoute, setRunError],
  );

  const reorderNodeInputPlug = useCanvasCallback(
    (
      nodeId: string,
      portName: string,
      plugId: string,
      toIndex: number,
    ): boolean => {
      const node = nodes.find((candidate) => candidate.id === nodeId);
      if (!node) return false;
      const portPlugs = inputPlugsForPort(node.data.inputPlugs, portName);
      const fromIndex = portPlugs.findIndex((plug) => plug.id === plugId);
      const targetIndex = Math.max(0, Math.min(toIndex, portPlugs.length - 1));
      if (fromIndex === -1 || targetIndex === fromIndex) return false;
      applyAuthoringCommands([
        {
          kind: "reorder_input_plug",
          node_id: nodeId,
          port: portName,
          plug_id: plugId,
          to_index: targetIndex,
        },
      ]);
      return true;
    },
  );

  const resetNodeArtifactTypeBinding = React.useCallback(
    (nodeId: string, variable: string) => {
      if (hasIncidentEdges(nodeId)) return;

      applyAuthoringCommands([
        {
          kind: "reset_artifact_type_binding",
          node_id: nodeId,
          variable,
        },
      ]);
      setPendingConnectionRoute(null);
      setRunError(null);
    },
    [
      applyAuthoringCommands,
      hasIncidentEdges,
      setPendingConnectionRoute,
      setRunError,
    ],
  );

  const bindNodeArtifactTypeBinding = React.useCallback(
    (nodeId: string, variable: string, artifactType: ArtifactTypeKey) => {
      if (hasIncidentEdges(nodeId)) return;

      applyAuthoringCommands([
        {
          kind: "bind_artifact_type",
          node_id: nodeId,
          variable,
          artifact_type: artifactType,
        },
      ]);
      setPendingConnectionRoute(null);
      setRunError(null);
    },
    [
      applyAuthoringCommands,
      hasIncidentEdges,
      setPendingConnectionRoute,
      setRunError,
    ],
  );

  return {
    addNodeInputPlug,
    bindNodeArtifactTypeBinding,
    removeNode,
    removeNodeInputPlug,
    reorderNodeInputPlug,
    resetNodeArtifactTypeBinding,
  };
}
