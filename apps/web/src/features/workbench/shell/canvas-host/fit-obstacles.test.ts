// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMPACT_CANVAS_QUERY,
  fitObstacleBoxes,
  fitObstacles,
  graphNeedsRefit,
  revealShift,
  visibleBand,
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
  it("fits above the target half of a moving panel sheet", () => {
    const frame = document.createElement("div");
    const sheet = document.createElement("div");
    frame.append(sheet);
    sheet.setAttribute("data-canvas-fit-snap", "0.5");
    box(frame, { left: 0, top: 52, width: 390, height: 736 });
    box(sheet, { left: 0, top: 80, width: 390, height: 736 });
    expect(fitObstacleBoxes([sheet])).toEqual([
      { left: 0, top: 420, right: 390, bottom: 788 },
    ]);
  });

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

describe("graphNeedsRefit", () => {
  const previous = { width: 390, height: 736 };
  const landscape = { left: 0, top: 44, right: 844, bottom: 342 };
  const sheet = { left: 0, top: 193, right: 844, bottom: 342 };

  it("brings a graph back above the sheet after rotation", () => {
    const graph = { left: 33, top: 210, right: 356, bottom: 330 };
    expect(graphNeedsRefit(graph, previous, landscape, [sheet])).toBe(true);
    expect(graphNeedsRefit(graph, previous, landscape, null)).toBe(false);
  });

  it("keeps a selected capsule visible when the window narrows", () => {
    const wide = { width: 1200, height: 768 };
    const capsule = { left: 700, top: 120, right: 960, bottom: 310 };
    expect(graphNeedsRefit(capsule, wide, landscape, null)).toBe(true);
  });

  it("respects a camera that was already panned or zoomed away", () => {
    const moved = { left: 900, top: 210, right: 1200, bottom: 330 };
    const enlarged = { left: -40, top: 120, right: 500, bottom: 420 };
    expect(graphNeedsRefit(moved, previous, landscape, [sheet])).toBe(false);
    expect(graphNeedsRefit(enlarged, previous, landscape, [sheet])).toBe(false);
  });
});

describe("visibleBand", () => {
  const canvas = { left: 0, top: 99, right: 390, bottom: 754 };

  it("stops above the selection action bar and a half sheet", () => {
    expect(
      visibleBand(canvas, [
        { left: 0, top: 738, right: 390, bottom: 844 },
        { left: 0, top: 426, right: 390, bottom: 754 },
      ]),
    ).toEqual({ top: 99, bottom: 426 });
  });

  it("ignores chrome off the canvas and keeps the canvas when nothing is left", () => {
    expect(
      visibleBand(canvas, [{ left: 400, top: 0, right: 500, bottom: 900 }]),
    ).toEqual({ top: 99, bottom: 754 });
    expect(
      visibleBand(canvas, [{ left: 0, top: 99, right: 390, bottom: 754 }]),
    ).toEqual({ top: 99, bottom: 754 });
  });
});

describe("revealShift", () => {
  const band = { top: 100, bottom: 700 };

  it("leaves a card that already shows", () => {
    expect(revealShift({ top: 200, bottom: 400 }, band)).toBe(0);
  });

  it("moves the view to lift a card from under the bar", () => {
    expect(revealShift({ top: 600, bottom: 760 }, band)).toBe(72);
  });

  it("brings a card above the band down into it", () => {
    expect(revealShift({ top: 40, bottom: 140 }, band)).toBe(-72);
  });

  it("keeps the top of a card taller than the band in view", () => {
    expect(revealShift({ top: 300, bottom: 1300 }, band)).toBe(188);
  });
});
