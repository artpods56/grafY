"use client";

import * as React from "react";

import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import { SIDE_PANEL_MOTION_MS } from "../panels/panel-state";
import { keepsCanvasCentre } from "./frame-layout";

/**
 * Keeps the world point at the canvas centre in place while the canvas's
 * width changes under a docked panel (§10.7): the centre is read when the
 * panel state changes, and restored on every resize of the canvas region
 * until the motion settles. While Review is open the canvas is hidden and
 * nothing moves it (§8.2), so its viewport is the one Review was opened on.
 */
export function useKeepCanvasCentre(
  sectionRef: React.RefObject<HTMLElement | null>,
  handle: Pick<CellCanvasHandle, "viewCenter" | "viewAt"> | null,
  dockedOpen: boolean,
  width: number,
  reviewOpen = false,
): void {
  const previous = React.useRef({ dockedOpen, width });
  React.useLayoutEffect(() => {
    const was = previous.current;
    previous.current = { dockedOpen, width };
    if (!keepsCanvasCentre({ reviewOpen })) return;
    if (was.dockedOpen === dockedOpen && was.width === width) return;
    if (!dockedOpen && !was.dockedOpen) return;
    const section = sectionRef.current;
    if (!handle || !section || typeof ResizeObserver === "undefined") return;
    const centre = handle.viewCenter();
    const restore = () => handle.viewAt(centre.x, centre.y, centre.zoom);
    const observer = new ResizeObserver(restore);
    observer.observe(section);
    const stop = window.setTimeout(
      () => observer.disconnect(),
      SIDE_PANEL_MOTION_MS + 200,
    );
    return () => {
      window.clearTimeout(stop);
      observer.disconnect();
    };
  }, [dockedOpen, handle, reviewOpen, sectionRef, width]);
}
