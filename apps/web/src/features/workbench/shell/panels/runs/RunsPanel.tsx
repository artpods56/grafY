"use client";

import * as React from "react";
import { useItemsOf } from "../../../cell-canvas/use-node-progress";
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
} from "./runs-model";

/** The no-room fallback poll while a Run is still active (§7.3 Data). */
const ACTIVE_RUN_REFRESH_MS = 4000;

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
  rowGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) 24px",
      "@media (max-width: 620px)": "minmax(0, 1fr) 44px",
    },
    columnGap: tokens.space2,
    paddingInline: tokens.space2,
  },
  group: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    margin: 0,
    paddingBlock: tokens.space2,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    color: tokens.colorMuted,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  groupLabels: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: tokens.space2,
    paddingInlineStart: tokens.space1,
  },
  row: {
    alignItems: "start",
    paddingBlock: tokens.space1,
    ":hover": { backgroundColor: tokens.colorHover },
  },
  expand: {
    display: "grid",
    gridTemplateColumns: "14px minmax(0, 1fr) 56px",
    columnGap: "6px",
    rowGap: "2px",
    alignItems: "center",
    minWidth: 0,
    minHeight: "44px",
    margin: 0,
    paddingBlock: tokens.space1,
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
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
  chevron: {
    color: tokens.colorMuted,
    transitionProperty: "transform",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  chevronOpen: { transform: "rotate(90deg)" },
  what: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
    lineHeight: "18px",
    color: tokens.colorTextEmphasis,
  },
  expandedTitle: { whiteSpace: "normal", overflowWrap: "anywhere" },
  meta: {
    gridColumn: "2 / -1",
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: tokens.space2,
    rowGap: "2px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    lineHeight: "16px",
    fontVariantNumeric: "tabular-nums",
  },
  status: { whiteSpace: "nowrap" },
  metaStatusFailed: { color: tokens.colorDanger, fontWeight: 500 },
  metaStatusWorking: { color: tokens.colorTextEmphasis, fontWeight: 500 },
  who: {
    flex: "1 1 5em",
    minWidth: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  graphName: {
    gridColumn: "2 / -1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  durationCell: {
    position: "relative",
    textAlign: "end",
    fontSize: tokens.fontSizeXs,
    lineHeight: "16px",
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  durationActive: { color: tokens.colorTextEmphasis, fontWeight: 500 },
  barTrack: {
    position: "absolute",
    insetInline: 0,
    bottom: "-4px",
    height: "2px",
    backgroundColor: tokens.colorDivider,
    overflow: "hidden",
  },
  barFill: {
    display: "block",
    height: "100%",
    minWidth: "2px",
    backgroundColor: tokens.colorBorderStrong,
  },
  rowActions: {
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    minHeight: "28px",
  },
  body: {
    gridColumn: "1 / -1",
    minWidth: 0,
    display: "grid",
    gap: tokens.space2,
    paddingInline: "20px 4px",
    paddingBlock: "2px 6px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    lineHeight: "16px",
  },
  technical: {
    margin: 0,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    fontSize: tokens.fontSizeXs,
    fontFamily: tokens.fontMono,
    color: tokens.colorText,
  },
  timeline: {
    display: "grid",
    gap: tokens.space1,
    minWidth: 0,
    paddingBlock: tokens.space1,
  },
  timelineColumns: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(62px, 1.2fr) 54px 20px",
      "@media (max-width: 620px)":
        "minmax(0, 1fr) minmax(62px, 1.2fr) 54px 44px",
    },
    alignItems: "center",
    columnGap: "6px",
  },
  timelineAxisRow: {
    paddingBottom: "3px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: "10px",
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  axisTrack: {
    containerType: "inline-size",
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
  axisTickMid: {
    display: { default: "block", "@container (max-width: 116px)": "none" },
    left: "50%",
    transform: "translateX(-50%)",
  },
  axisTickEnd: { right: 0 },
  timelineList: {
    display: "grid",
    gap: "2px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  timelineRow: {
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
  trackFinish: {
    position: "absolute",
    top: "8.5px",
    width: "2px",
    height: "10px",
    transform: "translate(-50%, -50%)",
    backgroundColor: tokens.colorMuted,
  },
  trackFailed: {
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
    overflowWrap: "anywhere",
    justifyContent: "space-between",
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
    display: "grid",
    justifyItems: "start",
    gap: tokens.space1,
    color: tokens.colorText,
    overflowWrap: "anywhere",
  },
  note: { color: tokens.colorMuted },
  items: {
    display: "grid",
    gap: tokens.space1,
    fontVariantNumeric: "tabular-nums",
    minWidth: 0,
  },
  itemLabel: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: tokens.space2,
    minWidth: 0,
  },
  historyError: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    color: tokens.colorDanger,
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
 * Marks each step's `recorded_at - run.created_at` (never a bar from 0,
 * since `recorded_at` is completion time and we have no per-step start time).
 * Note: `created_at` includes queue time, history retains at most 20 entries per
 * step, and steps that were already up to date record no entry.
 */
function ChangedStepsTimeline({
  row,
  ctx,
  workspaceId,
  projectId,
  nodeTitles,
}: {
  row: RunRow;
  ctx: NonNullable<PanelContext["runs"]>;
  workspaceId: string;
  projectId: string;
  nodeTitles: Readonly<Record<string, string>>;
}) {
  const steps = ctx.historySteps ?? [];
  const ids = steps.map((step) => step.nodeId).join(",");
  const { data, error, mutate, isValidating } = useSWR(
    ["run-changed-steps", workspaceId, projectId, row.id, ids] as const,
    async () => {
      const lists = await Promise.allSettled(
        steps.map(async (step) => {
          const history = await getInstanceHistory(workspaceId, projectId, {
            nodeId: step.nodeId,
          });
          return [step.nodeId, history.entries] as const;
        }),
      );
      return {
        incomplete: lists.some((list) => list.status === "rejected"),
        histories: Object.fromEntries(
          lists.flatMap((list) =>
            list.status === "fulfilled" ? [list.value] : [],
          ),
        ),
      };
    },
  );
  const warning =
    error || data?.incomplete ? (
      <div role="status" {...stylex.props(s.historyError)}>
        {t("runs.changed.error")}
        <Button
          size="xs"
          variant="ghost"
          disabled={isValidating}
          xstyle={phoneTouch.on}
          onClick={() => void mutate()}
        >
          {t("runs.retry")}
        </Button>
      </div>
    ) : null;
  if (!data)
    return warning ?? <span role="status">{t("runs.changed.loading")}</span>;

  const changed = changedSteps(row.id, steps, data.histories, nodeTitles);
  const showFailedEnd =
    row.tone === "failed" &&
    row.failedNodeId !== null &&
    !changed.some((step) => step.nodeId === row.failedNodeId);

  if (changed.length === 0 && !showFailedEnd) {
    return warning ?? <span role="status">{t("runs.changed.none")}</span>;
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
      {warning}
      {rawSpanMs !== null ? (
        <div
          aria-hidden="true"
          {...stylex.props(s.timelineColumns, s.timelineAxisRow)}
        >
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
              {...stylex.props(s.timelineColumns, s.timelineRow)}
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
                      {...stylex.props(s.trackFinish)}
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
          <li
            data-run-failed-step=""
            {...stylex.props(s.timelineColumns, s.timelineRow)}
          >
            <span {...stylex.props(s.timelineStep, s.timelineStepFailed)}>
              {nodeTitles[row.failedNodeId] ?? t("runs.what.unknown")}
            </span>
            <span aria-hidden="true" {...stylex.props(s.trackCell)}>
              <span {...stylex.props(s.trackGuide)} />
              <span {...stylex.props(s.trackEndRule)} />
              <span style={{ width: "100%" }} {...stylex.props(s.trackLead)} />
              <span {...stylex.props(s.trackFailed)}>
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
  const itemsOf = useItemsOf(Boolean(ctx?.getItemsByRun));
  const [chosenScope, setScope] = React.useState<RunsScope>("all");
  // With no Graph active on the canvas there is no "this graph" to list.
  const scope = graphId === null ? "all" : chosenScope;
  const [expandedRunIds, setExpandedRunIds] = React.useState<
    ReadonlySet<string>
  >(new Set());
  // A Run moving between sections remounts its disclosure. Only transfer
  // focus between rows removed and added in the same commit.
  const focusAfterMove = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    focusAfterMove.current = null;
  });

  function toggleRun(id: string) {
    setExpandedRunIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const allGraphsRequest = ctx?.allGraphsRequest ?? 0;
  const lastAllGraphsRequestRef = React.useRef(allGraphsRequest);
  React.useEffect(() => {
    if (allGraphsRequest > lastAllGraphsRequestRef.current) {
      lastAllGraphsRequestRef.current = allGraphsRequest;
      setScope("all");
    }
  }, [allGraphsRequest]);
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
    itemsByRun: itemsOf ? ctx?.getItemsByRun?.(itemsOf) : ctx?.itemsByRun,
  });

  const totalCount =
    model.now.length +
    model.earlier.reduce((sum, group) => sum + group.rows.length, 0);

  const rowProps = {
    toggleRun,
    focusAfterMove,
    ctx,
    workspaceId,
    projectId,
    nodeTitles,
  };

  return (
    <div {...stylex.props(s.root)}>
      <PanelHeader>
        <PanelHeaderTabs label={t("runs.scope.label")}>
          <PanelHeaderTab
            selected={scope === "all"}
            onSelect={() => setScope("all")}
            label={t("runs.scope.all")}
          />
          {graphId !== null ? (
            <PanelHeaderTab
              selected={scope === "graph"}
              onSelect={() => setScope("graph")}
              label={t("runs.scope.graph")}
            />
          ) : null}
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
      {ctx?.offline && (model.empty || isLoading) ? (
        <PanelMessage>{t("runs.offline")}</PanelMessage>
      ) : null}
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
            {model.now.length > 0 ? (
              <section aria-label={t("runs.now")}>
                <RunGroupHeading title={t("runs.now")} />
                <div role="list">
                  {model.now.map((row) => (
                    <RunRowView
                      key={row.id}
                      expanded={expandedRunIds.has(row.id)}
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
                <RunGroupHeading
                  title={
                    index === 0 && model.now.length > 0
                      ? `${t("runs.earlier")} — ${group.day}`
                      : group.day
                  }
                />
                <div role="list">
                  {group.rows.map((row) => (
                    <RunRowView
                      key={row.id}
                      expanded={expandedRunIds.has(row.id)}
                      row={row}
                      maxDurationMs={
                        group.rows.length > 1 ? group.maxDurationMs : 0
                      }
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

function RunGroupHeading({ title }: { title: string }) {
  return (
    <h3 {...stylex.props(s.rowGrid, s.group)}>
      <span {...stylex.props(s.groupLabels)}>
        <span>{title}</span>
        <span aria-hidden="true">{t("runs.col.duration")}</span>
      </span>
    </h3>
  );
}

/** The failure actions a Runs row can take on the canvas. */
const ROW_FAILURE_ACTIONS = new Set<FailureAction>([
  "step.addKey",
  "run.retryFailed",
  "step.pickEngine",
  "step.show",
]);

function RunRowView({
  row,
  expanded,
  toggleRun,
  focusAfterMove,
  maxDurationMs,
  ctx,
  workspaceId,
  projectId,
  nodeTitles,
}: {
  row: RunRow;
  expanded: boolean;
  toggleRun: (id: string) => void;
  focusAfterMove: React.RefObject<string | null>;
  maxDurationMs: number;
  ctx: PanelContext["runs"];
  workspaceId: string;
  projectId: string;
  nodeTitles: Readonly<Record<string, string>>;
}) {
  const canShowChanged =
    !row.active && ctx !== undefined && (ctx.historySteps?.length ?? 0) > 0;
  const detailsId = React.useId();
  const disclosureRef = React.useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      if (
        focusAfterMove.current === row.id &&
        document.activeElement === document.body
      ) {
        button.focus();
      }
      return () => {
        if (document.activeElement === button) focusAfterMove.current = row.id;
      };
    },
    [focusAfterMove, row.id],
  );
  const canStop =
    row.active &&
    ctx !== undefined &&
    (ctx.ownRunIds.has(row.id) || ctx.canCancel);
  const stopping = row.active && ctx?.cancellingRunIds.has(row.id);
  const targets = row.targetIds;
  const runAgain =
    targets !== null && ctx && canRepeat(row, ctx, nodeTitles)
      ? () => ctx.onRunAgain(row.graphId, targets)
      : null;
  const inlineRunAgain =
    row.failure?.action === "run.again" ||
    row.failure?.action === "run.tryAgain";
  const barPct =
    !row.active && row.durationMs !== null && maxDurationMs > 0
      ? Math.max(2, Math.min(100, (row.durationMs / maxDurationMs) * 100))
      : null;
  const single = row.items.length === 1 ? row.items[0] : null;
  const when = row.active ? row.by : `${row.when} ${row.by}`;

  return (
    <div
      role="listitem"
      data-run-row=""
      data-run-tone={row.tone}
      {...stylex.props(s.rowGrid, s.row)}
    >
      <button
        type="button"
        ref={disclosureRef}
        title={`${t("runs.action.details")} · ${row.what}`}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        data-run-changed={canShowChanged ? "" : undefined}
        {...stylex.props(s.expand)}
        onClick={() => toggleRun(row.id)}
      >
        <ChevronRight
          size={14}
          aria-hidden="true"
          {...stylex.props(s.chevron, expanded && s.chevronOpen)}
        />
        <span {...stylex.props(s.what, expanded && s.expandedTitle)}>
          {row.what}
        </span>
        <span {...stylex.props(s.durationCell, row.active && s.durationActive)}>
          {row.elapsed ?? row.duration ?? "—"}
          {barPct !== null ? (
            <span aria-hidden="true" {...stylex.props(s.barTrack)}>
              <span
                style={{ width: `${barPct}%` }}
                {...stylex.props(s.barFill)}
              />
            </span>
          ) : null}
        </span>
        {row.graphName ? (
          <span {...stylex.props(s.graphName, expanded && s.expandedTitle)}>
            {row.graphName}
          </span>
        ) : null}
        <span {...stylex.props(s.meta)}>
          <span
            {...stylex.props(
              s.status,
              row.tone === "failed" && s.metaStatusFailed,
              row.active && s.metaStatusWorking,
            )}
          >
            {stopping ? t("run.stopping") : row.statusWord}
            {single && single.total > 0
              ? ` ${single.done}/${single.total}`
              : null}
          </span>
          <span
            title={when}
            {...stylex.props(s.who, expanded && s.expandedTitle)}
          >
            {when}
          </span>
        </span>
      </button>
      <div {...stylex.props(s.rowActions)}>
        {canStop ? (
          <IconButton
            label={
              stopping
                ? t("run.stopping")
                : t("run.stopTarget", {
                    name: row.graphName
                      ? `${row.graphName} — ${row.what}`
                      : row.what,
                  })
            }
            disabled={stopping}
            size="xs"
            tooltip="kit"
            xstyle={phoneTouch.square}
            onClick={() => ctx.onStop(row.id)}
          >
            <Square size={12} />
          </IconButton>
        ) : null}
        {runAgain && !inlineRunAgain ? (
          <IconButton
            label={t("runs.action.runAgain")}
            size="xs"
            tooltip="kit"
            xstyle={phoneTouch.square}
            onClick={runAgain}
          >
            <RotateCcw size={13} />
          </IconButton>
        ) : null}
      </div>
      {row.active ? <RunProgress row={row} /> : null}
      {row.failure ? (
        <div data-run-failure="" {...stylex.props(s.body, s.failure)}>
          <span>{row.failure.sentence}</span>
          {row.failure.note ? (
            <span {...stylex.props(s.note)}>{row.failure.note}</span>
          ) : null}
          {failureButton(row, ctx, nodeTitles, runAgain)}
        </div>
      ) : null}
      {expanded ? (
        <div id={detailsId} {...stylex.props(s.body)}>
          {canShowChanged && ctx ? (
            <ChangedStepsTimeline
              row={row}
              ctx={ctx}
              workspaceId={workspaceId}
              projectId={projectId}
              nodeTitles={nodeTitles}
            />
          ) : null}
          {row.error ? (
            <div>
              {t("failure.action.details")}
              <pre {...stylex.props(s.technical)}>{row.error}</pre>
            </div>
          ) : null}
          <div {...stylex.props(s.id)}>
            <span>
              {t("runs.runId")} {row.id}
            </span>
            <IconButton
              label={t("runs.copyId")}
              size="2xs"
              xstyle={phoneTouch.square}
              onClick={() => void navigator.clipboard?.writeText(row.id)}
            >
              <Copy size={11} />
            </IconButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Separate concurrent steps so pages from unrelated operations never share a total. */
function RunProgress({ row }: { row: RunRow }) {
  const multiple = row.items.length > 1;
  return (
    <div {...stylex.props(s.body)}>
      {!row.items.length ? (
        <Progress value={null} tone="info" label={row.what} />
      ) : null}
      {row.items.map((item) => (
        <div key={item.nodeId} data-run-items="" {...stylex.props(s.items)}>
          {multiple || item.step !== row.what ? (
            <span {...stylex.props(s.itemLabel)}>
              <span title={item.step} {...stylex.props(s.timelineStep)}>
                {item.step}
              </span>
              {multiple && item.total > 0 ? (
                <span>
                  {item.done}/{item.total}
                </span>
              ) : null}
            </span>
          ) : null}
          <Progress
            value={item.total > 0 ? item.done : null}
            max={Math.max(1, item.total)}
            tone="info"
            label={item.step}
            valueText={item.total > 0 ? item.label : undefined}
          />
        </div>
      ))}
    </div>
  );
}

/** Whether the canvas still holds what this Run was asked for. */
function canRepeat(
  row: RunRow,
  ctx: NonNullable<PanelContext["runs"]>,
  nodeTitles: Readonly<Record<string, string>>,
): boolean {
  if (row.active || !ctx.canStart || row.targetIds === null) return false;
  if (row.targetIds.length > 0) {
    return row.targetIds.every((id) => id in nodeTitles);
  }
  if (row.graphId === null) return ctx.canRepeatAll !== false;
  return ctx.canRepeatGraph?.(row.graphId) ?? row.graphId in ctx.graphNames;
}

/** The one action a failed Run's sentence offers, where the panel can act. */
function failureButton(
  row: RunRow,
  ctx: PanelContext["runs"],
  nodeTitles: Readonly<Record<string, string>>,
  onRunAgain: (() => void) | null,
): React.ReactNode {
  const failure = row.failure;
  if (!failure?.action || !failure.actionLabel || !ctx) return null;
  if (row.failedNodeId !== null && !(row.failedNodeId in nodeTitles)) {
    return null;
  }
  if (!ctx.canStart && failure.action !== "step.show") return null;
  const run =
    failure.action === "run.again" || failure.action === "run.tryAgain";
  if (run && !onRunAgain) return null;
  if (
    !run &&
    !(ROW_FAILURE_ACTIONS.has(failure.action) && ctx.onFailureAction)
  ) {
    return null;
  }
  if (
    !run &&
    row.failedNodeId === null &&
    !(failure.action === "step.addKey" && failure.engineNodeId)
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
          onRunAgain?.();
          return;
        }
        ctx.onFailureAction?.({
          action: failure.action as FailureAction,
          nodeId: row.failedNodeId,
          engineNodeId: failure.engineNodeId ?? null,
        });
      }}
    >
      {failure.actionLabel}
    </Button>
  );
}
