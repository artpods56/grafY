"use client";

import * as React from "react";

import { wheelCanScroll, wheelScrollBox } from "@/lib/wheel-scroll";

import { fitAroundObstacles, type ScreenBox } from "./cell-fit-clearance";
import type { StageViewport } from "./cell-glass-stage";
import type { WorldPoint } from "./cell-model";
import { shouldAnimateMotion } from "./cell-transitions";

/**
 * Pan and zoom for the cell canvas, applied by the caller as a CSS transform
 * (`translate(x, y) scale(zoom)`) on the world plane inside `containerRef`.
 *
 * The latest viewport also lives in a ref, so pointer and wheel handlers and
 * {@link UseCellViewportResult.screenToWorld} never read a stale render. A
 * mouse wheel notch sets that ref at once and eases only the rendered
 * viewport toward it, so everything that reads the ref sees the settled view.
 */

export interface WorldBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UseCellViewportOptions {
  /** Default 0.15. */
  minZoom?: number;
  /** Default 2. */
  maxZoom?: number;
  /** Default `{ x: 0, y: 0, zoom: 1 }`. */
  initialViewport?: StageViewport;
  /**
   * Extra left inset (in screen pixels) preserved on wide canvases (> 800px),
   * e.g. for a docked floating inspector panel on the left. Default `0`.
   */
  fitLeftClearance?: number;
  /**
   * The floating chrome over the canvas, in client coordinates, read at each
   * fit. When it returns boxes, a fit keeps the graph clear of all of them
   * instead of honouring `fitLeftClearance`; `null` keeps the plain fit.
   */
  getFitObstacles?: () => readonly ScreenBox[] | null;
}

