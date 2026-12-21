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
 * wheel notch, a zoom button or a focus move sets that ref at once and eases
 * only the rendered viewport toward it, so everything that reads the ref
 * sees the settled view.
 */

/** CSS pixels per second. Scroll faster towards an edge, including outside it. */
export function marqueePanVelocity(
  point: WorldPoint,
  box: Pick<DOMRect, "left" | "top" | "width" | "height">,
): WorldPoint {
  function axis(position: number, size: number) {
    if (size <= 0) return 0;
    const band = Math.min(48, size * 0.1);
    const depth = 1 - Math.min(position, size - position) / band;
    if (depth <= 0) return 0;
    return (position < size / 2 ? 1 : -1) * 600 * Math.min(1, depth) ** 2;
  }
  return {
    x: axis(point.x - box.left, box.width),
    y: axis(point.y - box.top, box.height),
  };
}

export interface WorldBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * How the rendered viewport reaches a new one: `jump` at once; `step` eases
 * like a wheel notch, fast first and retargeted by the next step; `glide`
 * travels a fixed time to a focus, starting gently and landing at rest.
 * Reduced motion makes every move a jump.
 */
export type ViewportMotion = "jump" | "step" | "glide";

/** How a glide runs; the Canvas lab offers each to try. */
export type GlidePreset = "now" | "inout" | "out" | "chase" | "spring" | "fly";

/** How the camera moves; the Canvas lab tunes it. */
export interface CameraMotion {
  glide: GlidePreset;
  /** Length of a glide, in ms; a fly scales it with distance. */
  glideMs: number;
  /** Time constant of a `step` ease, in ms. */
  stepEaseMs: number;
  /**
   * How far off centre a focus must lie, in canvas widths or heights, before
   * a glide flies there: it zooms out on the way and back in, so a far card
   * arrives in context.
   */
  flyBeyond: number;
}

