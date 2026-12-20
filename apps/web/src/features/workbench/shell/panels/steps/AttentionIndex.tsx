"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight, Focus, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { StepsPanelContext } from "../panel-module";

import type { AttentionItem } from "./steps-model";

const s = stylex.create({
  toggle: {
    justifyContent: "flex-start",
    marginInline: tokens.space2,
    paddingInline: tokens.space1,
    fontSize: tokens.fontSizeXs,
  },
  alert: { color: tokens.colorWarning },
  count: { color: tokens.colorMuted, fontVariantNumeric: "tabular-nums" },
  chevron: { marginInlineStart: "auto", color: tokens.colorMuted },
  index: {
    minHeight: 0,
    maxHeight: "min(32%, 200px)",
    overflowY: "auto",
    overscrollBehaviorY: "contain",
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  issue: {
    paddingBlock: tokens.space1,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
  jump: {
    display: "flex",
    justifyContent: "space-between",
    width: "100%",
    height: "auto",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
    textAlign: "start",
    lineHeight: 1.4,
    paddingInline: 0,
    paddingBlock: tokens.space1,
  },
  focus: { flexShrink: 0, color: tokens.colorMuted },
  note: { margin: 0, color: tokens.colorMuted, overflowWrap: "anywhere" },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.space1 },
});

function canFix(action: AttentionItem["action"], steps: StepsPanelContext) {
  switch (action) {
    case null:
    case "step.show":
      return false;
    case "step.pickEngine":
    case "steps.useCorrected":
      return steps.canEdit;
    case "run.retryFailed":
    case "run.tryAgain":
    case "run.again":
      return steps.canStart;
    default:
      return true;
  }
}

export function AttentionIndex({
  items,
  steps,
  onShow,
  onRemove,
}: {
  readonly items: readonly AttentionItem[];
  readonly steps: StepsPanelContext;
  readonly onShow: (nodeId: string) => void;
  readonly onRemove: (item: AttentionItem) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const indexId = React.useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        aria-label={t("steps.attention")}
        aria-describedby={indexId + "-count"}
        aria-expanded={open}
        aria-controls={indexId}
        xstyle={[s.toggle, phoneTouch.on]}
        onClick={() => setOpen(!open)}
      >
        <TriangleAlert
          size={13}
          aria-hidden="true"
          {...stylex.props(s.alert)}
        />
        {t("steps.attention")}
        <span id={indexId + "-count"} {...stylex.props(s.count)}>
          {items.length}
        </span>
        <Chevron size={14} aria-hidden="true" {...stylex.props(s.chevron)} />
      </Button>
      <div id={indexId} hidden={!open} {...stylex.props(s.index)}>
        {open &&
          items.map((item, index) => {
            const sentenceId = indexId + "-issue-" + index;
            const label = t("steps.graph.showFault", {
              step: steps.model.nodes?.get(item.nodeId)?.title ?? item.sentence,
            });
            return (
              <div
                key={item.key}
                data-attention-row={item.nodeId}
                {...stylex.props(s.issue)}
              >
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={label}
                  aria-describedby={sentenceId}
                  title={
                    item.action === "step.show" && item.actionLabel
                      ? item.actionLabel
                      : label
                  }
                  xstyle={[s.jump, phoneTouch.on]}
                  onClick={() => onShow(item.nodeId)}
                >
                  <span id={sentenceId}>{item.sentence}</span>
                  <Focus
                    size={13}
                    aria-hidden="true"
                    {...stylex.props(s.focus)}
                  />
                </Button>
                {item.note ? (
                  <p {...stylex.props(s.note)}>{item.note}</p>
                ) : null}
                <div {...stylex.props(s.actions)}>
                  {item.actionLabel && canFix(item.action, steps) ? (
                    <Button
                      variant="secondary"
                      size="xs"
                      xstyle={phoneTouch.on}
                      onClick={() => steps.onAttention(item)}
                    >
                      {item.actionLabel}
                    </Button>
                  ) : null}
                  {item.action === "run.retryFailed" && steps.onReviewOutput ? (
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
                      onClick={() => onRemove(item)}
                    >
                      {t("steps.action.removeFromList")}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
      </div>
    </>
  );
}
