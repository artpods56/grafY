"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useSearchParams } from "next/navigation";
import { Pause, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
} from "@/features/workbench/shell/layout/frame-layout";
import { useMediaQuery } from "@/hooks/use-media-query";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { SandboxShell } from "../../SandboxShell";
import { runEnd, type Scenario } from "./fixture";
import { RunSwimlane, type SwimlaneLayout } from "./RunSwimlane";
import { clockLabel } from "@/features/workbench/shell/panels/runs/run-swimlane-model";

/**
 * A Run's steps on a time axis, for the Runs panel. Made-up timings: today the
 * API records when a step finished, never when it started.
 *
 * `?scenario=live|first|failed|finished&at=<seconds>&width=<px>`; `at` pauses.
 */

const SCENARIOS: readonly { id: Scenario; label: string }[] = [
  { id: "live", label: "Working" },
  { id: "first", label: "First run, no past times" },
  { id: "failed", label: "Failed" },
  { id: "finished", label: "Finished" },
];

const LAYOUTS: readonly { id: SwimlaneLayout; title: string }[] = [
  { id: "lanes", title: "Parallel lanes" },
  { id: "steps", title: "One row per step" },
];

/** How long a finished Run stays before the demo starts over. */
const HOLD_MS = 5000;

const s = stylex.create({
  controls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "end",
    gap: tokens.space4,
    marginBottom: tokens.space6,
  },
  slider: { width: "220px" },
  panels: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "start",
    gap: tokens.space6,
  },
  caption: {
    margin: 0,
    marginBottom: tokens.space2,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
  },
  panel: {
    maxWidth: "100%",
    boxSizing: "border-box",
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    borderRadius: tokens.radiusLg,
    boxShadow: tokens.shadowNode,

    backgroundColor: tokens.colorSurface,
  },
  column: { maxWidth: "100%" },
  heading: {
    display: "flex",
    justifyContent: "space-between",
    margin: 0,
    padding: tokens.space3,
    backgroundColor: tokens.colorBg,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    color: tokens.colorMuted,
  },
});

function startClock(scenario: Scenario): number {
  return scenario === "failed" || scenario === "finished"
    ? runEnd(scenario) + HOLD_MS
    : 0;
}

function clampWidth(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 360;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, value));
}

export function RunSwimlaneSpike() {
  const params = useSearchParams();
  const asked = SCENARIOS.find(({ id }) => id === params.get("scenario"));
  const at = params.get("at");
  const [scenario, setScenario] = React.useState<Scenario>(asked?.id ?? "live");
  const [clock, setClock] = React.useState(() =>
    at === null ? startClock(asked?.id ?? "live") : (Number(at) || 0) * 1000,
  );
  const [playing, setPlaying] = React.useState(
    at === null && startClock(asked?.id ?? "live") === 0,
  );
  const [width, setWidth] = React.useState(() =>
    clampWidth(Number(params.get("width"))),
  );
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const end = runEnd(scenario);

  React.useEffect(() => {
    if (!playing) return;
    const advance = (ms: number) =>
      setClock((clock) => (clock + ms > end + HOLD_MS ? 0 : clock + ms));
    if (still) {
      const timer = window.setInterval(() => advance(1000), 1000);
      return () => window.clearInterval(timer);
    }
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(time) {
      // A tab that slept does not skip the whole Run.
      advance(Math.min(100, Math.max(0, time - last)));
      last = time;
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [end, playing, still]);

  return (
    <SandboxShell
      title="Run timeline"
      note="Select a step for timing details. Grey segments show estimates from the previous run. Both panels use the same sample data."
      variants={SCENARIOS}
      activeVariant={scenario}
      onVariant={(id) => {
        const next = id as Scenario;
        setScenario(next);
        setClock(startClock(next));
        setPlaying(startClock(next) === 0);
      }}
    >
      <div {...stylex.props(s.controls)}>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            if (!playing && clock >= end) setClock(0);
            setPlaying(!playing);
          }}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
          {playing ? "Pause" : "Play"}
        </Button>
        <div {...stylex.props(s.slider)}>
          <Slider
            label="Time"
            value={Math.min(clock, end)}
            min={0}
            max={end}
            step={100}
            format={clockLabel}
            onValueChange={(value) => {
              setPlaying(false);
              setClock(value >= end ? end + HOLD_MS : value);
            }}
          />
        </div>
        <div {...stylex.props(s.slider)}>
          <Slider
            label="Panel width"
            value={width}
            min={PANEL_MIN_WIDTH}
            max={PANEL_MAX_WIDTH}
            step={10}
            format={(value) => `${value}px`}
            onValueChange={setWidth}
          />
        </div>
      </div>
      <div {...stylex.props(s.panels)}>
        {LAYOUTS.map(({ id, title }) => (
          <section {...stylex.props(s.column)} key={id} aria-label={title}>
            <h2 {...stylex.props(s.caption)}>{title}</h2>
            <div style={{ width }} {...stylex.props(s.panel)}>
              <h3 {...stylex.props(s.heading)}>
                <span>{clock >= end ? "Today" : "Running now"}</span>
                <span>Duration</span>
              </h3>
              <RunSwimlane
                key={scenario}
                scenario={scenario}
                clock={clock}
                layout={id}
              />
              {scenario !== "first" ? (
                <>
                  {clock < end ? (
                    <h3 {...stylex.props(s.heading)}>
                      <span>Today</span>
                      <span>Duration</span>
                    </h3>
                  ) : null}
                  <RunSwimlane
                    scenario="finished"
                    clock={runEnd("finished") + HOLD_MS}
                    layout={id}
                    when="12 min ago"
                  />
                  <RunSwimlane
                    scenario="failed"
                    clock={runEnd("failed") + HOLD_MS}
                    layout={id}
                    when="28 min ago"
                  />
                </>
              ) : null}
            </div>
          </section>
        ))}
      </div>
    </SandboxShell>
  );
}
