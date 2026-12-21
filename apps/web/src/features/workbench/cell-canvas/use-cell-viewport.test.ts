// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StageViewport } from "./cell-glass-stage";
import {
  MIN_CELL_ZOOM,
  marqueePanVelocity,
  fitZoom,
  glideCurve,
  useCellViewport,
  viewportBetween,
} from "./use-cell-viewport";
import type { UseCellViewportResult, WorldBounds } from "./use-cell-viewport";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function bounds(width: number, height: number): WorldBounds {
  return { x: 0, y: 0, width, height };
}

describe("marquee edge pan", () => {
  it.each([
    [250, 150, 0, 0],
    [60, 185, 150, -150],
    [510, -50, -600, 600],
  ])("scrolls by proximity to the viewport at %i, %i", (x, y, dx, dy) => {
    const box = new DOMRect(40, 90, 400, 100);

    const velocity = marqueePanVelocity({ x, y }, box);

    expect(velocity).toEqual({ x: dx, y: dy });
  });
});

describe("fitZoom", () => {
  it("caps a small graph at the fit maximum", () => {
    expect(fitZoom(1469, 807, bounds(400, 300), 0.25, 0.88, 0.5)).toBe(0.88);
  });

  it("fits a graph the canvas can hold without reaching either bound", () => {
    expect(fitZoom(1400, 860, bounds(2000, 1200), 0.25, 0.88, 0.5)).toBe(
      Math.min((1400 * 0.75) / 2000, (860 * 0.75) / 1200),
    );
  });

  it("floors a tall chain of cards at the readable minimum", () => {
    // A chain of cards about 2905 x 3619 world units fits a 1469 x 807
    // canvas at roughly 0.16: below any zoom a card can be read at.
    expect(fitZoom(1469, 807, bounds(2905, 3619), 0.25, 0.88, 0.5)).toBe(0.5);
  });

  it("never floors above the fit maximum", () => {
    expect(fitZoom(1469, 807, bounds(2905, 3619), 0.25, 0.4, 0.5)).toBe(0.4);
    expect(fitZoom(1469, 807, bounds(400, 300), 0.25, 0.4, 0.5)).toBe(0.4);
  });

  it("matches the whole-graph fit when the floor is the canvas minimum", () => {
    const sizes: readonly (readonly [number, number, number, number])[] = [
      [1469, 807, 2905, 3619],
      [1400, 860, 100, 100],
      [800, 600, 4000, 300],
      [390, 844, 24000, 9000],
    ];
    for (const [width, height, boundsWidth, boundsHeight] of sizes) {
      const usable = 0.75;
      // Before the floor existed, `viewAt` clamped the raw fit to the canvas
      // minimum, so the floored value is what the canvas already showed.
      expect(
        fitZoom(
          width,
          height,
          bounds(boundsWidth, boundsHeight),
          0.25,
          0.92,
          0.15,
        ),
      ).toBeCloseTo(
        Math.max(
          0.15,
          Math.min(
            (width * usable) / Math.max(boundsWidth, 1),
            (height * usable) / Math.max(boundsHeight, 1),
            0.92,
          ),
        ),
        10,
      );
    }
  });

  it("clamps the padding ratio instead of overflowing it", () => {
    expect(fitZoom(1000, 800, bounds(1000, 800), -1, 0.92, 0.15)).toBe(0.92);
    // A padding of 1 clamps to 0.9, leaving a tenth usable.
    expect(fitZoom(1000, 800, bounds(100, 100), 1, 0.92, 0.15)).toBeCloseTo(
      0.8,
      10,
    );
  });
});

/** The viewport that keeps the screen point `(sx, sy)` over the same world point. */
function zoomAround(
  view: StageViewport,
  zoom: number,
  sx: number,
  sy: number,
): StageViewport {
  return {
    x: sx - ((sx - view.x) / view.zoom) * zoom,
    y: sy - ((sy - view.y) / view.zoom) * zoom,
    zoom,
  };
}

