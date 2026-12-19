"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import {
  ChevronRight,
  Copy,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Square,
  X,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Progress } from "@/components/ui/progress";
import { phoneTouch } from "@/components/ui/touch-target";
import { type RunList } from "@/lib/api";
import { getInstanceHistory } from "@/lib/api/runs";
import { formatDuration, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  loadProjectRuns,
  projectRunsPageKey,
  RUNS_PAGE_SIZE,
} from "../../../execution/execution-history-query";
import type { FailureAction } from "../../run/failure-copy";
import { ColumnHeader } from "../flow/ColumnHeader";
import { FlowMark, type FlowMarkState } from "../flow/FlowMark";
import { PanelFooter } from "../flow/PanelFooter";
import { PanelHeader, PanelHeaderTab, PanelHeaderTabs } from "../panel-header";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";

import {
  changedSteps,
  runsModel,
  timelineTicks,
  type RunRow,
  type RunsScope,
  type RunTone,
} from "./runs-model";

/** The no-room fallback poll while a Run is still active (§7.3 Data). */
const ACTIVE_RUN_REFRESH_MS = 4000;

const TONE_MARK: Record<RunTone, FlowMarkState> = {
  working: "working",
  done: "upToDate",
  failed: "failed",
  stopped: "notRun",
};

const s = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  list: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBottom: tokens.space4,
  },
  group: {
    margin: 0,
    paddingTop: tokens.space3,
    paddingBottom: tokens.space1,
    paddingInline: tokens.space3,
    fontSize: "10px",
    fontWeight: 600,
    color: tokens.colorSubtle,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr) 56px 24px",
    alignItems: "start",
    columnGap: "8px",
    paddingBlock: "8px",
    paddingInline: "12px 6px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    ":hover": { backgroundColor: tokens.colorHover },
  },
  markCell: {
    paddingTop: "2px",
    display: "inline-flex",
  },
  copy: { minWidth: 0, display: "grid", gap: "3px" },
  top: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space1,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    lineHeight: "18px",
    color: tokens.colorTextEmphasis,
    minWidth: 0,
  },
  what: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: "8px",
    rowGap: "2px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  metaStatusFailed: { color: tokens.colorDanger, fontWeight: 500 },
  metaStatusStopped: { color: tokens.colorSubtle, fontWeight: 500 },
  metaStatusWorking: { color: tokens.colorInfo, fontWeight: 500 },
  durationCell: {
    paddingTop: "2px",
    textAlign: "end",
    fontFamily: tokens.fontMono,
    fontSize: "11px",
    lineHeight: "16px",
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  durationActive: {
    color: tokens.colorInfo,
    fontWeight: 600,
  },
  barTrack: {
    position: "relative",
    height: "2px",
    marginTop: "3px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorDivider,
    overflow: "hidden",
  },
  barFill: {
    height: "100%",
    minWidth: "2px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorBorderStrong,
  },
  barFillFailed: {
    backgroundColor: tokens.colorDanger,
    opacity: 0.6,
  },
  barFillStopped: {
    backgroundColor: "transparent",
    borderTopWidth: "2px",
    borderTopStyle: "dashed",
    borderTopColor: tokens.colorSubtle,
  },
  rowActions: {
    display: "flex",
    justifyContent: "flex-end",
    alignItems: "center",
  },
  expand: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: 0,
    marginTop: "2px",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: tokens.colorMuted,
      ":hover": tokens.colorText,
    },
    font: "inherit",
    fontSize: tokens.fontSizeXs,
    cursor: "pointer",
    justifySelf: "start",
  },
  chevron: { transitionProperty: "transform", transitionDuration: "120ms" },
  chevronOpen: { transform: "rotate(90deg)" },
  details: {
    gridColumn: "2 / span 3",
    display: "grid",
    gap: tokens.space2,
    paddingTop: tokens.space2,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  timeline: {
    display: "grid",
    gap: "4px",
    paddingBlock: "6px",
    paddingInline: "8px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceMuted,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
  },
  timelineAxisRow: {
    display: "grid",
    gridTemplateColumns: "minmax(72px, 1fr) minmax(70px, 1.2fr) 44px auto",
    alignItems: "center",
    columnGap: "6px",
    paddingBottom: "3px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: "10px",
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  axisTrack: {
    position: "relative",
    height: "12px",
    fontFamily: tokens.fontMono,
  },
  axisTick: {
    position: "absolute",
    top: 0,
    whiteSpace: "nowrap",
  },
  axisTickStart: { left: 0 },
  axisTickMid: { left: "50%", transform: "translateX(-50%)" },
  axisTickEnd: { right: 0 },
  timelineList: {
    display: "grid",
    gap: "2px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  timelineRow: {
    display: "grid",
    gridTemplateColumns: "minmax(72px, 1fr) minmax(70px, 1.2fr) 44px auto",
    alignItems: "center",
    columnGap: "6px",
    minHeight: "22px",
  },
  timelineStep: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
  },
  timelineStepFailed: {
    color: tokens.colorDanger,
  },
  trackCell: {
    position: "relative",
    height: "16px",
    display: "flex",
    alignItems: "center",
  },
  trackGuide: {
    position: "absolute",
    left: 0,
    right: 0,
    top: "8px",
    height: "1px",
    backgroundColor: tokens.colorDivider,
  },
  trackEndRule: {
    position: "absolute",
    right: "-0.5px",
    top: "1px",
    bottom: "1px",
    width: "1px",
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "dashed",
    borderInlineEndColor: tokens.colorBorderStrong,
  },
  trackLead: {
    position: "absolute",
    left: 0,
    top: "8px",
    height: "1px",
    backgroundColor: tokens.colorBorderStrong,
    opacity: 0.55,
  },
  trackDot: {
    position: "absolute",
    top: "8.5px",
    width: "7px",
    height: "7px",
    borderRadius: "50%",
    transform: "translate(-50%, -50%)",
    backgroundColor: tokens.colorSuccess,
  },
  trackDotFailed: {
    position: "absolute",
    right: "-5.5px",
    top: "8.5px",
    transform: "translateY(-50%)",
    color: tokens.colorDanger,
    display: "inline-flex",
  },
  timelineOffset: {
    textAlign: "end",
    fontFamily: tokens.fontMono,
    fontSize: "10px",
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  timelineOffsetFailed: {
    color: tokens.colorDanger,
    fontFamily: "inherit",
    fontWeight: 500,
  },
  id: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingTop: tokens.space1,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    fontFamily: tokens.fontMono,
    fontSize: "11px",
    color: tokens.colorSubtle,
    wordBreak: "break-all",
  },
  footer: {
    display: "grid",
    justifyItems: "start",
    gap: tokens.space1,
    padding: tokens.space3,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  failure: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.space2,
    paddingTop: "2px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
  },
  failureText: { minWidth: 0, overflowWrap: "anywhere" },
  items: {
    display: "grid",
    gap: "3px",
    paddingTop: "2px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  empty: {
    display: "grid",
    gap: tokens.space2,
    justifyItems: "start",
    padding: tokens.space4,
  },
  emptyText: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
});

