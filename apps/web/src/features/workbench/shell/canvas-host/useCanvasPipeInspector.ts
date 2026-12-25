"use client";

import * as React from "react";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { NodeLivePreviewTarget } from "../../artifacts/NodeLivePreviewModal";
import { findInputPort } from "../../authoring/config-input-ports";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type { WorkflowEdgeUpdate } from "../../authoring/types";
import {
  graphCommandsFromOriginRole,
  originRoleInGraph,
} from "../../cell-canvas/cell-document-adapter";
import type {
  CellInspectedPipe,
  CellPipeInspectorProps,
} from "../../cell-canvas/CellPipeInspector";
import type { WorldPoint } from "../../cell-canvas/cell-model";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { InspectedPipeState } from "../session/shell-ui-reducer";
import type { useCardLayerCommands } from "../workbench-card-layer";
import {
  classifyCardEdgeRemoval,
  cardRemoveActionFor,
} from "../workbench-cell-canvas";
import type { CanvasScene } from "./useCanvasScene";

type CardLayerCommands = ReturnType<typeof useCardLayerCommands>;

export interface UseCanvasPipeInspectorInput {
  readonly projectId: string | null;
  readonly localAuthoringEnabled: boolean;
  readonly running?: boolean;
  readonly inspectedPipe: InspectedPipeState | null;
  readonly closeInspectedPipe: () => void;
  readonly authoredDocument: AuthoredGraphDocument;
  readonly cardLayer: ArtifactCardCanvasState;
  readonly nodes: readonly WorkflowNode[];
  readonly canvasEdges: CanvasScene["canvasEdges"];
  readonly artifactOriginCanvasEdges: CanvasScene["artifactOriginCanvasEdges"];
  readonly artifactCardCanvasEdges: CanvasScene["artifactCardCanvasEdges"];
  readonly updateEdge: (edgeId: string, update: WorkflowEdgeUpdate) => void;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly updateArtifactCardEdge: CardLayerCommands["updateArtifactCardEdge"];
  readonly removeWithUndo: (
    cardIds: readonly string[],
    pipeIds: readonly string[],
  ) => void;
}

export interface CanvasPipeInspectorController {
  readonly inspectedPipeId: string | null;
  readonly pipeInspector: CellPipeInspectorProps | null;
  readonly livePreview: {
    readonly target: NodeLivePreviewTarget | null;
    readonly close: () => void;
  };
}

/**
 * Resolves the currently inspected workflow, origin, or card pipe and its
 * service live-preview entry, returning the props for `CellPipeInspector`.
 */
export function useCanvasPipeInspector({
  projectId,
  localAuthoringEnabled,
  inspectedPipe,
  closeInspectedPipe,
  authoredDocument,
  cardLayer,
  nodes,
  canvasEdges,
  artifactOriginCanvasEdges,
  artifactCardCanvasEdges,
  updateEdge,
  applyAuthoringCommands,
  updateArtifactCardEdge,
  removeWithUndo,
}: UseCanvasPipeInspectorInput): CanvasPipeInspectorController {
  const [livePreviewTarget, setLivePreviewTarget] =
    React.useState<NodeLivePreviewTarget | null>(null);

  const activeInspectedPipe = React.useMemo<{
    pipe: CellInspectedPipe;
    anchor: WorldPoint;
  } | null>(() => {
    if (!inspectedPipe || inspectedPipe.graphId !== projectId) {
      return null;
    }
    const workflowEdge = canvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (workflowEdge) {
      return {
        pipe: { kind: "workflow", edge: workflowEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    const originEdge = artifactOriginCanvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (originEdge) {
      return {
        pipe: { kind: "origin", edge: originEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    const cardEdge = artifactCardCanvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (cardEdge) {
      return {
        pipe: { kind: "card", edge: cardEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    return null;
  }, [
    artifactOriginCanvasEdges,
    artifactCardCanvasEdges,
    canvasEdges,
    inspectedPipe,
    projectId,
  ]);

  const activeInspectedServicePreview = React.useMemo<{
    readonly providerTitle: string;
    readonly consumerTitle: string;
    readonly target: NodeLivePreviewTarget;
  } | null>(() => {
    if (activeInspectedPipe?.pipe.kind !== "workflow") return null;
    if (!projectId) return null;
    const edge = activeInspectedPipe.pipe.edge;
    const sourceNode = nodes.find((node) => node.id === edge.source);
    const targetNode = nodes.find((node) => node.id === edge.target);
    if (!sourceNode || !targetNode) return null;
    const targetPort = findInputPort(targetNode.data.spec, edge.targetPort);
    if (targetPort?.kind !== "service") return null;
    return {
      providerTitle: sourceNode.data.spec.title,
      consumerTitle: targetNode.data.spec.title,
      target: {
        nodeId: targetNode.id,
        nodeTitle: targetNode.data.spec.title,
        subtitle: `${sourceNode.data.spec.title} → ${targetNode.data.spec.title}`,
      },
    };
  }, [activeInspectedPipe, nodes, projectId]);

  const pipeInspector: CellPipeInspectorProps | null = activeInspectedPipe
    ? {
        pipe: activeInspectedPipe.pipe,
        anchor: activeInspectedPipe.anchor,
        editable: localAuthoringEnabled,
        servicePreview: activeInspectedServicePreview
          ? {
              summary: `${activeInspectedServicePreview.providerTitle} → ${activeInspectedServicePreview.consumerTitle}`,
              hint: "Stream live frames (contact sheets, crops, or pages) processed by this node.",
              actionLabel: "Live preview",
              onInspect: () =>
                setLivePreviewTarget(activeInspectedServicePreview.target),
            }
          : null,
        onClose: closeInspectedPipe,
        onUpdateWorkflowEdge: updateEdge,
        onUpdateOriginCollectionMode: (originId, collectionMode) =>
          applyAuthoringCommands([
            {
              kind: "update_origin",
              origin_id: originId,
              update: { collection_mode: collectionMode },
            },
          ]),
        originRole:
          activeInspectedPipe.pipe.kind === "origin"
            ? originRoleInGraph(
                authoredDocument,
                activeInspectedPipe.pipe.edge.data.originId,
              )
            : null,
        onUpdateOriginRole: (originId, role) =>
          applyAuthoringCommands(graphCommandsFromOriginRole(originId, role)),
        onUpdateCardEdge: updateArtifactCardEdge,
        cardRemoveAction:
          activeInspectedPipe.pipe.kind === "card"
            ? cardRemoveActionFor(
                classifyCardEdgeRemoval(
                  activeInspectedPipe.pipe.edge,
                  authoredDocument,
                  cardLayer,
                  artifactOriginCanvasEdges,
                  nodes,
                ),
              )
            : null,
        onRemovePipe: (pipeId) => removeWithUndo([], [pipeId]),
      }
    : null;

  const closeLivePreview = React.useCallback(
    () => setLivePreviewTarget(null),
    [],
  );

  return {
    inspectedPipeId: activeInspectedPipe?.pipe.edge.id ?? null,
    pipeInspector,
    livePreview: {
      target: livePreviewTarget,
      close: closeLivePreview,
    },
  };
}
