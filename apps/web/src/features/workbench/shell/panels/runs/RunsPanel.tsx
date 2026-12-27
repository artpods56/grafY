"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Collapsible } from "@base-ui/react/collapsible";
import useSWRInfinite from "swr/infinite";
import {
  Minus,
  Plus,
  Copy,
  Check,
  RefreshCw,
  RotateCcw,
  Square,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Progress } from "@/components/ui/progress";
import { phoneTouch } from "@/components/ui/touch-target";
import { type RunList } from "@/lib/api";
import { formatDuration, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useItemsOf } from "../../../cell-canvas/use-node-progress";
import {
  loadProjectRuns,
  projectRunsPageKey,
  RUNS_PAGE_SIZE,
} from "../../../execution/execution-history-query";
import type { FailureAction } from "../../run/failure-copy";
import { PanelFooter } from "../flow/PanelFooter";
import {
  PanelHeader,
  PanelHeaderTab,
  PanelHeaderTabs,
  PanelHeaderTitle,
} from "../panel-header";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";

import { RunTimeline } from "./RunTimeline";
import { runsModel, type RunRow, type RunsScope } from "./runs-model";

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
    paddingInline: tokens.space4,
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
    marginInline: tokens.space2,
    marginBlock: tokens.space1,
    borderRadius: tokens.radiusLg,
    backgroundImage: `linear-gradient(165deg, ${tokens.colorSurface}, color-mix(in srgb,${tokens.colorSurface} 68%, transparent))`,
    boxShadow: {
      default: `inset 0 1px 0 light-dark(white,rgb(255 255 255 / 0.14)), ${tokens.shadowNode}`,
      ":hover": tokens.shadowNodeRaised,
      ":focus-within": tokens.shadowNodeRaised,
    },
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
    paddingInline: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 400,
    textAlign: "start",
    whiteSpace: "normal",
  },
  toggleIcon: { color: tokens.colorMuted },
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
    columnGap: tokens.space1,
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
  sources: {
    gridColumn: "2 / -1",
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space1,
    minWidth: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: "16px",
  },
  sourceName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorText,
  },
  sourceList: {
    margin: 0,
    paddingInlineStart: "20px",
    maxHeight: "10em",
    overflowY: "auto",
    overflowWrap: "anywhere",
    color: tokens.colorText,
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
    gridTemplateColumns: "minmax(0,1fr)",
    display: "grid",
    gap: tokens.space2,
    paddingInline: tokens.space1,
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
  itemTitle: {
    minWidth: 0,
    overflowWrap: "anywhere",
    color: tokens.colorText,
  },
  diagnostic: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    paddingTop: tokens.space1,
  },
  diagnosticToggle: {
    color: tokens.colorMuted,
    fontWeight: 400,
    paddingInline: 0,
  },
  diagnosticBody: {
    display: "grid",
    minWidth: 0,
    gap: tokens.space2,
    paddingBlock: tokens.space1,
    paddingInlineStart: "17px",
    overflowWrap: "anywhere",
    justifyItems: "start",
  },
  copied: { color: tokens.colorSuccess },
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
  recovery: { maxWidth: "100%", whiteSpace: "normal" },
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

/** Running now, then earlier Runs by day, scoped to this Graph or the Project. */
export function RunsPanel(context: PanelContext) {
  const { workspaceId, projectId, graphId, nodeTitles, runs: ctx } = context;
  const operatorTitles = React.useMemo(
    () =>
      new Map(
        context.registry?.nodes.map((spec) => [spec.operator_id, spec.title]),
      ),
    [context.registry],
  );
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
    if (!anyActive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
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
    operatorTitles,
    focusAfterMove,
    ctx,
    workspaceId,
    projectId,
    nodeTitles,
  };

  return (
    <div {...stylex.props(s.root)}>
      <PanelHeader>
        {graphId === null ? (
          <PanelHeaderTitle>{t("panel.runs")}</PanelHeaderTitle>
        ) : (
          <PanelHeaderTabs label={t("runs.scope.label")}>
            <PanelHeaderTab
              selected={scope === "all"}
              onSelect={() => setScope("all")}
              label={t("runs.scope.all")}
            />
            <PanelHeaderTab
              selected={scope === "graph"}
              onSelect={() => setScope("graph")}
              label={t("runs.scope.graph")}
            />
          </PanelHeaderTabs>
        )}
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
  "step.checkKey",
  "run.retryFailed",
  "step.pickEngine",
  "step.show",
]);