/**
 * Step completion timeline for a finished Run (§7.3 Expand, B7 `run_id`).
 * Plots a dot at each step's `recorded_at - run.created_at` (never a bar from 0,
 * since `recorded_at` is completion time and we have no per-step start time).
 * Note: `created_at` includes queue time, history retains at most 20 entries per
 * step, and steps that were already up to date record no entry.
 */
function ChangedStepsTimeline({
  row,
  ctx,
  workspaceId,
  projectId,
  graphId,
  nodeTitles,
}: {
  row: RunRow;
  ctx: NonNullable<PanelContext["runs"]>;
  workspaceId: string;
  projectId: string;
  graphId: string;
  nodeTitles: Readonly<Record<string, string>>;
}) {
  const steps = ctx.historySteps ?? [];
  const ids = steps.map((step) => step.nodeId).join(",");
  const { data, error } = useSWR(
    [
      "run-changed-steps",
      workspaceId,
      projectId,
      graphId,
      row.id,
      ids,
    ] as const,
    async () => {
      const lists = await Promise.all(
        steps.map((step) =>
          getInstanceHistory(workspaceId, projectId, {
            graphId,
            nodeId: step.nodeId,
          })
            .then((history) => [step.nodeId, history.entries] as const)
            .catch(() => [step.nodeId, []] as const),
        ),
      );
      return Object.fromEntries(lists);
    },
  );
  if (error) return <span role="status">{t("runs.changed.error")}</span>;
  if (!data) return <span role="status">{t("runs.changed.loading")}</span>;

  const changed = changedSteps(row.id, steps, data, nodeTitles);
  const showFailedEnd =
    row.tone === "failed" &&
    row.failedNodeId !== null &&
    !changed.some((step) => step.nodeId === row.failedNodeId);

  if (changed.length === 0 && !showFailedEnd) {
    return <span role="status">{t("runs.changed.none")}</span>;
  }

  const maxStepOffset = changed.reduce((max, step) => {
    if (step.recordedAtMs === null) return max;
    const delta = step.recordedAtMs - row.startedAtMs;
    return delta > max ? delta : max;
  }, 0);
  const rawSpanMs =
    row.durationMs !== null && row.durationMs > 0
      ? row.durationMs
      : maxStepOffset > 0
        ? maxStepOffset
        : null;
  const ticks = rawSpanMs !== null ? timelineTicks(rawSpanMs) : [];

  return (
    <div {...stylex.props(s.timeline)}>
      {rawSpanMs !== null ? (
        <div aria-hidden="true" {...stylex.props(s.timelineAxisRow)}>
          <span>{t("runs.timeline.finishedAt")}</span>
          <span {...stylex.props(s.axisTrack)}>
            {ticks.map((tick, idx) => (
              <span
                key={tick.pct}
                {...stylex.props(
                  s.axisTick,
                  idx === 0
                    ? s.axisTickStart
                    : idx === ticks.length - 1
                      ? s.axisTickEnd
                      : s.axisTickMid,
                )}
              >
                {tick.label}
              </span>
            ))}
          </span>
          <span />
          <span />
        </div>
      ) : null}

      <ul
        aria-label={t("runs.changed.label")}
        {...stylex.props(s.timelineList)}
      >
        {changed.map((step) => {
          const rawOffset =
            rawSpanMs !== null && step.recordedAtMs !== null
              ? step.recordedAtMs - row.startedAtMs
              : null;
          const clampedMs =
            rawOffset !== null && rawSpanMs !== null
              ? Math.min(rawSpanMs, Math.max(0, rawOffset))
              : null;
          const pct =
            clampedMs !== null && rawSpanMs !== null
              ? (clampedMs / rawSpanMs) * 100
              : null;
          const hasMenu = Boolean(
            ctx.onShowStep ||
            (step.port && ctx.onOpenOutput) ||
            (step.port && !step.current && ctx.onCompareWithNow),
          );
          return (
            <li
              key={step.nodeId}
              data-run-changed-step=""
              {...stylex.props(s.timelineRow)}
            >
              <span
                title={
                  step.current
                    ? t("runs.changed.current", { step: step.title })
                    : step.title
                }
                {...stylex.props(s.timelineStep)}
              >
                {step.title}
              </span>
              <span aria-hidden="true" {...stylex.props(s.trackCell)}>
                <span {...stylex.props(s.trackGuide)} />
                <span {...stylex.props(s.trackEndRule)} />
                {pct !== null ? (
                  <>
                    <span
                      style={{ width: `${pct}%` }}
                      {...stylex.props(s.trackLead)}
                    />
                    <span
                      style={{ left: `${pct}%` }}
                      {...stylex.props(s.trackDot)}
                    />
                  </>
                ) : null}
              </span>
              <span {...stylex.props(s.timelineOffset)}>
                {clampedMs !== null ? `+${formatDuration(clampedMs)}` : "—"}
              </span>
              <span>
                {hasMenu ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <IconButton
                          label={t("runs.timeline.stepMenu", {
                            step: step.title,
                          })}
                          size="2xs"
                          xstyle={phoneTouch.square}
                        />
                      }
                    >
                      <MoreHorizontal size={12} />
                    </MenuTrigger>
                    <MenuContent align="end">
                      {ctx.onShowStep ? (
                        <MenuItem onClick={() => ctx.onShowStep?.(step.nodeId)}>
                          {t("runs.action.showStep")}
                        </MenuItem>
                      ) : null}
                      {step.port && ctx.onOpenOutput ? (
                        <MenuItem
                          onClick={() =>
                            step.port &&
                            ctx.onOpenOutput?.(
                              step.nodeId,
                              step.port,
                              step.entryId,
                            )
                          }
                        >
                          {t("runs.action.openOutput")}
                        </MenuItem>
                      ) : null}
                      {step.port && !step.current && ctx.onCompareWithNow ? (
                        <MenuItem
                          onClick={() =>
                            step.port &&
                            ctx.onCompareWithNow?.(
                              step.nodeId,
                              step.port,
                              step.entryId,
                            )
                          }
                        >
                          {t("runs.action.compareWithNow")}
                        </MenuItem>
                      ) : null}
                    </MenuContent>
                  </Menu>
                ) : null}
              </span>
            </li>
          );
        })}
        {showFailedEnd && row.failedNodeId ? (
          <li data-run-failed-step="" {...stylex.props(s.timelineRow)}>
            <span {...stylex.props(s.timelineStep, s.timelineStepFailed)}>
              {nodeTitles[row.failedNodeId] ?? t("runs.what.unknown")}
            </span>
            <span aria-hidden="true" {...stylex.props(s.trackCell)}>
              <span {...stylex.props(s.trackGuide)} />
              <span {...stylex.props(s.trackEndRule)} />
              <span style={{ width: "100%" }} {...stylex.props(s.trackLead)} />
              <span {...stylex.props(s.trackDotFailed)}>
                <X size={11} strokeWidth={2.5} />
              </span>
            </span>
            <span {...stylex.props(s.timelineOffset, s.timelineOffsetFailed)}>
              {t("status.failed")}
            </span>
            <span>
              {ctx.onShowStep ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <IconButton
                        label={t("runs.timeline.stepMenu", {
                          step:
                            nodeTitles[row.failedNodeId] ??
                            t("runs.what.unknown"),
                        })}
                        size="2xs"
                        xstyle={phoneTouch.square}
                      />
                    }
                  >
                    <MoreHorizontal size={12} />
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuItem
                      onClick={() =>
                        row.failedNodeId && ctx.onShowStep?.(row.failedNodeId)
                      }
                    >
                      {t("runs.action.showStep")}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              ) : null}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/**
 * Runs (§7.3): Running now, then Earlier by day, in This graph | All graphs.
 * Real timing only: precision durations, per-day linear duration bars, live 1s
 * elapsed ticker while running, and an expanded step-completion timeline.
 */
