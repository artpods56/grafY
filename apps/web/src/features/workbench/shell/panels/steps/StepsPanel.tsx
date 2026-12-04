"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { CircleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ConfirmDialog } from "../../dialogs/ConfirmDialog";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";
import { usePanelSheet } from "../panel-sheet";

import { StepRow } from "./StepRow";
import {
  filterRows,
  type AttentionItem,
  type StepsFilter,
} from "./steps-model";

const s = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  toolbar: {
    display: "grid",
    gap: tokens.space2,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  summary: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  list: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "grid",
    alignContent: "start",
    gap: "2px",
    paddingInline: tokens.space2,
    paddingBottom: tokens.space4,
  },
  group: {
    margin: 0,
    paddingTop: tokens.space3,
    paddingBottom: tokens.space1,
    paddingInline: "10px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  attention: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    gap: tokens.space2,
    padding: "10px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorDangerHover,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.4,
  },
  attentionIcon: { color: tokens.colorDanger, paddingTop: "2px" },
  attentionCopy: { minWidth: 0, display: "grid", gap: tokens.space1 },
  note: { fontSize: tokens.fontSizeXs, color: tokens.colorMuted },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.space1,
    marginTop: "2px",
  },
  empty: {
    display: "grid",
    justifyItems: "start",
    gap: tokens.space2,
    padding: tokens.space4,
  },
  emptyActions: { display: "flex", gap: tokens.space2 },
});

/** The rows' own buttons, for ↑/↓ between them. */
function moveFocus(list: HTMLElement | null, delta: number): boolean {
  if (!list) return false;
  const rows = Array.from(
    list.querySelectorAll<HTMLElement>("[data-step-row]"),
  );
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at < 0) return false;
  const next = rows[Math.min(rows.length - 1, Math.max(0, at + delta))];
  next?.focus();
  return true;
}

/**
 * The Steps panel (§7.5): the open Graph's steps in the order they run, Needs
 * attention first with one action per failure, and each step's stored
 * outputs. It replaces the interim Outputs list (the old Generated drawer).
 */
export function StepsPanel(panel: PanelContext) {
  const steps = panel.steps;
  const sheet = usePanelSheet();
  const [filter, setFilter] = React.useState<StepsFilter>("all");
  const [removing, setRemoving] = React.useState<{
    readonly nodeId: string;
    readonly itemIndex: number;
    readonly title: string;
    readonly body: string;
  } | null>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  if (panel.projectId === null || !steps) {
    return <PanelMessage>{t("steps.draft")}</PanelMessage>;
  }
  const { model } = steps;

  const show = (nodeId: string) => {
    sheet.lowerToHalf();
    steps.onShowStep(nodeId);
  };

  if (model.rows.length === 0) {
    return (
      <div {...stylex.props(s.empty)}>
        <PanelMessage>{t("steps.empty")}</PanelMessage>
        {steps.canEdit ? (
          <span {...stylex.props(s.emptyActions)}>
            <Button
              variant="secondary"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={steps.onAddStep}
            >
              {t("canvas.addStep")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={steps.onAddFiles}
            >
              {t("canvas.addFiles")}
            </Button>
          </span>
        ) : null}
      </div>
    );
  }

  const rows = filterRows(model.rows, filter);

  const askRemove = (item: AttentionItem) => {
    if (item.removeItemIndex === null) return;
    const words = steps.removeConfirm(item.nodeId, item.removeItemIndex);
    if (!words) return;
    setRemoving({
      nodeId: item.nodeId,
      itemIndex: item.removeItemIndex,
      ...words,
    });
  };

  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.toolbar)}>
        <p {...stylex.props(s.summary)}>{model.summary}</p>
        <SegmentedControl<StepsFilter>
          aria-label={t("steps.filter.label")}
          size="sm"
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "all", label: t("steps.filter.all") },
            { value: "attention", label: t("steps.filter.attention") },
            { value: "outOfDate", label: t("steps.filter.outOfDate") },
          ]}
        />
      </div>
      <div
        ref={listRef}
        role="group"
        aria-label={t("steps.list")}
        {...stylex.props(s.list)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          if (moveFocus(listRef.current, event.key === "ArrowDown" ? 1 : -1))
            event.preventDefault();
        }}
      >
        {model.attention.length > 0 && filter !== "outOfDate" ? (
          <>
            <h3 {...stylex.props(s.group)}>{t("steps.attention")}</h3>
            {model.attention.map((item) => (
              <div
                key={item.key}
                data-attention-row={item.nodeId}
                {...stylex.props(s.attention)}
              >
                <CircleAlert
                  size={14}
                  aria-hidden="true"
                  {...stylex.props(s.attentionIcon)}
                />
                <span {...stylex.props(s.attentionCopy)}>
                  <span>{item.sentence}</span>
                  {item.note ? (
                    <span {...stylex.props(s.note)}>{item.note}</span>
                  ) : null}
                  <span {...stylex.props(s.actions)}>
                    {item.action &&
                    item.actionLabel &&
                    item.action !== "step.show" &&
                    (item.action !== "run.retryFailed" || steps.canStart) ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        xstyle={phoneTouch.on}
                        onClick={() => steps.onAttention(item)}
                      >
                        {item.actionLabel}
                      </Button>
                    ) : null}
                    {item.action === "run.retryFailed" &&
                    steps.onReviewOutput ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        xstyle={phoneTouch.on}
                        onClick={() =>
                          steps.onReviewOutput?.(item.nodeId, null, {
                            failed: true,
                          })
                        }
                      >
                        {t("failure.action.reviewFailed")}
                      </Button>
                    ) : null}
                    {item.removeItemIndex !== null && steps.canEdit ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        xstyle={phoneTouch.on}
                        onClick={() => askRemove(item)}
                      >
                        {t("steps.action.removeFromList")}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="xs"
                      xstyle={phoneTouch.on}
                      onClick={() => show(item.nodeId)}
                    >
                      {item.action === "step.show" && item.actionLabel
                        ? item.actionLabel
                        : t("failure.action.showStep")}
                    </Button>
                  </span>
                </span>
              </div>
            ))}
            <h3 {...stylex.props(s.group)}>{t("steps.all")}</h3>
          </>
        ) : null}
        {rows.length === 0 ? (
          <PanelMessage>{t("steps.filter.none")}</PanelMessage>
        ) : (
          rows.map((row) => (
            <StepRow
              key={row.id}
              row={row}
              panel={panel}
              steps={steps}
              onShow={() => show(row.id)}
            />
          ))
        )}
      </div>
      <ConfirmDialog
        open={removing !== null}
        title={removing?.title ?? ""}
        message={removing?.body ?? ""}
        confirmLabel={t("steps.remove.confirm")}
        cancelLabel={t("steps.remove.cancel")}
        danger
        onConfirm={() => {
          if (removing)
            steps.onRemoveFromList(removing.nodeId, removing.itemIndex);
          setRemoving(null);
        }}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      />
    </div>
  );
}
