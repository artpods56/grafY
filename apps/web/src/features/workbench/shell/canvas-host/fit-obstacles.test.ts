// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMPACT_CANVAS_QUERY,
  fitObstacleBoxes,
  fitObstacles,
} from "./fit-obstacles";

function box(
  element: Element,
  rect: { left: number; top: number; width: number; height: number },
) {
  element.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => rect,
    }) as DOMRect;
}

function stubViewport(compact: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: compact && query === COMPACT_CANVAS_QUERY,
      media: query,
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("fitObstacleBoxes", () => {
  it("returns each drawn element's screen box", () => {
    const dock = document.createElement("aside");
    box(dock, { left: 12, top: 780, width: 200, height: 52 });
    expect(fitObstacleBoxes([dock])).toEqual([
      { left: 12, top: 780, right: 212, bottom: 832 },
    ]);
  });

  it("skips elements with no size", () => {
    const hidden = document.createElement("div");
    box(hidden, { left: 0, top: 0, width: 0, height: 40 });
    expect(fitObstacleBoxes([hidden])).toEqual([]);
  });

  it("counts a header only while it is fixed over the canvas", () => {
    const header = document.createElement("header");
    box(header, { left: 0, top: 0, width: 390, height: 56 });
    expect(fitObstacleBoxes([header], () => "static")).toEqual([]);
    expect(fitObstacleBoxes([header], () => "fixed")).toEqual([
      { left: 0, top: 0, right: 390, bottom: 56 },
    ]);
  });
});

describe("fitObstacles", () => {
  it("is null on a wide screen, where the fit padding already clears chrome", () => {
    stubViewport(false);
    document.body.innerHTML = `<div data-canvas-fit-clearance="true"></div>`;
    expect(fitObstacles()).toBeNull();
  });

  it("collects tagged chrome and the fixed header on a phone", () => {
    stubViewport(true);
    document.body.innerHTML = `
      <header style="position: fixed"></header>
      <div data-canvas-fit-clearance="true" class="dock"></div>
      <div data-canvas-fit-clearance="false" class="other"></div>
      <div class="plain"></div>`;
    box(document.querySelector("header")!, {
      left: 0,
      top: 0,
      width: 390,
      height: 56,
    });
    box(document.querySelector(".dock")!, {
      left: 12,
      top: 780,
      width: 200,
      height: 52,
    });
    box(document.querySelector(".other")!, {
      left: 0,
      top: 100,
      width: 50,
      height: 50,
    });
    box(document.querySelector(".plain")!, {
      left: 0,
      top: 200,
      width: 50,
      height: 50,
    });
    expect(fitObstacles()).toEqual([
      { left: 0, top: 0, right: 390, bottom: 56 },
      { left: 12, top: 780, right: 212, bottom: 832 },
    ]);
  });
});