function RunRowView({
  row,
  expanded,
  toggleRun,
  operatorTitles,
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
  operatorTitles: ReadonlyMap<string, string>;
  focusAfterMove: React.RefObject<string | null>;
  maxDurationMs: number;
  ctx: PanelContext["runs"];
  workspaceId: string;
  projectId: string;
  nodeTitles: Readonly<Record<string, string>>;
}) {
  const ToggleIcon = expanded ? Minus : Plus;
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
    !row.active && row.durationMs !== null && maxDurationMs >= 1000
      ? Math.max(2, Math.min(100, (row.durationMs / maxDurationMs) * 100))
      : null;
  const when = `${row.when} · ${row.by}`;
  const [firstSource] = row.sourceNames;
  const sourceCount = row.sourceNames.length;
  const showSourceList = expanded && sourceCount > 1;

  return (
    <div
      role="listitem"
      data-run-row=""
      data-run-tone={row.tone}
      {...stylex.props(s.rowGrid, s.row)}
    >
      <Button
        size="text"
        variant="ghost"
        ref={disclosureRef}
        title={`${t("runs.action.details")} · ${row.what}`}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        data-run-toggle=""
        xstyle={s.expand}
        onClick={() => toggleRun(row.id)}
      >
        <ToggleIcon
          size={13}
          aria-hidden="true"
          {...stylex.props(s.toggleIcon)}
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
        {firstSource && !showSourceList ? (
          <span {...stylex.props(s.sources)}>
            <span>{t("runs.sources.from")}</span>
            <bdi
              title={firstSource}
              {...stylex.props(s.sourceName, expanded && s.expandedTitle)}
            >
              {firstSource}
            </bdi>
            {sourceCount > 1 ? (
              <span>{t("runs.sources.more", { count: sourceCount - 1 })}</span>
            ) : null}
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
          </span>
          <span aria-hidden="true">·</span>
          <span
            title={when}
            {...stylex.props(s.who, expanded && s.expandedTitle)}
          >
            {when}
          </span>
        </span>
      </Button>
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
          {showSourceList ? (
            <div>
              {t("runs.sources")}
              <ul
                aria-label={t("runs.sources")}
                {...stylex.props(s.sourceList)}
              >
                {row.sourceNames.map((name) => (
                  <li key={name}>
                    <bdi>{name}</bdi>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <RunTimeline
            row={row}
            workspaceId={workspaceId}
            projectId={projectId}
            nodeTitles={nodeTitles}
            ctx={ctx}
            operatorTitles={operatorTitles}
          />
          <RunDiagnostics row={row} />
        </div>
      ) : null}
    </div>
  );
}

function RunDiagnostics({ row }: { row: RunRow }) {
  const [copied, setCopied] = React.useState<boolean | null>(null);
  const [open, setOpen] = React.useState(false);
  const ToggleIcon = open ? Minus : Plus;
  async function copyId() {
    try {
      await navigator.clipboard.writeText(row.id);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setCopied(null);
      }}
      {...stylex.props(s.diagnostic)}
    >
      <Collapsible.Trigger
        render={
          <Button
            size="xs"
            variant="ghost"
            xstyle={[s.diagnosticToggle, phoneTouch.on]}
          />
        }
      >
        <ToggleIcon size={12} aria-hidden="true" />
        {t("failure.action.details")}
      </Collapsible.Trigger>
      <Collapsible.Panel>
        <div {...stylex.props(s.diagnosticBody)}>
          {row.durationMs !== null && (
            <span>
              {t("runs.col.duration")} · {formatDuration(row.durationMs)}
            </span>
          )}
          {row.error && <pre {...stylex.props(s.technical)}>{row.error}</pre>}
          <Button
            size="xs"
            variant="secondary"
            xstyle={phoneTouch.on}
            aria-label={copied ? t("runs.copied") : t("runs.copyId")}
            onClick={() => void copyId()}
          >
            {copied ? (
              <Check size={12} aria-hidden="true" {...stylex.props(s.copied)} />
            ) : (
              <Copy size={12} aria-hidden="true" />
            )}
            <span aria-live="polite">
              {copied ? t("runs.copied") : t("runs.copyId")}
            </span>
          </Button>
          {copied === false && (
            <span role="status">
              {t("runs.copyManual")} <code>{row.id}</code>
            </span>
          )}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** Separate concurrent steps so unrelated operations never share a total. */
function RunProgress({ row }: { row: RunRow }) {
  return (
    <div {...stylex.props(s.body)}>
      {!row.items.length ? (
        <Progress value={null} tone="info" label={row.what} />
      ) : null}
      {row.items.map((item) => (
        <div key={item.nodeId} data-run-items="" {...stylex.props(s.items)}>
          <span {...stylex.props(s.itemLabel)}>
            <span {...stylex.props(s.itemTitle)}>{item.step}</span>
            {item.total > 0 && (
              <span {...stylex.props(s.status)}>{item.label}</span>
            )}
          </span>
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
  if (failure.action === "app.feedback") {
    return ctx.onFeedback ? (
      <Button
        size="xs"
        variant="secondary"
        xstyle={phoneTouch.on}
        onClick={ctx.onFeedback}
      >
        {failure.actionLabel}
      </Button>
    ) : null;
  }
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
    failure.action !== "step.checkKey" &&
    !(failure.action === "step.addKey" && failure.engineNodeId)
  ) {
    return null;
  }
  return (
    <Button
      size="xs"
      variant="secondary"
      xstyle={[s.recovery, phoneTouch.on]}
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
      {run ? t("runs.action.runAgain") : failure.actionLabel}
    </Button>
  );
}