export interface UseCellViewportResult {
  viewport: StageViewport;
  panning: boolean;
  setViewport: React.Dispatch<React.SetStateAction<StageViewport>>;
  panBy: (dx: number, dy: number) => void;
  /**
   * Sets the viewport on the next animation frame, coalescing calls within
   * one frame, for a pinch that reports every pointer move.
   */
  scheduleViewport: (next: StageViewport) => void;
  /** The latest viewport, including a pan or pinch not yet rendered. */
  getViewport: () => StageViewport;
  flushPan: (commit?: boolean) => void;
  zoomAtCenter: (nextZoom: number) => void;
  zoomBy: (factor: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  fitRect: (
    bounds: WorldBounds,
    paddingRatio?: number,
    maxZoom?: number,
    minZoom?: number,
  ) => void;
  viewAt: (
    worldX: number,
    worldY: number,
    zoom: number,
    screenX?: number,
    screenY?: number,
  ) => StageViewport;
  /** The world point at the middle of the canvas, and the zoom: what `viewAt` restores. */
  viewCenter: () => StageViewport;
  screenToWorld: (clientX: number, clientY: number) => WorldPoint;
  worldToScreen: (world: WorldPoint) => WorldPoint;
  onBackgroundPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
}

export const MIN_CELL_ZOOM = 0.15;
export const MAX_CELL_ZOOM = 2;
const ZOOM_STEP_FACTOR = 1.25;
const DEFAULT_VIEWPORT: StageViewport = { x: 0, y: 0, zoom: 1 };
/** Container size assumed before it is mounted or laid out. */
const FALLBACK_WIDTH = 1400;
const FALLBACK_HEIGHT = 860;
const RIGHT_MARGIN = 32;
const WIDE_CANVAS = 800;
/** Zoom change per wheel pixel, for a plain scroll as for a pinch. */
const WHEEL_ZOOM_RATE = 0.01;
/** Caps one wheel notch so a mouse zooms in steps, not jumps. */
const WHEEL_ZOOM_MAX_DELTA = 60;
const LINE_HEIGHT_PX = 16;
/**
 * Time constant of a wheel notch's ease, in ms: it covers 95% of the way in
 * about 240ms, as a card settles into its cell.
 */
const WHEEL_EASE_MS = 80;
/** Frame length assumed for an ease's first frame, which has no previous one. */
const FIRST_EASE_FRAME_MS = 1000 / 60;

/**
 * The zoom that fits `bounds` into `width` x `height` with `paddingRatio`
 * breathing room, capped at `fitMaxZoom` and floored at `fitFloor`. The floor
 * keeps a fit readable: a graph whose whole-graph fit lands far below where a
 * card's rows are still visible opens at the floor instead of at the canvas
 * minimum. Pure, so the floor stays testable without a canvas.
 */
export function fitZoom(
  width: number,
  height: number,
  bounds: WorldBounds,
  paddingRatio: number,
  fitMaxZoom: number,
  fitFloor: number,
): number {
  const usable = 1 - Math.min(Math.max(paddingRatio, 0), 0.9);
  return Math.max(
    Math.min(
      (width * usable) / Math.max(bounds.width, 1),
      (height * usable) / Math.max(bounds.height, 1),
      fitMaxZoom,
    ),
    Math.min(fitFloor, fitMaxZoom),
  );
}

interface ContainerBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function containerBox(element: HTMLElement | null): ContainerBox | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

/** Vertical wheel delta in pixels, whatever unit the device reported. */
function wheelPixels(event: WheelEvent, pageHeight: number): number {
  const scale =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? LINE_HEIGHT_PX
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? pageHeight
        : 1;
  return event.deltaY * scale;
}

/** The viewport that keeps the screen point `(sx, sy)` over the same world point. */
function zoomAround(
  view: StageViewport,
  zoom: number,
  sx: number,
  sy: number,
): StageViewport {
  const worldX = (sx - view.x) / view.zoom;
  const worldY = (sy - view.y) / view.zoom;
  return { x: sx - worldX * zoom, y: sy - worldY * zoom, zoom };
}

/**
 * One frame of an eased zoom: `display` closes `fraction` of its zoom gap to
 * `target`, in log zoom, and its translation closes the same share of the
 * zoom gap, which keeps still the screen point both views put on the same
 * world point. A notch eased around the pointer stays around the pointer.
 */
export function easeViewportToward(
  display: StageViewport,
  target: StageViewport,
  fraction: number,
): StageViewport {
  const zoom = display.zoom * Math.pow(target.zoom / display.zoom, fraction);
  const zoomGap = target.zoom - display.zoom;
  // Views of one zoom share no still point: their translation eases straight.
  const share =
    Math.abs(zoomGap) > 1e-9 ? (zoom - display.zoom) / zoomGap : fraction;
  return {
    x: display.x + (target.x - display.x) * share,
    y: display.y + (target.y - display.y) * share,
    zoom,
  };
}

/** Whether an ease is close enough to its target to land there. */
function easeLanded(display: StageViewport, target: StageViewport): boolean {
  return (
    Math.abs(Math.log(target.zoom / display.zoom)) < 5e-4 &&
    Math.abs(target.x - display.x) < 0.5 &&
    Math.abs(target.y - display.y) < 0.5
  );
}

interface ViewportEase {
  /** The viewport on screen, on its way to `viewportRef`. */
  display: StageViewport;
  /** The previous frame's timestamp; `null` before the first frame. */
  at: number | null;
}

export function useCellViewport(
  containerRef: React.RefObject<HTMLElement | null>,
  options: UseCellViewportOptions = {},
): UseCellViewportResult {
  const {
    minZoom = MIN_CELL_ZOOM,
    maxZoom = MAX_CELL_ZOOM,
    initialViewport,
    fitLeftClearance = 0,
    getFitObstacles,
  } = options;
  const getFitObstaclesRef = React.useRef(getFitObstacles);
  React.useEffect(() => {
    getFitObstaclesRef.current = getFitObstacles;
  });
  const [viewport, setViewportState] = React.useState<StageViewport>(
    () => initialViewport ?? DEFAULT_VIEWPORT,
  );
  const [panning, setPanning] = React.useState(false);
  const viewportRef = React.useRef(viewport);
  const stopPanRef = React.useRef<((commit?: boolean) => void) | null>(null);
  const panFrameRef = React.useRef<number | null>(null);
  const easeRef = React.useRef<ViewportEase | null>(null);
  const easeFrameRef = React.useRef<number | null>(null);

  const clampZoom = React.useCallback(
    (zoom: number) => {
      if (!Number.isFinite(zoom)) return viewportRef.current.zoom;
      return Math.min(Math.max(zoom, minZoom), maxZoom);
    },
    [minZoom, maxZoom],
  );

  /** Ends a wheel ease where it is; the caller renders what comes next. */
  const stopEase = React.useCallback(() => {
    easeRef.current = null;
    if (easeFrameRef.current !== null) {
      window.cancelAnimationFrame(easeFrameRef.current);
      easeFrameRef.current = null;
    }
  }, []);

  const apply = React.useCallback(
    (next: StageViewport) => {
      stopEase();
      if (panFrameRef.current !== null) {
        window.cancelAnimationFrame(panFrameRef.current);
        panFrameRef.current = null;
      }
      viewportRef.current = next;
      setViewportState(next);
    },
    [stopEase],
  );

  const schedule = React.useCallback(
    (next: StageViewport) => {
      stopEase();
      viewportRef.current = next;
      if (panFrameRef.current !== null) return;
      panFrameRef.current = window.requestAnimationFrame(() => {
        panFrameRef.current = null;
        setViewportState(viewportRef.current);
      });
    },
    [stopEase],
  );

  /**
   * Sets the viewport to `next` at once and eases the rendered one toward
   * it. A notch during an ease retargets it from the frame on screen.
   */
  const easeTo = React.useCallback((next: StageViewport) => {
    if (!easeRef.current) {
      // The ease renders from here on, starting at the latest viewport.
      if (panFrameRef.current !== null) {
        window.cancelAnimationFrame(panFrameRef.current);
        panFrameRef.current = null;
      }
      easeRef.current = { display: viewportRef.current, at: null };
    }
    viewportRef.current = next;
    if (easeFrameRef.current !== null) return;
    const step = (now: number) => {
      easeFrameRef.current = null;
      const ease = easeRef.current;
      if (!ease) return;
      const elapsed = ease.at === null ? FIRST_EASE_FRAME_MS : now - ease.at;
      ease.at = now;
      const target = viewportRef.current;
      const display = easeViewportToward(
        ease.display,
        target,
        1 - Math.exp(-Math.max(elapsed, 0) / WHEEL_EASE_MS),
      );
      if (easeLanded(display, target)) {
        easeRef.current = null;
        setViewportState(target);
        return;
      }
      ease.display = display;
      setViewportState(display);
      easeFrameRef.current = window.requestAnimationFrame(step);
    };
    easeFrameRef.current = window.requestAnimationFrame(step);
  }, []);

  const panBy = React.useCallback(
    (dx: number, dy: number) => {
      if (dx === 0 && dy === 0) return;
      const current = viewportRef.current;
      schedule({ ...current, x: current.x + dx, y: current.y + dy });
    },
    [schedule],
  );

  const scheduleViewport = React.useCallback(
    (next: StageViewport) => schedule({ ...next, zoom: clampZoom(next.zoom) }),
    [schedule, clampZoom],
  );

  const getViewport = React.useCallback(() => viewportRef.current, []);

  const flushPan = React.useCallback((commit = true) => {
    if (panFrameRef.current === null) return;
    window.cancelAnimationFrame(panFrameRef.current);
    panFrameRef.current = null;
    if (commit) {
      setViewportState(viewportRef.current);
    }
  }, []);

  const setViewport = React.useCallback<
    React.Dispatch<React.SetStateAction<StageViewport>>
  >(
    (action) => {
      const next =
        typeof action === "function" ? action(viewportRef.current) : action;
      apply({ ...next, zoom: clampZoom(next.zoom) });
    },
    [apply, clampZoom],
  );

  React.useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Text
            ? event.target.parentElement
            : null;
      // A map or scan under the pointer zooms itself. The canvas stays still,
      // and the page does not scroll. A list inside that card keeps the wheel
      // until it hits the end.
      const embedded = target?.closest("[data-cell-interactive-viewport]");
      if (target && embedded) {
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          return;
        }
        const box = wheelScrollBox(target, embedded);
        if (box && wheelCanScroll(box, event.deltaX, event.deltaY)) return;
        event.preventDefault();
        return;
      }
      if (
        target &&
        !(event.ctrlKey || event.metaKey) &&
        target.closest(".nowheel, [data-cell-nowheel]")
      ) {
        const owner = target.closest(".nowheel, [data-cell-nowheel]");
        const box = owner ? wheelScrollBox(target, owner) : null;
        if (box && !wheelCanScroll(box, event.deltaX, event.deltaY)) {
          event.preventDefault();
        }
        return;
      }
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const deltaY = wheelPixels(event, rect.height || FALLBACK_HEIGHT);
      const current = viewportRef.current;
      // The wheel zooms around the pointer, with or without Ctrl/Cmd: a
      // trackpad pinch reports itself as Ctrl-wheel, and a plain mouse
      // scroll zooms too. Panning stays on the drags: right, middle,
      // Space+drag, and the Hand tool.
      const step = Math.min(
        Math.max(deltaY, -WHEEL_ZOOM_MAX_DELTA),
        WHEEL_ZOOM_MAX_DELTA,
      );
      const zoom = clampZoom(current.zoom * Math.exp(-step * WHEEL_ZOOM_RATE));
      if (zoom === current.zoom) return;
      const next = zoomAround(
        current,
        zoom,
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
      // A pinch follows the fingers 1:1; a mouse notch eases.
      if (event.ctrlKey || event.metaKey || !shouldAnimateMotion()) {
        apply(next);
      } else {
        easeTo(next);
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [containerRef, apply, easeTo, clampZoom]);

  React.useEffect(
    () => () => {
      stopPanRef.current?.(false);
      flushPan(false);
      stopEase();
    },
    [flushPan, stopEase],
  );

  const onBackgroundPointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 && event.button !== 1) return;
      // The middle button would otherwise start the browser's autoscroll.
      if (event.button === 1) event.preventDefault();
      stopPanRef.current?.();

