"use client";

import * as React from "react";

import type { NodeRegistry } from "@/lib/api";

import {
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardNode,
} from "../../artifacts/card-presentation";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import type { WorkflowEdge, XYPosition } from "../../authoring/types";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import {
  withoutPresentationSelection,
  type useCanvasSelection,
} from "../../authoring/workbench-canvas-selection";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { WorkflowNode } from "../../execution/execution-plan";
import {
  resolvedGisLayerTitle,
  type GisLayerState,
} from "../dialogs/gis-layer/gis-layer-reducer";
import type { useCardLayerCommands } from "../workbench-card-layer";
import { planGisLayer } from "./gis-layer-plan";
import { graphIdOfCard, obstaclesInGraph } from "./graph-placement";
import type { CanvasFilePlacement } from "./useCanvasFilePlacement";
import type { CanvasScene } from "./useCanvasScene";

type ApplyAuthoringCommands = ReturnType<
  typeof useWorkbenchAuthoringReducer
>["applyAuthoringCommands"];
type CommitCardLayer = ReturnType<
  typeof useCardLayerCommands
>["commitCardLayer"];
type CanvasSelection = ReturnType<typeof useCanvasSelection>;

export type UseGisLayerPlacementInput = {
  registry: NodeRegistry | undefined;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  nodesRef: React.RefObject<WorkflowNode[]>;
  edgesRef: React.RefObject<WorkflowEdge[]>;
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  /** The canvas's cards, for free-cell placement; null before there is a scene. */
  cellScene: CanvasScene["cellScene"];
  /** The Graph whose frame is under a point, or null outside every frame. */
  graphAtPoint: (point: XYPosition) => string | null;
  applyAuthoringCommands: ApplyAuthoringCommands;
  commitCardLayer: CommitCardLayer;
  canvasSelection: CanvasSelection;
  cellCanvasHandle: CellCanvasHandle | null;
  /** The middle of the visible canvas, in world space (the file owner's). */
  visibleCanvasPoint: CanvasFilePlacement["visibleCanvasPoint"];
};

/** The chosen GeoPackage layer: picked from the list, or typed by hand. */
function gpkgLayerName(state: GisLayerState): string | null {
  if (state.layers.phase === "ready") return state.layers.selected;
  if (state.layers.phase === "failed") {
    return state.layers.manualName.trim() || null;
  }
  return null;
}

/** Commits one "Add map layer" submit: card, steps, pipes, selection, camera. */
export function useGisLayerPlacement({
  registry,
  localAuthoringEnabledRef,
  nodesRef,
  edgesRef,
  authoredDocumentRef,
  cellScene,
  graphAtPoint,
  applyAuthoringCommands,
  commitCardLayer,
  canvasSelection,
  cellCanvasHandle,
  visibleCanvasPoint,
}: UseGisLayerPlacementInput) {
  /** Returns false when nothing was changed, so the dialog stays open. */
  const addGisLayer = React.useCallback(
    (state: GisLayerState, anchor: XYPosition | null): boolean => {
      if (!localAuthoringEnabledRef.current || !registry) return false;
      const { tab } = state;
      const file =
        tab === "geojson" || tab === "gpkg" || tab === "raster"
          ? state.files[tab]
          : null;
      const ready = file?.phase === "ready" ? file : null;
      const at = anchor ?? visibleCanvasPoint();
      // A layer for a map that is there already joins the Graph of that map.
      const graphId =
        state.mapTarget.kind === "existing"
          ? graphIdOfCard(authoredDocumentRef.current, state.mapTarget.nodeId)
          : graphAtPoint(at);
      const plan = planGisLayer({
        tab,
        title: resolvedGisLayerTitle(state),
        fileRef: ready?.ref ?? null,
        fileName: ready?.name ?? "",
        gpkgLayerName: tab === "gpkg" ? gpkgLayerName(state) : null,
        wms: state.wms,
        wfs: state.wfs,
        mapTarget: state.mapTarget,
        registry,
        nodes: nodesRef.current.map((node) => ({
          id: node.id,
          position: node.position,
          inputPlugs: node.data.inputPlugs.map((plug) => ({
            id: plug.id,
            port: plug.portName,
          })),
        })),
        edges: edgesRef.current,
        origins: authoredDocumentRef.current.origins,
        cards: obstaclesInGraph(cellScene?.graph.cards ?? [], graphId),
        graphId,
        anchor: at,
      });
      if (!plan) return false;

      const { card } = plan;
      if (card) {
        const committed = commitCardLayer((current) => {
          const cleared = withoutPresentationSelection(current);
          const added: ArtifactCardNode = {
            id: card.id,
            type: ARTIFACT_CARD_NODE_TYPE,
            graphId,
            position: card.position,
            selected: true,
            data: { layout: null, mode: null, artifactRef: card.value },
          };
          return { ...cleared, nodes: [...cleared.nodes, added] };
        });
        if (!committed) return false;
      }
      applyAuthoringCommands(plan.commands);
      canvasSelection.selectOnly({
        nodeIds: plan.nodeIds,
        cardIds: card ? [card.id] : [],
      });
      cellCanvasHandle?.viewportHandle.fitBounds(plan.bounds, 0.2, 1);
      return true;
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      canvasSelection,
      cellCanvasHandle,
      cellScene,
      commitCardLayer,
      edgesRef,
      graphAtPoint,
      localAuthoringEnabledRef,
      nodesRef,
      registry,
      visibleCanvasPoint,
    ],
  );

  return { addGisLayer };
}
