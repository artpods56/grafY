"use client";

import * as React from "react";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import { useCanvasCallback } from "../../authoring/useCanvasCallback";
import type { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import type { XYPosition } from "../../authoring/types";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type {
  ArtifactPreviewKind,
  CellExecutionAppendixOutput,
} from "../../cell-canvas/cell-contracts";
import { cellToWorldOrigin } from "../../cell-canvas/cell-model";
import { obstaclesInGraph, type PlacedCard } from "./graph-placement";
import { artifactFootprint, freeArtifactSlot } from "./placement";

/** Cells between a step and the output card placed beside it. */
export const OUTPUT_CARD_GAP_CELLS = 3;

/** What the explicit “Place on canvas” action does. */
export type OutputPlacementPlan =
  /** An output card already shows that output: hold it and bring it into view. */
  | { readonly kind: "reveal"; readonly cardId: string }
  /** None does: place one beside the step, with its corner at `origin`. */
  | { readonly kind: "place"; readonly origin: XYPosition };

export type OutputPlacementInput = {
  /** The step whose output is being placed. */
  readonly stepId: string;
  /** The output port the row stands for. */
  readonly port: string;
  readonly previewKind?: ArtifactPreviewKind | null;
  /** The output cards on the canvas and the links that feed them. */
  readonly cardLayer: Pick<ArtifactCardCanvasState, "nodes" | "edges">;
  /** Every card on the canvas, in cells: where a placed card must not land. */
  readonly cards: readonly PlacedCard[];
  /** The Graph of the step, which a placed card joins. */
  readonly graphId?: string | null;
};

/**
 * Which output card the placement action reveals, or where it places
 * a new one. Pure.
 *
 * A card fed the whole output is preferred over one that shows a projection
 * of it (a field picked out of a record). The new card goes to the right of
 * the step, its top level with the step's, moved to the nearest free cells.
 * Null when the step is not on the canvas.
 */
export function planOutputPlacement({
  stepId,
  port,
  previewKind,
  cardLayer,
  cards,
  graphId = null,
}: OutputPlacementInput): OutputPlacementPlan | null {
  const artifactCardIds = new Set(cardLayer.nodes.map((node) => node.id));
  const bound = cardLayer.edges.filter(
    (edge) =>
      edge.source === stepId &&
      edge.data?.sourcePortName === port &&
      artifactCardIds.has(edge.target),
  );
  const whole = bound.find((edge) => !edge.data?.projection) ?? bound[0];
  if (whole) return { kind: "reveal", cardId: whole.target };

  const step = cards.find((card) => card.id === stepId);
  if (!step) return null;
  const slot = freeArtifactSlot(
    {
      col: step.col + step.widthCells + OUTPUT_CARD_GAP_CELLS,
      row: step.row,
      ...artifactFootprint(previewKind),
    },
    obstaclesInGraph(cards, graphId),
    OUTPUT_CARD_GAP_CELLS,
  );
  return { kind: "place", origin: cellToWorldOrigin(slot.col, slot.row) };
}

export type OutputPlacementDeps = {
  readonly cardLayer: ArtifactCardCanvasState;
  /** The canvas's cards; null before there is a scene. */
  readonly cards: readonly PlacedCard[] | null;
  /** The Graph an item of the canvas is in. */
  readonly graphOf: (cardId: string) => string | null;
  readonly canvasSelection: Pick<
    ReturnType<typeof useCanvasSelection>,
    "selectOnly"
  >;
  readonly cellCanvasHandle: CellCanvasHandle | null;
  /** Places an output card fed by `portName` of `stepId`; returns its id once committed. */
  readonly placeOutputCard: (
    stepId: string,
    portName: string,
    origin: XYPosition,
  ) => string | null;
  /** A bound card may be in a hidden or collapsed graph. */
  readonly reveal: (id: string) => void;
  readonly visibleCards?: readonly { readonly id: string }[];
};

/** Padding around a revealed card, as a share of the canvas. */
const REVEAL_PADDING = 0.3;

/** Explicit placement is idempotent and always works on the full graph. */
export function usePlaceOutputPort({
  cardLayer,
  cards,
  graphOf,
  canvasSelection,
  cellCanvasHandle,
  placeOutputCard,
  reveal,
  visibleCards = cards ?? undefined,
}: OutputPlacementDeps): (
  stepId: string,
  output: CellExecutionAppendixOutput,
) => void {
  // A placed card reaches the canvas a render later; centre it once it has.
  const pendingRevealRef = React.useRef<string | null>(null);

  const centre = React.useCallback(
    (cardId: string) => {
      if (!cellCanvasHandle) return;
      const zoom = cellCanvasHandle.viewportHandle.getViewport().zoom;
      cellCanvasHandle.fitCards([cardId], REVEAL_PADDING, zoom, "glide");
    },
    [cellCanvasHandle],
  );

  React.useEffect(() => {
    const pending = pendingRevealRef.current;
    if (!pending || !visibleCards?.some((card) => card.id === pending)) return;
    pendingRevealRef.current = null;
    centre(pending);
  }, [visibleCards, centre]);

  return useCanvasCallback(
    (stepId: string, output: CellExecutionAppendixOutput) => {
      if (!cards) return;
      const plan = planOutputPlacement({
        stepId,
        port: output.port,
        previewKind: output.preview?.kind,
        cardLayer,
        cards,
        graphId: graphOf(stepId),
      });
      if (!plan) return;
      const id =
        plan.kind === "reveal"
          ? plan.cardId
          : placeOutputCard(stepId, output.port, plan.origin);
      if (!id) return;
      reveal(id);
      if (plan.kind === "reveal") canvasSelection.selectOnly({ cardIds: [id] });
      pendingRevealRef.current = null;
      if (visibleCards?.some((card) => card.id === id)) centre(id);
      else pendingRevealRef.current = id;
    },
  );
}