export const DEFAULT_CAMERA_MOTION: CameraMotion = {
  glide: "out",
  glideMs: 500,
  stepEaseMs: 100,
  flyBeyond: 1,
};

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
  /** Default `DEFAULT_CAMERA_MOTION`. */
  motion?: Partial<CameraMotion>;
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
  /** The viewport currently on screen while an ease or glide is in flight. */
  getDisplayedViewport: () => StageViewport;
  /** Freezes any running ease at the frame currently on screen. */
  takeOver: () => StageViewport;
  flushPan: (commit?: boolean) => void;
  zoomAtCenter: (nextZoom: number, motion?: ViewportMotion) => void;
  zoomBy: (factor: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  fitRect: (
    bounds: WorldBounds,
    paddingRatio?: number,
    maxZoom?: number,
    minZoom?: number,
    motion?: ViewportMotion,
  ) => void;
  viewAt: (
    worldX: number,
    worldY: number,
    zoom: number,
    screenX?: number,
    screenY?: number,
    motion?: ViewportMotion,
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
 * The view `fraction` of the way from `from` to `to`: the zoom moves in log
 * zoom, and the translation closes the same share of the zoom gap, which
 * keeps still the screen point both views put on the same world point. A
 * notch eased around the pointer stays around the pointer.
 */
export function viewportBetween(
  from: StageViewport,
  to: StageViewport,
  fraction: number,
): StageViewport {
  const zoom = from.zoom * Math.pow(to.zoom / from.zoom, fraction);
  const zoomGap = to.zoom - from.zoom;
  // Views of one zoom share no still point: their translation eases straight.
  const share =
    Math.abs(zoomGap) > 1e-9 ? (zoom - from.zoom) / zoomGap : fraction;
  return {
    x: from.x + (to.x - from.x) * share,
    y: from.y + (to.y - from.y) * share,
    zoom,
  };
}

/**
 * How far along a glide is at `progress` of its time: it leaves at 0.4 times
 * its mean speed, so a click moves the canvas at once, peaks at 1.4 times
 * it, and lands at rest.
 */
export function glideCurve(progress: number): number {
  return progress * (0.4 + progress * (2.2 - 1.6 * progress));
}

const inOutCubic = (u: number) =>
  u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const outCubic = (u: number) => 1 - Math.pow(1 - u, 3);
/** Share of the way at which a chase or a spring, which never arrive, lands. */
const SETTLED = 0.998;

/** The fixed-time curve a preset runs, and a fly runs on its path. */
function glideTiming(glide: GlidePreset): (u: number) => number {
  if (glide === "now") return glideCurve;
  if (glide === "out") return outCubic;
  return inOutCubic;
}

/** How far the centre of `to` lies from the centre of `from`, in canvas sizes. */
function screensAway(
  from: StageViewport,
  to: StageViewport,
  width: number,
  height: number,
): number {
  const worldX = (width / 2 - to.x) / to.zoom;
  const worldY = (height / 2 - to.y) / to.zoom;
  const screenX = worldX * from.zoom + from.x;
  const screenY = worldY * from.zoom + from.y;
  return Math.max(
    Math.abs(screenX - width / 2) / width,
    Math.abs(screenY - height / 2) / height,
  );
}

interface FlyPath {
  S: number;
  view: (t: number) => StageViewport;
}

/** van Wijk and Nuij's smooth zoom and pan, as `d3.interpolateZoom`. */
function flyPath(
  a: StageViewport,
  b: StageViewport,
  width: number,
  height: number,
  clampZoom: (zoom: number) => number,
): FlyPath {
  const rho = Math.SQRT2;
  const rho2 = 2;
  const rho4 = 4;
  const ux0 = (width / 2 - a.x) / a.zoom;
  const uy0 = (height / 2 - a.y) / a.zoom;
  const w0 = width / a.zoom;
  const ux1 = (width / 2 - b.x) / b.zoom;
  const uy1 = (height / 2 - b.y) / b.zoom;
  const w1 = width / b.zoom;
  const dx = ux1 - ux0;
  const dy = uy1 - uy0;
  const d2 = dx * dx + dy * dy;
  let S: number;
  let at: (t: number) => [number, number, number];
  if (d2 < 1e-12) {
    S = Math.log(w1 / w0) / rho;
    at = (t) => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)];
  } else {
    const d1 = Math.sqrt(d2);
    const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
    const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
    S = (r1 - r0) / rho;
    const c = Math.cosh(r0);
    at = (t) => {
      const s = t * S;
      const u =
        (w0 / (rho2 * d1)) * (c * Math.tanh(rho * s + r0) - Math.sinh(r0));
      return [ux0 + u * dx, uy0 + u * dy, (w0 * c) / Math.cosh(rho * s + r0)];
    };
  }
  return {
    S: Math.abs(S),
    view(t) {
      if (t >= 1) return b;
      const [cx, cy, w] = at(t);
      // A long flight can dip below the minimum. Keep its world centre.
      const zoom = clampZoom(width / w);
      return { x: width / 2 - cx * zoom, y: height / 2 - cy * zoom, zoom };
    },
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

/** The rendered viewport on its way to `viewportRef`. */
type ViewportEase =
  | {
      kind: "step";
      /** The viewport on screen. */
      display: StageViewport;
      /** The previous frame's timestamp; `null` before the first frame. */
      at: number | null;
    }
  | {
      kind: "glide";
      display: StageViewport;
      /** Where the glide left from. */
      from: StageViewport;
      /** The first frame's timestamp, less one frame; `null` before it. */
      startedAt: number | null;
      /**
       * The fly-to path and its length, or `null` for a straight glide;
       * decided at the first frame.
       */
      fly?: { path: FlyPath; ms: number } | null;
    };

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
    motion,
  } = options;
  const motionRef = React.useRef({ ...DEFAULT_CAMERA_MOTION, ...motion });
  React.useEffect(() => {
    motionRef.current = { ...DEFAULT_CAMERA_MOTION, ...motion };
  });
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

  /** Ends an ease where it is; the caller renders what comes next. */
  const stopEase = React.useCallback(() => {
    easeRef.current = null;
    if (easeFrameRef.current !== null) {
      window.cancelAnimationFrame(easeFrameRef.current);
      easeFrameRef.current = null;
    }
  }, []);

  const displayedViewport = React.useCallback(
    () => easeRef.current?.display ?? viewportRef.current,
    [],
  );
  // A direct manipulation starts from the frame under the pointer. Only
  // consecutive wheel steps continue accumulating against the destination.
  const takeOver = React.useCallback(() => {
    const current = displayedViewport();
    stopEase();
    viewportRef.current = current;
    return current;
  }, [displayedViewport, stopEase]);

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

  /** Runs the ease's frames until it lands or something stops it. */
  const runEase = React.useCallback(() => {
    if (easeFrameRef.current !== null) return;
    const step = (now: number) => {
      easeFrameRef.current = null;
      const ease = easeRef.current;
      if (!ease) return;
      const target = viewportRef.current;
      let display: StageViewport;
      let landed: boolean;
      if (ease.kind === "step") {
        const elapsed = ease.at === null ? FIRST_EASE_FRAME_MS : now - ease.at;
        ease.at = now;
        display = viewportBetween(
          ease.display,
          target,
          1 - Math.exp(-Math.max(elapsed, 0) / motionRef.current.stepEaseMs),
        );
        landed = easeLanded(display, target);
      } else {
        ease.startedAt ??= now - FIRST_EASE_FRAME_MS;
        const { glide, glideMs, flyBeyond } = motionRef.current;
        const t = now - ease.startedAt;
        if (ease.fly === undefined) {
          const box = containerBox(containerRef.current);
          const width = box?.width ?? FALLBACK_WIDTH;
          const height = box?.height ?? FALLBACK_HEIGHT;
          const far =
            glide === "fly" ||
            screensAway(ease.from, target, width, height) > flyBeyond;
          const path = far
            ? flyPath(ease.from, target, width, height, clampZoom)
            : null;
          ease.fly = path && {
            path,
            // A longer flight takes longer, up to 1.6 times a glide.
            ms: Math.min(
              Math.max(path.S * glideMs * 0.52, glideMs),
              glideMs * 1.6,
            ),
          };
        }
        const u = Math.min(t / (ease.fly?.ms ?? glideMs), 1);
        if (ease.fly) {
          display = ease.fly.path.view(glideTiming(glide)(u));
          landed = u >= 1;
        } else if (glide === "chase") {
          const f = 1 - Math.exp(-t / (glideMs / 3));
          display = viewportBetween(ease.from, target, f);
          landed = f >= SETTLED;
        } else if (glide === "spring") {
          // Critically damped, settled at about 1.8 times `glideMs`.
          const s = (t / 1000) * (4800 / glideMs);
          const f = 1 - (1 + s) * Math.exp(-s);
          display = viewportBetween(ease.from, target, f);
          landed = f >= SETTLED;
        } else {
          display = viewportBetween(ease.from, target, glideTiming(glide)(u));
          landed = u >= 1;
        }
      }
      if (landed) {
        easeRef.current = null;
        setViewportState(target);
        return;
      }
      ease.display = display;
      setViewportState(display);
      easeFrameRef.current = window.requestAnimationFrame(step);
    };
    easeFrameRef.current = window.requestAnimationFrame(step);
  }, [containerRef, clampZoom]);

  /**
   * Sets the viewport to `next` at once and eases the rendered one toward
   * it, from the frame on screen.
   */
  const easeTo = React.useCallback(
    (next: StageViewport, kind: ViewportEase["kind"]) => {
      // The ease renders from here on, starting at the latest viewport.
      if (panFrameRef.current !== null) {
        window.cancelAnimationFrame(panFrameRef.current);
        panFrameRef.current = null;
      }
      const ease = easeRef.current;
      const display = ease?.display ?? viewportRef.current;
      // A step during a step retargets it and keeps its clock.
      if (kind === "glide") {
        easeRef.current = { kind, display, from: display, startedAt: null };
      } else if (ease?.kind !== "step") {
        easeRef.current = { kind, display, at: null };
      }
      viewportRef.current = next;
      runEase();
    },
    [runEase],
  );

  const moveTo = React.useCallback(
    (next: StageViewport, motion: ViewportMotion) => {
      if (motion === "jump" || !shouldAnimateMotion()) {
        apply(next);
      } else {
        easeTo(next, motion);
      }
    },
    [apply, easeTo],
  );

  const panBy = React.useCallback(
    (dx: number, dy: number) => {
      if (dx === 0 && dy === 0) return;
      const current = takeOver();
      schedule({ ...current, x: current.x + dx, y: current.y + dy });
    },
    [schedule, takeOver],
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
      if (easeRef.current?.kind === "glide" || event.ctrlKey || event.metaKey)
        takeOver();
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
      moveTo(next, event.ctrlKey || event.metaKey ? "jump" : "step");
    };
    // React captures middle and right presses above the canvas and stops
    // propagation there. Hold this canvas before that handler starts a pan.
    const onPointerDown = (event: PointerEvent) => {
      if (event.composedPath().includes(element)) takeOver();
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => {
      element.removeEventListener("wheel", onWheel);
      window.removeEventListener("pointerdown", onPointerDown, {
        capture: true,
      });
    };
  }, [containerRef, moveTo, takeOver, clampZoom]);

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
      takeOver();

      const pointerId = event.pointerId;
      let lastX = event.clientX;
      let lastY = event.clientY;
      function onMove(move: PointerEvent) {
        if (move.pointerId !== pointerId) return;
        const dx = move.clientX - lastX;
        const dy = move.clientY - lastY;
        lastX = move.clientX;
        lastY = move.clientY;
        panBy(dx, dy);
      }
      function onEnd(end: PointerEvent) {
        if (end.pointerId === pointerId) stop();
      }
      function stop(commit = true) {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        if (stopPanRef.current === stop) stopPanRef.current = null;
        flushPan(commit);
        if (commit) setPanning(false);
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      stopPanRef.current = stop;
      setPanning(true);
    },
    [takeOver, panBy, flushPan],
  );

  const viewAt = React.useCallback(
    (
      worldX: number,
      worldY: number,
      zoom: number,
      screenX?: number,
      screenY?: number,
      motion: ViewportMotion = "jump",
    ): StageViewport => {
      const box = containerBox(containerRef.current);
      const sx = screenX ?? (box ? box.width / 2 : 700);
      const sy = screenY ?? (box ? box.height / 2 : 430);
      const z = clampZoom(zoom);
      const next = { x: sx - worldX * z, y: sy - worldY * z, zoom: z };
      moveTo(next, motion);
      return next;
    },
    [containerRef, moveTo, clampZoom],
  );

  const viewCenter = React.useCallback((): StageViewport => {
    const box = containerBox(containerRef.current);
    const sx = box ? box.width / 2 : 700;
    const sy = box ? box.height / 2 : 430;
    const { x, y, zoom } = viewportRef.current;
    return { x: (sx - x) / zoom, y: (sy - y) / zoom, zoom };
  }, [containerRef]);

  const zoomAtCenter = React.useCallback(
    (nextZoom: number, motion: ViewportMotion = "jump") => {
      const box = containerBox(containerRef.current);
      const width = box?.width ?? FALLBACK_WIDTH;
      const height = box?.height ?? FALLBACK_HEIGHT;
      moveTo(
        zoomAround(
          viewportRef.current,
          clampZoom(nextZoom),
          width / 2,
          height / 2,
        ),
        motion,
      );
    },
    [containerRef, moveTo, clampZoom],
  );

  const zoomBy = React.useCallback(
    (factor: number) => zoomAtCenter(viewportRef.current.zoom * factor),
    [zoomAtCenter],
  );

  // The zoom buttons and keys step like a wheel notch.
  const zoomIn = React.useCallback(
    () => zoomAtCenter(viewportRef.current.zoom * ZOOM_STEP_FACTOR, "step"),
    [zoomAtCenter],
  );

  const zoomOut = React.useCallback(
    () => zoomAtCenter(viewportRef.current.zoom / ZOOM_STEP_FACTOR, "step"),
    [zoomAtCenter],
  );

  const resetZoom = React.useCallback(
    () => zoomAtCenter(1, "step"),
    [zoomAtCenter],
  );

  const fitRect = React.useCallback(
    (
      bounds: WorldBounds,
      paddingRatio = 0.14,
      fitMaxZoom = 0.92,
      fitMinZoom?: number,
      motion: ViewportMotion = "jump",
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
            motion,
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
        motion,
      );
    },
    [containerRef, fitLeftClearance, minZoom, viewAt],
  );

  const screenToWorld = React.useCallback(
    (clientX: number, clientY: number): WorldPoint => {
      const rect = containerRef.current?.getBoundingClientRect();
      const { x, y, zoom } = displayedViewport();
      return {
        x: (clientX - (rect?.left ?? 0) - x) / zoom,
        y: (clientY - (rect?.top ?? 0) - y) / zoom,
      };
    },
    [containerRef, displayedViewport],
  );

  const worldToScreen = React.useCallback(
    (world: WorldPoint): WorldPoint => {
      const box = containerBox(containerRef.current);
      const left = box?.left ?? 0;
      const top = box?.top ?? 0;
      const view = displayedViewport();
      return {
        x: left + view.x + world.x * view.zoom,
        y: top + view.y + world.y * view.zoom,
      };
    },
    [containerRef, displayedViewport],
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
    getDisplayedViewport: displayedViewport,
    takeOver,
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
