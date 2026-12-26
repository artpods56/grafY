import * as React from "react";
import type { NodeRegistry, NodeSpec } from "@/lib/api";
import { createUuid } from "@/features/workbench/authoring/uuid";

import { targetPortId } from "../../cell-canvas/cell-adapter-shared";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import { connectionRouteSelection } from "../../authoring/connection-routes";
import {
  addEdgeCommand,
  addNodeCommand,
} from "../../authoring/graph-document-adapter";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import {
  catalogNodeKey,
  catalogNodeSpecs,
  type ContextualCandidate,
} from "../../authoring/node-catalog";
import {
  swapCandidates,
  type SwapCandidate,
  type SwapLink,
} from "../../authoring/node-swap";
import {
  workflowNodeIsSupported,
  type GraphConnection,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowNodeData,
} from "../../authoring/types";
import { useCanvasCallback } from "../../authoring/useCanvasCallback";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import type { CanvasSelection } from "../../authoring/workbench-canvas-selection";
import { resolveCellPortEndpoint } from "../workbench-cell-canvas";

type ApplyAuthoringCommands = ReturnType<
  typeof useWorkbenchAuthoringReducer
>["applyAuthoringCommands"];

/**
 * The slice of the canvas scene the swap flow reads: the node's own card, which
 * gives the swap list its title and its slot on the canvas.
 */
export interface NodeSwapCanvasScene {
  readonly graph: {
    readonly cards: readonly CellCardModel[];
  };
}

/** Everything the node-swap sub-hook needs from the canvas host. */
export interface UseCanvasNodeSwapInput {
  /** The node catalog, or undefined until it loads. */
  registry: NodeRegistry | undefined;
  openGraphId: string | null;
  nodesRef: React.RefObject<WorkflowNode[]>;
  edgesRef: React.RefObject<WorkflowEdge[]>;
  /** The live ref to the authored document, read mid-gesture. */
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  /** The canvas scene, for the swapped node's card. */
  cellScene: NodeSwapCanvasScene | null;
  canEditProject: boolean;
  running?: boolean;
  canvasSelection: { selectOnly: (selection: CanvasSelection) => void };
  /** The open discovery list, if any; `swapNode` reads its source node. */
  contextualDiscovery: ContextualDiscoverySession | null;
  openContextualDiscovery: (session: ContextualDiscoverySession) => void;
  closeContextualDiscovery: () => void;
  clearRunError: () => void;
  applyAuthoringCommands: ApplyAuthoringCommands;
  /** The data a freshly placed catalog node starts with. */
  newCatalogNodeData: (spec: NodeSpec) => WorkflowNodeData;
}

/** The catalog nodes that can replace a node without dropping a connection. */
export interface NodeSwapCandidates {
  readonly node: WorkflowNode;
  readonly candidates: SwapCandidate[];
}

/** The canvas's node-swap verbs: list candidates, open the list, swap. */
export interface CanvasNodeSwap {
  nodeSwapCandidates: (nodeId: string) => NodeSwapCandidates | null;
  openNodeSwap: (nodeId: string) => void;
  swapNode: (picked: ContextualCandidate) => void;
}

/**
 * Swapping a node for another from the catalog: the candidates that keep every
 * connection, the discovery list they are offered in, and the swap itself —
 * one undoable batch that removes the old node, adds the new one in its place,
 * rewires every edge, and migrates the origins fed to it.
 */
