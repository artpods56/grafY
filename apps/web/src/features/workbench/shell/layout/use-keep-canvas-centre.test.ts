// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import { keepsCanvasCentre } from "./frame-layout";
import { useKeepCanvasCentre } from "./use-keep-canvas-centre";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** A ResizeObserver the test fires by hand: one call per canvas resize. */
const observers: Array<() => void> = [];
class FakeResizeObserver {
  private readonly callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
  }
  observe() {
    observers.push(this.callback);
  }
  disconnect() {
    const at = observers.indexOf(this.callback);
    if (at >= 0) observers.splice(at, 1);
  }
}

function resize() {
  for (const callback of [...observers]) callback();
}

describe("useKeepCanvasCentre", () => {
  let root: Root;
  const viewport = { x: 120, y: -40, zoom: 0.75 };
  const handle = {
    viewCenter: () => ({ ...viewport }),
    viewAt: vi.fn((x: number, y: number, zoom: number) => {
      Object.assign(viewport, { x, y, zoom });
      return { ...viewport } as unknown as ReturnType<
        CellCanvasHandle["viewAt"]
      >;
    }),
  };
  const section = document.createElement("section");
  const ref = { current: section };

  function Probe(props: { open: boolean; width: number; review: boolean }) {
    useKeepCanvasCentre(ref, handle, props.open, props.width, props.review);
    return null;
  }
  const render = (props: { open: boolean; width: number; review: boolean }) =>
    React.act(() => root.render(React.createElement(Probe, props)));

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    root = createRoot(document.createElement("div"));
    handle.viewAt.mockClear();
  });

  afterEach(() => {
    React.act(() => root.unmount());
    vi.unstubAllGlobals();
    observers.splice(0);
  });

  it("keeps the centre while a docked panel opens", () => {
    render({ open: false, width: 360, review: false });
    render({ open: true, width: 360, review: false });
    resize();
    expect(handle.viewAt).toHaveBeenCalledWith(120, -40, 0.75);
  });

  it("open Review, resize the window, close Review: the viewport is unchanged", () => {
    render({ open: true, width: 360, review: false });
    const before = { ...viewport };
    // Review opens; the window narrows and the panel narrows with it.
    render({ open: true, width: 360, review: true });
    render({ open: true, width: 300, review: true });
    resize();
    render({ open: false, width: 300, review: true });
    resize();
    // Review closes.
    render({ open: false, width: 300, review: false });
    resize();
    expect(handle.viewAt).not.toHaveBeenCalled();
    expect(viewport).toEqual(before);
  });

  it("names the rule", () => {
    expect(keepsCanvasCentre({ reviewOpen: false })).toBe(true);
    expect(keepsCanvasCentre({ reviewOpen: true })).toBe(false);
  });
});
