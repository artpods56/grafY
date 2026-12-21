// @vitest-environment jsdom
import { act, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type OpenSeadragon from "openseadragon";
import { TiffAreaOverlay } from "./TiffAreaOverlay";
import { reduceArea, type AreaDraft } from "./tiff-window";

class Point {
  readonly x: number;
  readonly y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}
const viewport = {
  getContainerSize: () => new Point(800, 600),
  deltaPointsFromPixels: (p: Point) => p,
  pointFromPixel: (p: Point) => p,
  panBy: vi.fn(),
  zoomBy: vi.fn(),
  applyConstraints: vi.fn(),
};
const viewer = {
  viewport,
  world: {
    getItemAt: () => ({ imageToViewerElementCoordinates: (p: Point) => p }),
  },
  addHandler: vi.fn(),
  removeHandler: vi.fn(),
} as unknown as OpenSeadragon.Viewer;
const bounds = { page: 0, col: 0, row: 0, width: 4000, height: 3000 };
const seed = { page: 0, col: 100, row: 100, width: 1200, height: 300 };
const cancel = vi.fn(),
  useArea = vi.fn(),
  parent = vi.fn();
function Editor() {
  const [draft, dispatch] = useReducer(reduceArea, {
    phase: "ready",
    bounds,
    frame: bounds,
    window: seed,
    kept: seed,
    page: 0,
    previous: null,
    drag: null,
  } satisfies AreaDraft);
  return (
    <div onKeyDown={parent} onKeyUp={parent}>
      <TiffAreaOverlay
        viewer={viewer}
        size={bounds}
        PixelPoint={Point as unknown as typeof OpenSeadragon.Point}
        session={{
          draft,
          dispatch,
          look: "solid",
          tool: "area",
          onUse: useArea,
          onCancel: cancel,
        }}
      />
    </div>
  );
}
let root: ReturnType<typeof createRoot>, target: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Editor />));
  target = host.querySelector('[role="application"]')!;
  Object.defineProperties(target, {
    clientWidth: { value: 800 },
    clientHeight: { value: 600 },
    getBoundingClientRect: {
      value: () => ({ left: 10, top: 15, width: 400, height: 300 }),
    },
    setPointerCapture: { value: vi.fn() },
    hasPointerCapture: { value: () => true },
    releasePointerCapture: { value: vi.fn() },
  });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function pointer(type: string, x: number, y: number, button = 0, id = 1) {
  const e = new MouseEvent(type, {
    bubbles: true,
    clientX: 10 + x / 2,
    clientY: 15 + y / 2,
    button,
  });
  Object.defineProperty(e, "pointerId", { value: id });
  act(() => {
    target.dispatchEvent(e);
  });
}
function key(name: string, altKey = false) {
  act(() => {
    for (const type of ["keydown", "keyup"])
      target.dispatchEvent(
        new KeyboardEvent(type, { key: name, altKey, bubbles: true }),
      );
  });
}
it("announces ungrouped coordinates, nudges and resizes without leaking shortcuts", () => {
  const label = target.getAttribute("aria-label");

  key("ArrowRight");
  key("ArrowUp", true);
  key("Delete");
  key("Backspace");
  key("f");
  key("Enter");

  expect(label).toBe(
    "Selected area, page 1. Left 100, top 100, width 1200, height 300.",
  );
  expect(target.getAttribute("aria-label")).toBe(
    "Selected area, page 1. Left 101, top 100, width 1200, height 299.",
  );
  expect(useArea).toHaveBeenCalledOnce();
  expect(parent).not.toHaveBeenCalled();
});
it("does not use the area when Enter repeats after opening the editor", () => {
  const repeat = new KeyboardEvent("keydown", {
    key: "Enter",
    repeat: true,
    bubbles: true,
    cancelable: true,
  });

  act(() => {
    target.dispatchEvent(repeat);
  });

  expect(repeat.defaultPrevented).toBe(true);
  expect(useArea).not.toHaveBeenCalled();
  expect(parent).not.toHaveBeenCalled();
});
it("ignores three pixels and draws from the original point on a scaled canvas", () => {
  const original = target.getAttribute("aria-label");

  pointer("pointerdown", 20, 10);
  pointer("pointerup", 23, 10);

  expect(target.getAttribute("aria-label")).toBe(original);

  pointer("pointerdown", 20, 10);
  pointer("pointermove", 30, 20);
  pointer("pointerup", 40, 50);

  expect(target.getAttribute("aria-label")).toBe(
    "Selected area, page 1. Left 20, top 10, width 20, height 40.",
  );
});
it.each(["pointercancel", "lostpointercapture", "blur", "Escape"])(
  "restores the draft on %s and then closes on Escape",
  (event) => {
    const original = target.getAttribute("aria-label");
    pointer("pointerdown", 200, 200);
    pointer("pointermove", 250, 250);
    expect(target.getAttribute("aria-label")).not.toBe(original);
    expect(target.querySelector("[aria-live]")?.textContent).toBe(original);

    if (event === "Escape") key("Escape");
    else if (event === "blur")
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
    else pointer(event, 250, 250);

    expect(target.getAttribute("aria-label")).toBe(original);
    expect(cancel).not.toHaveBeenCalled();

    key("Escape");

    expect(cancel).toHaveBeenCalledOnce();
    expect(parent).not.toHaveBeenCalled();
  },
);
it.each([0, 1, 2])("pans with Space or button %i", (button) => {
  const initial = target.getAttribute("aria-label");
  if (!button)
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
    });

  pointer("pointerdown", 200, 200, button);
  pointer("pointerup", 250, 230, button);

  expect(viewport.panBy).toHaveBeenCalledWith(new Point(-50, -30), true);
  expect(target.getAttribute("aria-label")).toBe(initial);
});
it("interrupts a drag before pinch zoom and consumes wheel zoom", () => {
  const original = target.getAttribute("aria-label");
  pointer("pointerdown", 200, 200);
  pointer("pointermove", 220, 200);

  pointer("pointerdown", 320, 200, 0, 2);
  pointer("pointermove", 420, 200, 0, 2);

  expect(target.getAttribute("aria-label")).toBe(original);
  expect(viewport.zoomBy).toHaveBeenCalledWith(2, new Point(320, 200), true);

  const e = new WheelEvent("wheel", {
    deltaY: -100,
    clientX: 60,
    clientY: 65,
    cancelable: true,
  });
  target.dispatchEvent(e);

  expect(e.defaultPrevented).toBe(true);
  expect(viewport.zoomBy).toHaveBeenCalledWith(
    Math.exp(0.2),
    new Point(100, 100),
  );
});
