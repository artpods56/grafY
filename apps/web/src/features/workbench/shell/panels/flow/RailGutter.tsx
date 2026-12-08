"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

import { FlowMark, type FlowMarkKind, type FlowMarkState } from "./FlowMark";
import type { SpineLane } from "../steps/steps-model";

export type { SpineLane };

export const EMPTY_SPINE_LANE: SpineLane = {
  above: false,
  below: false,
  busIn: false,
  busOut: false,
  busThrough: false,
};

const flowDash = stylex.keyframes({
  from: { strokeDashoffset: "10" },
  to: { strokeDashoffset: "0" },
});

const s = stylex.create({
  gutter: {
    position: "relative",
    width: "20px",
    alignSelf: "stretch",
    flexShrink: 0,
    pointerEvents: "none",
  },
  line: {
    position: "absolute",
    width: "1px",
    backgroundColor: tokens.colorBorderStrong,
  },
  above: {
    left: "10px",
    top: 0,
    height: "var(--rail-anchor, 16px)",
  },
  below: {
    left: "10px",
    top: "var(--rail-anchor, 16px)",
    bottom: 0,
  },
  busThrough: {
    left: "3px",
    top: 0,
    bottom: 0,
  },
  busAbove: {
    left: "3px",
    top: 0,
    height: "calc(var(--rail-anchor, 16px) - 5px)",
  },
  busBelow: {
    left: "3px",
    top: "calc(var(--rail-anchor, 16px) + 5px)",
    bottom: 0,
  },
  flowingAbove: {
    position: "absolute",
    left: "9px",
    top: 0,
    width: "3px",
    height: "var(--rail-anchor, 16px)",
    overflow: "visible",
  },
  flowingStroke: {
    stroke: tokens.colorInfo,
    animationName: flowDash,
    animationDuration: "900ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
    "@media (prefers-reduced-motion: reduce)": { animationName: "none" },
  },
  elbowSvg: {
    position: "absolute",
    left: "3px",
    width: "8px",
    height: "8px",
    overflow: "visible",
  },
  elbowIn: {
    top: "calc(var(--rail-anchor, 16px) - 7px)",
  },
  elbowOut: {
    top: "var(--rail-anchor, 16px)",
  },
  elbowStroke: {
    fill: "none",
    stroke: tokens.colorBorderStrong,
  },
  marker: {
    position: "absolute",
    left: "10.5px",
    top: "var(--rail-anchor, 16px)",
    transform: "translate(-50%, -50%)",
    display: "inline-flex",
  },
  /* Child sub-row rail (outputs under a step, or pages under a file stack).
   * Shares the exact 20px width and x=3/x=10 lanes with `RailGutter`. */
  childGutter: {
    position: "relative",
    width: "20px",
    alignSelf: "stretch",
    flexShrink: 0,
    pointerEvents: "none",
  },
  childTrunkFull: {
    left: "10px",
    top: 0,
    bottom: 0,
    backgroundColor: tokens.colorBorderStrong,
  },
  childTrunkHalf: {
    left: "10px",
    top: 0,
    height: "calc(round(down, 50%, 1px) - 4px)",
    backgroundColor: tokens.colorBorderStrong,
  },
  childElbow: {
    position: "absolute",
    left: "10px",
    top: "calc(round(down, 50%, 1px) - 5px)",
    width: "9px",
    height: "6px",
    overflow: "visible",
  },
  childElbowStroke: {
    fill: "none",
    stroke: tokens.colorBorderStrong,
  },
});

/**
 * Zero-measurement DAG spine cell for one row group. Vertical runs are 1px
 * stretched divs anchored at `--rail-anchor`, so variable row heights,
 * wrapped titles and expanded outputs never desync the connectors.
 */
export function RailGutter({
  lane,
  kind,
  state,
  hasChildren = false,
  markLabel,
}: {
  readonly lane: SpineLane;
  readonly kind: FlowMarkKind;
  readonly state: FlowMarkState;
  readonly hasChildren?: boolean;
  readonly markLabel?: string;
}) {
  const showBusFull = lane.busThrough;
  const showBusAbove = !showBusFull && lane.busIn;
  const showBusBelow = !showBusFull && lane.busOut;
  const showBelow = lane.below || hasChildren;
  const flowing = lane.above && state === "working";

  return (
    <span
      aria-hidden={markLabel ? undefined : true}
      {...stylex.props(s.gutter)}
    >
      {showBusFull ? <span {...stylex.props(s.line, s.busThrough)} /> : null}
      {showBusAbove ? <span {...stylex.props(s.line, s.busAbove)} /> : null}
      {showBusBelow ? <span {...stylex.props(s.line, s.busBelow)} /> : null}
      {lane.above ? (
        flowing ? (
          <svg
            aria-hidden="true"
            preserveAspectRatio="none"
            viewBox="0 0 3 20"
            {...stylex.props(s.flowingAbove)}
          >
            <line
              x1="1.5"
              y1="0"
              x2="1.5"
              y2="20"
              strokeWidth="1.5"
              strokeDasharray="3 2"
              vectorEffect="non-scaling-stroke"
              {...stylex.props(s.flowingStroke)}
            />
          </svg>
        ) : (
          <span {...stylex.props(s.line, s.above)} />
        )
      ) : null}
      {showBelow ? <span {...stylex.props(s.line, s.below)} /> : null}
      {lane.busIn ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 8 8"
          {...stylex.props(s.elbowSvg, s.elbowIn)}
        >
          <path
            d="M 0.5 0 V 3.5 Q 0.5 7.5 4.5 7.5 H 7.5"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
            {...stylex.props(s.elbowStroke)}
          />
        </svg>
      ) : null}
      {lane.busOut ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 8 8"
          {...stylex.props(s.elbowSvg, s.elbowOut)}
        >
          <path
            d="M 7.5 0.5 H 4.5 Q 0.5 0.5 0.5 4.5 V 8"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
            {...stylex.props(s.elbowStroke)}
          />
        </svg>
      ) : null}
      <span {...stylex.props(s.marker)}>
        <FlowMark kind={kind} state={state} label={markLabel} />
      </span>
    </span>
  );
}

/**
 * Rail gutter for child rows nested under a step (outputs) or a file stack
 * (pages). Shares x=3 (bus) and x=10 (main spine) so lines align pixel-for-pixel.
 */
export function ChildRailGutter({
  last,
  spineThrough = false,
  busThrough = false,
}: {
  readonly last: boolean;
  readonly spineThrough?: boolean;
  readonly busThrough?: boolean;
}) {
  const fullTrunk = spineThrough || !last;
  return (
    <span aria-hidden="true" {...stylex.props(s.childGutter)}>
      {busThrough ? <span {...stylex.props(s.line, s.busThrough)} /> : null}
      <span
        {...stylex.props(
          s.line,
          fullTrunk ? s.childTrunkFull : s.childTrunkHalf,
        )}
      />
      <svg aria-hidden="true" viewBox="0 0 9 6" {...stylex.props(s.childElbow)}>
        <path
          d="M 0.5 0 V 2 Q 0.5 5.5 4 5.5 H 9"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
          {...stylex.props(s.childElbowStroke)}
        />
      </svg>
    </span>
  );
}
