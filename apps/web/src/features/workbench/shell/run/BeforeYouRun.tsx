"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet } from "@/components/ui/sheet";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import type {
  PreflightBlock,
  PreflightFix,
  RunPreflight,
} from "./run-preflight";
import { blockedStepIds } from "./run-preflight";
import { runStyles as s } from "./run.styles";

export interface BeforeYouRunProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly preflight: RunPreflight;
  readonly compact?: boolean;
  /** A blocker's fix: Pick an engine, Add key, Show step. */
  readonly onFix: (block: PreflightBlock, fix: PreflightFix) => void;
  /** Runs the ready out-of-date steps. */
  readonly onRunReady: () => void;
}

const FIX_LABEL: Record<PreflightFix, () => string> = {
  "step.pickEngine": () => t("failure.action.pickEngine"),
  "step.addKey": () => t("failure.action.addKey"),
  "step.show": () => t("failure.action.showStep"),
};

/**
 * Before you run (§7.1): every blocked step with its fix, then **Run the
 * {k} ready steps**. A dialog on a wide screen, a sheet on a phone.
 */
export function BeforeYouRun({
  open,
  onOpenChange,
  preflight,
  compact = false,
  onFix,
  onRunReady,
}: BeforeYouRunProps) {
  const blockedCount = blockedStepIds(preflight).length;
  const readyCount = preflight.ready.length;
  const body = (
    <div {...stylex.props(s.preflight)}>
      <p {...stylex.props(s.preflightLead)}>
        {t("preflight.blocked", { count: blockedCount })}
      </p>
      <ul {...stylex.props(s.preflightList)} aria-label={t("preflight.title")}>
        {preflight.blocked.map((block) => (
          <li
            key={`${block.nodeId}:${block.kind}:${block.engineNodeId ?? block.portName ?? ""}`}
            {...stylex.props(s.preflightItem)}
          >
            <span {...stylex.props(s.preflightSentence)}>{block.sentence}</span>
            <span {...stylex.props(s.preflightFixes)}>
              {block.fix && block.fix !== "step.show" ? (
                <Button
                  size="xs"
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={() => onFix(block, block.fix ?? "step.show")}
                >
                  {FIX_LABEL[block.fix]()}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                xstyle={phoneTouch.on}
                onClick={() => onFix(block, "step.show")}
              >
                {FIX_LABEL["step.show"]()}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <div {...stylex.props(s.actions)}>
        <Button
          variant="secondary"
          xstyle={phoneTouch.on}
          onClick={() => onOpenChange(false)}
        >
          {t("preflight.cancel")}
        </Button>
        {readyCount > 0 ? (
          <Button
            variant="primary"
            xstyle={phoneTouch.on}
            onClick={() => {
              onOpenChange(false);
              onRunReady();
            }}
          >
            {t("preflight.runReady", { count: readyCount })}
          </Button>
        ) : (
          <span {...stylex.props(s.preflightLead)}>{t("preflight.none")}</span>
        )}
      </div>
    </div>
  );

  if (compact) {
    return (
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={t("preflight.title")}
        closeLabel={t("app.dialog.close")}
      >
        <div {...stylex.props(s.sheetBody)}>{body}</div>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>{t("preflight.title")}</DialogTitle>
        </DialogHeader>
        <DialogBody>{body}</DialogBody>
      </DialogContent>
    </Dialog>
  );
}
