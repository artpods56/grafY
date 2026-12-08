"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { tokens } from "@/lib/stylex/tokens.stylex";

export type ReviewLineTone = "info" | "warning" | "danger";

const s = stylex.create({
  line: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.space2,
    minHeight: "36px",
    paddingBlock: tokens.space1,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  info: { backgroundColor: tokens.colorAccentSoft },
  warning: { backgroundColor: tokens.colorWarningSoft },
  danger: { backgroundColor: tokens.colorDangerHover },
  text: { flexGrow: 1, minWidth: 0 },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.space1 },
});

export interface ReviewLineAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly primary?: boolean;
  readonly disabled?: boolean;
}

/** One line over the panes with its actions (§8.3, §8.5, §8.7). */
export function ReviewLine({
  text,
  actions,
  tone = "info",
  kind,
  role = "status",
}: {
  text: string;
  actions: readonly ReviewLineAction[];
  tone?: ReviewLineTone;
  /** `data-review-line` value, for tests and the e2e. */
  kind: string;
  role?: "status" | "alert";
}) {
  return (
    <div role={role} data-review-line={kind} {...stylex.props(s.line, s[tone])}>
      <span {...stylex.props(s.text)}>{text}</span>
      <span {...stylex.props(s.actions)}>
        {actions.map((action) => (
          <Button
            key={action.label}
            variant={action.primary ? "primary" : "secondary"}
            size="xs"
            xstyle={phoneTouch.rail}
            disabled={action.disabled}
            onClick={action.onClick}
          >
            {action.label}
          </Button>
        ))}
      </span>
    </div>
  );
}
