import { describe, expect, it } from "vitest";

import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";

import { layoutStyles } from "./layout.styles";

/**
 * The canvas keeps its box while Review is open, so the only thing keeping a
 * MapLibre control off the Review pane is how the two are stacked. The
 * attribution is the stubborn one: once it has been clicked it carries
 * `.maplibregl-compact-show`, whose `visibility: visible` in `maplibre-gl.css`
 * beats the inherited `visibility: hidden`, and it ranks at `z-index: 2` inside
 * the canvas. Hiding, fading, muting, and cutting the canvas off from the
 * outside stacking order is what keeps it out of the pane.
 */
type Declarations = Record<string, unknown>;

function declared(name: keyof typeof layoutStyles): Declarations {
  return layoutStyles[name] as unknown as Declarations;
}

/** A conditional StyleX value: the plain one plus one per media query. */
function conditional(
  declarations: Declarations,
  property: string,
): Declarations {
  return declarations[property] as Declarations;
}

const canvas = declared("canvas");
const canvasHidden = declared("canvasHidden");
const review = declared("review");
const reviewStack = conditional(review, "zIndex");

describe("the canvas under Review", () => {
  it("is hidden, faded, and takes no pointer", () => {
    expect(canvasHidden.visibility).toBe("hidden");
    expect(canvasHidden.opacity).toBe(0);
    expect(canvasHidden.pointerEvents).toBe("none");
  });

  it("holds a stacking context of its own, below the review pane", () => {
    expect(canvasHidden.isolation).toBe("isolate");
    expect(canvasHidden.zIndex).toBe(0);
    expect(reviewStack.default).toBe(1);
    expect(reviewStack[breakpoints.compact]).toBe(layers.frame);
  });
});

describe("the review pane over the canvas", () => {
  it("closes its own stacking context, so no canvas control ranks inside it", () => {
    expect(review.isolation).toBe("isolate");
    expect(review.position).toBe("absolute");
  });

  it("takes the frame layer on a phone, where it covers the whole screen", () => {
    expect(reviewStack[breakpoints.compact]).toBe(layers.frame);
  });
});

describe("the canvas while it is shown", () => {
  it("keeps the shell's stacking order, so discovery and the inspector rank as before", () => {
    expect(canvas.zIndex).toBeUndefined();
    expect(canvas.isolation).toBeUndefined();
    expect(canvas.visibility).toBeUndefined();
    expect(canvas.opacity).toBeUndefined();
  });
});
