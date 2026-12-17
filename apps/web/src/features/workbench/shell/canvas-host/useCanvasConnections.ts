import * as React from "react";
import type { NodeRegistry, RunEdgeCollectionMode } from "@/lib/api";
import { createUuid } from "@/features/workbench/authoring/uuid";

import { formatArtifactTypeLabel } from "../../artifacts/artifact-type-label";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
} from "../../artifacts/artifact-viewer";
import { resolveArtifactCardConnection } from "../../artifacts/artifact-connections";
import { artifactDropCommands } from "../../artifacts/artifact-drop";
import {
  orderFeedRoutes,
  preferredWholeFeedRoute,
  routesForHandleFeed,
} from "../../authoring/connection-feeds";
import {
  connectionRouteSelection,
  connectionRoutesForPorts,
  portMetaArtifactType,
  type ConnectionRoute,
} from "../../authoring/connection-routes";
import { findInputPort } from "../../authoring/config-input-ports";
import { addEdgeCommand } from "../../authoring/graph-document-adapter";
import {
  collectionModeForConnection,
  isConnectionAccepted,
  resolveConnectionPortMeta,
} from "../../authoring/graph-authoring";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import {
  portArtifactTypeVariable,
  type GraphConnection,
  type WorkflowEdge,
  type WorkflowEdgeUpdate,
  type WorkflowNode,
} from "../../authoring/types";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import type { useArtifactViewerCommands } from "../workbench-artifact-viewers";
import type { CellResolvedConnection } from "../workbench-cell-canvas";

type ApplyAuthoringCommands = ReturnType<
  typeof useWorkbenchAuthoringReducer
>["applyAuthoringCommands"];
type CommitArtifactViewers = ReturnType<
  typeof useArtifactViewerCommands
>["commitArtifactViewers"];

/**
 * Everything the connection sub-hook needs from the canvas host: the graph it
 * draws, the catalog, the artifact-card layer, and the commands and session
 * setters the shell owns.
 */
export interface UseCanvasConnectionsInput {
  /** The workflow nodes of the open graph, as the canvas draws them. */
  nodes: WorkflowNode[];
  /** The workflow edges of the open graph, as the canvas draws them. */
  edges: WorkflowEdge[];
  /** The node catalog, or undefined until it loads. */
  registry: NodeRegistry | undefined;
  /** The authored document behind the open graph. */
  authoredDocument: AuthoredGraphDocument;
  /** The live ref to the authored document, read mid-gesture. */
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  /** The artifact-card layer of the open graph. */
  artifactViewers: ArtifactViewerCanvasState;
  applyAuthoringCommands: ApplyAuthoringCommands;
  commitArtifactViewers: CommitArtifactViewers;
  clearRunError: () => void;
  setPendingConnectionRoute: React.Dispatch<
    React.SetStateAction<PendingConnectionRoute | null>
  >;
}

/** The canvas's wiring verbs: edge updates and every kind of connect. */
export interface CanvasConnections {
  updateEdge: (edgeId: string, update: WorkflowEdgeUpdate) => void;
  addWorkflowEdge: (
    connection: GraphConnection,
    collectionMode: RunEdgeCollectionMode,
    route: ConnectionRoute,
  ) => string | null;
  isValidConnection: (candidate: CellResolvedConnection) => boolean;
  onConnect: (connection: CellResolvedConnection) => void;
}

/**
 * Wiring on the canvas: updating an edge's run settings, and connecting a
 * port, an artifact card, or a node's output to an artifact card. Workflow
 * connections commit one atomic batch — a polymorphic `bind_artifact_type`
 * together with the `add_edge` when a route binds a variable — and connect
 * first with the whole output before offering the route picker.
 */
