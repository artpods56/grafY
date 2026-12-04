import { describe, expect, it } from "vitest";

import { phoneTouch } from "@/components/ui/touch-target";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";

import { mediaQueries } from "./breakpoints";

/** The media-query keys of one `phoneTouch` style (Vitest's StyleX stub keeps the raw object). */
function mediaKeys(style: unknown, property: string): string[] {
  const value = (style as Record<string, unknown>)[property];
  if (!value || typeof value !== "object") return [];
  return Object.keys(value).filter((key) => key.startsWith("@media"));
}

function widthOf(query: string, bound: "min" | "max"): number {
  const match = new RegExp(`\\(${bound}-width: (\\d+)px\\)`).exec(query);
  if (!match?.[1]) throw new Error(`no ${bound}-width in ${query}`);
  return Number(match[1]);
}

describe("breakpoints", () => {
  it("holds the same queries for StyleX and for useMediaQuery", () => {
    expect(Object.keys(breakpoints).sort()).toEqual(
      Object.keys(mediaQueries).sort(),
    );
    for (const [tier, query] of Object.entries(mediaQueries)) {
      expect(breakpoints[tier as keyof typeof breakpoints]).toBe(
        `@media ${query}`,
      );
    }
  });

  it("puts compact on the width of the workbench touch family", () => {
    const [railQuery] = mediaKeys(phoneTouch.rail, "minHeight");
    expect(railQuery).toBe("@media (max-width: 720px)");
    expect(mediaQueries.compact.split(", ")[0]).toBe(
      railQuery?.replace("@media ", ""),
    );
  });

  it("keeps the page touch family narrower than compact", () => {
    const [pageQuery] = mediaKeys(phoneTouch.on, "minHeight");
    expect(pageQuery).toBe("@media (max-width: 620px)");
    expect(widthOf(pageQuery ?? "", "max")).toBeLessThan(
      widthOf(mediaQueries.compact, "max"),
    );
  });

  it("leaves no gap and no overlap between the width tiers", () => {
    expect(widthOf(mediaQueries.medium, "min")).toBe(
      widthOf(mediaQueries.compact, "max") + 1,
    );
    expect(widthOf(mediaQueries.wide, "min")).toBe(
      widthOf(mediaQueries.medium, "max") + 1,
    );
    expect(widthOf(mediaQueries.roomy, "min")).toBeGreaterThan(
      widthOf(mediaQueries.wide, "min"),
    );
  });
});

describe("layers", () => {
  it("paints a popup opened inside a dialog above the dialog", () => {
    expect(layers.popups).toBeGreaterThan(layers.modal);
    expect(layers.popupsAboveDialog).toBeGreaterThan(layers.popups);
  });

  it("orders the shell from canvas chrome up to popups", () => {
    const order = [
      layers.canvasChrome,
      layers.frame,
      layers.overlayPanel,
      layers.notices,
      layers.modal,
      layers.feedbackAboveModal,
      layers.popups,
      layers.popupsAboveDialog,
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(order.length);
  });

  it("ties modal with the focus view's fixed 60", () => {
    expect(layers.modal).toBe(60);
  });
});
