"use client";

import * as React from "react";

/** A graph this small restyles within a frame, so its fade follows the zoom. */
export const LIVE_FADE_CARD_LIMIT = 8;
/** How long the zoom has to hold still before a larger graph's fade catches up. */
export const FADE_SETTLE_MS = 140;

/**
 * The zoom the canvas's type and hairlines are faded for.
 *
 * The fade is a set of inherited custom properties on the card plane, so every
 * change restyles every element of every card: tens of milliseconds on a large
 * graph. There the fade waits until the zoom rests. Interiors turning passive
 * update every card anyway, so it also catches up then, which brings titles
 * back partway through a long zoom in.
 */
export function useFadeZoom({
  zoom,
  passive,
  cardCount,
}: {
  zoom: number;
  passive: boolean;
  cardCount: number;
}): number {
  const [settled, setSettled] = React.useState({ zoom, passive });
  if (settled.passive !== passive) setSettled({ zoom, passive });

  React.useEffect(() => {
    if (settled.zoom === zoom) return;
    const timer = setTimeout(
      () => setSettled({ zoom, passive }),
      FADE_SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [settled, zoom, passive]);

  return cardCount <= LIVE_FADE_CARD_LIMIT ? zoom : settled.zoom;
}