export function useCanvasConnections({
  nodes,
  edges,
  registry,
  authoredDocument,
  authoredDocumentRef,
  artifactViewers,
  applyAuthoringCommands,
  commitArtifactViewers,
  clearRunError,
  setPendingConnectionRoute,
}: UseCanvasConnectionsInput): CanvasConnections {
  const updateEdge = React.useCallback(
    (edgeId: string, update: WorkflowEdgeUpdate) => {
      const changedEdge = edges.find((edge) => edge.id === edgeId);
      if (!changedEdge) return;
      applyAuthoringCommands([
        {
          kind: "update_edge",
          edge_id: edgeId,
          update: {
            enabled: update.enabled ?? changedEdge.data?.enabled ?? true,
            collection_mode:
              update.collectionMode ??
              changedEdge.data?.collectionMode ??
              "direct",
            projection: update.route
              ? update.route.projection
                ? { path: [...update.route.projection.path] }
                : null
              : changedEdge.data?.projection
                ? { path: [...changedEdge.data.projection.path] }
                : null,
            conversion_path: update.route
              ? update.route.conversionPath.map((conversion) => ({
                  id: conversion.id,
                  version: conversion.version,
                }))
              : (changedEdge.data?.conversionPath ?? []).map((conversion) => ({
                  id: conversion.id,
                  version: conversion.version,
                })),
          },
        },
      ]);
    },
    [applyAuthoringCommands, edges],
  );

  const addWorkflowEdge = React.useCallback(
    (
      connection: GraphConnection,
      collectionMode: RunEdgeCollectionMode,
      route: ConnectionRoute,
    ): string | null => {
      let newlyBoundNodeId: string | null = null;
      const binding = route.artifactTypeBinding;
      if (binding) {
        const nodeId =
          binding.endpoint === "source" ? connection.source : connection.target;
        const portName =
          binding.endpoint === "source"
            ? connection.sourcePort
            : connection.targetPort;
        const node = nodes.find((candidate) => candidate.id === nodeId);
        const port =
          binding.endpoint === "source"
            ? node?.data.spec.outputs.find(
                (candidate) => candidate.name === portName,
              )
            : findInputPort(node?.data.spec, portName);
        const existingBinding =
          node?.data.artifactTypeBindings[binding.variable];
        if (
          !node ||
          !port ||
          portArtifactTypeVariable(port) !== binding.variable ||
          (existingBinding &&
            (existingBinding.id !== binding.artifactType.id ||
              existingBinding.schema_version !==
                binding.artifactType.schema_version))
        ) {
          return null;
        }
        if (!existingBinding) newlyBoundNodeId = nodeId;
      }

      const edgeId = `edge-${createUuid()}`;
      const selection = connectionRouteSelection(route);
      const commands: GraphCommand[] = [];
      if (binding && newlyBoundNodeId) {
        // The port and pipe are both derived from the same document update.
        commands.push({
          kind: "bind_artifact_type",
          node_id: newlyBoundNodeId,
          variable: binding.variable,
          artifact_type: binding.artifactType,
        });
      }
      commands.push(
        addEdgeCommand(
          connection,
          {
            enabled: true,
            collectionMode,
            projection: selection.projection
              ? { path: [...selection.projection.path] }
              : undefined,
            conversionPath: selection.conversionPath.map((conversion) => ({
              id: conversion.id,
              version: conversion.version,
            })),
          },
          edgeId,
        ),
      );
      applyAuthoringCommands(commands);
      clearRunError();
      return edgeId;
    },
    [applyAuthoringCommands, clearRunError, nodes],
  );

  const isValidConnection = React.useCallback(
    (candidate: CellResolvedConnection) => {
      if (candidate.kind === "artifact-card") {
        const resolved = resolveArtifactCardConnection(
          candidate,
          artifactViewers.nodes,
          artifactViewers.edges,
          nodes,
          registry?.artifact_conversions ?? [],
        );
        return resolved !== null;
      }
      if (candidate.kind === "artifact-viewer") {
        const sourceNode = nodes.find(
          (node) => node.id === candidate.sourceNodeId,
        );
        return Boolean(
          artifactViewers.nodes.some(
            (node) => node.id === candidate.targetViewerId,
          ) &&
          sourceNode?.data.spec.outputs.some(
            (port) => port.name === candidate.sourcePort,
          ),
        );
      }
      return isConnectionAccepted(
        candidate,
        nodes,
        edges,
        registry?.artifact_types ?? [],
        registry?.artifact_conversions ?? [],
        null,
        authoredDocument.origins,
      );
    },
    [
      artifactViewers.edges,
      artifactViewers.nodes,
      authoredDocument.origins,
      edges,
      nodes,
      registry?.artifact_conversions,
      registry?.artifact_types,
    ],
  );

  const onConnect = React.useCallback(
    (connection: CellResolvedConnection) => {
      if (!isValidConnection(connection)) return;
      if (connection.kind === "artifact-card") {
        const resolved = resolveArtifactCardConnection(
          connection,
          artifactViewers.nodes,
          artifactViewers.edges,
          nodes,
          registry?.artifact_conversions ?? [],
        );
        if (!resolved) {
          return;
        }
        const commands = artifactDropCommands(
          resolved.payload,
          resolved.target,
          resolved.port,
          resolved.bindings,
          {
            edges,
            origins: authoredDocumentRef.current.origins,
            conversions: registry?.artifact_conversions ?? [],
          },
          connection.sourceCardId,
        );
        if (!commands) return;
        if (resolved.binding) {
          commands.unshift({
            kind: "bind_artifact_type",
            node_id: resolved.target.nodeId,
            variable: resolved.binding.variable,
            artifact_type: resolved.binding.artifactType,
          });
        }
        applyAuthoringCommands(commands);
        clearRunError();
        setPendingConnectionRoute(null);
        return;
      }
      if (connection.kind === "artifact-viewer") {
        const edge: ArtifactViewerEdge = {
          id: `artifact-viewer-edge-${createUuid()}`,
          type: ARTIFACT_VIEWER_EDGE_TYPE,
          source: connection.sourceNodeId,
          target: connection.targetViewerId,
          targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
          data: { sourcePortName: connection.sourcePort },
        };
        commitArtifactViewers((current) => ({
          ...current,
          edges: [
            ...current.edges.filter(
              (candidate) => candidate.target !== connection.targetViewerId,
            ),
            edge,
          ],
        }));
        setPendingConnectionRoute(null);
        return;
      }
      const collectionMode = collectionModeForConnection(
        connection,
        nodes,
        edges,
        authoredDocument.origins,
      );
      if (!collectionMode) return;

      const endpoints = resolveConnectionPortMeta(
        connection,
        nodes,
        edges,
        authoredDocument.origins,
      );
      if (!endpoints) return;

      const allCandidates = connectionRoutesForPorts(
        endpoints.source,
        endpoints.target,
        registry?.artifact_types ?? [],
        registry?.artifact_conversions ?? [],
      );
      const candidates = orderFeedRoutes(
        routesForHandleFeed(allCandidates, endpoints.source.feed),
      );
      const preferred = preferredWholeFeedRoute(candidates);
      if (!preferred) return;

      // Connect first with the whole output (or sole route), then offer fields.
      const edgeId = addWorkflowEdge(connection, collectionMode, preferred);
      if (!edgeId || candidates.length <= 1) return;

      const sourceNode = nodes.find((node) => node.id === connection.source);
      const targetNode = nodes.find((node) => node.id === connection.target);
      if (!sourceNode || !targetNode) return;
      const sourceArtifactType = portMetaArtifactType(endpoints.source);
      const targetArtifactType = portMetaArtifactType(endpoints.target);

      const sourcePort = sourceNode.data.spec.outputs.find(
        (port) => port.name === endpoints.source.portName,
      );
      const targetPort = findInputPort(
        targetNode.data.spec,
        endpoints.target.portName,
      );
      setPendingConnectionRoute({
        connection,
        collectionMode,
        candidates,
        refineEdgeId: edgeId,
        preferredProjectionPath:
          endpoints.source.feed?.kind === "projection"
            ? endpoints.source.feed.path
            : undefined,
        source: {
          nodeTitle: sourceNode.data.spec.title,
          portName: sourcePort?.title ?? endpoints.source.portName,
          artifactType: sourceArtifactType
            ? formatArtifactTypeLabel(
                sourceArtifactType,
                registry?.artifact_types ?? null,
              )
            : `Any artifact · ${endpoints.source.artifactTypeVariable}`,
        },
        target: {
          nodeTitle: targetNode.data.spec.title,
          portName: targetPort?.title ?? endpoints.target.portName,
          artifactType: targetArtifactType
            ? formatArtifactTypeLabel(
                targetArtifactType,
                registry?.artifact_types ?? null,
              )
            : `Any artifact · ${endpoints.target.artifactTypeVariable}`,
        },
      });
    },
    [
      addWorkflowEdge,
      applyAuthoringCommands,
      artifactViewers.edges,
      artifactViewers.nodes,
      authoredDocument.origins,
      authoredDocumentRef,
      clearRunError,
      commitArtifactViewers,
      edges,
      isValidConnection,
      nodes,
      registry?.artifact_conversions,
      registry?.artifact_types,
      setPendingConnectionRoute,
    ],
  );

  return React.useMemo(
    () => ({ updateEdge, addWorkflowEdge, isValidConnection, onConnect }),
    [updateEdge, addWorkflowEdge, isValidConnection, onConnect],
  );
}
