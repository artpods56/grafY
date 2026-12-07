"use client";

import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

import type { StepChip, StepNodeKind } from "../steps/steps-model";

export type FlowMarkKind = Exclude<StepNodeKind, "engine">;
export type FlowMarkState = StepChip;

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const s = stylex.create({
  root: {
    flexShrink: 0,
    display: "inline-grid",
    placeItems: "center",
    width: "16px",
    height: "16px",
  },
  svg: {
    display: "block",
    overflow: "visible",
  },
  backing: {
    fill: tokens.colorSurface,
  },
  haloFailed: {
    fill: tokens.colorDangerHover,
  },
  upToDate: {
    fill: tokens.colorSuccess,
    stroke: tokens.colorSuccess,
  },
  outOfDate: {
    fill: tokens.colorWarning,
    stroke: tokens.colorWarning,
  },
  notRun: {
    fill: tokens.colorSurface,
    stroke: tokens.colorSubtle,
  },
  waiting: {
    fill: tokens.colorSurface,
    stroke: tokens.colorInfo,
  },
  working: {
    fill: tokens.colorInfo,
    stroke: tokens.colorInfo,
  },
  failed: {
    fill: tokens.colorDanger,
    stroke: tokens.colorDanger,
  },
  loading: {
    fill: tokens.colorSurface,
    stroke: tokens.colorBorderStrong,
  },
  inputShape: {
    fill: tokens.colorSurface,
    stroke: tokens.colorMuted,
  },
  outputShape: {
    fill: tokens.colorMuted,
    stroke: tokens.colorMuted,
  },
  workingRing: {
    fill: "none",
    stroke: tokens.colorInfo,
    transformOrigin: "8px 8px",
    animationName: spin,
    animationDuration: "900ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
    "@media (prefers-reduced-motion: reduce)": { animationName: "none" },
  },
});

const STATE_STYLE: Record<FlowMarkState, keyof typeof s> = {
  upToDate: "upToDate",
  outOfDate: "outOfDate",
  notRun: "notRun",
  waiting: "waiting",
  working: "working",
  failed: "failed",
  loading: "loading",
};

/**
 * Unified 16px flow marker shared across Steps, Runs and Files.
 * Uses StyleX stroke/fill properties so `light-dark()` resolves in both themes.
 */
export function FlowMark({
  kind = "step",
  state,
  label,
}: {
  readonly kind?: FlowMarkKind;
  readonly state: FlowMarkState;
  /** Accessible label when the mark stands alone without adjacent status text. */
  readonly label?: string;
}) {
  const toneStyle =
    kind === "input"
      ? s.inputShape
      : kind === "output"
        ? s.outputShape
        : s[STATE_STYLE[state]];
  const dashed = kind !== "input" && kind !== "output" && state === "waiting";
  const showFailedHalo =
    kind !== "input" && kind !== "output" && state === "failed";
  const showWorkingRing =
    kind !== "input" && kind !== "output" && state === "working";

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
      data-flow-mark={`${kind}:${state}`}
      {...stylex.props(s.root)}
    >
      <svg
        width={16}
        height={16}
        viewBox="0 0 16 16"
        aria-hidden="true"
        {...stylex.props(s.svg)}
      >
        {showFailedHalo ? (
          <circle cx="8" cy="8" r="6" {...stylex.props(s.haloFailed)} />
        ) : (
          <circle cx="8" cy="8" r="5" {...stylex.props(s.backing)} />
        )}
        {showWorkingRing ? (
          <path
            d="M 8 2.5 A 5.5 5.5 0 1 1 2.5 8"
            strokeWidth="1.5"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            {...stylex.props(s.workingRing)}
          />
        ) : null}
        {kind === "call" ? (
          <path
            d="M 8 3.6 L 12.4 8 L 8 12.4 L 3.6 8 Z"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeDasharray={dashed ? "2 2" : undefined}
            vectorEffect="non-scaling-stroke"
            {...stylex.props(toneStyle)}
          />
        ) : kind === "input" || kind === "output" ? (
          <rect
            x="4.5"
            y="4.5"
            width="7"
            height="7"
            rx="1.75"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
            {...stylex.props(toneStyle)}
          />
        ) : (
          <circle
            cx="8"
            cy="8"
            r="3.5"
            strokeWidth="1.5"
            strokeDasharray={dashed ? "2 2" : undefined}
            vectorEffect="non-scaling-stroke"
            {...stylex.props(toneStyle)}
          />
        )}
      </svg>
    </span>
  );
}
