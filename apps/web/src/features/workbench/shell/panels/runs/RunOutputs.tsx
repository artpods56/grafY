"use client";

import * as stylex from "@stylexjs/stylex";
import { ArrowUpRight, Columns2, Scan } from "lucide-react";
import useSWR from "swr";

import { Button, IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { getInstanceHistory } from "@/lib/api/runs";
import { formatList, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { settingsSnapshot } from "../../review/compare-model";
import type { RunsPanelContext } from "../panel-module";
import { changedSteps, type RunRow } from "./runs-model";

const s = stylex.create({
  result: {
    display: "grid",
    gap: tokens.space1,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  title: { fontWeight: 500, color: tokens.colorTextEmphasis },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.space1,
  },
  error: { color: tokens.colorDanger },
});

export interface RunContentProps {
  row: RunRow;
  workspaceId: string;
  projectId: string;
  nodeTitles: Readonly<Record<string, string>>;
  operatorTitles: ReadonlyMap<string, string>;
  ctx: RunsPanelContext | undefined;
}

export function ShowStep({
  ctx,
  nodeId,
}: {
  ctx: RunsPanelContext;
  nodeId: string;
}) {
  if (!ctx.onShowStep) return null;
  return (
    <IconButton
      size="xs"
      tooltip="kit"
      xstyle={phoneTouch.square}
      label={t("runs.action.showStep")}
      onClick={() => ctx.onShowStep?.(nodeId)}
    >
      <Scan size={14} />
    </IconButton>
  );
}

/** New Runs only look up the selected step. Older Runs without a plan
 * can only be matched by checking the canvas's available histories. */
export function RunOutputs({
  row,
  workspaceId,
  projectId,
  nodeTitles,
  operatorTitles,
  ctx,
  nodeId,
}: RunContentProps & { ctx: RunsPanelContext; nodeId: string | null }) {
  const steps = (ctx.historySteps ?? []).filter(
    (step) => nodeId === null || step.nodeId === nodeId,
  );
  const ids = steps.map((step) => step.nodeId);
  const { data, error, mutate, isValidating } = useSWR(
    ids.length
      ? ["run-outputs", workspaceId, projectId, ids, ctx.revision, row.active]
      : null,
    async () => {
      const lists = await Promise.allSettled(
        ids.map(async (id) => {
          const history = await getInstanceHistory(workspaceId, projectId, {
            nodeId: id,
          });
          return [id, history.entries] as const;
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
  if (!ids.length) return null;
  const changed = changedSteps(
    row.id,
    steps,
    data?.histories ?? {},
    nodeTitles,
  );
  const incomplete = error || data?.incomplete;
  return (
    <>
      {incomplete && (
        <div role="status" {...stylex.props(s.actions, s.error)}>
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
      )}
      {!changed.length && (
        <div {...stylex.props(s.actions)}>
          {!incomplete && (
            <span role="status">
              {!data ? t("runs.changed.loading") : t("runs.changed.none")}
            </span>
          )}
          {nodeId && <ShowStep ctx={ctx} nodeId={nodeId} />}
        </div>
      )}
      {changed.map((step) => {
        const { port, entryId } = step;
        const engines = settingsSnapshot(step.settings)?.engines ?? [];
        const labels = engines.flatMap(({ operatorId, config }) => {
          const title = operatorId && operatorTitles.get(operatorId);
          const model = typeof config.model === "string" ? config.model : null;
          const name = [title, model].filter(Boolean).join(" · ");
          return name ? [name] : [];
        });
        return (
          <div
            key={step.nodeId}
            data-run-changed-step=""
            {...stylex.props(s.result)}
          >
            {nodeId === null && (
              <span {...stylex.props(s.title)}>{step.title}</span>
            )}
            <span role="status">
              {!step.available
                ? t("runs.changed.gone")
                : step.current
                  ? t("runs.changed.current")
                  : t("runs.changed.earlier")}
              {labels.length > 0 && " · " + formatList(labels)}
            </span>
            <div {...stylex.props(s.actions)}>
              {port && ctx.onOpenOutput && (
                <Button
                  size="xs"
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={() => ctx.onOpenOutput?.(step.nodeId, port, entryId)}
                >
                  {t("runs.action.openOutput")}{" "}
                  <ArrowUpRight size={12} aria-hidden="true" />
                </Button>
              )}
              {port && step.canCompare && ctx.onCompareWithNow && (
                <Button
                  size="xs"
                  variant="ghost"
                  xstyle={phoneTouch.on}
                  onClick={() =>
                    ctx.onCompareWithNow?.(step.nodeId, port, entryId)
                  }
                >
                  <Columns2 size={12} aria-hidden="true" />{" "}
                  {t("runs.action.compareWithNow")}
                </Button>
              )}
              <ShowStep ctx={ctx} nodeId={step.nodeId} />
            </div>
          </div>
        );
      })}
    </>
  );
}
