"use client";

import * as React from "react";

import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import {
  fitObstacles,
  revealShift,
  visibleBand,
} from "../canvas-host/fit-obstacles";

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
      const section = sectionRef.current;
      const card = section?.querySelector(
        `[data-card-id="${CSS.escape(cardId)}"]`,
      );
      if (!section || !card) return;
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
      const shift = revealShift(card.getBoundingClientRect(), band);
      if (shift === 0) return;
      const centre = handle.viewCenter();
      handle.viewAt(centre.x, centre.y + shift / centre.zoom, centre.zoom);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [cardId, handle, sectionRef]);
}
