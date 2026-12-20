"use client";

import * as React from "react";

import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import { CELL_CARD_ID_ATTR } from "../canvas-host/canvas-dom-contract";
import {
  fitObstacles,
  GRAPH_FOCUS,
  graphNeedsRefit,
  revealShift,
  visibleBand,
} from "../canvas-host/fit-obstacles";

function cardBox(section: HTMLElement, id: string) {
  return section
    .querySelector(`[${CELL_CARD_ID_ATTR}="${CSS.escape(id)}"]`)
    ?.getBoundingClientRect();
}

/**
 * Turning a phone can put the entire selected zone behind the sheet. Fit it
 * again only when it was in frame before the resize and is now obscured.
 * Panning away, opening the keyboard or switching to Stage keeps the camera.
 */
export function useKeepGraphVisible(
  sectionRef: React.RefObject<HTMLElement | null>,
  handle: CellCanvasHandle | null,
  graphId: string | null,
): void {
  const refit = React.useEffectEvent(
    (section: HTMLElement, previous: DOMRect, next: DOMRect) => {
      if (!handle || !graphId || handle.viewportHandle.isMoving()) return;
      const graph = cardBox(section, graphId);
      if (!graph?.width || !graph.height) return;
      if (!graphNeedsRefit(graph, previous, next, fitObstacles())) return;
      handle.fitCards([graphId], GRAPH_FOCUS.padding, GRAPH_FOCUS.maxZoom);
    },
  );
  React.useEffect(() => {
    const section = sectionRef.current;
    if (!section || !graphId || typeof ResizeObserver === "undefined") return;
    let box = section.getBoundingClientRect();
    const observer = new ResizeObserver(() => {
      const previous = box;
      box = section.getBoundingClientRect();
      if (box.width !== previous.width) refit(section, previous, box);
    });
    observer.observe(section);
    return () => observer.disconnect();
  }, [graphId, sectionRef]);
}

/**
 * On a phone, picking a card brings it into the band above the selection
 * action bar and any open sheet (§4 F11, tour P1): once the bar has drawn,
 * the view moves by exactly as much as the card is hidden, at the same zoom.
 */
export function useRevealHeldCard(
  sectionRef: React.RefObject<HTMLElement | null>,
  handle: CellCanvasHandle | null,
  cardId: string | null,
): void {
  React.useEffect(() => {
    if (!cardId || !handle) return;
    const frame = window.requestAnimationFrame(() => {
      // Focusing a graph or a search hit already fits the destination above
      // the sheet. Shifting from a stale DOM rectangle cancels that glide.
      if (handle.viewportHandle.isMoving()) return;
      const section = sectionRef.current;
      if (!section) return;
      const card = cardBox(section, cardId);
      if (!card) return;
      const box = section.getBoundingClientRect();
      const band = visibleBand(
        {
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
        },
        fitObstacles(),
      );
      const shift = revealShift(card, band);
      if (shift === 0) return;
      const centre = handle.viewCenter();
      handle.viewAt(centre.x, centre.y + shift / centre.zoom, centre.zoom);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [cardId, handle, sectionRef]);
}