describe("viewportBetween", () => {
  const start: StageViewport = { x: 0, y: 0, zoom: 1 };

  it("keeps the pointer over the same world point while it zooms", () => {
    const target = zoomAround(start, 2, 300, 200);
    const frame = viewportBetween(start, target, 0.3);
    expect(frame.zoom).toBeGreaterThan(1);
    expect(frame.zoom).toBeLessThan(2);
    expect(300 * frame.zoom + frame.x).toBeCloseTo(300, 9);
    expect(200 * frame.zoom + frame.y).toBeCloseTo(200, 9);
  });

  it("lands on the target with the whole fraction", () => {
    const target = zoomAround(start, 0.4, 120, 640);
    const frame = viewportBetween(start, target, 1);
    expect(frame.zoom).toBeCloseTo(target.zoom, 12);
    expect(frame.x).toBeCloseTo(target.x, 9);
    expect(frame.y).toBeCloseTo(target.y, 9);
  });

  it("eases a translation at one zoom straight", () => {
    const frame = viewportBetween(start, { x: 80, y: -40, zoom: 1 }, 0.25);
    expect(frame).toEqual({ x: 20, y: -10, zoom: 1 });
  });
});

describe("glideCurve", () => {
  it("leaves moving and lands at rest on the target", () => {
    expect(glideCurve(0)).toBe(0);
    expect(glideCurve(1)).toBeCloseTo(1, 12);
    // Leaving at 0.4 times the mean speed, and arriving at none.
    expect(glideCurve(1e-4) / 1e-4).toBeCloseTo(0.4, 3);
    expect((1 - glideCurve(1 - 1e-4)) / 1e-4).toBeCloseTo(0, 3);
    let previous = 0;
    for (let step = 1; step <= 100; step += 1) {
      const next = glideCurve(step / 100);
      expect(next).toBeGreaterThan(previous);
      previous = next;
    }
  });
});

