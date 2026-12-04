"use client";

import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useInstanceOutputs } from "../../../artifacts/use-graph-outputs";
import type { PanelContext, StepsPanelContext } from "../panel-module";

import { OutputRow } from "./OutputRow";
import { StatusChip } from "./StatusChip";
import type { StepRowModel } from "./steps-model";

const s = stylex.create({
  row: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    alignItems: "start",
    gap: tokens.space1,
    paddingBlock: "6px",
    paddingInline: "10px 6px",
    borderRadius: tokens.radiusSm,
    ":hover": { backgroundColor: tokens.colorHover },
  },
  main: {
    minWidth: 0,
    display: "grid",
    gap: "2px",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outlineOffset: "2px",
  },
  top: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
  },
  title: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  sub: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  call: { display: "flex", alignItems: "center", gap: tokens.space1 },
  outputs: { display: "grid", gap: "2px" },
  note: {
    marginInlineStart: "24px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
  },
});

/**
 * One step of the outline (§7.5): chip and title, the engines folded into it,
 * progress and a reason where known, and its stored outputs. A click shows it
 * on the canvas; ⋯ holds the step's own commands.
 */
export function StepRow({
  row,
  panel,
  steps,
  onShow,
}: {
  readonly row: StepRowModel;
  readonly panel: PanelContext;
  readonly steps: StepsPanelContext;
  readonly onShow: () => void;
}) {
  const { outputs, createdAt, loading, error } = useInstanceOutputs({
    workspaceId: panel.workspaceId,
    projectId: panel.projectId,
    graphId: panel.graphId,
    nodeId: row.id,
    resultFingerprint: row.kind === "step" ? row.resultFingerprint : null,
    refreshToken: panel.refreshToken,
  });

  const sub: string[] = [];
  for (const engine of row.engines) sub.push(engine.text);
  if (row.kind === "input") sub.push(t("steps.graphInput"));
  if (row.kind === "output") sub.push(t("steps.graphOutput"));
  if (row.progress) sub.push(row.progress);
  if (row.reason) sub.push(row.reason);

  const menu = [
    steps.canStart && row.kind === "step"
      ? {
          key: "run",
          label: t("steps.action.run"),
          run: () => steps.onRunStep(row.id),
        }
      : null,
    {
      key: "large",
      label: t("selection.openLarge"),
      run: () => steps.onOpenLarge(row.id),
    },
    row.needsEngine && steps.canEdit
      ? {
          key: "engine",
          label: t("selection.pickEngine"),
          run: () => steps.onPickEngine(row.id),
        }
      : null,
    row.engineMissingKey
      ? {
          key: "key",
          label: t("selection.addKey"),
          run: () => {
            if (row.engineMissingKey) steps.onAddKey(row.engineMissingKey);
          },
        }
      : null,
    row.itemsFailed && steps.canStart
      ? {
          key: "retry",
          label: t("run.menu.retry"),
          run: () => steps.onRetryFailed(row.id),
        }
      : null,
    { key: "runs", label: t("steps.action.showRuns"), run: steps.onShowRuns },
  ].filter((item) => item !== null);

  return (
    <div data-step-row-group={row.id}>
      <div {...stylex.props(s.row)}>
        <button
          type="button"
          data-step-row={row.id}
          onClick={onShow}
          {...stylex.props(s.main)}
        >
          <span {...stylex.props(s.top)}>
            <span {...stylex.props(s.title)}>{row.title}</span>
            {row.kind === "step" || row.kind === "call" ? (
              <StatusChip chip={row.chip} />
            ) : null}
          </span>
          {sub.map((line, index) => (
            <span key={index} {...stylex.props(s.sub)}>
              {line}
            </span>
          ))}
        </button>
        <Menu>
          <MenuTrigger
            render={
              <IconButton
                label={t("steps.row.menu", { step: row.title })}
                size="xs"
                xstyle={phoneTouch.square}
              />
            }
          >
            <MoreHorizontal size={14} />
          </MenuTrigger>
          <MenuContent align="end">
            {menu.map((item) => (
              <MenuItem key={item.key} onClick={item.run}>
                {item.label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </div>
      {row.kind === "call" && row.calleeGraphId ? (
        <span {...stylex.props(s.call, s.note)}>
          {t("steps.callGraph", { graph: row.calleeName ?? row.title })}
          <Button
            variant="ghost"
            size="xs"
            xstyle={phoneTouch.on}
            onClick={() => {
              if (row.calleeGraphId)
                steps.onOpenCall(row.id, row.calleeGraphId);
            }}
          >
            {t("steps.callOpen")}
          </Button>
        </span>
      ) : null}
      {loading && outputs.length === 0 ? (
        <p {...stylex.props(s.note)}>{t("steps.output.loading")}</p>
      ) : error && outputs.length === 0 ? (
        <p role="alert" {...stylex.props(s.note)}>
          {t("steps.output.error")}
        </p>
      ) : (
        <div {...stylex.props(s.outputs)}>
          {outputs.map((output) => (
            <OutputRow
              key={output.port}
              workspaceId={panel.workspaceId}
              output={output}
              title={steps.outputTitleOf(row.id, output.port)}
              createdAt={createdAt}
              earlier={row.earlier}
              registry={panel.registry}
              canEdit={steps.canEdit}
              canSave={panel.canSave}
              onShow={onShow}
              onPlace={() => steps.onPlaceOutput(row.id, output.port)}
              onReview={
                steps.onReviewOutput && steps.canReview?.(row.id, output.port)
                  ? () => steps.onReviewOutput?.(row.id, output.port)
                  : undefined
              }
              onSave={() => steps.onSaveOutput(row.id, output)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
