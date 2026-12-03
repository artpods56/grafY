import { describe, expect, it } from "vitest";

import {
  defaultFocusScale,
  focusCardCells,
  focusCompare,
  focusDrop,
  focusFitFor,
  focusTargets,
  parseFocusParam,
  stepFocusScale,
} from "./card-focus";

describe("parseFocusParam", () => {
  it("reads one or two ids and ignores the rest", () => {
    expect(parseFocusParam(null)).toEqual([]);
    expect(parseFocusParam("")).toEqual([]);
    expect(parseFocusParam("a")).toEqual(["a"]);
    expect(parseFocusParam("a,b,c")).toEqual(["a", "b"]);
  });

  it("drops blanks and repeats", () => {
    expect(parseFocusParam(" a ,,a, b")).toEqual(["a", "b"]);
  });
});

describe("focusTargets", () => {
  it("focuses the card alone unless it is one of exactly two held", () => {
    expect(focusTargets("a", new Set())).toEqual(["a"]);
    expect(focusTargets("a", new Set(["b"]))).toEqual(["a"]);
    expect(focusTargets("a", new Set(["a", "b", "c"]))).toEqual(["a"]);
  });

  it("puts the asked-for card first when it is one of two held", () => {
    expect(focusTargets("b", new Set(["a", "b"]))).toEqual(["b", "a"]);
    expect(focusTargets("c", new Set(["a", "b"]))).toEqual(["c"]);
  });
});

describe("focusCompare and focusDrop", () => {
  it("adds a second pane, replaces the second, and ignores the first", () => {
    expect(focusCompare([], "a")).toEqual(["a"]);
    expect(focusCompare(["a"], "b")).toEqual(["a", "b"]);
    expect(focusCompare(["a", "b"], "c")).toEqual(["a", "c"]);
    expect(focusCompare(["a", "b"], "a")).toEqual(["a", "b"]);
  });

  it("drops a pane, and the last one leaves focus", () => {
    expect(focusDrop(["a", "b"], "a")).toEqual(["b"]);
    expect(focusDrop(["a"], "a")).toEqual([]);
  });
});

describe("focus scale", () => {
  it("opens a desktop pane at 1.5x and a phone pane at 1.25x", () => {
    expect(defaultFocusScale(1250)).toBe(1.5);
    expect(defaultFocusScale(622)).toBe(1.5);
    expect(defaultFocusScale(366)).toBe(1.25);
    expect(defaultFocusScale(200)).toBe(1);
  });

  it("steps along the list and stops at its ends", () => {
    expect(stepFocusScale(2, 1)).toBe(2.5);
    expect(stepFocusScale(2, -1)).toBe(1.75);
    expect(stepFocusScale(3, 1)).toBe(3);
    expect(stepFocusScale(1, -1)).toBe(1);
  });
});

describe("focusFitFor", () => {
  it("caps forms and prose, and keeps lattice cards at their height", () => {
    expect(focusFitFor({ kind: "operator" })).toEqual({
      capWidth: true,
      fillHeight: false,
    });
    expect(focusFitFor({ kind: "artifact", previewKind: "markdown" })).toEqual({
      capWidth: true,
      fillHeight: true,
    });
    expect(focusFitFor({ kind: "artifact", previewKind: "tiff" })).toEqual({
      capWidth: false,
      fillHeight: true,
    });
    expect(focusFitFor({ kind: "artifact", previewKind: "image" })).toEqual({
      capWidth: false,
      fillHeight: true,
      boundHeight: true,
      selfZoom: true,
    });
    expect(focusFitFor({ kind: "artifact", previewKind: "pdf" })).toEqual({
      capWidth: false,
      fillHeight: true,
      boundHeight: true,
      selfZoom: true,
    });
  });
});

describe("focusCardCells", () => {
  const form = { capWidth: true, fillHeight: false };
  const viewer = { capWidth: false, fillHeight: true };
  const boundedImage = {
    capWidth: false,
    fillHeight: true,
    boundHeight: true,
    selfZoom: true,
  };

  it("fills the pane with a viewer", () => {
    expect(
      focusCardCells(
        { width: 1000, height: 600 },
        2,
        { widthCells: 10, heightCells: 4 },
        viewer,
      ),
    ).toEqual({ widthCells: 20, heightCells: 12 });
  });

  it("stops a form at 24 cells wide and keeps its canvas height", () => {
    expect(
      focusCardCells(
        { width: 1950, height: 1100 },
        1,
        { widthCells: 12, heightCells: 15 },
        form,
      ),
    ).toEqual({ widthCells: 24, heightCells: 15 });
  });

  it("lets a form already wider on the canvas keep that width", () => {
    expect(
      focusCardCells(
        { width: 1950, height: 1100 },
        1,
        { widthCells: 30, heightCells: 15 },
        form,
      ).widthCells,
    ).toBe(30);
  });

  it("is never shorter than the canvas card, so tall content scrolls", () => {
    expect(
      focusCardCells(
        { width: 366, height: 344 },
        1.25,
        { widthCells: 12, heightCells: 15 },
        viewer,
      ),
    ).toEqual({ widthCells: 11, heightCells: 15 });
  });

  it("bounds an oversized portrait image card to the visible pane height at 1.5x", () => {
    // A tall portrait card (26 cells) at 1.5x reading scale would be 975px tall,
    // taller than a 700px focus pane; boundHeight keeps the whole card and its
    // bottom image controls inside the pane without scrolling.
    const cells = focusCardCells(
      { width: 1200, height: 700 },
      1.5,
      { widthCells: 14, heightCells: 26 },
      boundedImage,
    );
    expect(cells).toEqual({ widthCells: 32, heightCells: 18 });
    expect(cells.heightCells * 25 * 1.5).toBeLessThanOrEqual(700);
  });

  it("keeps a floor on a tiny pane", () => {
    expect(
      focusCardCells(
        { width: 50, height: 50 },
        3,
        { widthCells: 1, heightCells: 1 },
        viewer,
      ),
    ).toEqual({ widthCells: 8, heightCells: 6 });
  });
});