describe("useCellViewport eased motion", () => {
  let frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 1;
  let now = 0;
  const roots: Root[] = [];

  beforeEach(() => {
    frames = new Map();
    now = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    for (const root of roots.splice(0)) React.act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  });

  /** Runs the frames due now, one display refresh after the last. */
  function runFrame() {
    now += 16;
    const due = [...frames.values()];
    frames.clear();
    React.act(() => {
      for (const frame of due) frame(now);
    });
  }

  function runFrames() {
    for (let round = 0; round < 200 && frames.size > 0; round += 1) {
      runFrame();
    }
  }

  function mountViewport() {
    const element = document.createElement("div");
    element.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
    document.body.append(element);
    const containerRef = { current: element };
    let latest: UseCellViewportResult | null = null;
    function Harness() {
      latest = useCellViewport(containerRef);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    roots.push(root);
    React.act(() => root.render(React.createElement(Harness)));
    return {
      element,
      get hook(): UseCellViewportResult {
        return latest!;
      },
      wheel(init: WheelEventInit) {
        React.act(() => {
          element.dispatchEvent(
            new WheelEvent("wheel", { cancelable: true, ...init }),
          );
        });
      },
    };
  }

  it("sets the viewport at once and eases what is rendered onto it", () => {
    const view = mountViewport();
    view.wheel({ deltaY: -20, clientX: 200, clientY: 150 });

    const target = zoomAround({ x: 0, y: 0, zoom: 1 }, Math.exp(0.2), 200, 150);
    expect(view.hook.getViewport().zoom).toBeCloseTo(target.zoom, 12);
    expect(view.hook.getViewport().x).toBeCloseTo(target.x, 9);
    expect(view.hook.viewport).toEqual({ x: 0, y: 0, zoom: 1 });

    runFrame();
    const frame = view.hook.viewport;
    expect(frame.zoom).toBeGreaterThan(1);
    expect(frame.zoom).toBeLessThan(target.zoom);
    expect(200 * frame.zoom + frame.x).toBeCloseTo(200, 9);

    runFrames();
    expect(view.hook.viewport).toEqual(view.hook.getViewport());
    expect(frames.size).toBe(0);
  });

  it("lands a notch during an ease where two instant notches would", () => {
    const view = mountViewport();
    view.wheel({ deltaY: -20, clientX: 200, clientY: 150 });
    runFrame();
    view.wheel({ deltaY: -20, clientX: 600, clientY: 400 });
    runFrames();

    const once = zoomAround({ x: 0, y: 0, zoom: 1 }, Math.exp(0.2), 200, 150);
    const twice = zoomAround(once, Math.exp(0.4), 600, 400);
    expect(view.hook.viewport.zoom).toBeCloseTo(twice.zoom, 12);
    expect(view.hook.viewport.x).toBeCloseTo(twice.x, 9);
    expect(view.hook.viewport.y).toBeCloseTo(twice.y, 9);
  });

  it("follows a pinch 1:1", () => {
    const view = mountViewport();
    view.wheel({ ctrlKey: true, deltaY: -20, clientX: 200, clientY: 150 });
    expect(view.hook.viewport).toEqual(view.hook.getViewport());
    expect(view.hook.viewport.zoom).toBeCloseTo(Math.exp(0.2), 12);
    expect(frames.size).toBe(0);
  });

  it.each(["press", "pan", "background"] as const)(
    "hands a wheel step to a %s at the displayed frame",
    (gesture) => {
      const view = mountViewport();
      view.wheel({ deltaY: -60, clientX: 200, clientY: 150 });
      runFrame();
      const frame = view.hook.viewport;
      const point = view.hook.screenToWorld(400, 300);

      React.act(() => {
        if (gesture === "press")
          view.element.dispatchEvent(new PointerEvent("pointerdown"));
        if (gesture === "pan") view.hook.panBy(40, 0);
        if (gesture === "background") {
          view.hook.onBackgroundPointerDown({
            button: 1,
            pointerId: 7,
            clientX: 0,
            clientY: 0,
            preventDefault() {},
          } as unknown as React.PointerEvent<HTMLElement>);
          const move = new PointerEvent("pointermove", { clientX: 40 });
          Object.defineProperty(move, "pointerId", { value: 7 });
          window.dispatchEvent(move);
        }
      });
      runFrames();

      expect(point).toEqual({
        x: (400 - frame.x) / frame.zoom,
        y: (300 - frame.y) / frame.zoom,
      });
      expect(view.hook.getViewport()).toEqual({
        ...frame,
        x: frame.x + (gesture === "press" ? 0 : 40),
      });
      expect(view.hook.viewport).toEqual(view.hook.getViewport());
    },
  );

  it.each([1, 2])(
    "holds the wheel frame when React captures pan button %i before the canvas",
    (button) => {
      const view = mountViewport();
      view.wheel({ deltaY: -60, clientX: 200, clientY: 150 });
      runFrame();
      const frame = view.hook.viewport;
      document.body.addEventListener(
        "pointerdown",
        (event) => event.stopPropagation(),
        { capture: true, once: true },
      );

      React.act(() => {
        view.element.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button }),
        );
      });
      runFrames();

      expect(view.hook.getViewport()).toEqual(frame);
      expect(view.hook.viewport).toEqual(frame);
    },
  );

  it("can take over the lowest frame of a ten-screen flight without retaining an invalid zoom", () => {
    const view = mountViewport();
    React.act(() =>
      view.hook.viewAt(10500, 300, 1, undefined, undefined, "glide"),
    );
    for (let i = 0; i < 10; i++) runFrame();
    const frame = view.hook.viewport;

    React.act(() =>
      view.element.dispatchEvent(new PointerEvent("pointerdown")),
    );
    runFrames();

    expect(frame.zoom).toBe(MIN_CELL_ZOOM);
    expect(view.hook.viewport).toEqual(frame);
    expect(view.hook.getViewport()).toEqual(frame);
  });

  it("gives way to a viewport set during an ease", () => {
    const view = mountViewport();
    view.wheel({ deltaY: -20, clientX: 200, clientY: 150 });
    runFrame();
    React.act(() => view.hook.setViewport({ x: 10, y: 20, zoom: 0.5 }));
    runFrame();
    expect(view.hook.viewport).toEqual({ x: 10, y: 20, zoom: 0.5 });
    expect(frames.size).toBe(0);
  });

  it("zooms at once under reduced motion", () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    const view = mountViewport();
    view.wheel({ deltaY: -20, clientX: 200, clientY: 150 });
    expect(view.hook.viewport).toEqual(view.hook.getViewport());
    expect(view.hook.viewport.zoom).toBeCloseTo(Math.exp(0.2), 12);
  });

  it("jumps unless a caller asks for motion", () => {
    const view = mountViewport();
    React.act(() => {
      view.hook.viewAt(400, 300, 0.5);
    });
    expect(view.hook.viewport).toEqual(view.hook.getViewport());
    expect(frames.size).toBe(0);
  });

  it("glides to a near focus in a fixed time and lands on it", () => {
    const view = mountViewport();
    React.act(() => {
      view.hook.viewAt(700, 400, 0.5, undefined, undefined, "glide");
    });
    const target = { x: 500 - 700 * 0.5, y: 300 - 400 * 0.5, zoom: 0.5 };
    expect(view.hook.getViewport()).toEqual(target);
    expect(view.hook.viewport).toEqual({ x: 0, y: 0, zoom: 1 });

    for (let frame = 0; frame < 15; frame += 1) runFrame();
    const midway = view.hook.viewport;
    expect(midway.zoom).toBeLessThan(1);
    expect(midway.zoom).toBeGreaterThan(0.5);
    expect(midway.x).toBeGreaterThan(0);
    expect(midway.x).toBeLessThan(target.x);

    // 500ms: still short of it after 31 frames of 16ms, on it at the 32nd.
    for (let frame = 0; frame < 16; frame += 1) runFrame();
    expect(view.hook.viewport).not.toEqual(target);
    runFrame();
    expect(view.hook.viewport).toEqual(target);
    expect(frames.size).toBe(0);
  });

  it("flies to a far focus, zooming out on the way", () => {
    const view = mountViewport();
    // Two canvases away, at the same zoom.
    React.act(() => {
      view.hook.viewAt(2500, 300, 1, undefined, undefined, "glide");
    });
    const target = { x: 500 - 2500, y: 0, zoom: 1 };
    let lowest = 1;
    for (let round = 0; round < 200 && frames.size > 0; round += 1) {
      runFrame();
      lowest = Math.min(lowest, view.hook.viewport.zoom);
    }
    expect(lowest).toBeLessThan(0.8);
    expect(view.hook.viewport).toEqual(target);
  });

  it("pans to a near focus at one zoom without zooming", () => {
    const view = mountViewport();
    React.act(() => {
      view.hook.viewAt(800, 300, 1, undefined, undefined, "glide");
    });
    for (let round = 0; round < 200 && frames.size > 0; round += 1) {
      runFrame();
      expect(view.hook.viewport.zoom).toBe(1);
    }
    expect(view.hook.viewport).toEqual({ x: -300, y: 0, zoom: 1 });
  });

  it("holds a glide at the frame on screen when the canvas is pressed", () => {
    const view = mountViewport();
    React.act(() => {
      view.hook.viewAt(2000, 1500, 0.5, undefined, undefined, "glide");
    });
    for (let frame = 0; frame < 5; frame += 1) runFrame();
    const onScreen = view.hook.viewport;
    React.act(() => {
      view.element.dispatchEvent(new PointerEvent("pointerdown"));
    });
    runFrames();
    expect(view.hook.getViewport()).toEqual(onScreen);
    expect(view.hook.viewport).toEqual(onScreen);
  });

  it("zooms a notch during a glide around what is on screen", () => {
    const view = mountViewport();
    React.act(() => {
      view.hook.viewAt(2000, 1500, 0.5, undefined, undefined, "glide");
    });
    for (let frame = 0; frame < 5; frame += 1) runFrame();
    const onScreen = view.hook.viewport;
    view.wheel({ deltaY: -20, clientX: 200, clientY: 150 });
    runFrames();

    const target = zoomAround(
      onScreen,
      onScreen.zoom * Math.exp(0.2),
      200,
      150,
    );
    expect(view.hook.viewport.zoom).toBeCloseTo(target.zoom, 12);
    expect(view.hook.viewport.x).toBeCloseTo(target.x, 9);
    expect(view.hook.viewport.y).toBeCloseTo(target.y, 9);
  });

  it("steps the zoom buttons like a wheel notch", () => {
    const view = mountViewport();
    React.act(() => view.hook.zoomIn());
    React.act(() => view.hook.zoomIn());
    expect(view.hook.getViewport().zoom).toBeCloseTo(1.5625, 12);
    expect(view.hook.viewport.zoom).toBe(1);

    runFrame();
    expect(view.hook.viewport.zoom).toBeGreaterThan(1);
    expect(view.hook.viewport.zoom).toBeLessThan(1.5625);
    // Around the middle of the canvas.
    expect(500 - view.hook.viewport.x).toBeCloseTo(
      500 * view.hook.viewport.zoom,
      9,
    );

    runFrames();
    expect(view.hook.viewport).toEqual(view.hook.getViewport());
  });
});
