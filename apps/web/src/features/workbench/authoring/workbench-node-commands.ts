import * as React from "react";

import type { ArtifactTypeKey } from "@/lib/api";

import { appendInputPlug, reconcileSchemaFieldInputPlugs } from "./input-plugs";
import {
  editSchemaBuilderFields,
  type SchemaBuilderEdit,
} from "./schema-builder";
import type { WorkflowNodeConfig, WorkflowInputPlug } from "./types";
import type { GraphCommand } from "./graph-document";
import type { PendingConnectionRoute } from "./ConnectionRouteDialog";

/** The part of a canvas node these gestures touch: its plugs and its configuration. */
type NodeSubject = {
  readonly id: string;
  readonly data: {
    readonly config: WorkflowNodeConfig;
    readonly inputPlugs: readonly WorkflowInputPlug[];
  };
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
 * input plug, rewrite a schema builder configuration, or rebind an artifact type.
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

  // Two edits can land in the same tick, before React commits the new nodes, so
  // a command that rewrites a node reads the latest nodes from here: the ref
  // follows the prop on commit and is advanced by every command this hook sends.
  const nodesRef = React.useRef(nodes);
  React.useLayoutEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const hasIncidentEdges = React.useCallback(
    (nodeId: string) =>
      edges.some((edge) => edge.source === nodeId || edge.target === nodeId),
    [edges],
  );

  const updateConfigurationAndInputPlugs = React.useCallback(
    (
      nodeId: string,
      inputPlugs: readonly WorkflowInputPlug[],
      configuration: (config: WorkflowNodeConfig) => WorkflowNodeConfig,
    ) => {
      const node = nodes.find((candidate) => candidate.id === nodeId);
      if (!node) return;
      applyAuthoringCommands([
        {
          kind: "update_node_configuration_and_input_plugs",
          node_id: nodeId,
          config: configuration(node.data.config),
          input_plugs: inputPlugs.map((plug) => ({
            id: plug.id,
            port: plug.portName,
          })),
        },
      ]);
      setPendingConnectionRoute(null);
      setRunError(null);
    },
    [applyAuthoringCommands, nodes, setPendingConnectionRoute, setRunError],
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

  const addNodeInputPlug = React.useCallback(
    (nodeId: string, portName: string) => {
      const node = nodes.find((candidate) => candidate.id === nodeId);
      if (!node) return;
      const inputPlugs = appendInputPlug(node.data.inputPlugs, portName);
      const plug = inputPlugs[inputPlugs.length - 1];
      if (!plug) return;
      applyAuthoringCommands([
        {
          kind: "add_input_plug",
          node_id: nodeId,
          plug: { id: plug.id, port: plug.portName },
        },
      ]);
    },
    [applyAuthoringCommands, nodes],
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

  const reorderNodeInputPlug = React.useCallback(
    (nodeId: string, portName: string, plugId: string, toIndex: number) => {
      applyAuthoringCommands([
        {
          kind: "reorder_input_plug",
          node_id: nodeId,
          port: portName,
          plug_id: plugId,
          to_index: toIndex,
        },
      ]);
    },
    [applyAuthoringCommands],
  );

  const editSchemaBuilder = React.useCallback(
    (nodeId: string, edit: SchemaBuilderEdit) => {
      const node = nodesRef.current.find(
        (candidate) => candidate.id === nodeId,
      );
      if (!node) return;
      const fields = editSchemaBuilderFields(node.data.config.fields, edit);
      const inputPlugs = reconcileSchemaFieldInputPlugs(
        node.data.inputPlugs,
        fields,
      );
      // Record what this command writes, so a second edit in the same tick
      // builds on this one instead of the stale prop.
      nodesRef.current = nodesRef.current.map((candidate) =>
        candidate.id === nodeId
          ? {
              ...candidate,
              data: {
                ...candidate.data,
                config: { ...candidate.data.config, fields },
                inputPlugs,
              },
            }
          : candidate,
      );
      updateConfigurationAndInputPlugs(nodeId, inputPlugs, (config) => ({
        ...config,
        fields,
      }));
    },
    [updateConfigurationAndInputPlugs],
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
    editSchemaBuilder,
    removeNode,
    removeNodeInputPlug,
    reorderNodeInputPlug,
    resetNodeArtifactTypeBinding,
  };
}
