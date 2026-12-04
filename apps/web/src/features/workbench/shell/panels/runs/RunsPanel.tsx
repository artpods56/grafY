"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWRInfinite from "swr/infinite";
import {
  ChevronRight,
  CircleCheck,
  CircleSlash,
  CircleX,
  Copy,
  LoaderCircle,
  MoreHorizontal,
  RefreshCw,
  Square,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Progress } from "@/components/ui/progress";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { phoneTouch } from "@/components/ui/touch-target";
import type { RunList } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  loadProjectRuns,
  projectRunsPageKey,
  RUNS_PAGE_SIZE,
} from "../../../execution/execution-history-query";
import type { FailureAction } from "../../run/failure-copy";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";

import { runsModel, type RunRow, type RunsScope } from "./runs-model";

/** The no-room fallback poll while a Run is still active (§7.3 Data). */
const ACTIVE_RUN_REFRESH_MS = 4000;
const spinKeyframes = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const s = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  scope: { flex: 1 },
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
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "auto 1fr auto",
    alignItems: "start",
    gap: tokens.space2,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  icon: { paddingTop: "2px", display: "inline-flex" },
  working: { color: tokens.colorInfo },
  done: { color: tokens.colorSuccess },
  failed: { color: tokens.colorDanger },
  stopped: { color: tokens.colorMuted },
  copy: { minWidth: 0, display: "grid", gap: "2px" },
  top: {
    display: "flex",
    gap: tokens.space1,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    minWidth: 0,
  },
  what: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 400,
  },
  meta: { fontSize: tokens.fontSizeXs, color: tokens.colorMuted },
  rowActions: { display: "flex", alignItems: "center", gap: tokens.space1 },
  expand: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    cursor: "pointer",
    justifySelf: "start",
  },
  chevronOpen: { transform: "rotate(90deg)" },
  details: {
    display: "grid",
    gap: tokens.space1,
    paddingTop: tokens.space1,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  id: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    fontFamily: MONO,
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
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
  },
  failureText: { minWidth: 0, overflowWrap: "anywhere" },
  items: {
    display: "grid",
    gap: "2px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  spin: {
    animationName: spinKeyframes,
    animationDuration: "1s",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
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

const TONE_ICON = {
  working: LoaderCircle,
  done: CircleCheck,
  failed: CircleX,
  stopped: CircleSlash,
} as const;

/**
 * Runs (§7.3): Running now, then Earlier by day, in This graph | All graphs.
 * Rows read "Done · All out-of-date steps · by you · 2 min ago · 12 s"; the
 * run id lives only under Technical details.
 */
export function RunsPanel(context: PanelContext) {
  const { workspaceId, projectId, graphId, nodeTitles, runs: ctx } = context;
  const [scope, setScope] = React.useState<RunsScope>("graph");
  // "This graph" asks the route for one Graph's Runs; older pages follow the
  // last Run read (`before`), one "Show older runs" at a time.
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

  // The room's run.started / run.finished is the cue to read again.
  const revision = ctx?.revision ?? 0;
  React.useEffect(() => {
    if (revision > 0) void mutate();
  }, [mutate, revision]);
  // Without a room, poll only while something is still running.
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
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (projectId === null) return <PanelMessage>{t("runs.draft")}</PanelMessage>;

  const model = runsModel({
    runs: list,
    scope,
    openGraphId: graphId,
    currentUserId: ctx?.currentUserId ?? null,
    nodeTitles,
    graphNames: ctx?.graphNames ?? {},
    now,
  });

  const rowProps = {
    ctx,
    openGraphId: graphId,
    onRunAgain: (row: RunRow) => ctx?.onRunAgain(row.graphId, row.targetIds),
  };

  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.toolbar)}>
        <SegmentedControl<RunsScope>
          aria-label={t("runs.scope.label")}
          size="sm"
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "graph", label: t("runs.scope.graph") },
            { value: "all", label: t("runs.scope.all") },
          ]}
          xstyle={s.scope}
        />
        <IconButton
          label={t("runs.refresh")}
          size="md"
          tooltip="kit"
          disabled={isValidating}
          xstyle={phoneTouch.square}
          onClick={() => void mutate()}
        >
          <RefreshCw size={13} />
        </IconButton>
      </div>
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
            {model.now.length > 0 ? (
              <section aria-label={t("runs.now")}>
                <h3 {...stylex.props(s.group)}>{t("runs.now")}</h3>
                <div role="list">
                  {model.now.map((row) => (
                    <RunRowView key={row.id} row={row} {...rowProps} />
                  ))}
                </div>
              </section>
            ) : null}
            {model.earlier.map((group, index) => (
              <section key={group.day} aria-label={group.day}>
                <h3 {...stylex.props(s.group)}>
                  {index === 0
                    ? `${t("runs.earlier")} · ${group.day}`
                    : group.day}
                </h3>
                <div role="list">
                  {group.rows.map((row) => (
                    <RunRowView key={row.id} row={row} {...rowProps} />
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
  ctx,
  openGraphId,
  onRunAgain,
}: {
  row: RunRow;
  ctx: PanelContext["runs"];
  openGraphId: string | null;
  onRunAgain: (row: RunRow) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const Icon = TONE_ICON[row.tone];
  const canStop =
    row.active &&
    ctx !== undefined &&
    (ctx.ownRunId === row.id || ctx.canCancel) &&
    !ctx.cancellingRunIds.has(row.id);
  const meta = [row.graphName, row.by, row.when, row.duration].filter(
    (part): part is string => Boolean(part),
  );
  return (
    <div role="listitem" data-run-row="" {...stylex.props(s.row)}>
      <span {...stylex.props(s.icon, s[row.tone])}>
        <Icon
          size={14}
          aria-hidden="true"
          {...stylex.props(row.active ? s.spin : null)}
        />
      </span>
      <span {...stylex.props(s.copy)}>
        <span {...stylex.props(s.top)}>
          <span>{row.statusWord}</span>
          <span aria-hidden="true">·</span>
          <span {...stylex.props(s.what)}>{row.what}</span>
        </span>
        <span {...stylex.props(s.meta)}>{meta.join(" · ")}</span>
        {row.items.map((item) => (
          <span key={item.nodeId} data-run-items="" {...stylex.props(s.items)}>
            <span>
              {row.items.length > 1
                ? `${item.step} · ${item.label}`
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
          aria-expanded={open}
          {...stylex.props(s.expand)}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronRight
            size={12}
            aria-hidden="true"
            {...stylex.props(open ? s.chevronOpen : null)}
          />
          {t("runs.action.details")}
        </button>
        {open ? (
          <span {...stylex.props(s.details)}>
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
            {row.error ? <span>{row.error}</span> : null}
          </span>
        ) : null}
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
        {ctx?.canStart && !row.active ? (
          <Menu>
            <MenuTrigger
              render={
                <IconButton
                  label={t("runs.row.menu")}
                  size="xs"
                  xstyle={phoneTouch.square}
                />
              }
            >
              <MoreHorizontal size={14} />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem onClick={() => onRunAgain(row)}>
                {t("runs.action.runAgain")}
              </MenuItem>
            </MenuContent>
          </Menu>
        ) : null}
      </span>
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
