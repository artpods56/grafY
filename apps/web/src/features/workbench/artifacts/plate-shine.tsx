import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

// A soft band of light crosses the surface, then rests before the next pass.
// Let a visible pass leave the plate before starting the replacement wipe.
export function remainingShineMs(band: HTMLSpanElement | null) {
  const progress = band
    ?.getAnimations?.()[0]
    ?.effect?.getComputedTiming().progress;
  return progress == null
    ? 0
    : Math.max(0, Math.ceil((0.55 - progress) * 1800));
}

// The gradient reaches zero along both skewed edges. Anchor the leading
// corner at the start and the trailing corner at the end so even a tall,
// narrow plate is completely clear during the pause.
const sweep = stylex.keyframes({
  "0%": {
    transform: "translateX(-130%) skewX(-12deg)",
    transformOrigin: "top",
  },
  "55%": {
    transform: "translateX(260%) skewX(-12deg)",
    transformOrigin: "bottom",
  },
  "100%": {
    transform: "translateX(260%) skewX(-12deg)",
    transformOrigin: "bottom",
  },
});

const s = stylex.create({
  host: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    pointerEvents: "none",
  },
  band: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: "55%",
    backgroundImage: `linear-gradient(90deg, transparent 0%, color-mix(in srgb, ${tokens.colorAccent} 10%, transparent) 50%, transparent 100%)`,
    animationName: {
      default: sweep,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.8s",
    animationTimingFunction: "cubic-bezier(0.45, 0, 0.25, 1)",
    animationIterationCount: "infinite",
    opacity: { default: 1, "@media (prefers-reduced-motion: reduce)": 0 },
  },
  surface: {
    backgroundImage: `linear-gradient(90deg, transparent 0%, light-dark(color-mix(in srgb, ${tokens.colorAccent} 8%, transparent), rgba(255, 255, 255, 0.11)) 50%, transparent 100%)`,
  },
});

/**
 * A soft band of light crossing a surface whose content is on its way. Born
 * as the discovery skeleton's plate shine — the card a wire drop is about to
 * become — and reused wherever a card is still loading what it will show: a
 * render descriptor, a map's first tiles, a scan's first page. The host fills
 * the nearest positioned ancestor, and the band sweeps inside it.
 */
export function PlateShine({
  tone = "accent",
  ...rest
}: React.ComponentPropsWithRef<"span"> & { tone?: "accent" | "surface" }) {
  return (
    <span aria-hidden="true" data-plate-shine="true" {...stylex.props(s.host)}>
      <span
        {...stylex.props(s.band, tone === "surface" && s.surface)}
        {...rest}
      />
    </span>
  );
}
