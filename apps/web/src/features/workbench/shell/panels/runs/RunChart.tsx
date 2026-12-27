"use client";

import * as React from "react";
import { Button as BaseButton } from "@base-ui/react/button";
import * as stylex from "@stylexjs/stylex";
import {
  Box,
  CircleX,
  FileText,
  CircleStop,
  Crosshair,
  Image as ImageIcon,
  Map as MapIcon,
  ScanText,
  Sparkles,
  Table2,
} from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { pipePath } from "@/features/workbench/cell-canvas/pipe-path";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { formatDuration, formatElapsed, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  assignLanes,
  clockLabel,
  pipePoints,
  timeTicks,
  type PlacedStep,
} from "./run-swimlane-model";

export type SwimlaneLayout = "lanes" | "steps";

const BAR = 26;
const PAD = 5;
const ROW = 36;
const AXIS = 24;
const GAP = 8;
/** Space for the focus ring and axis labels. */
const INSET = 14;
/** Where the clock line rests while the view follows it. */
const FOLLOW_AT = 0.64;
export const SETTLE_MS = 750;
const s = stylex.create({
  danger: { color: tokens.colorDanger },
  ellipsis: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  chart: {
    position: "relative",
    marginInline: "0px",
    maxHeight: "min(48vh, 480px)",
    overflowY: "auto",
    overflowX: "hidden",
  },
  viewport: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    overflowX: "auto",
    overflowY: "hidden",
    overscrollBehaviorX: "contain",
    scrollbarWidth: "thin",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  world: { position: "relative" },
  tick: {
    position: "absolute",
    top: 0,
    bottom: 0,
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: `color-mix(in srgb, ${tokens.colorDivider} 55%, transparent)`,
    paddingInlineStart: "6px",
    paddingTop: "4px",
    fontSize: "10px",
    lineHeight: "14px",
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  pipes: {
    position: "absolute",
    inset: 0,
    overflow: "visible",
    pointerEvents: "none",
  },
  link: {
    stroke: tokens.colorBorderStrong,
    opacity: 0.8,
    transitionProperty: "stroke,opacity",
    transitionDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  highlighted: {
    stroke: tokens.colorTextEmphasis,
    opacity: 1,
    strokeWidth: 1.5,
  },
  now: {
    position: "absolute",
    top: "20px",
    bottom: 0,
    width: "1px",
    backgroundColor: tokens.colorInfo,
    pointerEvents: "none",
  },
  nowDot: {
    position: "absolute",
    top: "-3px",
    left: "-2px",
    width: "5px",
    height: "5px",
    boxShadow: `0 0 0 3px ${tokens.colorInfoSoft}`,
    borderRadius: "50%",
    backgroundColor: tokens.colorInfo,
  },
  step: {
    position: "absolute",
    height: `${ROW - 2}px`,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorMuted,
    fontFamily: "inherit",
    textAlign: "start",
    cursor: "pointer",
    borderRadius: tokens.radiusSm,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  bar: {
    position: "absolute",
    left: 0,
    top: `${PAD}px`,
    height: `${BAR}px`,
    width: "100%",
    borderRadius: tokens.radiusMd,
    overflow: "hidden",
    backgroundColor: tokens.colorSurface,
    boxShadow: "0 1px 2px light-dark(rgb(0 0 0 / 0.08),rgb(0 0 0 / 0.25))",
    transitionProperty: "transform,box-shadow",
    transitionDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  raised: {
    transform: {
      default: "translateY(-1px)",
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    boxShadow: "0 2px 5px light-dark(rgb(0 0 0 / 0.14),rgb(0 0 0 / 0.4))",
  },
  selected: {
    outline: `1px solid ${tokens.colorTextEmphasis}`,
    outlineOffset: "2px",
  },
  track: {
    position: "absolute",
    inset: 0,
    backgroundColor: tokens.colorDivider,
    opacity: 0.6,
  },
  fill: {
    position: "absolute",
    insetBlock: 0,
    left: 0,
    opacity: 0.22,
    transitionProperty: "opacity",
    transitionDuration: {
      default: "180ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  strong: { opacity: 0.42 },
  face: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "5px",
    paddingInline: "6px",
    borderRadius: "inherit",
    backgroundImage:
      "linear-gradient(180deg, light-dark(rgb(255 255 255 / 0.3),rgb(255 255 255 / 0.08)),transparent 75%)",
    boxShadow:
      "inset 0 0 0 1px light-dark(rgb(0 0 0 / 0.065),rgb(255 255 255 / 0.1)), inset 0 2px 0 light-dark(rgb(255 255 255 / 0.55),rgb(255 255 255 / 0.06))",
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  live: { color: tokens.colorTextEmphasis, fontWeight: 600 },
  waiting: { color: tokens.colorMuted },
  icon: { flexShrink: 0 },
  edge: {
    position: "absolute",
    insetBlock: 0,
    width: "2px",
    backgroundColor: tokens.colorInfo,
  },
  back: {
    position: "absolute",
    top: 0,
    right: 0,
    zIndex: 3,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorBg,
  },
});
/** The icon the canvas gives the step's family. */
const FAMILY_ICON = {
  image: ImageIcon,
  ocr: ScanText,
  text: FileText,
  gis: MapIcon,
  llm: Sparkles,
  table: Table2,
  other: Box,
};
export interface StepAppearance {
  readonly family: keyof typeof FAMILY_ICON;
  readonly shortTitle: string;
  readonly output: { readonly typeId: string };
}

function outputColor(step: StepAppearance): string {
  return artifactTypeColor(step.output.typeId, tokens.colorMuted);
}

function useWidth() {
  const ref = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function mix(from: number, to: number, share: number) {
  return from + (to - from) * share;
}

/** What a bar says when it is picked or read aloud. */
export function describe(step: PlacedStep): string {
  const length = formatDuration(step.reached - step.start);
  if (step.status === "waiting")
    return t("runs.timeline.estimate", {
      duration: formatDuration(step.end - step.start),
    });
  if (step.status === "running")
    return t("runs.timeline.working", {
      duration: formatElapsed(step.reached - step.start),
    });
  const status =
    step.status === "failed"
      ? t("runs.status.failed")
      : step.status === "stopped"
        ? t("runs.status.stopped")
        : t("runs.status.done");
  return t("runs.timeline.detail", {
    status,
    duration: length,
    start: formatDuration(step.start),
  });
}

export function RunChart({
  plan,
  appearance,
  steps,
  layout,
  now,
  sinceEnd,
  plannedEnd,
  knowsRest,
  picked,
  onPick,
}: {
  readonly plan: readonly { id: string; needs: readonly string[] }[];
  readonly appearance: ReadonlyMap<string, StepAppearance>;
  readonly steps: readonly PlacedStep[];
  readonly layout: SwimlaneLayout;
  readonly now: number;
  /** Negative while the Run works. */
  readonly sinceEnd: number;
  readonly plannedEnd: number;
  readonly knowsRest: boolean;
  readonly picked: string | null;
  readonly onPick: (id: string) => void;
}) {
  const [viewport, width] = useWidth();
  const [following, setFollowing] = React.useState(true);

  const lanes = React.useMemo(
    () =>
      layout === "lanes"
        ? assignLanes(plan)
        : new Map(plan.map((step, index) => [step.id, index])),
    [layout, plan],
  );
  const [hovered, setHovered] = React.useState<string | null>(null);
  const [focused, setFocused] = React.useState<string | null>(null);
  const highlight = hovered ?? focused ?? picked;

  // A working Run shows a window around the clock. Once over, it eases out to
  // the whole Run.
  const settled = Math.min(1, Math.max(0, sinceEnd / SETTLE_MS));
  const eased = 1 - (1 - settled) ** 3;
  const shown = knowsRest
    ? Math.max(1000, plannedEnd * 0.55)
    : Math.max(3000, now / FOLLOW_AT);
  const pxPerMs = mix(
    width / shown,
    Math.max(0, width - INSET - 24) / Math.max(1, plannedEnd),
    eased,
  );
  const x = (ms: number) => ms * pxPerMs;
  const worldWidth = Math.max(
    width,
    x(plannedEnd) + INSET + mix(28, 24, eased),
  );
  const followLeft = Math.max(0, x(now) - width * FOLLOW_AT) * (1 - eased);

  React.useLayoutEffect(() => {
    if (following) viewport.current?.scrollTo?.({ left: followLeft });
  }, [followLeft, following, viewport]);

  // Nothing has a place until the panel is measured.
  const drawn = width > 0 ? steps : [];
  const left = (step: PlacedStep) => x(step.start) + INSET + GAP / 2;
  const right = (step: PlacedStep) =>
    Math.max(left(step) + 24, x(step.end) + INSET - GAP / 2);
  // Keep tiny intervals selectable even if consecutive steps finish in one pixel.
  const displayLanes = new Map<string, number>();
  const ends = new Map<number, number>();
  for (const step of steps) {
    let lane = lanes.get(step.id) ?? 0;
    while ((ends.get(lane) ?? 0) > left(step)) lane++;
    ends.set(lane, right(step) + 2);
    displayLanes.set(step.id, lane);
  }
  const rows =
    Math.max(0, ...steps.map((step) => displayLanes.get(step.id) ?? 0)) + 1;
  const height = AXIS + rows * ROW + 6;
  const top = (id: string) => AXIS + (displayLanes.get(id) ?? 0) * ROW;
  const barY = (id: string) => top(id) + PAD + BAR / 2;
  const byId = new Map(drawn.map((step) => [step.id, step]));
  const links = drawn.flatMap((step) =>
    step.needs.flatMap((need) => {
      const source = byId.get(need);
      if (!source || right(source) > left(step)) return [];
      const points = pipePoints(
        { x: right(source), y: barY(need) },
        { x: left(step), y: barY(step.id) },
        left(step),
        GAP,
      );
      return [
        {
          key: need + "-" + step.id,
          path: pipePath(points, 3),
          active: highlight === need || highlight === step.id,
        },
      ];
    }),
  );
  const release = () => setFollowing(false);

  return (
    <div {...stylex.props(s.chart)}>
      <div
        ref={viewport}
        role="group"
        aria-label={t("runs.timeline.label")}
        tabIndex={0}
        {...stylex.props(s.viewport)}
        onWheel={(event) => {
          if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) release();
        }}
        onTouchMove={release}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) release();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight")
            release();
        }}
      >
        <div style={{ width: worldWidth, height }} {...stylex.props(s.world)}>
          {width > 0
            ? timeTicks(
                pxPerMs,
                (worldWidth - INSET - 26) / pxPerMs,
                56,
                plannedEnd >= 5000 ? 1 : 0,
              ).map((ms) => (
                <span
                  key={ms}
                  aria-hidden="true"
                  style={{ left: x(ms) + INSET }}
                  {...stylex.props(s.tick)}
                >
                  {plannedEnd < 5000 ? formatDuration(ms) : clockLabel(ms)}
                </span>
              ))
            : null}
          <svg
            aria-hidden="true"
            width={worldWidth}
            height={height}
            {...stylex.props(s.pipes)}
          >
            {links.map((link) => (
              <path
                key={link.key}
                d={link.path}
                fill="none"
                {...stylex.props(s.link, link.active && s.highlighted)}
              />
            ))}
          </svg>
          {width > 0 && sinceEnd < 0 ? (
            <span
              aria-hidden="true"
              style={{ left: x(now) + INSET }}
              {...stylex.props(s.now)}
            >
              <span {...stylex.props(s.nowDot)} />
            </span>
          ) : null}
          {drawn.map((step) => {
            const look = appearance.get(step.id);
            if (!look) return null;
            const Icon =
              step.status === "failed"
                ? CircleX
                : step.status === "stopped"
                  ? CircleStop
                  : FAMILY_ICON[look.family];
            const from = left(step);
            const barWidth = right(step) - from;
            const waiting = step.status === "waiting";
            const working = step.status === "running";
            const reached = working
              ? Math.min(barWidth, x(step.reached) + INSET - from)
              : barWidth;
            const emphasized =
              working ||
              picked === step.id ||
              highlight === step.id ||
              step.status === "failed";
            const picks = picked === step.id;
            const label =
              barWidth >= step.title.length * 6 + 34
                ? step.title
                : look.shortTitle;
            const color =
              step.status === "failed" ? tokens.colorDanger : outputColor(look);
            return (
              <BaseButton
                key={step.id}
                type="button"
                title={step.title + " · " + describe(step)}
                onPointerEnter={() => setHovered(step.id)}
                onPointerLeave={() => setHovered(null)}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible")) release();
                  setFocused(step.id);
                }}
                onBlur={() => setFocused(null)}
                aria-label={`${step.title}. ${describe(step)}`}
                aria-pressed={picks}
                style={{ left: from, width: barWidth, top: top(step.id) }}
                {...stylex.props(s.step)}
                onClick={() => onPick(step.id)}
              >
                <span
                  {...stylex.props(
                    s.bar,
                    highlight === step.id && s.raised,
                    picks && s.selected,
                  )}
                >
                  {(waiting || working) && <span {...stylex.props(s.track)} />}
                  {!waiting && (
                    <span
                      style={{
                        width: Math.max(1, reached),
                        backgroundColor: color,
                      }}
                      {...stylex.props(s.fill, emphasized && s.strong)}
                    />
                  )}
                  {working && reached > 0 && reached < barWidth && (
                    <span
                      style={{ left: reached - 1 }}
                      {...stylex.props(s.edge)}
                    />
                  )}
                  <span
                    {...stylex.props(
                      s.face,
                      working && s.live,
                      waiting && s.waiting,
                      step.status === "failed" && s.danger,
                    )}
                  >
                    {barWidth >= 12 && (
                      <Icon
                        size={13}
                        aria-hidden="true"
                        {...stylex.props(s.icon)}
                      />
                    )}
                    {barWidth >= 49 && (
                      <span {...stylex.props(s.ellipsis)}>{label}</span>
                    )}
                  </span>
                </span>
              </BaseButton>
            );
          })}
        </div>
      </div>
      {!following && sinceEnd < 0 ? (
        <IconButton
          size="xs"
          label={t("runs.timeline.follow")}
          xstyle={s.back}
          onClick={() => setFollowing(true)}
        >
          <Crosshair size={13} />
        </IconButton>
      ) : null}
    </div>
  );
}