export function RunsPanel(context: PanelContext) {
  const { workspaceId, projectId, graphId, nodeTitles, runs: ctx } = context;
  const [scope, setScope] = React.useState<RunsScope>("graph");
  const getKey = React.useMemo(
    () =>
      projectRunsPageKey(
        workspaceId,
        projectId,
        scope === "graph" ? graphId : null,
      ),
    [graphId, projectId, scope, workspaceId],
  );
  const { data, error, isLoading, isValidating, mutate, size, setSize } =
    useSWRInfinite<RunList, Error>(getKey, loadProjectRuns, {
      revalidateOnMount: true,
      revalidateFirstPage: true,
    });
  const pages = React.useMemo(() => data ?? [], [data]);
  const list = React.useMemo(() => {
    const seen = new Set<string>();
    return pages
      .flatMap((page) => page.runs)
      .filter((run) => (seen.has(run.id) ? false : (seen.add(run.id), true)));
  }, [pages]);
  const lastPage = pages.at(-1);
  const hasOlder =
    lastPage !== undefined && lastPage.runs.length >= RUNS_PAGE_SIZE;
  const loadingOlder = size > pages.length && isValidating;
  const anyActive = list.some((run) => run.status === "running");

  const revision = ctx?.revision ?? 0;
  React.useEffect(() => {
    if (revision > 0) void mutate();
  }, [mutate, revision]);

  const poll = anyActive && !(ctx?.live ?? false);
  React.useEffect(() => {
    if (!poll) return;
    const timer = window.setInterval(
      () => void mutate(),
      ACTIVE_RUN_REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  }, [mutate, poll]);

  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const intervalMs = anyActive ? 1000 : 30_000;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [anyActive]);

  if (projectId === null) return <PanelMessage>{t("runs.draft")}</PanelMessage>;

  const model = runsModel({
    runs: list,
    scope,
    openGraphId: graphId,
    currentUserId: ctx?.currentUserId ?? null,
    nodeTitles,
    graphNames: ctx?.graphNames ?? {},
    now,
    itemsByRun: ctx?.itemsByRun,
  });

  const totalCount =
    model.now.length +
    model.earlier.reduce((sum, group) => sum + group.rows.length, 0);

  const rowProps = {
    ctx,
    workspaceId,
    projectId,
    nodeTitles,
    openGraphId: graphId,
    onRunAgain: (row: RunRow) => ctx?.onRunAgain(row.graphId, row.targetIds),
  };

  return (
    <div {...stylex.props(s.root)}>
      <PanelHeader>
        <PanelHeaderTabs label={t("runs.scope.label")}>
          <PanelHeaderTab
            selected={scope === "graph"}
            onSelect={() => setScope("graph")}
            label={t("runs.scope.graph")}
          />
          <PanelHeaderTab
            selected={scope === "all"}
            onSelect={() => setScope("all")}
            label={t("runs.scope.all")}
          />
        </PanelHeaderTabs>
        <IconButton
          label={t("runs.refresh")}
          size="xs"
          tooltip="kit"
          disabled={isValidating}
          xstyle={phoneTouch.square}
          onClick={() => void mutate()}
        >
          <RefreshCw size={13} />
        </IconButton>
      </PanelHeader>
      {ctx?.offline ? <PanelMessage>{t("runs.offline")}</PanelMessage> : null}
      <div {...stylex.props(s.list)}>
        {isLoading ? (
          <PanelMessage>{t("runs.loading")}</PanelMessage>
        ) : error && list.length === 0 ? (
          <Notice
            tone="danger"
            action={
              <Button
                size="xs"
                variant="secondary"
                onClick={() => void mutate()}
              >
                {t("runs.retry")}
              </Button>
            }
          >
            {t("runs.error")}
          </Notice>
        ) : model.empty ? (
          <div {...stylex.props(s.empty)}>
            <p {...stylex.props(s.emptyText)}>{t("runs.empty")}</p>
            {ctx?.canStart ? (
              <Button size="sm" variant="primary" onClick={ctx.onRun}>
                {t("runs.panelRun")}
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <ColumnHeader
              left={t("runs.col.run")}
              right={t("runs.col.duration")}
            />
            {model.now.length > 0 ? (
              <section aria-label={t("runs.now")}>
                <h3 {...stylex.props(s.group)}>{t("runs.now")}</h3>
                <div role="list">
                  {model.now.map((row) => (
                    <RunRowView
                      key={row.id}
                      row={row}
                      maxDurationMs={0}
                      {...rowProps}
                    />
                  ))}
                </div>
              </section>
            ) : null}
            {model.earlier.map((group, index) => (
              <section key={group.day} aria-label={group.day}>
                <h3 {...stylex.props(s.group)}>
                  {index === 0
                    ? `${t("runs.earlier")} — ${group.day}`
                    : group.day}
                </h3>
                <div role="list">
                  {group.rows.map((row) => (
                    <RunRowView
                      key={row.id}
                      row={row}
                      maxDurationMs={group.maxDurationMs}
                      {...rowProps}
                    />
                  ))}
                </div>
              </section>
            ))}
            {hasOlder || loadingOlder ? (
              <div {...stylex.props(s.footer)}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loadingOlder}
                  xstyle={phoneTouch.on}
                  onClick={() => void setSize(size + 1)}
                >
                  {loadingOlder ? t("runs.olderLoading") : t("runs.older")}
                </Button>
                {error && !loadingOlder && pages.length > 0 ? (
                  <span role="status">{t("runs.olderError")}</span>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
      {!isLoading && !model.empty ? (
        <PanelFooter
          dataAttr="data-runs-footer"
          warning={Boolean(ctx?.offline)}
          left={
            ctx?.offline ? (
              t("runs.offline")
            ) : (
              <span>{t("runs.footer.count", { count: totalCount })}</span>
            )
          }
          right={
            model.now.length > 0 ? (
              <span>
                {t("runs.footer.running", { count: model.now.length })}
              </span>
            ) : undefined
          }
        />
      ) : null}
    </div>
  );
}

/** The failure actions a Runs row can take on the open Graph. */
const ROW_FAILURE_ACTIONS = new Set<FailureAction>([
  "step.addKey",
  "run.retryFailed",
  "step.pickEngine",
  "step.show",
]);

function RunRowView({
  row,
  maxDurationMs,
  ctx,
  workspaceId,
  projectId,
  nodeTitles,
  openGraphId,
  onRunAgain,
}: {
  row: RunRow;
  maxDurationMs: number;
  ctx: PanelContext["runs"];
  workspaceId: string;
  projectId: string;
  nodeTitles: Readonly<Record<string, string>>;
  openGraphId: string | null;
  onRunAgain: (row: RunRow) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const canShowChanged =
    !row.active &&
    row.graphId === openGraphId &&
    ctx !== undefined &&
    (ctx.historySteps?.length ?? 0) > 0;
  const canStop =
    row.active &&
    ctx !== undefined &&
    (ctx.ownRunId === row.id || ctx.canCancel) &&
    !ctx.cancellingRunIds.has(row.id);
  const statusInMeta = row.tone !== "done";
  const hasInlineRunAgain =
    row.graphId === openGraphId &&
    Boolean(ctx?.canStart) &&
    (row.failure?.action === "run.again" ||
      row.failure?.action === "run.tryAgain") &&
    Boolean(row.failure?.actionLabel);
  const barPct =
    !row.active && row.durationMs !== null && maxDurationMs > 0
      ? Math.max(2, Math.min(100, (row.durationMs / maxDurationMs) * 100))
      : null;

  return (
    <div role="listitem" data-run-row="" {...stylex.props(s.row)}>
      <span {...stylex.props(s.markCell)}>
        <FlowMark
          state={TONE_MARK[row.tone]}
          label={statusInMeta ? undefined : row.statusWord}
        />
      </span>
      <span {...stylex.props(s.copy)}>
        <span {...stylex.props(s.top)}>
          <span {...stylex.props(s.what)}>{row.what}</span>
        </span>
        <span {...stylex.props(s.meta)}>
          {statusInMeta ? (
            <span
              {...stylex.props(
                row.tone === "failed"
                  ? s.metaStatusFailed
                  : row.tone === "working"
                    ? s.metaStatusWorking
                    : s.metaStatusStopped,
              )}
            >
              {row.statusWord}
            </span>
          ) : null}
          {row.graphName ? <span>{row.graphName}</span> : null}
          <span>{row.when}</span>
          <span>{row.by}</span>
        </span>
        {barPct !== null ? (
          <span aria-hidden="true" {...stylex.props(s.barTrack)}>
            <span
              style={{ width: `${barPct}%` }}
              {...stylex.props(
                s.barFill,
                row.tone === "failed"
                  ? s.barFillFailed
                  : row.tone === "stopped"
                    ? s.barFillStopped
                    : null,
              )}
            />
          </span>
        ) : null}
        {row.items.map((item) => (
          <span key={item.nodeId} data-run-items="" {...stylex.props(s.items)}>
            <span>
              {row.items.length > 1
                ? `${item.step} — ${item.label}`
                : item.label}
            </span>
            <Progress
              value={item.done}
              max={Math.max(1, item.total)}
              tone="info"
              thickness="thin"
              label={item.step}
              valueText={item.label}
            />
          </span>
        ))}
        {row.failure ? (
          <span data-run-failure="" {...stylex.props(s.failure)}>
            <span {...stylex.props(s.failureText)}>{row.failure.sentence}</span>
            {failureButton(row, ctx, openGraphId, onRunAgain)}
          </span>
        ) : null}
        <button
          type="button"
          aria-expanded={expanded}
          data-run-changed={canShowChanged ? "" : undefined}
          {...stylex.props(s.expand)}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRight
            size={12}
            aria-hidden="true"
            {...stylex.props(s.chevron, expanded ? s.chevronOpen : null)}
          />
          {t("runs.action.details")}
        </button>
      </span>
      <span
        {...stylex.props(s.durationCell, row.active ? s.durationActive : null)}
      >
        {row.active ? (row.elapsed ?? "—") : (row.duration ?? "—")}
      </span>
      <span {...stylex.props(s.rowActions)}>
        {canStop ? (
          <Button
            size="xs"
            variant="secondary"
            xstyle={phoneTouch.on}
            onClick={() => ctx?.onStop(row.id)}
          >
            <Square size={10} aria-hidden="true" />
            {t("run.stop")}
          </Button>
        ) : null}
        {ctx?.canStart && !row.active && !hasInlineRunAgain ? (
          <IconButton
            label={t("runs.action.runAgain")}
            size="xs"
            tooltip="kit"
            xstyle={phoneTouch.square}
            onClick={() => onRunAgain(row)}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </IconButton>
        ) : null}
      </span>
      {expanded ? (
        <span {...stylex.props(s.details)}>
          {canShowChanged && ctx && openGraphId ? (
            <ChangedStepsTimeline
              row={row}
              ctx={ctx}
              workspaceId={workspaceId}
              projectId={projectId}
              graphId={openGraphId}
              nodeTitles={nodeTitles}
            />
          ) : null}
          {row.error ? <span>{row.error}</span> : null}
          <span {...stylex.props(s.id)}>
            {`${t("runs.runId")}: ${row.id}`}
            <IconButton
              label={t("runs.copyId")}
              size="2xs"
              onClick={() => void navigator.clipboard?.writeText(row.id)}
            >
              <Copy size={11} />
            </IconButton>
          </span>
        </span>
      ) : null}
    </div>
  );
}

/** The one action a failed Run's sentence offers, where the panel can act. */
function failureButton(
  row: RunRow,
  ctx: PanelContext["runs"],
  openGraphId: string | null,
  onRunAgain: (row: RunRow) => void,
): React.ReactNode {
  const failure = row.failure;
  if (!failure?.action || !failure.actionLabel || !ctx?.canStart) return null;
  if (row.graphId !== openGraphId) return null;
  const run =
    failure.action === "run.again" || failure.action === "run.tryAgain";
  if (
    !run &&
    !(ROW_FAILURE_ACTIONS.has(failure.action) && ctx.onFailureAction)
  ) {
    return null;
  }
  if (
    (failure.action === "step.show" || failure.action === "run.retryFailed") &&
    row.failedNodeId === null
  ) {
    return null;
  }
  return (
    <Button
      size="xs"
      variant="secondary"
      xstyle={phoneTouch.on}
      onClick={() => {
        if (run) {
          onRunAgain(row);
          return;
        }
        ctx.onFailureAction?.({
          action: failure.action as FailureAction,
          graphId: row.graphId,
          nodeId: row.failedNodeId,
          engineNodeId: failure.engineNodeId ?? null,
        });
      }}
    >
      {failure.actionLabel}
    </Button>
  );
}
