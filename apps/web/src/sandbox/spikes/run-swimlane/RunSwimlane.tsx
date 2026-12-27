"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";
import {
  RunChart,
  describe,
  type SwimlaneLayout,
} from "@/features/workbench/shell/panels/runs/RunChart";
export type { SwimlaneLayout } from "@/features/workbench/shell/panels/runs/RunChart";
import { Progress } from "@/components/ui/progress";
import { formatDuration, formatElapsed } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  runEnd,
  STEPS,
  stepsAt,
  type FixtureStep,
  type Scenario,
} from "./fixture";
import {
  placeSteps,
  type PlacedStep,
} from "@/features/workbench/shell/panels/runs/run-swimlane-model";
const BY_ID = new Map(STEPS.map((step) => [step.id, step]));

const s = stylex.create({
  card: {
    display: "grid",
    // Without a floor of 0 the timeline would widen the card that measures it.
    gridTemplateColumns: "minmax(0, 1fr)",
    minWidth: 0,
    color: tokens.colorText,
  },
  header: {
    display: "grid",
    gridTemplateColumns: "14px minmax(0, 1fr) 56px",
    columnGap: "6px",
    rowGap: "3px",
    alignItems: "center",
    minWidth: 0,
    minHeight: "52px",
    margin: 0,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover": tokens.colorHover },
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    textAlign: "start",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    borderRadius: tokens.radiusSm,
  },

  meta: {
    gridColumn: "2 / -1",
    display: "flex",
    gap: tokens.space2,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: "16px",
    fontVariantNumeric: "tabular-nums",
  },
  progress: { paddingInline: "28px 8px", paddingBottom: tokens.space1 },
  details: { minWidth: 0, paddingBlock: "4px 12px" },
  chevron: {
    color: tokens.colorMuted,
    transitionProperty: "transform",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  open: { transform: "rotate(90deg)" },
  ellipsis: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  title: { fontWeight: 600, color: tokens.colorTextEmphasis },
  figure: {
    textAlign: "end",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
  active: {
    whiteSpace: "nowrap",
    color: tokens.colorTextEmphasis,
    fontWeight: 500,
  },
  danger: { color: tokens.colorDanger },
  picked: {
    margin: 0,
    paddingInline: "28px 8px",
    fontSize: tokens.fontSizeXs,
    lineHeight: "16px",
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  pickedName: { color: tokens.colorTextEmphasis, fontWeight: 500 },
});

function pagesRead(step: FixtureStep, placed: PlacedStep | undefined): number {
  if (!step.pages || !placed || placed.status === "waiting") return 0;
  const share = (placed.reached - step.start) / (step.end - step.start);
  return Math.min(step.pages, Math.floor(share * step.pages));
}

/** One Run as a row that opens into its timeline. `clock` may run past the end. */
export function RunSwimlane({
  scenario,
  clock,
  layout,
  when,
}: {
  readonly when?: string;
  readonly scenario: Scenario;
  readonly clock: number;
  readonly layout: SwimlaneLayout;
}) {
  const [open, setOpen] = React.useState(!when);
  const [picked, setPicked] = React.useState<string | null>(null);
  const chartId = React.useId();

  const end = runEnd(scenario);
  const over = clock >= end;
  const now = Math.min(clock, end);
  const steps = stepsAt(scenario, now);
  const placed = placeSteps(steps, now, over);
  const byId = new Map(placed.map((step) => [step.id, step]));
  const done = placed.filter(({ status }) => status === "done").length;
  const failed = placed.find(({ status }) => status === "failed");
  const running = placed.filter(({ status }) => status === "running");
  const plannedEnd = Math.max(...placed.map((step) => step.end));
  const knowsRest = placed.length === steps.length;
  const mapped = STEPS.find((step) => step.pages);
  const pages = mapped ? pagesRead(mapped, byId.get(mapped.id)) : 0;
  const pickedStep = picked ? byId.get(picked) : undefined;

  return (
    <div {...stylex.props(s.card)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? chartId : undefined}
        {...stylex.props(s.header)}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          size={14}
          aria-hidden="true"
          {...stylex.props(s.chevron, open && s.open)}
        />
        <span {...stylex.props(s.title, s.ellipsis)}>Places on old maps</span>
        <span {...stylex.props(s.figure, !over && s.active)}>
          {over ? formatDuration(end) : formatElapsed(now)}
        </span>
        <span {...stylex.props(s.meta)}>
          <span
            {...stylex.props(!over && s.active, Boolean(failed) && s.danger)}
          >
            {failed ? "Failed" : over ? "Done" : "Working"} {done}/
            {steps.length}
          </span>
          <span {...stylex.props(s.ellipsis)}>
            {when ??
              (failed
                ? failed.title
                : over
                  ? "Just now"
                  : running.map((step) => step.title).join(", "))}
          </span>
        </span>
      </button>
      {!over ? (
        <div {...stylex.props(s.progress)}>
          <Progress
            value={done}
            max={steps.length}
            tone="info"
            label="Steps finished"
            valueText={`${done} of ${steps.length} steps`}
          />
        </div>
      ) : null}
      {open ? (
        <div id={chartId} {...stylex.props(s.details)}>
          <RunChart
            plan={STEPS}
            appearance={BY_ID}
            steps={placed}
            layout={layout}
            now={now}
            sinceEnd={clock - end}
            plannedEnd={plannedEnd}
            knowsRest={knowsRest}
            picked={picked}
            onPick={(id) => setPicked(picked === id ? null : id)}
          />
          {pickedStep ? (
            <p role="status" {...stylex.props(s.picked)}>
              <span {...stylex.props(s.pickedName)}>{pickedStep.title}</span>{" "}
              {describe(pickedStep)}
            </p>
          ) : (
            <p {...stylex.props(s.picked)}>
              {failed ? (
                <span {...stylex.props(s.danger)}>{failed.title} failed</span>
              ) : mapped ? (
                `${pages} of ${mapped.pages} pages`
              ) : null}
              {!over && knowsRest
                ? ` · About ${formatElapsed(plannedEnd - now + 999)} left`
                : null}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
