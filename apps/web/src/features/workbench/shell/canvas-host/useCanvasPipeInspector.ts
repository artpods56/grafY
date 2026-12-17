"use client";

import * as React from "react";

import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type { NodeLivePreviewTarget } from "../../artifacts/NodeLivePreviewModal";
import { findInputPort } from "../../authoring/config-input-ports";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type { WorkflowEdgeUpdate } from "../../authoring/types";
import type {
  CellInspectedPipe,
  CellPipeInspectorProps,
} from "../../cell-canvas/CellPipeInspector";
import type { WorldPoint } from "../../cell-canvas/cell-model";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { InspectedPipeState } from "../session/shell-ui-reducer";
import type { useArtifactViewerCommands } from "../workbench-artifact-viewers";
import {
  classifyViewerEdgeRemoval,
  viewerRemoveActionFor,
} from "../workbench-cell-canvas";
import type { CanvasScene } from "./useCanvasScene";

type ViewerCommands = ReturnType<typeof useArtifactViewerCommands>;

export interface UseCanvasPipeInspectorInput {
  readonly projectId: string | null;
  readonly openGraphId: string | null;
  readonly localAuthoringEnabled: boolean;
  readonly running: boolean;
  readonly inspectedPipe: InspectedPipeState | null;
  readonly closeInspectedPipe: () => void;
  readonly authoredDocument: AuthoredGraphDocument;
  readonly artifactViewers: ArtifactViewerCanvasState;
  readonly nodes: readonly WorkflowNode[];
  readonly canvasEdges: CanvasScene["canvasEdges"];
  readonly artifactOriginCanvasEdges: CanvasScene["artifactOriginCanvasEdges"];
  readonly artifactViewerCanvasEdges: CanvasScene["artifactViewerCanvasEdges"];
  readonly updateEdge: (edgeId: string, update: WorkflowEdgeUpdate) => void;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly updateArtifactViewerEdge: ViewerCommands["updateArtifactViewerEdge"];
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
 * Resolves the currently inspected workflow, origin, or viewer pipe and its
 * service live-preview entry, returning the props for `CellPipeInspector`.
 */
export function useCanvasPipeInspector({
  projectId,
  openGraphId,
  localAuthoringEnabled,
  running,
  inspectedPipe,
  closeInspectedPipe,
  authoredDocument,
  artifactViewers,
  nodes,
  canvasEdges,
  artifactOriginCanvasEdges,
  artifactViewerCanvasEdges,
  updateEdge,
  applyAuthoringCommands,
  updateArtifactViewerEdge,
  removeWithUndo,
}: UseCanvasPipeInspectorInput): CanvasPipeInspectorController {
  const [livePreviewTarget, setLivePreviewTarget] =
    React.useState<NodeLivePreviewTarget | null>(null);

  const activeInspectedPipe = React.useMemo<{
    pipe: CellInspectedPipe;
    anchor: WorldPoint;
  } | null>(() => {
    if (!inspectedPipe || inspectedPipe.graphId !== openGraphId) {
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
    const viewerEdge = artifactViewerCanvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (viewerEdge) {
      return {
        pipe: { kind: "viewer", edge: viewerEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    return null;
  }, [
    artifactOriginCanvasEdges,
    artifactViewerCanvasEdges,
    canvasEdges,
    inspectedPipe,
    openGraphId,
  ]);

  const activeInspectedServicePreview = React.useMemo<{
    readonly providerTitle: string;
    readonly consumerTitle: string;
    readonly target: NodeLivePreviewTarget;
  } | null>(() => {
    if (activeInspectedPipe?.pipe.kind !== "workflow") return null;
    if (!projectId || !openGraphId) return null;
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
  }, [activeInspectedPipe, nodes, openGraphId, projectId]);

  const pipeInspector: CellPipeInspectorProps | null = activeInspectedPipe
    ? {
        pipe: activeInspectedPipe.pipe,
        anchor: activeInspectedPipe.anchor,
        editable: localAuthoringEnabled && !running,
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
        onUpdateViewerEdge: updateArtifactViewerEdge,
        viewerRemoveAction:
          activeInspectedPipe.pipe.kind === "viewer"
            ? viewerRemoveActionFor(
                classifyViewerEdgeRemoval(
                  activeInspectedPipe.pipe.edge,
                  authoredDocument,
                  artifactViewers,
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
