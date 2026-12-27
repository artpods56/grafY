"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { useMediaQuery } from "@/hooks/use-media-query";
import { getRun } from "@/lib/api/runs";
import type { RunDetail } from "@/lib/api/contract";
import { t, type MessageKey } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { FlowMark, type FlowMarkState } from "../flow/FlowMark";
import { RunOutputs, ShowStep, type RunContentProps } from "./RunOutputs";
import { placeSteps, type TimedStep } from "./run-swimlane-model";
import { RunChart, SETTLE_MS, type StepAppearance } from "./RunChart";
import { briefDuration } from "./runs-model";

const s = stylex.create({
  chartContainer: { containerType: "inline-size", minWidth: 0 },
  chart: {
    display: { default: "block", "@container (max-width: 264px)": "none" },
  },
  steps: {
    display: "grid",
    minWidth: 0,
    gap: "2px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  step: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr) auto",
    alignItems: "center",
    gap: tokens.space1,
    paddingInline: tokens.space1,
    paddingBlock: tokens.space1,
    minHeight: { default: "28px", "@media (max-width: 620px)": "44px" },
    fontSize: tokens.fontSizeXs,
    lineHeight: "16px",
    textAlign: "start",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
    color: tokens.colorText,
  },
  label: { fontWeight: 500, color: tokens.colorTextEmphasis },
  status: {
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
  },
  failure: { color: tokens.colorDanger },
  detail: {
    display: "grid",
    gap: tokens.space1,
    minWidth: 0,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space1,
    justifyItems: "start",
  },
  indent: { paddingInlineStart: "17px" },
  warning: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.space1,
    color: tokens.colorDanger,
  },
});

type RunStep = RunDetail["steps"][number];
const statusLabels = {
  pending: ["waiting", "status.waiting"],
  running: ["working", "runs.status.working"],
  succeeded: ["upToDate", "runs.status.done"],
  failed: ["failed", "runs.status.failed"],
  cached: ["upToDate", "runs.status.reused"],
  skipped: ["notRun", "runs.status.skipped"],
  cancelled: ["notRun", "runs.status.stopped"],
  interrupted: ["notRun", "runs.status.interrupted"],
} as const satisfies Record<RunStep["status"], [FlowMarkState, MessageKey]>;

function family(typeId: string): StepAppearance["family"] {
  if (typeId === "scalar.text") return "text";
  switch (typeId.split(".")[0]) {
    case "geo":
    case "gis":
      return "gis";
    case "image":
      return "image";
    case "ocr":
    case "text":
      return "ocr";
    case "extract":
    case "extraction":
    case "llm":
      return "llm";
    case "table":
    case "tabular":
      return "table";
    default:
      return "other";
  }
}

function timingPlan(
  run: RunDetail,
  { nodeTitles, operatorTitles, ctx }: RunContentProps,
) {
  const local = new Map(ctx?.historySteps?.map((step) => [step.nodeId, step]));
  const origin = Date.parse(run.created_at);
  const appearance = new Map<string, StepAppearance>();
  const plan = run.steps.map((step) => {
    const id = String(step.ordinal);
    // A nested instance can share a node ID with an unrelated canvas step.
    const nested = step.call_path.length > 0;
    const history = nested ? undefined : local.get(step.node_id);
    const name =
      (!nested && nodeTitles[step.node_id]) ||
      operatorTitles.get(step.operator_id) ||
      t("runs.timeline.unnamed", { count: step.ordinal + 1 });
    const caller = step.call_path[0];
    const title = caller
      ? [nodeTitles[caller] ?? t("runs.graph.other"), name].join(" / ")
      : name;
    const typeId = history?.typeId ?? step.operator_id;
    appearance.set(id, {
      family: family(typeId),
      shortTitle: name,
      output: { typeId },
    });
    return {
      id,
      title,
      history,
      nested,
      status: step.status,
      needs: step.needs.map(String),
      startedAt: step.started_at ? Date.parse(step.started_at) - origin : null,
      endedAt: step.finished_at ? Date.parse(step.finished_at) - origin : null,
      failed: step.status === "failed",
      stopped: step.status === "cancelled" || step.status === "interrupted",
      expectedMs: step.expected_ms ?? null,
    };
  });
  return { plan, appearance };
}

export function RunTimeline(props: RunContentProps) {
  const { row, workspaceId, projectId, ctx } = props;
  // A terminal room update must never reuse a still-running snapshot.
  const { data, error, mutate, isValidating } = useSWR(
    ["run-timing", workspaceId, projectId, row.id, row.active],
    () => getRun(workspaceId, projectId, row.id),
    {
      refreshInterval: row.active ? 1000 : 0,
      dedupingInterval: 500,
      revalidateOnFocus: row.active,
    },
  );
  if (!data && !error)
    return <span role="status">{t("runs.timeline.loading")}</span>;
  return (
    <>
      {error && (
        <div role="status" {...stylex.props(s.warning)}>
          {t("runs.timeline.error")}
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
      )}
      {data?.steps.length ? (
        <TimelineBody {...props} run={data} />
      ) : !row.active && ctx ? (
        <RunOutputs {...props} ctx={ctx} nodeId={null} />
      ) : null}
    </>
  );
}