export function useCanvasNodeSwap({
  registry,
  openGraphId,
  nodesRef,
  edgesRef,
  authoredDocumentRef,
  cellScene,
  canEditProject,
  canvasSelection,
  contextualDiscovery,
  openContextualDiscovery,
  closeContextualDiscovery,
  clearRunError,
  applyAuthoringCommands,
  newCatalogNodeData,
}: UseCanvasNodeSwapInput): CanvasNodeSwap {
  // A selected node's title offers the nodes that could take its place
  // without dropping a connection.
  const nodeSwapCandidates = React.useCallback(
    (nodeId: string): NodeSwapCandidates | null => {
      if (!registry) return null;
      const node = nodesRef.current.find(({ id }) => id === nodeId);
      if (!node || !workflowNodeIsSupported(node.data)) return null;
      const links: SwapLink[] = [];
      for (const edge of edgesRef.current) {
        const end =
          edge.target === nodeId
            ? "input"
            : edge.source === nodeId
              ? "output"
              : null;
        if (!end) continue;
        const peer = nodesRef.current.find(
          ({ id }) => id === (end === "input" ? edge.source : edge.target),
        );
        const resolved =
          peer &&
          resolveCellPortEndpoint(
            peer,
            end === "input"
              ? edge.sourcePort
              : targetPortId(edge.targetPort, edge.targetPlug),
            end === "input" ? "output" : "input",
          );
        // A connection the catalog cannot follow cannot be kept.
        if (!resolved) return null;
        links.push({
          edge,
          end,
          peerPort: resolved.port,
          peerSpec: peer.data.spec,
          peerMeta: resolved.meta,
        });
      }
      return {
        node,
        candidates: swapCandidates({
          spec: node.data.spec,
          links,
          origins: authoredDocumentRef.current.origins.filter(
            (origin) => origin.to_node === nodeId,
          ),
          registry,
          nodes: catalogNodeSpecs(registry, openGraphId),
        }),
      };
    },
    [authoredDocumentRef, edgesRef, nodesRef, openGraphId, registry],
  );

  const openNodeSwap = useCanvasCallback((nodeId: string) => {
    const card = cellScene?.graph.cards.find(({ id }) => id === nodeId);
    const found = nodeSwapCandidates(nodeId);
    if (!card || !found || !canEditProject) return;
    openContextualDiscovery({
      graphId: openGraphId,
      sourceNodeId: nodeId,
      sourceEndpoint: { kind: "node" },
      sourcePortTitle: card.title,
      direction: "downstream",
      slot: {
        col: card.col,
        row: card.row,
        widthCells: card.widthCells,
        heightCells: card.heightCells,
      },
      candidates: found.candidates.map(({ spec }) => ({
        spec,
        choices: [],
      })),
    });
  });

  /**
   * Replaces the node under the swap list with `picked`, in one undoable
   * step: the new node takes the old one's place and every connection.
   */
  const swapNode = React.useCallback(
    (picked: ContextualCandidate) => {
      const nodeId = contextualDiscovery?.sourceNodeId;
      const found = nodeId ? nodeSwapCandidates(nodeId) : null;
      const swap = found?.candidates.find(
        ({ spec }) => catalogNodeKey(spec) === catalogNodeKey(picked.spec),
      );
      if (!nodeId || !found || !swap || !canEditProject) return;
      const id = `node-${createUuid()}`;
      const data = newCatalogNodeData(swap.spec);
      for (const { link, choice } of swap.links) {
        const binding = choice.route.artifactTypeBinding;
        if (binding?.endpoint === (link.end === "input" ? "target" : "source"))
          data.artifactTypeBindings = {
            ...data.artifactTypeBindings,
            [binding.variable]: binding.artifactType,
          };
      }
      const commands: GraphCommand[] = [
        // The new one first, so its Graph is at no point empty.
        addNodeCommand(
          id,
          data,
          found.node.position,
          found.node.graphId ?? null,
        ),
        { kind: "remove_nodes", node_ids: [nodeId] },
      ];
      for (const { link, choice } of swap.links) {
        const selection = connectionRouteSelection(choice.route);
        const plug = choice.usesInstancePlug
          ? (data.inputPlugs.find(
              (p) => p.portName === choice.candidatePort.name,
            )?.id ?? null)
          : null;
        const connection: GraphConnection =
          link.end === "input"
            ? {
                source: link.edge.source,
                sourcePort: link.edge.sourcePort,
                target: id,
                targetPort: choice.candidatePort.name,
                targetPlug: plug,
              }
            : {
                source: id,
                sourcePort: choice.candidatePort.name,
                target: link.edge.target,
                targetPort: link.edge.targetPort,
                targetPlug: link.edge.targetPlug ?? null,
              };
        commands.push(
          addEdgeCommand(
            connection,
            {
              enabled: link.edge.data?.enabled ?? true,
              collectionMode: choice.collectionMode,
              projection: selection.projection
                ? { path: [...selection.projection.path] }
                : undefined,
              conversionPath: selection.conversionPath.map((conversion) => ({
                id: conversion.id,
                version: conversion.version,
              })),
            },
            `edge-${createUuid()}`,
          ),
        );
      }
      for (const { origin, port } of swap.origins)
        commands.push({
          kind: "add_origin",
          origin: {
            ...origin,
            id: `origin-${createUuid()}`,
            to_node: id,
            to_port: port,
            to_plug: null,
          },
        });
      applyAuthoringCommands(commands);
      canvasSelection.selectOnly({ nodeIds: [id] });
      closeContextualDiscovery();
      clearRunError();
    },
    [
      applyAuthoringCommands,
      canEditProject,
      canvasSelection,
      clearRunError,
      closeContextualDiscovery,
      contextualDiscovery,
      newCatalogNodeData,
      nodeSwapCandidates,
    ],
  );

  return React.useMemo(
    () => ({ nodeSwapCandidates, openNodeSwap, swapNode }),
    [nodeSwapCandidates, openNodeSwap, swapNode],
  );
}
