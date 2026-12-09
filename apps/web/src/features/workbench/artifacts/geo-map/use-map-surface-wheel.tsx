"use client";

import * as React from "react";

import {
  wheelCanScroll,
  wheelScrollBox,
} from "@/features/workbench/wheel-scroll";

const retargetedWheels = new WeakSet<WheelEvent>();

function wheelInit(event: WheelEvent): WheelEventInit {
  const deltaMode = event.deltaMode;
  return {
    bubbles: true,
    cancelable: true,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaZ: event.deltaZ,
    deltaMode: deltaMode === 1 || deltaMode === 2 ? deltaMode : 0,
    clientX: event.clientX,
    clientY: event.clientY,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
  };
}

/**
 * A wheel over the map zooms the map. A wheel over a list inside it scrolls
 * that list until the end. Either way the page stays put.
 *
 * MapLibre only hears wheels aimed at its canvas, so a wheel on the zoom
 * controls is retargeted there, around the same pointer.
 */
export function useMapSurfaceWheel(
  ref: React.RefObject<HTMLElement | null>,
  getCanvas: () => HTMLElement | null,
) {
  const getCanvasRef = React.useRef(getCanvas);
  React.useEffect(() => {
    getCanvasRef.current = getCanvas;
  }, [getCanvas]);

  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (retargetedWheels.has(event)) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(".maplibregl-canvas-container")
      ) {
        return;
      }
      const box = wheelScrollBox(target, element);
      const modified = event.ctrlKey || event.metaKey;
      if (box && !modified && wheelCanScroll(box, event.deltaX, event.deltaY)) {
        return;
      }
      event.preventDefault();
      if (box) return;
      const canvas = getCanvasRef.current();
      if (!canvas) return;
      const retargeted = new WheelEvent("wheel", wheelInit(event));
      retargetedWheels.add(retargeted);
      canvas.dispatchEvent(retargeted);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [ref]);
}

/**
 * The map shell. Holds the wheel while the map is still loading, and zooms
 * once MapLibre has a canvas.
 */
export function MapWheelRoot({
  getCanvas,
  children,
  ...rest
}: React.ComponentProps<"div"> & {
  getCanvas?: () => HTMLElement | null;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const readCanvas = React.useCallback(
    () => getCanvas?.() ?? null,
    [getCanvas],
  );
  useMapSurfaceWheel(ref, readCanvas);
  return (
    <div ref={ref} {...rest}>
      {children}
    </div>
  );
}