function TimelineBody(props: RunContentProps & { run: RunDetail }) {
  const { run, ctx, row } = props;
  const { plan, appearance } = timingPlan(run, props);
  const [picked, setPicked] = React.useState<string | null>(null);
  const selected =
    plan.find((step) => step.id === picked) ??
    plan.find((step) => step.status === "failed") ??
    plan.find((step) => step.status === "running") ??
    plan.findLast(
      (step) => step.status === "succeeded" && step.history?.reviewPort,
    ) ??
    plan.at(-1);
  const computed = plan.filter((step) => step.status === "succeeded").length;
  const reused = plan.filter((step) => step.status === "cached").length;
  const multiple = plan.length > 1;
  const showChart =
    multiple &&
    plan.some((step) => step.startedAt !== null) &&
    (row.active || (row.durationMs ?? 0) >= 1000);
  return (
    <>
      {multiple && (
        <span>
          {t("run.active.steps", {
            done: computed + reused,
            count: plan.length,
          })}
          {reused > 0 && " · " + t("runs.timeline.reused", { count: reused })}
        </span>
      )}
      {showChart && (
        <div {...stylex.props(s.chartContainer)}>
          <div {...stylex.props(s.chart)}>
            <TimingChart
              run={run}
              plan={plan}
              appearance={appearance}
              picked={selected?.id ?? null}
              onPick={setPicked}
            />
          </div>
        </div>
      )}
      <ul aria-label={t("runs.timeline.steps")} {...stylex.props(s.steps)}>
        {plan.map((step) => {
          const [mark, label] = statusLabels[step.status];
          const chosen = selected === step;
          const history = step.history;
          const showTitle =
            multiple ||
            !history ||
            step.title !== row.what ||
            step.status === "cached" ||
            step.status === "skipped";
          const content = (
            <>
              <FlowMark state={mark} />
              <span {...stylex.props(s.label)}>{step.title}</span>
              <span {...stylex.props(s.status, step.failed && s.failure)}>
                {step.status === "succeeded" &&
                step.startedAt !== null &&
                step.endedAt !== null
                  ? briefDuration(step.endedAt - step.startedAt)
                  : t(label)}
              </span>
            </>
          );
          return (
            <li key={step.id}>
              {multiple ? (
                <Button
                  variant="ghost"
                  size="text"
                  block
                  aria-label={[step.title, t(label)].join(" · ")}
                  pressed={chosen}
                  xstyle={s.step}
                  onClick={() => setPicked(step.id)}
                >
                  {content}
                </Button>
              ) : (
                showTitle && <div {...stylex.props(s.step)}>{content}</div>
              )}
              {chosen && !history && ctx?.historySteps && (
                <span role="status" {...stylex.props(s.detail)}>
                  {step.nested
                    ? t("runs.timeline.nested")
                    : t("runs.timeline.missing")}
                </span>
              )}
              {chosen && history && ctx && (
                <div {...stylex.props(s.detail, !showTitle && s.indent)}>
                  {step.status === "succeeded" ? (
                    <RunOutputs {...props} ctx={ctx} nodeId={history.nodeId} />
                  ) : (
                    <ShowStep ctx={ctx} nodeId={history.nodeId} />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** The live clock only repaints the chart. History and controls update on snapshots. */
function TimingChart({
  run,
  plan,
  appearance,
  picked,
  onPick,
}: {
  run: RunDetail;
  plan: readonly TimedStep[];
  appearance: ReadonlyMap<string, StepAppearance>;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  const [clock, setClock] = React.useState(() => Date.now());
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const finish = run.finished_at ? Date.parse(run.finished_at) : null;
  const over = finish !== null;
  React.useEffect(() => {
    if (
      finish !== null &&
      (still || Math.abs(Date.now() - finish) >= SETTLE_MS)
    )
      return;
    const timer = window.setInterval(
      () => {
        const current = Date.now();
        setClock(current);
        if (finish !== null && current >= finish + SETTLE_MS)
          window.clearInterval(timer);
      },
      still ? 1000 : 80,
    );
    return () => window.clearInterval(timer);
  }, [finish, still]);
  const now = Math.max(0, (finish ?? clock) - Date.parse(run.created_at));
  const sinceEnd =
    finish === null ? -1 : still || clock < finish ? SETTLE_MS : clock - finish;
  const placed = placeSteps(plan, now, over);
  if (!placed.length) return null;
  return (
    <>
      <RunChart
        plan={plan}
        appearance={appearance}
        steps={placed}
        layout="lanes"
        now={now}
        sinceEnd={sinceEnd}
        plannedEnd={Math.max(now, ...placed.map((step) => step.end))}
        knowsRest={
          placed.length === plan.length &&
          plan.every(
            (step) => step.endedAt !== null || step.expectedMs !== null,
          )
        }
        picked={picked}
        onPick={onPick}
      />
      {placed.some((step) => step.status === "waiting") && (
        <span>{t("runs.timeline.legend")}</span>
      )}
    </>
  );
}