      const pointerId = event.pointerId;
      let lastX = event.clientX;
      let lastY = event.clientY;
      let frame: number | null = null;
      function onMove(move: PointerEvent) {
        if (move.pointerId !== pointerId) return;
        const dx = move.clientX - lastX;
        const dy = move.clientY - lastY;
        lastX = move.clientX;
        lastY = move.clientY;
        if (dx === 0 && dy === 0) return;
        const current = viewportRef.current;
        viewportRef.current = {
          ...current,
          x: current.x + dx,
          y: current.y + dy,
        };
        // A drag during a wheel ease moves the eased frame too: the drag
        // stays 1:1 and the zoom keeps easing, rendered by the ease.
        const ease = easeRef.current;
        if (ease) {
          ease.display = {
            ...ease.display,
            x: ease.display.x + dx,
            y: ease.display.y + dy,
          };
          return;
        }
        if (frame !== null) return;
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (!easeRef.current) setViewportState(viewportRef.current);
        });
      }
      function onEnd(end: PointerEvent) {
        if (end.pointerId === pointerId) stop();
      }
      function stop(commit = true) {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        if (stopPanRef.current === stop) stopPanRef.current = null;
        if (frame !== null) {
          window.cancelAnimationFrame(frame);
          frame = null;
          if (commit && !easeRef.current) {
            setViewportState(viewportRef.current);
          }
        }
        if (commit) setPanning(false);
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      stopPanRef.current = stop;
      setPanning(true);
    },
    [],
  );

  const viewAt = React.useCallback(
    (
      worldX: number,
      worldY: number,
      zoom: number,
      screenX?: number,
      screenY?: number,
    ): StageViewport => {
      const box = containerBox(containerRef.current);
      const sx = screenX ?? (box ? box.width / 2 : 700);
      const sy = screenY ?? (box ? box.height / 2 : 430);
      const z = clampZoom(zoom);
      const next = { x: sx - worldX * z, y: sy - worldY * z, zoom: z };
      apply(next);
      return next;
    },
    [containerRef, apply, clampZoom],
  );

  const viewCenter = React.useCallback((): StageViewport => {
    const box = containerBox(containerRef.current);
    const sx = box ? box.width / 2 : 700;
    const sy = box ? box.height / 2 : 430;
    const { x, y, zoom } = viewportRef.current;
    return { x: (sx - x) / zoom, y: (sy - y) / zoom, zoom };
  }, [containerRef]);

  const zoomAtCenter = React.useCallback(
    (nextZoom: number) => {
      const box = containerBox(containerRef.current);
      const width = box?.width ?? FALLBACK_WIDTH;
      const height = box?.height ?? FALLBACK_HEIGHT;
      apply(
        zoomAround(
          viewportRef.current,
          clampZoom(nextZoom),
          width / 2,
          height / 2,
        ),
      );
    },
    [containerRef, apply, clampZoom],
  );

  const zoomBy = React.useCallback(
    (factor: number) => zoomAtCenter(viewportRef.current.zoom * factor),
    [zoomAtCenter],
  );

  const zoomIn = React.useCallback(() => zoomBy(ZOOM_STEP_FACTOR), [zoomBy]);

  const zoomOut = React.useCallback(
    () => zoomBy(1 / ZOOM_STEP_FACTOR),
    [zoomBy],
  );

  const resetZoom = React.useCallback(() => zoomAtCenter(1), [zoomAtCenter]);

  const fitRect = React.useCallback(
    (
      bounds: WorldBounds,
      paddingRatio = 0.14,
      fitMaxZoom = 0.92,
      fitMinZoom?: number,
    ) => {
      // A fit the caller did not give a floor to still never reads below the
      // canvas minimum, which `viewAt` clamps to anyway.
      const fitFloor = fitMinZoom ?? minZoom;
      const box = containerBox(containerRef.current);
      const width = box?.width ?? FALLBACK_WIDTH;
      const height = box?.height ?? FALLBACK_HEIGHT;
      const obstacles = box ? getFitObstaclesRef.current?.() : null;
      if (box && obstacles) {
        const frame = fitAroundObstacles(
          box,
          obstacles.map((o) => ({
            left: o.left - box.left,
            top: o.top - box.top,
            right: o.right - box.left,
            bottom: o.bottom - box.top,
          })),
          bounds,
          paddingRatio,
          fitMaxZoom,
        );
        if (frame) {
          viewAt(
            bounds.x + bounds.width / 2,
            bounds.y + bounds.height / 2,
            Math.max(frame.zoom, Math.min(fitFloor, fitMaxZoom)),
            frame.screenX,
            frame.screenY,
          );
          return;
        }
      }
      // On a wide canvas, honor any left clearance (such as a floating panel).
      const wide = width > WIDE_CANVAS;
      const left = wide ? fitLeftClearance : 0;
      const right = wide ? width - RIGHT_MARGIN : width;
      const zoom = fitZoom(
        right - left,
        height,
        bounds,
        paddingRatio,
        fitMaxZoom,
        fitFloor,
      );
      viewAt(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
        zoom,
        (left + right) / 2,
        height / 2,
      );
    },
    [containerRef, fitLeftClearance, minZoom, viewAt],
  );

  const screenToWorld = React.useCallback(
    (clientX: number, clientY: number): WorldPoint => {
      const rect = containerRef.current?.getBoundingClientRect();
      const { x, y, zoom } = viewportRef.current;
      return {
        x: (clientX - (rect?.left ?? 0) - x) / zoom,
        y: (clientY - (rect?.top ?? 0) - y) / zoom,
      };
    },
    [containerRef],
  );

  const worldToScreen = React.useCallback(
    (world: WorldPoint): WorldPoint => {
      const box = containerBox(containerRef.current);
      const left = box?.left ?? 0;
      const top = box?.top ?? 0;
      const view = viewportRef.current;
      return {
        x: left + view.x + world.x * view.zoom,
        y: top + view.y + world.y * view.zoom,
      };
    },
    [containerRef],
  );

  return {
    viewport,
    panning,
    setViewport,
    panBy,
    scheduleViewport,
    getViewport,
    flushPan,
    zoomAtCenter,
    zoomBy,
    zoomIn,
    zoomOut,
    resetZoom,
    fitRect,
    viewAt,
    viewCenter,
    screenToWorld,
    worldToScreen,
    onBackgroundPointerDown,
  };
}
