"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { useNodeProgress } from "../../cell-canvas/use-node-progress";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * Where a pane's node stands. `fresh` has a result that matches its inputs and
 * settings; `stale` has one that no longer does; `idle` has never run.
 */
export type PaneRunState =
  "fresh" | "stale" | "queued" | "running" | "failed" | "idle";

/** The newest progress frame of a running node. */
export interface PaneRunProgress {
  readonly current: number | null;
  readonly total: number | null;
  readonly latestMessage?: string | null;
}

export interface PaneRunStatusControlProps {
  readonly nodeId?: string;
  readonly state: PaneRunState;
  readonly progress?: PaneRunProgress | null;
  readonly canStartRun: boolean;
  readonly canCancelRun: boolean;
  readonly onRunNode?: () => void;
  readonly onCancelRun?: () => void;
  /** Optional label override for the Run button (e.g. "Run step"). */
  readonly runLabel?: string;
  /**
   * Why the result is out of date, when known ("Out of date: from before your
   * saved decisions"): the marker's tooltip and accessible name.
   */
  readonly staleReason?: string | null;
  /**
   * A result pane keeps its local refresh in the pane's `⋯` menu: the header
   * then marks a stale result without a button. The step's own config pane
   * keeps its Run button.
   */
  readonly runInMenu?: boolean;
}

/**
 * The words for a node's run state, counted when the run reports a count:
 * `Working 12/145`, `Working 12`, `Running…`, `Queued`.
 */
export function formatPaneRunProgress(
  state: PaneRunState,
  progress?: PaneRunProgress | null,
): string {
  switch (state) {
    case "queued":
      return "Queued";
    case "running": {
      const current = progress?.current ?? null;
      const total = progress?.total ?? null;
      if (current === null) return "Running…";
      if (total !== null && total > 0) return `Working ${current}/${total}`;
      return `Working ${current}`;
    }
    case "stale":
      return "Out of date";
    case "failed":
      return "Failed";
    case "fresh":
      return "Up to date";
    case "idle":
      return "Not run yet";
  }
}

const pulse = stylex.keyframes({
  "0%": { opacity: 1, transform: "scale(1)" },
  "50%": { opacity: 0.35, transform: "scale(0.7)" },
  "100%": { opacity: 1, transform: "scale(1)" },
});

const s = stylex.create({
  cluster: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
  },
  // A mark and a line of text, not a badge: the header stays a row of words.
  status: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    paddingInline: tokens.space1,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  text: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  dot: {
    flexShrink: 0,
    width: 7,
    height: 7,
    borderRadius: "50%",
  },
  dotRunning: {
    backgroundColor: tokens.colorAccent,
    animationName: {
      default: pulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.4s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  // Waiting is hollow: the ring is there, the work is not yet.
  dotQueued: {
    boxShadow: `inset 0 0 0 1.5px ${tokens.colorSubtle}`,
  },
  dotStale: {
    backgroundColor: tokens.colorWarning,
  },
  staleText: {
    color: tokens.colorText,
  },
});

/**
 * A pane header's run control. Quiet while the result is current; a live mark
 * and a count while the node runs, with Stop; an `Out of date` mark saying why
 * (with Run, unless the pane keeps it in its menu) once the result is out of
 * date; Retry after a failure.
 */
export function PaneRunStatusControl({
  state,
  nodeId,
  progress: fallback,
  canStartRun,
  canCancelRun,
  onRunNode,
  onCancelRun,
  runLabel,
  staleReason,
  runInMenu = false,
}: PaneRunStatusControlProps) {
  const progress = useNodeProgress(nodeId) ?? fallback;
  if (state === "fresh" || state === "idle") return null;

  if (state === "running" || state === "queued") {
    const label = formatPaneRunProgress(state, progress);
    const detail = progress?.latestMessage?.trim() || undefined;
    return (
      <span {...stylex.props(s.cluster)}>
        <span
          role="status"
          aria-live="polite"
          title={detail}
          data-pane-run-status={state}
          {...stylex.props(s.status)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(
              s.dot,
              state === "running" ? s.dotRunning : s.dotQueued,
            )}
          />
          <span {...stylex.props(s.text)}>{label}</span>
        </span>
        {canCancelRun && onCancelRun ? (
          <Button size="xs" variant="ghost" onClick={onCancelRun}>
            Stop
          </Button>
        ) : null}
      </span>
    );
  }

  const disabled = !canStartRun || !onRunNode;
  if (state === "stale" && runInMenu) {
    const why = staleReason?.trim() || formatPaneRunProgress(state);
    return (
      <Tooltip label={why}>
        <span
          role="status"
          tabIndex={0}
          aria-label={why}
          data-pane-run-status="stale"
          {...stylex.props(s.status, s.staleText)}
        >
          <span aria-hidden="true" {...stylex.props(s.dot, s.dotStale)} />
          <span {...stylex.props(s.text)}>{formatPaneRunProgress(state)}</span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Button
      title={state === "stale" ? (staleReason ?? undefined) : undefined}
      size="xs"
      variant={state === "failed" ? "danger" : "secondary"}
      disabled={disabled}
      onClick={onRunNode}
      data-pane-run-status={state}
    >
      {state === "failed" ? "Retry" : (runLabel ?? "Run")}
    </Button>
  );
}
