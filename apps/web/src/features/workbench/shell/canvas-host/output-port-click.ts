"use client";

import * as React from "react";

import { DEFAULT_ARTIFACT_CARD_WIDTH } from "../../artifacts/artifact-card";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import type { XYPosition } from "../../authoring/types";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { CellExecutionAppendixOutput } from "../../cell-canvas/cell-contracts";
import {
  CELL_SIZE,
  cellToWorldOrigin,
  type CellRect,
} from "../../cell-canvas/cell-model";
import { nearestFreeRect } from "../../cell-canvas/discovery-slot";

/** Cells between a step and the output card placed beside it. */
export const OUTPUT_CARD_GAP_CELLS = 3;

/**
 * The room an output card is given when it is placed: a text card's default
 * box. A table or a picture card grows past it once it has read its output;
 * the free-space search only needs a footprint to start from.
 */
export const OUTPUT_CARD_FOOTPRINT_CELLS = {
  widthCells: DEFAULT_ARTIFACT_CARD_WIDTH / CELL_SIZE,
  heightCells: 6,
} as const;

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
  /** The output cards on the canvas and the links that feed them. */
  readonly viewers: Pick<ArtifactViewerCanvasState, "nodes" | "edges">;
  /** Every card on the canvas, in cells: where a placed card must not land. */
  readonly cards: readonly (CellRect & { readonly id: string })[];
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
  viewers,
  cards,
}: OutputPlacementInput): OutputPlacementPlan | null {
  const viewerIds = new Set(viewers.nodes.map((node) => node.id));
  const bound = viewers.edges.filter(
    (edge) =>
      edge.source === stepId &&
      edge.data?.sourcePortName === port &&
      viewerIds.has(edge.target),
  );
  const whole = bound.find((edge) => !edge.data?.projection) ?? bound[0];
  if (whole) return { kind: "reveal", cardId: whole.target };

  const step = cards.find((card) => card.id === stepId);
  if (!step) return null;
  const slot = nearestFreeRect(
    {
      col: step.col + step.widthCells + OUTPUT_CARD_GAP_CELLS,
      row: step.row,
      ...OUTPUT_CARD_FOOTPRINT_CELLS,
    },
    cards,
  );
  return { kind: "place", origin: cellToWorldOrigin(slot.col, slot.row) };
}

export type OutputPlacementDeps = {
  readonly artifactViewers: ArtifactViewerCanvasState;
  /** The canvas's cards; null before there is a scene. */
  readonly cards: readonly (CellRect & { readonly id: string })[] | null;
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
  artifactViewers,
  cards,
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

  return React.useCallback(
    (stepId: string, output: CellExecutionAppendixOutput) => {
      if (!cards) return;
      const plan = planOutputPlacement({
        stepId,
        port: output.port,
        viewers: artifactViewers,
        cards,
      });
      if (!plan) return;
      const id =
        plan.kind === "reveal"
          ? plan.cardId
          : placeOutputCard(stepId, output.port, plan.origin);
      if (!id) return;
      reveal(id);
      if (plan.kind === "reveal")
        canvasSelection.selectOnly({ viewerIds: [id] });
      pendingRevealRef.current = null;
      if (visibleCards?.some((card) => card.id === id)) centre(id);
      else pendingRevealRef.current = id;
    },
    [
      artifactViewers,
      canvasSelection,
      cards,
      centre,
      placeOutputCard,
      reveal,
      visibleCards,
    ],
  );
}
