"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Progress as BaseProgress } from "@base-ui/react/progress";
import { tokens } from "@/lib/stylex/tokens.stylex";

export type ProgressTone = "accent" | "info" | "success" | "danger";

export type ProgressProps = {
  /** How far along, from 0 to `max`. `null` is "working, amount unknown". */
  value: number | null;
  /** The value that means done. Default 100. */
  max?: number;
  /** A 2px or 4px line across its container, or a 16px ring that sits in a row. Default "bar". */
  variant?: "bar" | "ring";
  /** The bar's thickness: "thin" is 2px (a run strip edge), "thick" 4px. Default "thin". */
  thickness?: "thin" | "thick";
  /** Default "accent". */
  tone?: ProgressTone;
  /** The accessible name, e.g. "Read document". */
  label: string;
  /** What a screen reader says for the value, e.g. "57 of 200 pages". Default the percentage. */
  valueText?: string;
  /** Plain class names added after the StyleX ones. */
  className?: string;
  /** Caller overrides made with stylex.create, applied last. */
  xstyle?: stylex.StyleXStyles;
};

const RING_SIZE = 16;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/** The share of the ring an unknown amount draws while it turns. */
const RING_INDETERMINATE_SHARE = 0.25;

const slide = stylex.keyframes({
  from: { transform: "translateX(-100%)" },
  to: { transform: "translateX(340%)" },
});

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const s = stylex.create({
  bar: {
    display: "block",
    width: "100%",
  },
  track: {
    position: "relative",
    display: "block",
    width: "100%",
    overflow: "hidden",
    borderRadius: "999px",
    backgroundColor: tokens.colorSurfaceSunken,
  },
  thin: { height: "2px" },
  thick: { height: "4px" },
  indicator: {
    display: "block",
    height: "100%",
    borderRadius: "inherit",
    transitionProperty: "width",
    transitionDuration: {
      default: "300ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "linear",
  },
  indicatorIndeterminate: {
    width: "30%",
    animationName: {
      default: slide,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.2s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  ring: {
    display: "inline-flex",
    flexShrink: 0,
    width: `${RING_SIZE}px`,
    height: `${RING_SIZE}px`,
  },
  ringSvg: {
    display: "block",
    width: "100%",
    height: "100%",
    // The arc starts at twelve o'clock.
    transform: "rotate(-90deg)",
  },
  ringSpin: {
    animationName: {
      default: spin,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  ringTrack: {
    fill: "none",
    stroke: tokens.colorBorder,
  },
  ringArc: {
    fill: "none",
    strokeLinecap: "round",
    transitionProperty: "stroke-dashoffset",
    transitionDuration: {
      default: "300ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "linear",
  },
  accentFill: { backgroundColor: tokens.colorAccent },
  infoFill: { backgroundColor: tokens.colorInfo },
  successFill: { backgroundColor: tokens.colorSuccess },
  dangerFill: { backgroundColor: tokens.colorDanger },
  accentStroke: { stroke: tokens.colorAccent },
  infoStroke: { stroke: tokens.colorInfo },
  successStroke: { stroke: tokens.colorSuccess },
  dangerStroke: { stroke: tokens.colorDanger },
});

const fills = {
  accent: s.accentFill,
  info: s.infoFill,
  success: s.successFill,
  danger: s.dangerFill,
} satisfies Record<ProgressTone, stylex.StyleXStyles>;

const strokes = {
  accent: s.accentStroke,
  info: s.infoStroke,
  success: s.successStroke,
  danger: s.dangerStroke,
} satisfies Record<ProgressTone, stylex.StyleXStyles>;

function joinClassNames(...names: Array<string | undefined>) {
  return names.filter(Boolean).join(" ") || undefined;
}

/** The finished share, from 0 to 1, or null when the amount is unknown. */
export function progressShare(
  value: number | null,
  max: number,
): number | null {
  if (value === null || !Number.isFinite(value) || !(max > 0)) return null;
  return Math.min(1, Math.max(0, value / max));
}

/**
 * Progress for a run or a batch: a thin bar across a strip or a row, or a ring
 * the size of an icon. Built on Base UI's progress, so it is a `progressbar`
 * with its value and name for assistive tech.
 */
export function Progress({
  value,
  max = 100,
  variant = "bar",
  thickness = "thin",
  tone = "accent",
  label,
  valueText,
  className,
  xstyle,
}: ProgressProps) {
  const share = progressShare(value, max);
  // The clamped value itself, not share × max, which drifts (57 → 56.999…).
  const rootValue =
    share === null || value === null ? null : Math.min(max, Math.max(0, value));
  const getAriaValueText =
    valueText === undefined ? undefined : () => valueText;

  if (variant === "ring") {
    const styled = stylex.props(s.ring, xstyle);
    const arcShare = share ?? RING_INDETERMINATE_SHARE;
    return (
      <BaseProgress.Root
        value={rootValue}
        max={max}
        aria-label={label}
        getAriaValueText={getAriaValueText}
        render={<span />}
        className={joinClassNames(styled.className, className)}
        style={styled.style}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          {...stylex.props(s.ringSvg, share === null ? s.ringSpin : null)}
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            strokeWidth={RING_STROKE}
            {...stylex.props(s.ringTrack)}
          />
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            strokeWidth={RING_STROKE}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - arcShare)}
            {...stylex.props(s.ringArc, strokes[tone])}
          />
        </svg>
      </BaseProgress.Root>
    );
  }

  const styled = stylex.props(s.bar, xstyle);
  return (
    <BaseProgress.Root
      value={rootValue}
      max={max}
      aria-label={label}
      getAriaValueText={getAriaValueText}
      className={joinClassNames(styled.className, className)}
      style={styled.style}
    >
      <BaseProgress.Track
        {...stylex.props(s.track, thickness === "thick" ? s.thick : s.thin)}
      >
        <BaseProgress.Indicator
          {...stylex.props(
            s.indicator,
            fills[tone],
            share === null ? s.indicatorIndeterminate : null,
          )}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}
